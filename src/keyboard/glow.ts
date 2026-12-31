import type { Light } from "./instrument.ts";
import type { Key } from "./piano.ts";
import type { Note } from "../score/score.ts";

type Beam = {
  x: number;
  from: number;
  until?: number;
  strength: number;
  echo: boolean;
};
type View = {
  keys: () => Key[];
  color: () => string;
  // White keys on show, and the first of them.
  span: () => number;
  offset: () => number;
  // What the loop is playing on this track.
  part: () => Note[];
  playing: () => boolean;
  playhead: () => number;
  slide: (offset: number) => void;
  // Light a key itself, for the player or for the loop.
  lit: (pitch: number, on: boolean, echo: boolean) => void;
};

const rise = 0.11; // px per ms
const core = 5;
const reach = 22;
const reduce = matchMedia("(prefers-reduced-motion: reduce)");

// One soft dot, drawn once per color. Stretched between two caps it makes a
// glow of any length for the price of three image copies.
function paintHalo(color: string) {
  const halo = document.createElement("canvas");
  halo.width = halo.height = 4 * reach;
  const ctx = halo.getContext("2d")!;
  ctx.scale(2, 2);
  const fade = ctx.createRadialGradient(reach, reach, 0, reach, reach, reach);
  for (let i = 0; i <= 8; i++)
    fade.addColorStop(i / 8, `rgb(0 0 0 / ${0.42 * (1 - i / 8) ** 2.4})`);
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, 2 * reach, 2 * reach);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 2 * reach, 2 * reach);
  return halo;
}

// Each note leaves its key as a beam, as long as it was held. Frames only run
// while something is moving.
export function createGlow(canvas: HTMLCanvasElement, view: View) {
  const ctx = canvas.getContext("2d")!;
  let beams: Beam[] = [],
    width = 0,
    height = 0,
    offset = view.offset(),
    halo = paintHalo(view.color()),
    frame = 0,
    last = 0;
  const pressed = new Map<number, Beam>();
  const echoes = new Map<number, Beam>();

  const observer = new ResizeObserver(() => {
    const ratio = Math.min(2, devicePixelRatio);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw(performance.now());
  });
  observer.observe(canvas);

  function start(
    into: Map<number, Beam>,
    pitch: number,
    strength: number,
    echo: boolean,
  ) {
    stop(into, pitch, echo);
    view.lit(pitch, true, echo);
    const key = view.keys().find((k) => k.pitch === pitch);
    if (!key) return;
    const x = key.x + key.width / 2;
    const beam = { x, from: performance.now(), strength, echo };
    into.set(pitch, beam);
    beams.push(beam);
    wake();
  }
  function stop(into: Map<number, Beam>, pitch: number, echo: boolean) {
    view.lit(pitch, false, echo);
    const beam = into.get(pitch);
    if (beam) beam.until = performance.now();
    into.delete(pitch);
  }
  // Follow the loop on this track, so a recording plays itself back.
  function listen() {
    const now = view.playing() ? view.playhead() : -1;
    const sounding = new Map<number, number>();
    if (now >= 0)
      for (const [at, pitch, length, velocity = 1] of view.part())
        if (at <= now && now < at + length) sounding.set(pitch, velocity);
    for (const pitch of [...echoes.keys()])
      if (!sounding.has(pitch)) stop(echoes, pitch, true);
    for (const [pitch, velocity] of sounding)
      if (!echoes.has(pitch)) start(echoes, pitch, velocity, true);
  }

  function glowAlong(center: number, top: number, bottom: number) {
    const x = center - reach,
      wide = 2 * reach,
      half = 2 * reach;
    ctx.drawImage(halo, 0, 0, 2 * half, half, x, top - reach, wide, reach);
    if (bottom > top)
      ctx.drawImage(halo, 0, half, 2 * half, 1, x, top, wide, bottom - top);
    ctx.drawImage(halo, 0, half, 2 * half, half, x, bottom, wide, reach);
  }
  function draw(now: number) {
    ctx.clearRect(0, 0, width, height);
    const unit = width / view.span();
    ctx.fillStyle = view.color();
    for (const { x, from, until, strength, echo } of beams) {
      const center = (x - offset) * unit;
      if (center < -unit || center > width + unit) continue;
      const bottom = height - (until ? now - until : 0) * rise;
      const top = height - (now - from) * rise;
      const tall = Math.max(core, bottom - top);
      // Quieter notes are fainter, and the loop's own stay in the background.
      const light = (echo ? 0.3 : 1) * (0.35 + 0.65 * strength);
      ctx.globalAlpha = light;
      glowAlong(center, bottom - tall, bottom);
      ctx.beginPath();
      ctx.roundRect(center - core / 2, bottom - tall, core, tall, core / 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  function tick(now: number) {
    frame = 0;
    const elapsed = last ? Math.min(50, now - last) : 16;
    last = now;
    listen();
    const target = view.offset();
    offset += (target - offset) * (1 - Math.exp(-elapsed / 70));
    if (Math.abs(target - offset) < 0.002 || reduce.matches) offset = target;
    view.slide(offset);
    beams = beams.filter(
      ({ until }) => until === undefined || (now - until) * rise < height,
    );
    if (reduce.matches) ctx.clearRect(0, 0, width, height);
    else draw(now);
    if (beams.length || offset !== target || view.playing()) wake();
    else last = 0;
  }
  function wake() {
    frame ||= requestAnimationFrame(tick);
  }
  view.slide(offset);
  const light: Light = {
    press: (pitch, velocity) => start(pressed, pitch, velocity, false),
    release: (pitch) => stop(pressed, pitch, false),
  };
  return {
    light,
    wake,
    // A new sound starts with a clear stage and its own keys.
    clear() {
      for (const pitch of [...echoes.keys()]) stop(echoes, pitch, true);
      beams = [];
      halo = paintHalo(view.color());
      offset = view.offset();
      wake();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
    },
  };
}
