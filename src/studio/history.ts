import { createSignal } from "solid-js";
import type { Score } from "../score/score.ts";

// Opening another project keeps the one it replaced, name and draft included.
export type Snapshot = {
  score: Score;
  project?: { name: string; draft: string };
};
const depth = 50;

export function createHistory() {
  const [undo, setUndo] = createSignal<Snapshot[]>([]);
  const [redo, setRedo] = createSignal<Snapshot[]>([]);
  return {
    undo,
    redo,
    // A new edit closes off everything that was undone.
    record(before: Snapshot) {
      setUndo([...undo().slice(1 - depth), before]);
      setRedo([]);
    },
    // Carry on the last edit instead of adding a step.
    extend: () => setRedo([]),
    move(back: boolean, now: Snapshot) {
      const from = back ? undo() : redo(),
        to = back ? redo() : undo();
      (back ? setUndo : setRedo)(from.slice(0, -1));
      (back ? setRedo : setUndo)([...to, now]);
    },
  };
}
