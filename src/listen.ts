import { clamp } from "./score.ts";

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
    high = new Float32Array(count);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    let energy = 0,
      edge = 0;
    const from = hop * i;
    for (let j = from; j < from + hop; j++) {
      const x = input[j];
      energy += x * x;
      if (j > from) edge += (x - input[j - 1]) ** 2;
    }
    envelope[i] = Math.sqrt(energy / hop);
    // RMS first differences relative to amplitude, normalized to 48 kHz.
    high[i] = energy ? (Math.sqrt(edge / energy) * sr) / 48000 : 0;
    peak = Math.max(peak, envelope[i]);
  }
  if (!Number.isFinite(peak) || peak <= 0.0025) return;
  // Estimate the floor only when the phrase has a quiet portion. Uniform
  // sustained tones must still be heard.
  const floor = envelope.slice().sort()[Math.floor(0.15 * count)];
  const gate = Math.max(
    0.001,
    peak * 0.065,
    floor < peak * 0.2 ? floor * 2.5 : 0,
  );
  const attacks: [number, number, number][] = [];
  const active: number[] = [];
  let first = -1,
    last = -Infinity,
    baseline = 0;
  for (let i = 0; i < count; i++) {
    const rms = envelope[i];
    if (rms >= gate) {
      if (first < 0) first = i;
      if (i - first >= maxFrames) break;
      active.push(i);
      if (
        attacks.length < 128 &&
        i - last >= 5 &&
        (!attacks.length || rms > baseline * 1.85)
      ) {
        last = i;
        let index = i;
        for (let j = i + 1; j < Math.min(i + 4, count); j++)
          if (envelope[j] > envelope[index]) index = j;
        attacks.push([
          i,
          Math.round(high[index] * 1000) / 1000,
          envelope[index],
        ]);
      }
    }
    baseline = Math.max(baseline * 0.67, rms);
  }
  if (first < 0) return;
  return { active, hop, envelope, attacks, peak, gate };
}

function pitched(
  input: Float32Array,
  sr: number,
  frames: NonNullable<ReturnType<typeof scan>>,
) {
  const { hop, active } = frames;
  const pitch = contour(input, sr);
  const spans: [number, number, number][] = [];
  const fragment: number[] = [];
  let start = 0,
    end = 0;
  function flush() {
    if (fragment.length >= 4) {
      fragment.sort((a, b) => a - b);
      const note = Math.round(fragment[fragment.length >> 1]);
      const previous = spans.at(-1);
      // Bridge brief losses of pitch lock, preserving deliberate rests.
      if (previous && previous[1] === note && start - previous[2] <= 5)
        previous[2] = end;
      else spans.push([start, note, end]);
    }
    fragment.length = 0;
  }
  for (const i of active) {
    if (spans.length >= 128) return spans;
    const midi = pitch(i * hop);
    if (!midi) continue;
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
  return spans;
}

export type Measurements = { hits: number[][]; tones: number[][] };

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
  const hits = attacks.map(([frame, brightness, rms]) => {
    // Locate the leading edge inside the 10 ms analysis window.
    let sample = frame * hop;
    const limit = sample + hop;
    const threshold = Math.max(gate, rms * 0.15);
    while (sample < limit && Math.abs(samples[sample]) < threshold) sample++;
    return [Math.min(ms(sample), lastMs), brightness, velocity(rms)];
  });
  const spans = pitched(samples, sr, frames);
  let attack = 0;
  const tones = spans.map(([start, note, end]) => {
    let energy = 0;
    for (let i = start; i <= end; i++) energy += envelope[i] ** 2;
    const rms = Math.sqrt(energy / (end - start + 1));
    // A stable pitch can take up to 30 ms after the syllable begins.
    while (attack < hits.length && attacks[attack][0] < start - 3) attack++;
    const at =
      attack < hits.length && attacks[attack][0] <= start
        ? hits[attack][0]
        : ms(start * hop);
    return [at, note, velocity(rms), ms((end + 1) * hop) - at];
  });
  return { hits, tones };
}
