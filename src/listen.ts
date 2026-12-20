import { clamp, type Note } from "./score.ts";

export type Interpretation = {
  mode: "Hum" | "Bass" | "Beatbox" | "Unsure";
  notes: Note[];
  confidence: number;
};

const median = (values: number[]) =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

// A reduced sample rate keeps pitch search independent of the device sample rate.
// Retain original-rate spectral information for consonants and drum transients.
function contour(input: Float32Array, sr: number) {
  const stride = Math.max(1, Math.floor(sr / 8000)),
    rate = sr / stride;
  const signal = new Float32Array(Math.floor(input.length / stride));
  let dc = 0;
  for (let i = 0, k = 0; i < signal.length; i++) {
    let sum = 0;
    for (let j = 0; j < stride; j++) sum += input[k++];
    const x = sum / stride;
    dc += 0.02 * (x - dc);
    signal[i] = x - dc;
  }
  const maxLag = Math.ceil(rate / 60),
    minLag = Math.floor(rate / 930);
  const scores = new Float32Array(maxLag + 2);
  const length = Math.round(rate * 0.025);
  const energyAt = new Float64Array(length + maxLag + 2);
  return (center: number) => {
    const start = Math.round(center / stride) - ((length + maxLag) >> 1);
    if (start < 0 || start + length + maxLag >= signal.length) return 0;
    // Each lag compares two same-length windows. A frame-local energy sum
    // lets us normalize every lag in constant time without a second dot product.
    for (let k = 0; k <= length + maxLag; k++) {
      const x = signal[start + k];
      energyAt[k + 1] = energyAt[k] + x * x;
    }
    let best = 0.69,
      lag = 0;
    for (let l = minLag - 1; l <= maxLag + 1; l++) {
      let corr = 0;
      let i = start;
      const end = start + length;
      for (; i <= end - 4; i += 4)
        corr +=
          signal[i] * signal[i + l] +
          signal[i + 1] * signal[i + l + 1] +
          signal[i + 2] * signal[i + l + 2] +
          signal[i + 3] * signal[i + l + 3];
      for (; i < end; i++) corr += signal[i] * signal[i + l];
      const energy = energyAt[length] + energyAt[length + l] - energyAt[l];
      scores[l] = energy ? (2 * corr) / energy : 0;
      // Prefer the shortest good period over an octave error.
      if (l <= minLag) continue;
      const v = scores[l - 1];
      if (v >= scores[l - 2] && v > scores[l] && v > best) {
        best = v + 0.08;
        lag = l - 1;
        if (best >= 1) break;
      }
    }
    if (!lag) return 0;
    const a = scores[lag - 1],
      b = scores[lag],
      c = scores[lag + 1];
    const period = lag + (0.5 * (a - c)) / (a - 2 * b + c);
    return 69 + 12 * Math.log2(rate / (period * 440));
  };
}

