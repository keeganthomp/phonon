import { decayMs, preRollMs, roomNoise } from "./noise.ts";
import { maxBpm, maxEvents, maxSteps, minBpm } from "../score/score.ts";

// The level of each 10 ms frame, and the level of its sample-to-sample change.
function levels(input: Float32Array, hop: number) {
  const count = Math.floor(input.length / hop);
  const envelope = new Float32Array(count),
    edges = new Float32Array(count);
  let energy = 0,
    peak = 0;
  for (let i = 0; i < count; i++) {
    const from = hop * i;
    let previous = input[from],
      sum = previous * previous,
      edge = 0;
    for (let j = from + 1; j < from + hop; j++) {
      const x = input[j],
        d = x - previous;
      sum += x * x;
      edge += d * d;
      previous = x;
    }
    envelope[i] = Math.sqrt(sum / hop);
    edges[i] = Math.sqrt(edge / hop);
    energy += sum;
    peak = Math.max(peak, envelope[i]);
  }
  return { envelope, edges, peak, rms: Math.sqrt(energy / (count * hop)) };
}

// The level that separates sound from the room, and the frames worth reading.
function noiseGate(
  input: Float32Array,
  sr: number,
  hop: number,
  { envelope, peak, rms }: ReturnType<typeof levels>,
) {
  const count = envelope.length;
  // Use at most 100 ms of quiet frames for the floor. A fixed fraction
  // of a long take can mistake softer sung syllables for room noise.
  const floor = envelope.slice().sort()[Math.min(10, Math.floor(0.05 * count))];
  const gate = Math.max(
    0.001,
    peak * 0.02,
    floor < peak * 0.2 ? floor * 2.5 : 0,
  );
  const open = { gate, noisy: false, start: 0, end: count };
  // A burst of hiss can look like a drum hit in the pre-roll or decay.
  const decay = decayMs / 10;
  if (count < 2 * decay) return open;
  const tail = envelope.subarray(1 - decay);
  const room = Math.min(...tail);
  const threshold = 1.4 * room;
  if (
    room <= peak * 0.04 ||
    room >= peak * 0.65 ||
    // A distinct attack after silence can be a final hi-hat.
    envelope[count - decay - 1] < room * 0.7 ||
    Math.max(...tail) >= threshold ||
    !roomNoise(input.subarray(-2 * hop), sr)
  )
    return open;
  // Only trust the tail across the whole take when it matches the
  // quietest frames. A gain change at the end must not mask pickups.
  // Leave the pitch detector untouched when the hiss is more than
  // 12 dB below the overall recording level.
  const noisy = floor >= room * 0.8 && floor <= threshold && room >= 0.25 * rms;
  let start = 0,
    end = count;
  while (end > count - decay && envelope[end - 1] < threshold) end--;
  if (
    Math.max(...envelope.subarray(0, 6)) < threshold &&
    roomNoise(input.subarray(0, 2 * hop), sr)
  )
    while (start < preRollMs / 10 && envelope[start] < threshold) start++;
  return { gate: noisy ? threshold : gate, noisy, start, end };
}

type Attack = {
  frame: number;
  brightness: number;
  rms: number;
  edgeThreshold: number;
  restart: boolean;
};

// Measure 10 ms energy and spectral change before locating individual attacks.
export function scan(input: Float32Array, sr: number, bpm: number) {
  if (!(sr >= 8000 && sr <= 384000) || !(bpm >= minBpm && bpm <= maxBpm))
    return;
  const hop = Math.round(sr * 0.01),
    maxFrames = (sr * (maxSteps * 15)) / bpm / hop;
  if (input.length < 4 * hop) return;
  const measured = levels(input, hop);
  const { envelope, edges, peak } = measured;
  if (!Number.isFinite(peak) || peak <= 0.0025) return;
  const { gate, noisy, start, end } = noiseGate(input, sr, hop, measured);
  const attacks: Attack[] = [];
  const active: number[] = [];
  let first = -1,
    baseline = 0,
    edgePeak = 0;
  for (let i = start; i < end; i++) {
    if (i > start) {
      baseline = Math.max(baseline * 0.67, envelope[i - 1]);
      edgePeak = Math.max(edgePeak * 0.67, edges[i - 1]);
    }
    const rms = envelope[i];
    if (rms < gate) continue;
    if (first < 0) first = i;
    if (i - first >= maxFrames) break;
    active.push(i);
    const last = attacks.at(-1);
    if (attacks.length >= maxEvents || (last && i - last.frame < 5)) continue;

    // A consonant can add little total energy over a fading low sound.
    // Track the RMS of first differences independently of the envelope.
    const rise = rms > baseline * 1.85;
    const sharp =
      !rise &&
      baseline > gate &&
      // An abrupt cutoff also spikes the derivative, then goes silent.
      envelope[i + 1] >= Math.min(gate, baseline * 0.1) &&
      edges[i] > Math.max(edgePeak * 2, peak * 0.012, rms * 0.14);
    // A connected syllable can fade out and back in without any silence.
    const recovery = rms * 2.25;
    const valley =
      rms <= envelope[i - 1] &&
      rms < envelope[i + 1] &&
      (envelope[i + 2] > recovery ||
        envelope[i + 3] > recovery ||
        envelope[i + 4] > recovery);
    // A soft vowel can dip below the gate. Require a sustained swell
    // after it returns so a short microphone dropout stays one note.
    // In a tightly packed line the first part of the swell can already
    // be below the measured floor. Look across both sides of the gate.
    const swell =
      envelope[i - 1] < gate &&
      ((envelope[i + 3] > envelope[i + 1] * 1.3 &&
        envelope[i + 3] > rms * 1.6) ||
        (envelope[i - 2] < envelope[i - 1] &&
          rms > envelope[i - 2] * 2.25 &&
          envelope[i + 1] > rms * 1.08));
    if (last && !rise && !sharp && !valley && !swell) continue;
    const frame = valley && !sharp ? i + 1 : i;
    if (frame - first >= maxFrames) break;
    let index = frame;
    const levels = sharp ? edges : envelope;
    // Compare the same attack window even when the loudest frame shifts
    // from a sharp consonant to the pitched body of a repeated kick.
    let energy = 0,
      change = 0;
    for (let j = frame; j < Math.min(frame + 4, envelope.length); j++) {
      if (levels[j] > levels[index]) index = j;
      energy += envelope[j] ** 2;
      change += edges[j] ** 2;
    }
    // For a noisy transient over a tone, the RMS of first differences
    // estimates the noise amplitude scaled by sqrt(2).
    const strength = sharp
      ? Math.min(envelope[index], edges[index] * Math.SQRT1_2)
      : envelope[index];
    const brightness = (Math.sqrt(change / energy) * sr) / 48000;
    attacks.push({
      frame,
      brightness: Math.round(brightness * 1000) / 1000,
      rms: strength,
      edgeThreshold: sharp ? edgePeak * 2.25 : 0,
      restart: valley || swell || (sharp && edges[i] > rms * 0.5),
    });
  }
  if (first < 0) return;
  return { active, hop, envelope, attacks, peak, gate, noisy };
}

export type Frames = NonNullable<ReturnType<typeof scan>>;
