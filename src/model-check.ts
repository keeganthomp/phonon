import { emptyScore, kit, type Score } from "./score.ts";

export type CheckLane = 0 | 3;
export function reference(lane: CheckLane) {
  const p = emptyScore();
  p.bpm = 120;
  p.bars = 1;
  p.tracks[lane] =
    lane === 0
      ? [60, 64, 67, 62].map((pitch, i) => [4 * i, pitch, 2])
      : [1, 3, 2, 3, 1, 1, 2, 3].map((pitch, i) => [2 * i, pitch, 1]);
  return p;
}

const pitches = "C C♯ D D♯ E F F♯ G G♯ A A♯ B".split(" ");
function describe(p: Score, lane: CheckLane) {
  const notes = p.tracks[lane];
  const names = notes
    .slice(0, 12)
    .map(([, id]) =>
      lane === 3 ? kit[id - 1] : pitches[id % 12] + (Math.floor(id / 12) - 1),
    );
  if (notes.length > 12) names.push("…");
  return names.join(" · ") || (lane === 3 ? "No drums" : "No keys");
}

export function compare(lane: CheckLane, result: Score) {
  const source = reference(lane);
  const expected = source.tracks[lane];
  // Reference attacks are at least 250 ms apart. Match windows never overlap.
  const matches = expected.filter(([step, id]) =>
    result.tracks[lane].some(
      ([at, note]) =>
        note === id &&
        Math.abs((15000 * at) / result.bpm - (15000 * step) / source.bpm) <= 80,
    ),
  ).length;
  const count = result.tracks.reduce((n, t) => n + t.length, 0);
  return {
    matches,
    expected: expected.length,
    extra: count - matches,
    sent: describe(source, lane),
    heard: describe(result, lane),
    bpm: result.bpm,
    bars: result.bars,
  };
}