function detect(
  input: Float32Array,
  sr: number,
  bpm: number,
  force?: "beat" | "pitch",
): Interpretation {
  const unsure: Interpretation = { mode: "Unsure", notes: [], confidence: 0 };
  if (
    !Number.isFinite(sr) ||
    sr < 8000 ||
    sr > 384000 ||
    !Number.isFinite(bpm) ||
    bpm < 40 ||
    bpm > 220
  )
    return unsure;
  const hop = Math.round(sr * 0.01),
    count = Math.floor(input.length / hop),
    step = (sr * 15) / bpm / hop;
  if (count < 4) return unsure;
  const envelope = new Float32Array(count),
    high = new Float32Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    let energy = 0,
      edge = 0;
    for (let j = hop * i; j < hop * (i + 1); j++) {
      const x = input[j];
      energy += x * x;
      edge += (x - (j ? input[j - 1] : x)) ** 2;
    }
    envelope[i] = Math.sqrt(energy / hop);
    high[i] = energy ? (Math.sqrt(edge / energy) * sr) / 48000 : 0;
    peak = Math.max(peak, envelope[i]);
  }
  if (!(peak > 0.0025)) return unsure;
  // Estimate the floor only when the phrase has a quiet portion. Uniform
  // sustained tones must still be heard.
  const floor = envelope.slice().sort()[Math.floor(0.15 * count)];
  const gate = Math.max(
    0.001,
    peak * 0.065,
    floor < peak * 0.2 ? floor * 2.5 : 0,
  );
  const onset: number[] = [];
  const active: number[] = [];
  let first = -1,
    last = -Infinity,
    baseline = 0;
  for (let i = 0; i < count; i++) {
    const rms = envelope[i];
    if (rms >= gate) {
      if (first < 0) first = i;
      if (i - first >= 128 * step) break;
      active.push(i);
      if (i - last >= 6 && (!onset.length || rms > baseline * 1.85)) {
        last = i;
        onset.push(i);
      }
    }
    baseline = Math.max(baseline * 0.67, rms);
  }
  if (first < 0) return unsure;
  const drums: Note[] = [];
  for (const i of onset) {
    const s = Math.round((i - first) / step);
    if (s >= 128 || drums.at(-1)?.[0] === s) continue;
    let index = i;
    for (let j = i + 1; j < Math.min(i + 4, count); j++)
      if (envelope[j] > envelope[index]) index = j;
    const brightness = high[index];
    drums.push([s, brightness < 0.15 ? 1 : brightness > 0.86 ? 3 : 2, 1]);
  }
  if (force === "beat") return { mode: "Beatbox", notes: drums, confidence: 1 };
  // Repeated short bursts unambiguously take the percussion path.
  const short = active.length / Math.max(drums.length, 1) < 8;
  const percussion = (): Interpretation => ({
    mode: "Beatbox",
    notes: drums,
    confidence: Math.min(0.98, 0.6 + 0.08 * drums.length + (short ? 0.07 : 0)),
  });
  if (!force && short && drums.length >= 2) return percussion();
  const pitch = contour(input, sr);
  const pitches: number[] = [],
    tones: Note[] = [];
  let voiced = 0,
    fragment: number[] = [],
    start = 0,
    end = 0,
    pitchOrigin = -1,
    toneStart = 0,
    toneEnd = -Infinity;
  function flush() {
    if (fragment.length >= 4) {
      // Reject gliding speech-like fragments before snapping pitches to keys.
      const edge = Math.floor(fragment.length / 3);
      const drift = Math.abs(
        median(fragment.slice(0, edge)) - median(fragment.slice(-edge)),
      );
      if (drift > 0.6 && force !== "pitch") {
        fragment = [];
        return;
      }
      if (pitchOrigin < 0) pitchOrigin = start;
      const note = Math.round(median(fragment));
      const s = Math.round((start - pitchOrigin) / step);
      if (s < 128) {
        const previous = tones.at(-1);
        // A short loss of pitch lock inside one note is not a second attack.
        // Longer pauses (including a consonant between syllables) still retrigger.
        let current: Note;
        if (!previous || previous[1] !== note || start - toneEnd > 5) {
          if (previous && previous[0] === s) tones.pop();
          else if (previous)
            previous[2] = Math.min(previous[2], s - previous[0]);
          toneStart = start;
          current = [s, note, 1];
          tones.push(current);
        } else current = previous;
        current[2] = clamp(
          Math.round((end - toneStart + 2) / step),
          1,
          128 - current[0],
        );
        toneEnd = end;
        pitches.push(...fragment);
      }
    }
    fragment = [];
  }
  for (const i of active) {
    const midi = pitch(i * hop);
    if (!midi) continue;
    voiced++;
    if (
      fragment.length &&
      (i - end > 3 || Math.abs(midi - fragment[fragment.length >> 1]) > 0.77)
    )
      flush();
    if (!fragment.length) start = i;
    fragment.push(midi);
    end = i;
  }
  flush();
  const tonal = pitches.length / active.length;

  if (
    tones.length &&
    (force === "pitch" ||
      (!short && tonal >= 0.47 && pitches.length / voiced >= 0.7))
  ) {
    return {
      mode: median(pitches) < 48 ? "Bass" : "Hum",
      notes: tones,
      confidence: clamp(0.48 + 0.5 * tonal, 0, 1),
    };
  }
  // Sparse bursts can be pitched kicks. Long bed noise and speech-like glides
  // should not silently write a drum track.
  const span = active.at(-1)! - first + 1;
  const sparse = active.length / span < 0.73;
  if (
    force !== "pitch" &&
    drums.length &&
    active.length >= 2 &&
    ((drums.length >= 2 &&
      sparse &&
      tonal < 0.28 &&
      voiced / active.length < 0.6) ||
      (drums.length === 1 &&
        active.length < 14 &&
        voiced / active.length < 0.3))
  ) {
    return percussion();
  }
  return unsure;
}

export const interpret = (samples: Float32Array, sr: number, bpm: number) =>
  detect(samples, sr, bpm);
export const analyze = (
  samples: Float32Array,
  sr: number,
  bpm: number,
  beat: boolean,
) => detect(samples, sr, bpm, beat ? "beat" : "pitch").notes;
