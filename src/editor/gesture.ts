import { createEffect } from "solid-js";
import { setFinish, setLevel, setTempo } from "./edit.ts";
import { reuseLanes } from "../audio/schedule.ts";
import { emptyScore, maxLevel, type Score } from "../score/score.ts";

type Session = {
  score: () => Score;
  locked: () => boolean;
  // Draw and play a score without touching history.
  show: (score: Score) => void;
  // Settle a finished edit. Extending one keeps its original undo step.
  record: (base: Score, score: Score, lane?: number, extend?: boolean) => void;
};
export type CommitOptions = { lane?: number; nudge?: boolean };

// Presses closer together than this count as one move.
const nudgeWindow = 700;

function readFaders(saved: unknown): number[] {
  return emptyScore().levels.map((level, i) => {
    const last: unknown = Array.isArray(saved) ? saved[i] : undefined;
    return typeof last === "number" && last > 0 && last <= maxLevel
      ? last
      : level;
  });
}

// Hands-on edits play and draw as they move, and leave one undo step however
// far they travel.
export function createGestures(session: Session, savedFaders?: unknown) {
  const { score, locked, show, record } = session;
  let base: Score | undefined;
  let nudged: { score: Score; at: number } | undefined;

  function preview(next: Score) {
    if (locked()) return;
    base ??= score();
    show(next);
  }
  function commit({ lane, nudge = false }: CommitOptions = {}) {
    if (!base) return;
    const from = base;
    const next = reuseLanes(from, score());
    base = undefined;
    if (next === from) return show(from);
    const at = performance.now();
    const extend =
      nudge && nudged?.score === from && at - nudged.at < nudgeWindow;
    nudged = nudge ? { score: next, at } : undefined;
    record(from, next, lane, extend);
  }
  function revert() {
    if (!base) return;
    const from = base;
    base = undefined;
    show(from);
  }

  // A muted track is stored at zero. Remember where its fader was.
  const faders = readFaders(savedFaders);
  createEffect(() =>
    score().levels.forEach((level, i) => {
      if (level) faders[i] = level;
    }),
  );
  const fade = (lane: number, level: number) =>
    preview(setLevel(score(), lane, level));

  return {
    preview,
    commit,
    revert,
    active: () => base !== undefined,
    faders,
    fade,
    mute(lane: number) {
      if (base) return;
      fade(lane, score().levels[lane] ? 0 : faders[lane]);
      commit();
    },
    finish(index: number) {
      if (base) return;
      preview(setFinish(score(), index));
      // Trying a few in a row is one choice.
      commit({ nudge: true });
    },
    tempo: (bpm: number) => preview(setTempo(score(), bpm)),
  };
}
export type Gestures = ReturnType<typeof createGestures>;
