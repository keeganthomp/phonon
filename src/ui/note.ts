import type { Note } from "../score/score.ts";

// Where a note sits in a small view of the loop, `length` steps wide.
export function noteStyle(
  [at, pitch, held, velocity = 1]: Note,
  length: number,
  scale: (pitch: number) => number,
  shorten = 1,
) {
  const percent = (steps: number) => (steps * 100) / length + "%";
  return {
    opacity: 0.42 + 0.58 * velocity,
    left: percent(at),
    width: percent(Math.min(held * shorten, length - at)),
    top: scale(pitch) + "%",
  };
}
