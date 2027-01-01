import {
  clamp,
  draft,
  kit,
  steps,
  byTime,
  drumLane,
  maxBpm,
  maxLevel,
  maxPitch,
  minBpm,
  minPitch,
  type Note,
  type Score,
} from "../score/score.ts";

// Direct edits are pure score operations, like the model's tools. They share
// every untouched lane, so only the edited part crosses to the audio thread.

// Kit sounds from low to high, in the order their lanes are drawn.
const drumOrder = [1, 6, 2, 4, 7, 3, 5];
export const rowOf = (lane: number, pitch: number) =>
  lane === drumLane ? drumOrder.indexOf(pitch) : pitch;
export const pitchOf = (lane: number, row: number) =>
  lane === drumLane
    ? drumOrder[clamp(Math.round(row), 0, kit.length - 1)]
    : clamp(Math.round(row), minPitch, maxPitch);

export function withLane(score: Score, lane: number, notes: Note[]): Score {
  const next = draft(score);
  next.tracks[lane] = notes;
  return next;
}

// Swap one note for another. A note dropped exactly on a twin replaces it,
// because a lane cannot strike the same key twice at once.
export function replace(notes: Note[], from?: Note, to?: Note): Note[] {
  const same = (n: Note) =>
    to && Math.fround(n[0]) === Math.fround(to[0]) && n[1] === to[1];
  const next = notes.filter((n) => n !== from && !same(n));
  if (to) next.push(to);
  return next.sort((a, b) => byTime(a, b) || a[1] - b[1]);
}

// Notes move in whole sixteenths and keep their own offset from the grid,
// so a performance stays as loose as it was sung.
export function moved(
  score: Score,
  lane: number,
  [at, pitch, ...rest]: Note,
  by: number,
  rows: number,
): Note {
  const first = Math.floor(at);
  const shift = clamp(Math.round(by), -first, steps(score) - 1 - first);
  return [
    shift ? at + shift : at,
    pitchOf(lane, rowOf(lane, pitch) + Math.round(rows)),
    ...rest,
  ];
}

export function resized(score: Score, note: Note, by: number): Note {
  const [at, pitch, length, ...rest] = note;
  const room = Math.max(length, steps(score) - at);
  const shift = Math.round(by);
  if (!shift) return note;
  return [
    at,
    pitch,
    clamp(length + shift, Math.min(length, 0.5), room),
    ...rest,
  ];
}

export const setLevel = (score: Score, lane: number, level: number): Score => {
  const next = draft(score);
  next.levels[lane] = clamp(Math.round(level * 100) / 100, 0, maxLevel);
  return next;
};

export const setFinish = (score: Score, finish: number): Score => ({
  ...score,
  finish,
});

export const setTempo = (score: Score, bpm: number): Score => ({
  ...score,
  bpm: clamp(Math.round(bpm), minBpm, maxBpm),
});
