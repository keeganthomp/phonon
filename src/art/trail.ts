import type { LiveTrace } from "../listen/live.ts";
import { noteName } from "../score/score.ts";

// Milliseconds visible, and where the present sits across the stage.
const view = 5200,
  present = 0.74,
  fade = 520;

// Draw the voice as a line of light and each settled note as a bar beneath it.
// Everything reads from the trace, so a dropped frame never loses a note.
export function createTrail(host: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.className = "trail";
  const ctx = canvas.getContext("2d");
  host.append(canvas);
  let width = 0,
    height = 0,
    ratio = 0,
    center = 60,
    range = 14,
    last = 0,
    clock = 0,
    drawn = false;
  const observer = new ResizeObserver(() => (ratio = 0));
  observer.observe(host);

  function size() {
    ratio = Math.min(2, devicePixelRatio);
    width = host.clientWidth;
    height = host.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }

  function draw(now: number, trace: LiveTrace, color: string, still: boolean) {
    if (!ctx) return;
    const leaving = trace.state === "leaving" ? (now - trace.left) / fade : 0;
    if (trace.state === "idle" || leaving >= 1 || !trace.points.length) {
      if (drawn) ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawn = false;
      return;
    }
    if (!ratio) size();
    const first = !drawn;
    drawn = true;
    const dt = first ? 1 : Math.min(0.05, (now - last) / 1000);
    last = now;

    // Glide the vertical range so a new high note never makes the line jump.
    let low = Infinity,
      high = -Infinity;
    for (const { pitch } of trace.notes) {
      low = Math.min(low, pitch);
      high = Math.max(high, pitch);
    }
    if (low === Infinity)
      for (const { pitch } of trace.points)
        if (pitch) {
          low = Math.min(low, pitch);
          high = Math.max(high, pitch);
        }
    if (low !== Infinity) {
      const ease = first || still ? 1 : 1 - Math.exp(-dt / 0.16);
      center += ((low + high) / 2 - center) * ease;
      range += (Math.max(14, high - low + 5) - range) * ease;
    }

    // Blocks land every 20 ms. Advance between them at the display rate.
    const ahead =
      trace.state === "singing" ? Math.min(40, now - trace.updated) : 0;
    // A block that lands late must not pull the scroll backwards.
    const time = Math.max(trace.length + Math.max(0, ahead), clock);
    clock = time - trace.length > 80 ? trace.length : time;
    const scale = width / view;
    const origin = Math.min(width * 0.12, width * present - time * scale);
    const x = (ms: number) => origin + ms * scale;
    const y = (pitch: number) =>
      height * (0.5 - (0.62 * (pitch - center)) / range);

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const waiting =
      trace.state === "held" && !still ? 0.82 + 0.18 * Math.cos(now / 260) : 1;
    const shown = (1 - leaving) ** 2 * waiting;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.font = "11px Plex, monospace";
    ctx.textBaseline = "bottom";

    // Attacks without a settled pitch are percussion. Dull sounds sit low.
    for (const { at, brightness, strength } of trace.hits) {
      if (x(at) < -20) continue;
      if (trace.notes.some((n) => at >= n.from - 90 && at <= n.to)) continue;
      const age = Math.min(1, (time - at) / 260);
      const row = height * (0.76 - 0.5 * Math.min(1, brightness / 1.6));
      const radius = 3 + 5 * strength;
      ctx.globalAlpha = shown * 0.9;
      ctx.beginPath();
      ctx.arc(x(at), row, radius, 0, 2 * Math.PI);
      ctx.fill();
      if (age < 1 && !still) {
        ctx.globalAlpha = shown * 0.5 * (1 - age);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x(at), row, radius + 22 * age, 0, 2 * Math.PI);
        ctx.stroke();
      }
    }

    for (const { from, to, pitch } of trace.notes) {
      if (x(to) < -20) continue;
      const grown = still ? 1 : Math.min(1, (time - from) / 200);
      const tall = 14 * grown;
      ctx.globalAlpha = shown * 0.3;
      ctx.beginPath();
      ctx.roundRect(
        x(from),
        y(pitch) - tall / 2,
        Math.max(6, (to - from) * scale),
        tall,
        4,
      );
      ctx.fill();
      ctx.globalAlpha = shown * 0.95 * grown;
      ctx.fillText(noteName(0, pitch), x(from) + 1, y(pitch) - 11);
    }

    // A wide soft pass and a narrow bright one read as glow without the cost
    // of a canvas blur.
    for (const [line, alpha] of [
      [8, 0.08],
      [2.2, 1],
    ]) {
      ctx.lineWidth = line;
      ctx.globalAlpha = shown * alpha;
      ctx.beginPath();
      let previous = 0;
      for (const { at, pitch } of trace.points) {
        if (pitch && x(at) > -20) {
          if (previous && Math.abs(pitch - previous) < 5)
            ctx.lineTo(x(at), y(pitch));
          else ctx.moveTo(x(at), y(pitch));
        }
        previous = pitch;
      }
      ctx.stroke();
    }
    const tip = trace.points.at(-1)!;
    if (trace.state === "singing" && tip.pitch) {
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.arc(x(tip.at), y(tip.pitch), 7 + 12 * tip.level, 0, 2 * Math.PI);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(x(tip.at), y(tip.pitch), 4, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  return {
    draw,
    dispose() {
      observer.disconnect();
      canvas.remove();
    },
  };
}
