import { agent, type Provider, type RetryNotice } from "./models.ts";
import { reuseLanes } from "../audio/schedule.ts";
import { rawFinish } from "../score/finish.ts";
import {
  emptyScore,
  noteName,
  trackName,
  drumLane,
  synthLane,
  toMs,
  type Score,
} from "../score/score.ts";

// Exercise the same request, parser and score validation as the prompt bar.
export async function checkEdit(
  provider: Provider,
  signal: AbortSignal,
  onRetry: RetryNotice,
) {
  const score = reference(0);
  const start = performance.now();
  const result = await agent(
    score,
    "Set the tempo to 100 BPM. Change nothing else.",
    provider,
    { signal, onRetry },
  );
  signal.throwIfAborted();
  const expected = { ...score, bpm: 100 };
  if ("transport" in result || result.bpm !== expected.bpm)
    throw Error("Connected, but the model missed the tempo change.");
  if (reuseLanes(expected, result) !== expected)
    throw Error("Tempo changed, but the model also changed the loop.");
  return { elapsed: performance.now() - start };
}

export const checks = [
  { lane: synthLane, label: "Test swung hum", hint: "8 notes" },
  { lane: 0, label: "Test melody", hint: "4 notes" },
  { lane: drumLane, label: "Test drums", hint: "8 hits" },
] as const;
export type CheckLane = (typeof checks)[number]["lane"];
export function reference(lane: CheckLane) {
  // The model hears the notes alone, without a room around them.
  const p = emptyScore();
  p.finish = rawFinish;
  p.bpm = 120;
  p.bars = 1;
  if (lane === synthLane)
    p.tracks[lane] = [57, 57, 60, 62, 64, 62, 60, 57].map((pitch, i) => [
      4 * Math.floor(i / 2) + (i % 2 ? 8 / 3 : 0),
      pitch,
      i % 2 ? 4 / 3 : 8 / 3,
      i % 2 ? 0.66 : 1,
    ]);
  else if (lane === 0)
    p.tracks[lane] = [60, 64, 67, 62].map((pitch, i) => [4 * i, pitch, 2]);
  else
    p.tracks[lane] = [1, 3, 2, 3, 1, 1, 2, 3].map((pitch, i) => [
      2 * i,
      pitch,
      1,
    ]);
  return p;
}

// Continuous phase, natural pitch drift, soft syllable boundaries and
// accented downbeats. Generate exactly the same input for every provider.
export function swungHum(sr: number) {
  const source = reference(synthLane);
  const notes = source.tracks[synthLane];
  const step = 15 / source.bpm;
  const phaseStep = (2 * Math.PI * 440) / sr;
  const samples = new Float32Array(16 * step * sr);
  let phase = 0;
  for (const [i, [at, pitch, length, accent = 1]] of notes.entries()) {
    const first = Math.round(at * step * sr);
    const end = Math.round((at + length) * step * sr);
    const slide = (notes[i - 1]?.[1] ?? pitch) - pitch;
    for (let j = first; j < end; j++) {
      const t = (j - first) / sr;
      const vibrato = 0.32 * Math.sin((2 * Math.PI * 5.4 * j) / sr);
      const midi = pitch + vibrato + slide * Math.max(0, 1 - t / 0.036);
      phase += phaseStep * 2 ** ((midi - 69) / 12);
      const envelope = Math.min(1, t / 0.038, (end - j) / sr / 0.03);
      samples[j] =
        0.32 *
        accent *
        envelope *
        (Math.sin(phase) +
          0.35 * Math.sin(2 * phase) +
          0.13 * Math.sin(3 * phase));
    }
  }
  return samples;
}

function describe(p: Score, lane: number) {
  const notes = p.tracks[lane];
  const names = notes.slice(0, 12).map(([, id]) => noteName(lane, id));
  if (notes.length > 12) names.push("…");
  return names.join(" · ") || "No notes";
}

export function compare(lane: CheckLane, result: Score, lead: number) {
  const source = reference(lane);
  const expected = source.tracks[lane];
  // Reference attacks are at least 166 ms apart. Match windows never overlap.
  const matches = expected.filter(([step, id]) =>
    result.tracks[lead].some(
      ([at, note]) =>
        note === id &&
        Math.abs(toMs(at, result.bpm) - toMs(step, source.bpm)) <= 80,
    ),
  ).length;
  const backing = result.tracks.flatMap((notes, i) =>
    i !== lead && notes.length ? [trackName(result, i)] : [],
  );
  return {
    matches,
    expected: expected.length,
    extra: result.tracks[lead].length - matches,
    sent: describe(source, lane),
    heard: describe(result, lead),
    sound: [trackName(result, lead), ...backing].join(" + "),
    bpm: result.bpm,
    bars: result.bars,
  };
}
