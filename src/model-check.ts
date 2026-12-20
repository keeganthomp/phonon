import { emptyScore, noteName, trackName, type Score } from "./score.ts";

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

function describe(p: Score, lane: number) {
  const notes = p.tracks[lane];
  const names = notes.slice(0, 12).map(([, id]) => noteName(lane, id));
  if (notes.length > 12) names.push("…");
  return names.join(" · ") || "No notes";
}

export function compare(lane: CheckLane, result: Score, lead: number) {
  const source = reference(lane);
  const expected = source.tracks[lane];
  // Reference attacks are at least 250 ms apart. Match windows never overlap.
  const matches = expected.filter(([step, id]) =>
    result.tracks[lead].some(
      ([at, note]) =>
        note === id &&
        Math.abs((15000 * at) / result.bpm - (15000 * step) / source.bpm) <= 80,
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
