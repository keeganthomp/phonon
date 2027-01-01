import { sculpture, type Motion } from "../art/art.ts";
import { colors, paper } from "../art/palette.ts";
import { createLights } from "../art/lights.ts";
import { createTrail } from "../art/trail.ts";
import type { LiveTrace } from "../listen/live.ts";
import { destinations, type Target } from "../model/take.ts";
import { names, steps } from "../score/score.ts";
import { reducedMotion } from "../ui/motion.ts";

export type DisplayRefs = {
  art: HTMLElement;
  music: HTMLElement;
  head: HTMLElement;
  // The mic's level strip, on show while Talk listens.
  bars?: HTMLElement;
};
type View = Omit<Motion, "changed" | "dropped" | "frame"> & {
  playhead: () => number;
  trace: LiveTrace;
  target: () => Target;
  // Undefined while Talk is off.
  micLevel: () => number | undefined;
};
export const levelBars = 17;
const levelInterval = 37;
const flash = { id: "edit", duration: 650, easing: "ease-out" };

// Everything drawn outside the page's own updates: the ribbon, the voice, the
// playhead, sounding notes and the meters. They share one frame.
export function createDisplay() {
  const lanes: HTMLElement[] = [],
    meters: HTMLElement[] = [],
    changed = new Float64Array(names.length);
  let dropped = 0;

  function drawLevels(strip: HTMLElement, history: Float32Array) {
    for (let i = 0; i < history.length; i++)
      (strip.children[i] as HTMLElement).style.transform =
        "scaleY(" + (0.09 + history[i] * 0.91) + ")";
  }

  // Light a track that just changed.
  function touch(lane: number, at: number, filled: boolean, added: boolean) {
    changed[lane] = at;
    if (reducedMotion() || !filled) return;
    const el = lanes[lane];
    for (const animation of el.getAnimations())
      if (animation.id === flash.id) animation.cancel();
    el.animate(
      { backgroundColor: [colors[lane] + "45", "transparent"] },
      flash,
    );
    // Draw a new part in from the left.
    if (added)
      el.animate({ clipPath: ["inset(0 100% 0 0)", "inset(0)"] }, flash);
  }

  return {
    lanes,
    meters,
    touch,
    // New parts all land on one bar, and the ribbon swells with them.
    drop(lanes: number[]) {
      dropped = performance.now();
      for (const lane of lanes) touch(lane, dropped, true, true);
    },
    mount(refs: DisplayRefs, view: View) {
      const { music, head, art } = refs;
      let width = music.clientWidth;
      const resize = new ResizeObserver(() => (width = music.clientWidth));
      resize.observe(music);
      let lastLevel = 0,
        lastX = -1;
      const lastMeters = new Float32Array(names.length);
      const history = new Float32Array(levelBars);
      const lights = createLights(music);
      const dispose = sculpture(art, {
        ...view,
        changed,
        dropped: () => dropped,
        frame(now, levels) {
          const lane = view.target();
          const color = lane === "Auto" ? paper : colors[destinations[lane]];
          trail.draw(now, view.trace, color, reducedMotion());
          const level = view.micLevel();
          if (
            level !== undefined &&
            refs.bars &&
            now - lastLevel > levelInterval
          ) {
            lastLevel = now;
            history.copyWithin(0, 1);
            history[history.length - 1] = level;
            drawLevels(refs.bars, history);
          }
          const at = view.playing() ? view.playhead() : undefined;
          lights.draw(now, view.score(), lanes, at, view.waiting());
          if (!width) return;
          const x = (width * view.playhead()) / steps(view.score());
          if (x !== lastX) {
            head.style.transform = "translate3d(" + x + "px,0,0)";
            lastX = x;
          }
          for (let i = 0; i < names.length; i++) {
            if (levels[i] === lastMeters[i]) continue;
            meters[i].style.transform = "scaleX(" + levels[i] + ")";
            lastMeters[i] = levels[i];
          }
        },
      });
      // Above the ribbon, which draws its first frame after this returns.
      const trail = createTrail(art);
      return () => {
        dispose();
        trail.dispose();
        lights.dispose();
        resize.disconnect();
      };
    },
  };
}
