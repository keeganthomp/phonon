import { ground, paper, red } from "../art/palette.ts";
import {
  barSteps,
  clamp,
  drumLane,
  kit,
  maxPitch,
  minPitch,
  noteName,
  type Note,
} from "../score/score.ts";
import { ruler, type Camera } from "./camera.ts";
import { pitchOf } from "./edit.ts";

// A note as drawn, gliding toward where the score puts it. Positions are in
// steps and rows, so scrolling never disturbs a note in motion.
export type Sprite = {
  note: Note;
  x: number;
  y: number;
  w: number;
  alpha: number;
  lit: number;
  lift: number;
  delay: number;
};

const sharps = [1, 3, 6, 8, 10];
export const font = "10px Plex, monospace";

// How strongly to draw a note, from its velocity.
export const tone = (n: Note) => 0.45 + 0.55 * (n[3] ?? 1);

// Draws the parts of the note editor. It reads the camera and holds no state.
export function createPainter(ctx: CanvasRenderingContext2D, camera: Camera) {
  const { view, sx, sy, px, py } = camera;
  function bar(x: number, y: number, w: number, h: number) {
    ctx.beginPath();
    ctx.roundRect(x, y - h / 2, Math.max(4, w), h, Math.min(4, h / 2));
    ctx.fill();
  }
  function note(s: Sprite, color: string, chosen: boolean, touch: boolean) {
    const x = px(s.x),
      w = Math.max(4, s.w * sx() - 1),
      tall = camera.thickness() * (1 + 0.16 * s.lift),
      y = py(s.y);
    if (x + w < camera.gutter - 12 || x > camera.width + 12) return;
    ctx.fillStyle = color;
    // Two soft passes read as glow without the cost of a canvas blur.
    const halo = Math.max(s.lit, s.lift);
    if (halo > 0.02) {
      ctx.globalAlpha = 0.1 * halo * s.alpha;
      bar(x - 7, y, w + 14, tall + 14);
      ctx.globalAlpha = 0.16 * halo * s.alpha;
      bar(x - 3, y, w + 6, tall + 6);
    }
    ctx.globalAlpha = s.alpha * Math.min(1, tone(s.note) + 0.4 * halo);
    bar(x, y, w, tall);
    if (s.lit > 0.02) {
      ctx.fillStyle = "#fff";
      ctx.globalAlpha = 0.42 * s.lit * s.alpha;
      bar(x, y, w, tall);
    }
    if (chosen) {
      ctx.globalAlpha = s.alpha;
      ctx.strokeStyle = paper;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x - 2.5, y - tall / 2 - 2.5, w + 5, tall + 5, 6);
      ctx.stroke();
      if (camera.lane !== drumLane && w > 18) {
        ctx.fillStyle = ground;
        ctx.globalAlpha = 0.5;
        ctx.fillRect(x + w - 6, y - tall / 4, 1.5, tall / 2);
      }
    }
    const text = noteName(camera.lane, s.note[1]);
    if (camera.lane !== drumLane && tall >= 13 && w > 34) {
      ctx.globalAlpha = 0.72 * s.alpha;
      ctx.fillStyle = ground;
      ctx.fillText(text, x + 6, y + 0.5);
    }
    if (s.lift > 0.02) {
      // Lift the name clear of a finger.
      const up = y - tall / 2 - (touch ? 30 : 14);
      const ty = up < ruler + 6 ? y + tall / 2 + 16 : up;
      const wide = ctx.measureText(text).width + 14;
      ctx.globalAlpha = 0.94 * s.lift;
      ctx.fillStyle = paper;
      bar(x, ty, wide, 19);
      ctx.fillStyle = ground;
      ctx.fillText(text, x + 7, ty + 0.5);
    }
  }
  // Rows, bars and beats.
  function grid() {
    const sw = sx(),
      sh = sy();
    const top = view.mid + view.rows / 2,
      end = Math.min(px(camera.total()), camera.width);
    const left = Math.max(camera.gutter, px(0));
    ctx.fillStyle = "#fff";
    for (let r = Math.ceil(top - view.rows - 0.5); r <= top + 0.5; r++) {
      const y = py(r) - sh / 2;
      const dark =
        camera.lane === drumLane
          ? r % 2 !== 0
          : sharps.includes(((r % 12) + 12) % 12);
      if (!dark || y + sh < ruler) continue;
      ctx.globalAlpha = 0.026;
      ctx.fillRect(
        left,
        Math.max(ruler, y),
        end - left,
        sh - Math.max(0, ruler - y),
      );
    }
    ctx.font = font;
    ctx.textBaseline = "alphabetic";
    // Thin out the finer lines as they crowd together.
    const fine = clamp((sw - 6) / 10, 0, 1);
    for (
      let s = Math.max(0, Math.floor(view.x));
      s <= Math.min(camera.total(), view.x + view.span + 1);
      s++
    ) {
      const level = s % barSteps === 0 ? 2 : s % 4 === 0 ? 1 : 0;
      const alpha = [0.035 * fine, 0.07, 0.17][level];
      if (alpha < 0.004) continue;
      const x = px(s);
      ctx.globalAlpha = alpha;
      ctx.fillRect(x, level === 2 ? 0 : ruler, 1, camera.height);
      if (level === 2 && s < camera.total()) {
        ctx.globalAlpha = 0.5;
        ctx.fillText(String(s / barSteps + 1), x + 6, 14);
      }
    }
    ctx.globalAlpha = 0.12;
    ctx.fillRect(left, ruler, end - left, 1);
  }
  // The names down the side. `current` is the selected note's row.
  function names(color: string, current?: number) {
    const sh = sy();
    const top = view.mid + view.rows / 2;
    ctx.font = font;
    ctx.textBaseline = "middle";
    for (let r = Math.ceil(top - view.rows); r <= top; r++) {
      if (
        camera.lane === drumLane
          ? r < 0 || r >= kit.length
          : r < minPitch || r > maxPitch
      )
        continue;
      const note = ((r % 12) + 12) % 12;
      const mine = r === current;
      if (
        camera.lane !== drumLane &&
        !mine &&
        note &&
        (sharps.includes(note) || sh < 13)
      )
        continue;
      const y = py(r);
      if (y < ruler + 4 || y > camera.height - 4) continue;
      let text = noteName(camera.lane, pitchOf(camera.lane, r));
      if (camera.gutter < 50)
        text = text.replace("closed", "cl").replace("open", "op");
      ctx.globalAlpha = mine
        ? 1
        : camera.lane === drumLane || !note
          ? 0.62
          : 0.34;
      ctx.fillStyle = mine ? color : paper;
      ctx.fillText(text, 0, y + 0.5, camera.gutter - 6);
    }
    ctx.globalAlpha = 1;
  }

  function playhead(step: number) {
    const hx = px(step);
    ctx.globalAlpha = 1;
    ctx.fillStyle = red;
    ctx.fillRect(hx - 0.5, 10, 1, camera.height - 10);
    ctx.beginPath();
    ctx.moveTo(hx - 5, 8);
    ctx.lineTo(hx + 5, 8);
    ctx.lineTo(hx, 17);
    ctx.fill();
  }
  return { bar, note, grid, names, playhead };
}
