import { clamp } from "../score/score.ts";
import type { Hit } from "./listen.ts";
import { waveRate } from "./wave.ts";

// Names mouth drums from their color. Loudness is measured in eight bands,
// log-spaced from 60 Hz to 7.6 kHz.
const bands = 8,
  perBand = 6,
  size = 1024;
const frequencies = Array.from(
  { length: bands * perBand },
  (_, i) => 60 * (7600 / 60) ** ((i + 0.5) / (bands * perBand)),
);
const hann = Float32Array.from(
  { length: size },
  (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size),
);
// How a hit fades over its first 150 ms, in samples.
const fades = [0, 400, 1200, 2400];

const decibels = (power: number) => 10 * Math.log10(power + 1e-9);

// The Goertzel algorithm: the power of one frequency in a short window.
function power(samples: Float32Array, from: number, frequency: number) {
  const k = 2 * Math.cos((2 * Math.PI * frequency) / waveRate);
  let a = 0,
    b = 0;
  for (let i = 0; i < size; i++) {
    const next = hann[i] * (samples[from + i] ?? 0) + k * a - b;
    b = a;
    a = next;
  }
  return a * a + b * b - k * a * b;
}
function energy(samples: Float32Array, from: number, to: number) {
  let sum = 0;
  for (const x of samples.subarray(from, to)) sum += x * x;
  return sum / (to - from);
}
const average = (values: number[]) =>
  values.reduce((sum, x) => sum + x, 0) / values.length;

// The balance of the bands and how the hit fades, apart from its loudness.
function color(samples: Float32Array, [ms]: Hit) {
  const at = Math.round((ms * waveRate) / 1000);
  const powers = frequencies.map((f) => power(samples, at - size / 8, f));
  const levels = Array.from({ length: bands }, (_, band) =>
    decibels(
      powers
        .slice(band * perBand, (band + 1) * perBand)
        .reduce((sum, x) => sum + x),
    ),
  );
  const mean = average(levels);
  const [early, middle, late] = fades
    .slice(1)
    .map((to, i) => decibels(energy(samples, at + fades[i], at + to)));
  return [...levels.map((x) => x - mean), middle - early, late - early].map(
    (x) => x / 10,
  );
}

// Each hit on its own, then how it differs from the rest of the take. People
// make a "kick" in many ways, but it stays the darkest sound they use.
export function colors(samples: Float32Array, hits: Hit[]) {
  const all = hits.map((hit) => color(samples, hit));
  const usual = all[0]?.map((_, i) => average(all.map((x) => x[i])));
  // Bounded, so one extreme band can't decide a sound on its own.
  return all.map((x) => [
    ...x.map((value) => clamp(value, -1.5, 1.5)),
    ...x.map((value, i) => clamp(value - usual[i], -1, 1)),
  ]);
}

// One row of weights and a bias for kick, snare and hat, fitted to labeled
// beatboxing by 14 people. On 14 others it names 70% of the hits as they did.
// See docs/benchmark.md.
// prettier-ignore
const weights = [
  [0.09, 0.09, 0.15, -0.15, 0.2, -0.06, -0.19, -0.3, -0.23, 0.01, 0.25, 0.18, 0.17, 0.03, 0.11, -0.12, -0.24, -0.29, -0.05, 0.17, 0.04],
  [-0.1, 0.07, -0.15, 0.17, 0.13, 0.23, 0.1, -0.05, -0.02, -0.03, -0.2, -0.05, -0.16, 0.13, -0.09, 0.12, 0.12, 0.13, 0.18, 0.08, 0.11],
  [0.01, -0.16, -0.01, -0.02, -0.33, -0.17, 0.09, 0.36, 0.25, 0.02, -0.05, -0.13, 0, -0.16, -0.02, 0, 0.12, 0.17, -0.13, -0.25, -0.15],
];

// A kit sound for each hit: 1 kick, 2 snare, 3 closed hat.
export function drumSounds(samples: Float32Array, hits: Hit[]) {
  return colors(samples, hits).map((color) => {
    const scores = weights.map((row) =>
      row.reduce((sum, weight, i) => sum + weight * (color[i] ?? 1), 0),
    );
    return 1 + scores.indexOf(Math.max(...scores));
  });
}
