import { scan } from "./attacks.ts";
import { pitched } from "./notes.ts";
import { clamp } from "../score/score.ts";

// Times count from the start of the recording. Strength runs from 0 to 1.
// Cents are each tone's signed distance from its nearest key, in tone order.
export type Hit = [ms: number, brightness: number, strength: number];
export type Tone = [
  ms: number,
  pitch: number,
  strength: number,
  durationMs: number,
];
export type Measurements = {
  hits: Hit[];
  tones: Tone[];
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
  const hits = attacks.map(({ frame, brightness, rms, edgeThreshold }): Hit => {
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
  const tones = spans.map(({ start, end, pitch }): Tone => {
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
    return [at, pitch, velocity(rms), ms(stop) - at];
  });
  const cents = spans.map(({ pitch, center }) =>
    Math.round(100 * (center - pitch)),
  );
  return { hits, tones, cents };
}
