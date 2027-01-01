import { batch, createEffect, createMemo, createSignal, on } from "solid-js";
import { reuseLanes } from "../audio/schedule.ts";
import { joinBand, needsBand } from "../band/band.ts";
import { planEntrance, type Entrance } from "../band/entrance.ts";
import { steps, type Score } from "../score/score.ts";
import type { Player } from "./player.ts";

type Take = { base: Score; number: number; key: string };
type Actions = {
  score: () => Score;
  player: Player;
  locked: () => boolean;
  // Free the mic before the speakers fill up.
  finish: () => void;
  apply: (next: Score) => void;
  drop: (lanes: number[]) => void;
  message: (text: string) => void;
  error: (error: unknown) => void;
};

// One tap writes the rest of the band around a loop and brings it in on the
// next bar.
export function createBand(actions: Actions) {
  const { score, player } = actions;
  const takes = new WeakMap<Score, Take>();
  // Parts still to enter, and the playhead when they were called.
  const [coming, setComing] = createSignal<Entrance["cues"]>([]);
  let called = 0,
    key = "";
  const take = createMemo(() => takes.get(score()));
  const offered = createMemo(() => needsBand(score()));
  const waiting = createMemo(() =>
    player.cued() ? coming().flatMap(({ lanes }) => lanes) : [],
  );

  // Seeking, stopping or editing ends the entrance early, with every part in.
  createEffect(() => {
    if (coming().length && (!player.cued() || !player.playing()))
      batch(() => {
        setComing([]);
        player.cue();
      });
  });
  createEffect(
    on(player.position, (position) => {
      const [next, ...rest] = coming();
      if (!next || !player.cued()) return;
      const end = steps(score());
      if ((position - called + end) % end < next.after) return;
      batch(() => {
        setComing(rest);
        if (!rest.length) player.cue();
      });
      actions.drop(next.lanes);
      if (key) actions.message("In " + key);
      key = "";
    }),
  );

  async function invite() {
    if (actions.locked() || waiting().length) return;
    actions.finish();
    const before = score();
    const last = take();
    if (!last && !offered()) return;
    try {
      await player.prepare();
      if (before !== score()) return;
      const base = last?.base ?? before;
      const number = last ? last.number + 1 : 0;
      const band = joinBand(base, number);
      const next = reuseLanes(before, band.score);
      batch(() => {
        // One pass has no next bar to wait for.
        if (!player.playing() || !player.loop()) player.restart();
        called = player.position();
        const { tracks, cues } = planEntrance(before, next, band.lanes, called);
        key = band.key;
        player.cue({ of: next, tracks });
        setComing(cues);
        actions.apply(next);
        takes.set(score(), { base, number, key });
      });
    } catch (e) {
      actions.error(e);
    }
  }

  return {
    invite,
    // Shown where the missing tracks are.
    offered,
    // A band this loop was given can be swapped for another.
    again: () => !!take(),
    waiting,
  };
}
export type Band = ReturnType<typeof createBand>;
