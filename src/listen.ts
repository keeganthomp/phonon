import { decayMs, preRollMs, roomNoise } from "./noise.ts";
import { clamp } from "./score.ts";

// A reduced sample rate keeps pitch search independent of the device sample rate.
// Retain original-rate spectral information for consonants and drum transients.
function contour(input: Float32Array, sr: number, noisy: boolean) {
  const stride = Math.max(1, Math.floor(sr / 8000)),
    rate = sr / stride;
  const signal = new Float32Array(Math.floor(input.length / stride));
  let dc = 0,
    low = 0;
  for (let i = 0, k = 0; i < signal.length; i++) {
    let sum = 0;
    for (let j = 0; j < stride; j++) sum += input[k++];
    const x = sum / stride;
    dc += 0.02 * (x - dc);
    // Smooth hiss only in the pitch detector. Keep the original edges
    // for beatbox attacks and the original recording for the model.
    low = noisy ? low + 0.4 * (x - dc - low) : x - dc;
    signal[i] = low;
  }
  const maxLag = Math.ceil(rate / 60),
    minLag = Math.floor(rate / 930);
  const scores = new Float32Array(maxLag + 2);
  const length = Math.round(rate * 0.025);
  // Adjacent sample sums give a lower bound on squared error.
  // Six samples are under a millisecond at every analysis rate.
  const width = 6,
    margin = 0.1;
  let coarse = false,
    previous = -Infinity,
    lastPeriod = 0,
    referenceEnergy = 0;
  const groups = new Float64Array(length + maxLag + 1);
  const energyAt = new Float64Array(groups.length + 1);
  // The normalized correlation is 1 - squared distance / total energy.
  // If the first ~10 ms already exceed the error budget, the remaining
  // samples cannot bring this lag back into contention.
  const screen = Math.floor(rate / 400) * 4;
  function distance(i: number, end: number, lag: number) {
    let error = 0;
    for (; i <= end - 4; i += 4) {
      const a = signal[i] - signal[i + lag],
        b = signal[i + 1] - signal[i + lag + 1],
        c = signal[i + 2] - signal[i + lag + 2],
        d = signal[i + 3] - signal[i + lag + 3];
      error += a * a + b * b + c * c + d * d;
    }
    for (; i < end; i++) {
      const x = signal[i] - signal[i + lag];
      error += x * x;
    }
    return error;
  }
  function similarity(start: number, lag: number, threshold = -2) {
    const energy = referenceEnergy + (energyAt[length + lag] - energyAt[lag]);
    if (!energy) return 0;
    if (coarse && threshold > 0) {
      let bound = 0;
      // For each block, (sum d)² / width <= sum(d²). Reject only if
      // even this bound misses the interpolation margin, with float slack.
      const limit = energy * width * (1 - threshold + margin + 1e-6);
      for (let i = width - 1; i < length; i += width) {
        const d = groups[i] - groups[i + lag];
        bound += d * d;
        if (bound > limit) return -2;
      }
    }
    const cut = start + screen;
    const first = distance(start, cut, lag);
    if (first > energy * (1 - threshold)) return -2;
    return 1 - (first + distance(cut, start + length, lag)) / energy;
  }
  return (center: number) => {
    const start = Math.round(center / stride) - ((length + maxLag) >> 1);
    if (start < 0 || start + groups.length > signal.length) return 0;
    // Adjacent pitch windows overlap by ~32 ms. Reuse their energy prefix
    // and complete block sums, restarting both after a gap in voicing.
    const shift = start - previous,
      overlap = groups.length - shift;
    previous = start;
    let sum = 0,
      k = 0;
    if (overlap >= width) {
      groups.copyWithin(0, shift);
      energyAt.copyWithin(0, shift);
      sum = groups[overlap - 1];
      k = overlap;
    } else energyAt[0] = 0;
    for (; k < groups.length; k++) {
      const x = signal[start + k];
      energyAt[k + 1] = energyAt[k] + x * x;
      sum += x;
      if (k >= width) sum -= signal[start + k - width];
      groups[k] = sum;
    }
    // Skip the extra pass on percussive frames with little energy left
    // after averaging. Their block sums are unlikely to rule out lags.
    let power = 0;
    for (let i = width - 1; i < length; i += width)
      power += groups[i] * groups[i];
    referenceEnergy = energyAt[length] - energyAt[0];
    coarse = power > referenceEnergy * width * 0.3;
    let best = 0.69,
      period = 0;
    for (let l = minLag - 1; l <= maxLag + 1; l++) {
      scores[l] = similarity(start, l, best);
      if (l <= minLag) continue;
      // A bright vowel can put its real period between samples while
      // twice that period lands on an integer. Compare interpolated
      // peak heights before choosing a period, not just at the end.
      const b = scores[l - 1];
      if (b < scores[l - 2] || b <= scores[l] || b <= best - margin) continue;
      // Recover neighbors skipped by the error budget before interpolation.
      const a = scores[l - 2] < -1 ? similarity(start, l - 2) : scores[l - 2];
      const c = scores[l] < -1 ? similarity(start, l) : scores[l];
      if (b < a || b <= c) continue;
      const delta = (0.5 * (a - c)) / (a - 2 * b + c);
      const score = b + 0.25 * (c - a) * delta;
      if (score > best) {
        period = l - 1 + delta;
        // A vowel can briefly favor the second harmonic. Near an octave
        // up, let the old period win on a smaller improvement. A real
        // octave still wins when doubling its period adds no evidence.
        const octave =
          shift < 0.03 * rate &&
          Math.abs(lastPeriod - 2 * period) < 0.15 * period;
        best = score + (octave ? 0.01 : 0.08);
        if (best >= 1) break;
      }
    }
    lastPeriod = period;
    if (!period) return 0;
    return 69 + 12 * Math.log2(rate / (period * 440));
  };
}

