import type { Score } from "../score/score.ts";
import { colors } from "./palette.ts";

type Light = {
  color: string;
  x: number;
  y: number;
  width: number;
  height: number;
  // When the note stopped sounding.
  until?: number;
};

const release = 480;
// Widening, fainter copies read as glow without the cost of a canvas blur.
const halo = [
  [10, 0.05],
  [6, 0.09],
  [2.5, 0.2],
] as const;

// Lights each note in the overview while it sounds, then lets it fade. One
// small canvas over the rows, so playback never restyles the page.
export function createLights(host: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.className = "lights";
  const ctx = canvas.getContext("2d");
  host.append(canvas);
  const lit = new Map<Element, Light>();
  let shown: Score | undefined,
    // Something changed since the last frame. A held note doesn't.
    dirty = false;

  const observer = new ResizeObserver(() => {
    const ratio = Math.min(2, devicePixelRatio);
    canvas.width = Math.round(host.clientWidth * ratio);
    canvas.height = Math.round(host.clientHeight * ratio);
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);
    lit.clear();
    dirty = true;
  });
  observer.observe(host);

  function start(note: Element, color: string) {
    dirty = true;
    const from = canvas.getBoundingClientRect(),
      { left, top, width, height } = note.getBoundingClientRect();
    lit.set(note, {
      color,
      x: left - from.left,
      y: top - from.top,
      width,
      height,
    });
  }

  function fade(light: Light, now: number) {
    if (light.until) return;
    light.until = now;
    dirty = true;
  }

  // `rows` hold one element per note, in score order. `at` is the playhead, or
  // undefined when nothing plays. Tracks still waiting to come in stay dark.
  function follow(
    now: number,
    score: Score,
    rows: Element[],
    at?: number,
    waiting: number[] = [],
  ) {
    if (score !== shown) {
      lit.clear();
      shown = score;
      dirty = true;
    }
    if (at === undefined) {
      for (const light of lit.values()) fade(light, now);
      return;
    }
    score.tracks.forEach((notes, lane) => {
      const audible = score.levels[lane] > 0 && !waiting.includes(lane);
      notes.forEach(([from, , held], i) => {
        const note = rows[lane].children[i];
        const light = lit.get(note);
        const sounding = audible && from <= at && at < from + held;
        if (sounding && (!light || light.until)) start(note, colors[lane]);
        else if (!sounding && light) fade(light, now);
      });
    });
  }

  function bar(light: Light, grow: number) {
    const { x, y, width, height } = light;
    ctx!.beginPath();
    ctx!.roundRect(
      x - grow,
      y - grow,
      width + 2 * grow,
      height + 2 * grow,
      grow + height / 2,
    );
    ctx!.fill();
  }

  return {
    draw(
      now: number,
      score: Score,
      rows: Element[],
      at?: number,
      waiting?: number[],
    ) {
      if (!ctx || (at === undefined && !lit.size && !dirty)) return;
      follow(now, score, rows, at, waiting);
      if (!dirty) return;
      dirty = false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const [note, light] of lit) {
        const gone = light.until ? (now - light.until) / release : 0;
        if (light.until) dirty = true;
        if (gone >= 1) {
          lit.delete(note);
          continue;
        }
        const strength = (1 - gone) ** 2;
        ctx.fillStyle = light.color;
        for (const [grow, alpha] of halo) {
          ctx.globalAlpha = alpha * strength;
          bar(light, grow);
        }
        ctx.globalAlpha = strength;
        bar(light, 0);
        ctx.fillStyle = "#fff";
        ctx.globalAlpha = 0.6 * strength;
        bar(light, 0);
      }
    },
    dispose() {
      observer.disconnect();
      canvas.remove();
    },
  };
}
