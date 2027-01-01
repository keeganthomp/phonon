import { Detail } from "./detail.ts";
import { reducedMotion } from "../ui/motion.ts";
import { canvasRenderer, createRenderer, type Renderer } from "./ribbon.ts";
import type { Score } from "../score/score.ts";
import { Weave } from "./weave.ts";

export type Motion = {
  score: () => Score;
  playing: () => boolean;
  recording: () => string;
  busy: () => string;
  // Behind the note editor, where a finger needs the frame more.
  resting: () => boolean;
  peaks: Float32Array;
  changed: Float64Array;
  // Tracks about to come in, and when some last did.
  waiting: () => number[];
  dropped: () => number;
  frame: (now: number, level: Float32Array) => void;
};
export function sculpture(el: HTMLElement, state: Motion) {
  const weave = new Weave();
  const primary = createRenderer(weave),
    detail = new Detail();
  el.append(primary.canvas);
  let renderer = primary,
    last = 0,
    id = 0,
    beat = 0,
    rested = false,
    movingUntil = 0,
    dirty = true,
    previous: Score | undefined;
  // Changing the canvas dimensions clears its bitmap. Resize and redraw
  // in the same frame, including during mobile keyboard transitions.
  const observer = new ResizeObserver(() => {
    dirty = true;
  });
  observer.observe(el);
  function swap(next: Renderer) {
    renderer.canvas.replaceWith(next.canvas);
    renderer = next;
    dirty = true;
  }
  function lost(e: Event) {
    e.preventDefault();
    if (renderer === primary) swap(canvasRenderer(weave));
  }
  function restored() {
    if (renderer === primary) return;
    primary.restore();
    swap(primary);
  }
  primary.canvas.addEventListener("webglcontextlost", lost);
  primary.canvas.addEventListener("webglcontextrestored", restored);
  function tick(ms: number) {
    id = requestAnimationFrame(tick);
    const elapsed = last ? ms - last : 16;
    const score = state.score();
    const reduced = reducedMotion();
    if (
      dirty ||
      previous !== score ||
      state.playing() ||
      state.recording() ||
      state.busy()
    )
      movingUntil = ms + 1500;
    // Cap the slow ambient drift near 60 Hz on faster displays. Keep the playhead responsive
    // to seeks, and wake immediately on a take, edit or playback.
    const idle = ms > movingUntil;
    if (
      !dirty &&
      previous === score &&
      elapsed < (reduced ? 65 : idle ? 14 : 0)
    )
      return;
    last = ms;
    // Behind the editor the ribbon is too light to say what the machine can do.
    if (!reduced && !idle && !rested && elapsed < 200 && detail.sample(elapsed))
      dirty = true;
    if (rested !== state.resting()) {
      rested = !rested;
      dirty = true;
    }
    const rest = rested && !dirty && beat++ % 2 > 0;
    if ((!reduced || !idle) && !rest) {
      if (dirty)
        renderer.size(
          Math.max(1, el.clientWidth),
          Math.max(1, el.clientHeight),
          rested ? Math.min(devicePixelRatio, 0.8) : detail.ratio(),
        );
      weave.compute(
        state,
        Math.min(reduced ? 0.08 : 0.044, elapsed * (rested ? 0.002 : 0.001)),
        reduced,
        renderer.step,
      );
      renderer.draw();
      previous = score;
      dirty = false;
    }
    state.frame(ms, weave.level);
  }
  function visibility() {
    cancelAnimationFrame(id);
    last = 0;
    dirty = true;
    if (!document.hidden) id = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    cancelAnimationFrame(id);
    document.removeEventListener("visibilitychange", visibility);
    primary.canvas.removeEventListener("webglcontextlost", lost);
    primary.canvas.removeEventListener("webglcontextrestored", restored);
    observer.disconnect();
    primary.dispose();
    renderer.canvas.remove();
  };
}