// Pitch at the middle of one short window, for display while recording.
export function pitchOf(window: Float32Array, sr: number) {
  return contour(window, sr, false)(window.length / 2);
}

// Measure 10 ms energy and spectral change before locating individual attacks.
function scan(input: Float32Array, sr: number, bpm: number) {
  if (
    !Number.isFinite(sr) ||
    sr < 8000 ||
    sr > 384000 ||
    !Number.isFinite(bpm) ||
    bpm < 40 ||
    bpm > 220
  )
    return;
  const hop = Math.round(sr * 0.01),
    count = Math.floor(input.length / hop),
    maxFrames = (sr * 1920) / bpm / hop;
  if (count < 4) return;
  const envelope = new Float32Array(count),
    edges = new Float32Array(count);
  let totalEnergy = 0,
    peak = 0;
  for (let i = 0; i < count; i++) {
    const from = hop * i;
    let previous = input[from],
      energy = previous * previous,
      edge = 0;
    for (let j = from + 1; j < from + hop; j++) {
      const x = input[j],
        d = x - previous;
      energy += x * x;
      edge += d * d;
      previous = x;
    }
    envelope[i] = Math.sqrt(energy / hop);
    edges[i] = Math.sqrt(edge / hop);
    totalEnergy += energy;
    peak = Math.max(peak, envelope[i]);
  }
  if (!Number.isFinite(peak) || peak <= 0.0025) return;
  // Use at most 100 ms of quiet frames for the floor. A fixed fraction
  // of a long take can mistake softer sung syllables for room noise.
  const floor = envelope.slice().sort()[Math.min(10, Math.floor(0.05 * count))];
  let gate = Math.max(0.001, peak * 0.02, floor < peak * 0.2 ? floor * 2.5 : 0);
  // A burst of hiss can look like a drum hit in the pre-roll or decay.
  let noisy = false,
    start = 0,
    end = count;
  const decay = decayMs / 10;
  if (count >= 2 * decay) {
    const tail = envelope.subarray(1 - decay);
    const room = Math.min(...tail);
    const threshold = 1.4 * room;
    if (
      room > peak * 0.04 &&
      room < peak * 0.65 &&
      // A distinct attack after silence can be a final hi-hat.
      envelope[count - decay - 1] >= room * 0.7 &&
      Math.max(...tail) < threshold &&
      roomNoise(input.subarray(-2 * hop), sr)
    ) {
      // Only trust the tail across the whole take when it matches the
      // quietest frames. A gain change at the end must not mask pickups.
      // Leave the pitch detector untouched when the hiss is more than
      // 12 dB below the overall recording level.
      const rms = Math.sqrt(totalEnergy / (count * hop));
      noisy = floor >= room * 0.8 && floor <= threshold && room >= 0.25 * rms;
      if (noisy) gate = threshold;
      while (end > count - decay && envelope[end - 1] < threshold) end--;
      if (
        Math.max(...envelope.subarray(0, 6)) < threshold &&
        roomNoise(input.subarray(0, 2 * hop), sr)
      )
        while (start < preRollMs / 10 && envelope[start] < threshold) start++;
    }
  }
  const attacks: {
    frame: number;
    brightness: number;
    rms: number;
    edgeThreshold: number;
    restart: boolean;
  }[] = [];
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
    if (attacks.length >= 128 || (last && i - last.frame < 5)) continue;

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
    for (let j = frame; j < Math.min(frame + 4, count); j++) {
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

type Frames = NonNullable<ReturnType<typeof scan>>;

// The middle pitch of the voiced frames in a range.
function middle(line: Float32Array, from: number, to: number) {
  const voiced = line.subarray(from, to).filter(Boolean).sort();
  return voiced[voiced.length >> 1];
}

// Pitch for every 10 ms frame, zero where unvoiced. A brief stretch one or two
// octaves, or a twelfth, from its longer neighbor means the detector locked
// onto the wrong period. Move it back instead of reading it as a leap.
function track(input: Float32Array, sr: number, frames: Frames) {
  const { active, envelope, hop, noisy } = frames;
  const pitch = contour(input, sr, noisy);
  const line = new Float32Array(envelope.length);
  const runs: [number, number][] = [];
  for (const i of active) {
    line[i] = pitch(i * hop);
    if (!line[i]) continue;
    const run = runs.at(-1);
    if (run && i - run[1] <= 3 && Math.abs(line[i] - line[run[1]]) < 5)
      run[1] = i;
    else runs.push([i, i]);
  }
  runs.forEach(([a, b], k) => {
    if (b - a >= 14) return;
    const center = middle(line, a, b + 1);
    let shift = 0,
      nearest = 1.5;
    for (const [run, edge] of [
      [runs[k - 1], 1],
      [runs[k + 1], 0],
    ] as const) {
      if (!run || run[1] - run[0] < b - a) continue;
      if (Math.max(a - run[1], run[0] - b) > 6) continue;
      for (const interval of [12, -12, 19, -19, 24, -24]) {
        const distance = Math.abs(center + interval - line[run[edge]]);
        if (distance >= nearest) continue;
        nearest = distance;
        shift = interval;
      }
    }
    if (shift) for (let i = a; i <= b; i++) if (line[i]) line[i] += shift;
  });
  return line;
}

// Costs for reading a pitch line as notes. A frame costs its distance from the
// held pitch, and each new note costs newNote less the evidence for a start.
const newNote = 9,
  attackCue = 9.5, // A clear restart outweighs a new note on its own.
  leapCue = 7,
  riseCue = 7,
  shortest = 5;

// Evidence that a syllable starts at each frame: the rise in level in dB,
// placed on its steepest frame, or a restart found by the attack scan.
function starts(level: Float32Array, { attacks }: Frames) {
  const at = (i: number) => level[clamp(i, 0, level.length - 1)];
  const rises = level.map((_, i) =>
    clamp(
      (at(i) + at(i + 1) + at(i + 2)) / 3 - (at(i - 1) + at(i - 2)) / 2,
      0,
      12,
    ),
  );
  const cues = rises.map((rise, i) => {
    for (let j = Math.max(0, i - 3); j <= i + 3; j++)
      if (rises[j] > rise || (j < i && rises[j] === rise)) return 0;
    return Math.min(rise, riseCue);
  });
  for (const { frame, restart } of attacks)
    if (restart) cues[frame] = attackCue;
  return cues;
}

// Find the cheapest series of held pitches through each voiced phrase.
function pitched(input: Float32Array, sr: number, frames: Frames) {
  const { envelope, gate } = frames;
  const line = track(input, sr, frames);
  const level = envelope.map((x) => 20 * Math.log10(Math.max(x, gate / 2)));
  const cues = starts(level, frames);
  const tones: [number, number, number, number][] = [];

  // A step between two level pitches. A glide or a wobble scores near zero.
  function leap(i: number) {
    const a = line[i - 4],
      b = line[i - 2],
      c = line[i + 1],
      d = line[i + 3];
    if (!a || !b || !c || !d) return 0;
    return Math.abs(c - b) - Math.abs(b - a) - Math.abs(d - c);
  }
  // A soft consonant bends the pitch, so quiet frames next to a loud vowel
  // count for less.
  function trust(i: number) {
    let loudest = level[i];
    for (let j = Math.max(0, i - 15); j <= i + 15 && j < level.length; j++)
      loudest = Math.max(loudest, level[j]);
    return clamp(1.1 - (loudest - level[i]) / 30, 0.1, 1);
  }

  function decode(from: number, to: number) {
    const voiced = line.subarray(from, to).filter(Boolean);
    const low = Math.min(...voiced);
    const states = Math.round((Math.max(...voiced) - low) * 4) + 1;
    const costs = new Float64Array(states);
    // The state before each frame, or its complement where a note starts.
    const back = new Int16Array((to - from) * states);
    let cue = 0,
      heard = 0;
    for (let i = from; i < to; i++) {
      const row = (i - from) * states;
      cue = Math.max(cue, cues[i]);
      if (!line[i]) {
        for (let s = 0; s < states; s++) back[row + s] = s;
        continue;
      }
      let best = 0;
      for (let s = 1; s < states; s++) if (costs[s] < costs[best]) best = s;
      const weight = trust(i);
      const step = heard && !line[i - 1] ? Math.abs(line[i] - heard) : leap(i);
      const evidence = weight * leapCue * clamp(2 * step - 1, 0, 1);
      const start = heard
        ? costs[best] + newNote - Math.max(cue, evidence)
        : Infinity;
      for (let s = 0; s < states; s++) {
        const distance = Math.abs(line[i] - low - s / 4);
        back[row + s] = start < costs[s] ? ~best : s;
        costs[s] =
          Math.min(costs[s], start) +
          weight * Math.min(2, distance, distance * distance);
      }
      cue = 0;
      heard = line[i];
    }
    let state = costs.indexOf(Math.min(...costs)),
      end = to;
    const notes: [number, number][] = [];
    for (let i = to - 1; i > from; i--) {
      state = back[(i - from) * states + state];
      if (state >= 0) continue;
      state = ~state;
      notes.unshift([i, end]);
      end = i;
    }
    notes.unshift([from, end]);
    return notes;
  }

  // An attack beside a pitch change can split off a sliver of the same note.
  function join(notes: [number, number][]) {
    for (let k = 0; k < notes.length; k++) {
      const [a, b] = notes[k];
      if (b - a >= shortest) continue;
      const matches = (note?: [number, number]) =>
        note && Math.abs(middle(line, ...note) - middle(line, a, b)) < 0.5;
      if (matches(notes[k + 1])) notes[k + 1][0] = a;
      else if (matches(notes[k - 1])) notes[k - 1][1] = b;
      else continue;
      notes.splice(k--, 1);
    }
    return notes;
  }

  function read(from: number, to: number) {
    // The first note of a take keeps its scoop. Count it from the attack.
    let first = !tones.length;
    for (const [a, b] of join(decode(from, to))) {
      const voiced = line.subarray(a, b).filter(Boolean);
      const size = voiced.length;
      if (size < shortest) continue;
      // Give the entrance of a phrase 30 ms to settle.
      const pitches = (a === from && size >= 12 ? voiced.subarray(3) : voiced)
        .slice()
        .sort();
      const quarter = pitches.length >> 2;
      const inner = pitches.subarray(quarter, pitches.length - quarter);
      // A brief sweep without a stable center is not a separate tone.
      if (inner[inner.length - 1] - inner[0] > 2) continue;
      // Average a short note, which can hold less than one vibrato cycle.
      const center =
        pitches.length < 25
          ? inner.reduce((sum, x) => sum + x) / inner.length
          : pitches[pitches.length >> 1];
      let last = b - 1;
      while (!line[last]) last--;
      tones.push([
        first && a - from <= 12 ? from : a,
        Math.round(center),
        last,
        center,
      ]);
      first = false;
    }
  }

  // Bridge brief losses of pitch lock. A longer gap ends the phrase.
  let from = -1,
    last = -1;
  for (let i = 0; i <= line.length && tones.length < 128; i++) {
    if (from >= 0 && (i === line.length || i - last > 5)) {
      if (last - from >= 3) read(from, last + 1);
      from = -1;
    }
    if (!line[i]) continue;
    if (from < 0) from = i;
    last = i;
  }
  return tones.slice(0, 128);
}

// Cents are each tone's signed distance from its nearest key, in tone order.
export type Measurements = {
  hits: number[][];
  tones: number[][];
  cents?: number[];
};

// Absolute milliseconds in the take, including the mic's pre-roll. The model
// can label an attack without having to estimate its timing or dynamics.
export function measure(
  samples: Float32Array,
  sr: number,
  bpm: number,
): Measurements {
  const frames = scan(samples, sr, bpm);
  if (!frames) return { hits: [], tones: [] };
  const { attacks, hop, envelope, peak, gate } = frames;
  const ms = (sample: number) => Math.round((sample * 1000) / sr);
  const velocity = (rms: number) =>
    clamp(Math.round(100 * Math.sqrt(rms / peak)), 1, 100) / 100;
  const lastMs = ms(samples.length) - 1;
  const hits = attacks.map(({ frame, brightness, rms, edgeThreshold }) => {
    // Locate the leading edge inside the 10 ms analysis window.
    let sample = frame * hop;
    const limit = sample + hop;
    const threshold = Math.max(gate, rms * 0.15, edgeThreshold);
    while (
      sample < limit &&
      Math.abs(
        samples[sample] - (edgeThreshold && sample ? samples[sample - 1] : 0),
      ) < threshold
    )
      sample++;
    return [Math.min(ms(sample), lastMs), brightness, velocity(rms)];
  });
  const spans = pitched(samples, sr, frames);
  let attack = 0;
  const tones = spans.map(([start, note, end]) => {
    let energy = 0;
    for (let i = start; i <= end; i++) energy += envelope[i] ** 2;
    const rms = Math.sqrt(energy / (end - start + 1));
    // A stable pitch can take up to 30 ms after the syllable begins.
    while (attack < hits.length && attacks[attack].frame < start - 3) attack++;
    const at =
      attack < hits.length && attacks[attack].frame <= start
        ? hits[attack][0]
        : ms(start * hop);
    // Pin a partial final frame to its last audible sample.
    let stop = (end + 1) * hop;
    if (envelope[end + 1] < gate)
      while (stop > end * hop && Math.abs(samples[stop - 1]) < gate) stop--;
    return [at, note, velocity(rms), ms(stop) - at];
  });
  const cents = spans.map(([, note, , center]) =>
    Math.round(100 * (center - note)),
  );
  return { hits, tones, cents };
}
