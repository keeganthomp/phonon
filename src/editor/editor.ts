import { colors } from "../art/palette.ts";
import {
  clamp,
  drumLane,
  maxEvents,
  steps,
  type Note,
  type Score,
} from "../score/score.ts";
import { reducedMotion } from "../ui/motion.ts";
import { createCamera, ruler } from "./camera.ts";
import { moved, pitchOf, replace, resized, rowOf } from "./edit.ts";
import { createPainter, font, tone, type Sprite } from "./painter.ts";

type Actions = {
  score: () => Score;
  playing: () => boolean;
  playhead: () => number;
  locked: () => boolean;
  // Show and play an edit in progress. Keep it as one undo step on commit.
  preview: (notes: Note[]) => void;
  commit: (nudge?: boolean) => void;
  revert: () => void;
  audition: (pitch: number) => void;
  seek: (step: number) => void;
  message: (text: string) => void;
  select: (note?: Note) => void;
  view: (from: number, span: number) => void;
};
// A note on its way out, fixed to the screen.
type Ghost = { x: number; y: number; w: number; h: number; alpha: number };
type Drag = {
  kind: "note" | "size" | "pan" | "seek";
  id: number;
  touch: boolean;
  x: number;
  y: number;
  // Latest pointer position, reused while the view scrolls beneath it.
  atX: number;
  atY: number;
  started: number;
  moved: boolean;
  freeX: boolean;
  freeY: boolean;
  from?: Note;
  now?: Note;
  notes: Note[];
  step: number;
  row: number;
  view: { x: number; mid: number };
  trail: { t: number; x: number }[];
};

const ease = (dt: number, seconds: number) => 1 - Math.exp(-dt / seconds);
// A drum hit has no length to edit. Draw every one the same size.
const shown = (lane: number, note: Note) =>
  lane === drumLane ? 0.78 : Math.max(0.3, note[2] * 0.95);

export function createEditor(host: HTMLElement, actions: Actions) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  host.append(canvas);
  let notes: Note[] = [],
    sprites: Sprite[] = [],
    ghosts: Ghost[] = [],
    selected: Note | undefined,
    drag: Drag | undefined,
    hover: { x: number; y: number } | undefined,
    cell = { x: 0, y: 0, alpha: 0 },
    frame = 0,
    last = 0,
    quietUntil = 0,
    glide = 0.09,
    lastTap = { note: undefined as Note | undefined, t: 0 },
    lastLength = 2,
    seen = actions.playhead(),
    fresh = true;
  const fingers = new Map<number, { x: number; y: number }>();
  let pinch: { gap: number; span: number; step: number } | undefined;
  const total = () => steps(actions.score());
  const camera = createCamera(total);
  const { view, aim, sx, sy, px, py, stepAt, rowAt, thickness } = camera;
  const clampView = camera.settle;
  const fit = (whole: boolean) => camera.fit(notes, whole);
  const painter = createPainter(ctx, camera);

  const observer = new ResizeObserver(() => {
    camera.resize(host, canvas);
    fit(false);
    clampView();
    // Resizing clears the bitmap, so redraw within the same frame.
    draw(performance.now());
    wake();
  });
  camera.resize(host, canvas);
  observer.observe(host);

  function reveal(note: Note) {
    if (note[0] < aim.x || note[0] >= aim.x + aim.span)
      aim.x = note[0] - aim.span / 3;
    fit(false);
    clampView();
  }
  function select(note?: Note) {
    if (selected === note) return;
    selected = note;
    if (note && camera.lane !== drumLane) lastLength = note[2];
    actions.select(note);
    wake();
  }
  const row = (note: Note) => rowOf(camera.lane, note[1]);
  function born(note: Note, delay = 0, drop = 0): Sprite {
    return {
      note,
      x: note[0],
      y: row(note) - drop,
      w: drop ? shown(camera.lane, note) : 0.1,
      alpha: 0,
      lit: drop ? 0 : 1,
      lift: 0,
      delay,
    };
  }
  function retire(s: Sprite) {
    ghosts.push({
      x: px(s.x),
      y: py(s.y),
      w: s.w * sx(),
      h: thickness(),
      alpha: s.alpha * tone(s.note),
    });
  }

  // Follow a score that changed anywhere: here, in undo or in a model's edit.
  // Pair each new note with the closest old one, so edits read as motion.
  function sync(next: Note[], nextLane: number, at?: number) {
    if (nextLane !== camera.lane || fresh) {
      if (drag) stop(true);
      for (const s of sprites) retire(s);
      camera.lane = nextLane;
      notes = next;
      const wide = camera.width > 700 ? 64 : 32;
      aim.span = Math.min(total(), fresh ? wide : aim.span);
      if (at !== undefined) aim.x = at - aim.span / 2;
      else if (fresh) aim.x = actions.playhead() - aim.span / 4;
      fit(true);
      clampView();
      fresh = false;
      Object.assign(view, aim);
      sprites = next.map((n) =>
        born(
          n,
          clamp((n[0] - view.x) / view.span, 0, 1) * 0.16,
          view.rows * 0.22,
        ),
      );
      select();
      wake();
      return;
    }
    if (next === notes) return wake();
    notes = next;
    const waiting = new Set(next);
    let rest = sprites.filter((s) => !waiting.delete(s.note));
    const pair = (near: (s: Sprite, n: Note) => number) => {
      for (const n of waiting) {
        let best: Sprite | undefined,
          cost = Infinity;
        for (const s of rest) {
          const c = near(s, n);
          if (c < cost) [best, cost] = [s, c];
        }
        if (!best) continue;
        if (best.note === selected) select(n);
        best.note = n;
        waiting.delete(n);
        rest = rest.filter((s) => s !== best);
      }
    };
    const apart = ({ note }: Sprite, n: Note) =>
      Math.abs(note[0] - n[0]) + Math.abs(rowOf(camera.lane, note[1]) - row(n));
    pair((s, n) => (apart(s, n) === 0 ? 0 : Infinity));
    pair((s, n) => (apart(s, n) <= 12 ? apart(s, n) : Infinity));
    for (const s of rest) {
      retire(s);
      if (s.note === selected) select();
    }
    const gone = new Set(rest);
    sprites = sprites.filter((s) => !gone.has(s));
    for (const n of waiting) sprites.push(born(n));
    if (!drag) fit(false);
    clampView();
    wake();
  }

  function hit(x: number, y: number, touch: boolean) {
    if (x < camera.gutter || y < ruler) return;
    const slop = touch ? 13 : 3;
    const tall = Math.max(thickness() / 2, sy() / 2) + (touch ? 8 : 0);
    let best: { note: Note; edge: boolean } | undefined,
      cost = Infinity;
    for (const { note } of sprites) {
      const left = px(note[0]),
        right = left + shown(camera.lane, note) * sx();
      const dy = Math.abs(y - py(row(note)));
      if (dy > tall || x < left - slop || x > right + slop + 3) continue;
      const dx = Math.max(0, left - x, x - right);
      // On a tie, prefer the note already in hand.
      const c = dy + dx * 1.5 - (note === selected ? 2 : 0);
      if (c >= cost) continue;
      cost = c;
      const grip = Math.min(touch ? 16 : 9, (right - left) * 0.3);
      best = { note, edge: camera.lane !== drumLane && x > right - grip };
    }
    return best;
  }

  function change(from: Note | undefined, to: Note | undefined, base = notes) {
    const next = replace(base, from, to);
    // Tie the sprite in hand to its new note before the score comes back.
    const sprite = drag?.now && sprites.find((s) => s.note === drag!.now);
    if (sprite && to) {
      sprite.note = to;
      drag!.now = to;
      selected = to;
      actions.select(to);
    }
    actions.preview(next);
    if (to) select(to);
  }

  function drive() {
    const d = drag!;
    if (!d.from || !d.now) return;
    if (!d.freeX && Math.abs(d.atX - d.x) > (d.touch ? 13 : 7)) d.freeX = true;
    if (!d.freeY && Math.abs(d.atY - d.y) > (d.touch ? 9 : 5)) d.freeY = true;
    const by = stepAt(d.atX) - d.step;
    let to: Note;
    if (d.kind === "size") to = resized(actions.score(), d.from, by);
    else
      to = moved(
        actions.score(),
        camera.lane,
        d.from,
        d.freeX ? by : 0,
        d.freeY ? rowAt(d.atY) - d.row : 0,
      );
    if (to.every((v, i) => v === d.now![i])) return;
    const pitch = d.now[1];
    change(d.from, to, d.notes);
    if (to[1] !== pitch) actions.audition(to[1]);
  }

  function down(e: PointerEvent) {
    if (e.button || !camera.ratio) return;
    const box = host.getBoundingClientRect();
    const x = e.clientX - box.left,
      y = e.clientY - box.top;
    host.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x, y });
    quietUntil = Infinity;
    if (fingers.size === 2) {
      if (drag) stop(true);
      const [a, b] = [...fingers.values()];
      pinch = {
        gap: Math.max(30, Math.abs(a.x - b.x)),
        span: view.span,
        step: stepAt((a.x + b.x) / 2),
      };
      return;
    }
    if (fingers.size > 2) return;
    const touch = e.pointerType === "touch";
    const locked = actions.locked();
    const target = locked ? undefined : hit(x, y, touch);
    drag = {
      kind:
        y < ruler ? "seek" : !target ? "pan" : target.edge ? "size" : "note",
      id: e.pointerId,
      touch,
      x,
      y,
      atX: x,
      atY: y,
      started: e.timeStamp,
      moved: false,
      freeX: false,
      freeY: false,
      from: target?.note,
      now: target?.note,
      notes,
      step: stepAt(x),
      row: rowAt(y),
      view: { x: view.x, mid: view.mid },
      trail: [{ t: e.timeStamp, x }],
    };
    // A finger landing on a moving view stops it.
    Object.assign(aim, view);
    if (drag.kind === "seek") seek(x);
    if (target) {
      // Drums toggle on tap, so hold their sound until the gesture is clear.
      if (camera.lane !== drumLane && !actions.playing())
        actions.audition(target.note[1]);
      select(target.note);
    }
    wake();
  }
  function seek(x: number) {
    actions.seek(clamp(Math.floor(stepAt(x)), 0, total() - 1));
  }
  function move(e: PointerEvent) {
    const box = host.getBoundingClientRect();
    const x = e.clientX - box.left,
      y = e.clientY - box.top;
    if (!fingers.has(e.pointerId)) {
      if (e.pointerType === "touch") return;
      hover = { x, y };
      const over = hit(x, y, false);
      host.style.cursor =
        y < ruler
          ? "ew-resize"
          : over
            ? over.edge
              ? "ew-resize"
              : "grab"
            : "";
      wake();
      return;
    }
    fingers.set(e.pointerId, { x, y });
    if (pinch && fingers.size === 2) {
      const [a, b] = [...fingers.values()];
      aim.span = camera.clampSpan(
        (pinch.span * pinch.gap) / Math.max(30, Math.abs(a.x - b.x)),
      );
      aim.x =
        pinch.step -
        (((a.x + b.x) / 2 - camera.gutter) / (camera.width - camera.gutter)) *
          aim.span;
      clampView();
      view.span = aim.span;
      view.x = aim.x;
      wake();
      return;
    }
    if (!drag || drag.id !== e.pointerId) return;
    drag.atX = x;
    drag.atY = y;
    if (!drag.touch) hover = { x, y };
    if (
      !drag.moved &&
      Math.hypot(x - drag.x, y - drag.y) > (drag.touch ? 8 : 4)
    ) {
      drag.moved = true;
      if (drag.kind === "note") host.style.cursor = "grabbing";
    }
    if (drag.kind === "seek") seek(x);
    else if (drag.moved && drag.kind === "pan") {
      const past = (v: number, max: number) =>
        v < 0 ? v * 0.3 : v > max ? max + (v - max) * 0.3 : v;
      aim.x = view.x = past(
        drag.view.x - (x - drag.x) / sx(),
        total() - view.span,
      );
      if (camera.lane !== drumLane) {
        aim.mid = drag.view.mid + (y - drag.y) / sy();
        const free = aim.x;
        clampView();
        aim.x = free;
        view.mid = aim.mid;
      }
      drag.trail.push({ t: e.timeStamp, x });
      if (drag.trail.length > 6) drag.trail.shift();
    } else if (drag.moved) drive();
    wake();
  }
  function stop(cancel: boolean, now = 0) {
    const d = drag;
    drag = undefined;
    host.style.cursor = "";
    quietUntil = performance.now() + 1600;
    if (!d) return;
    if (cancel) {
      if (d.moved && d.from) actions.revert();
      clampView();
      return;
    }
    if (d.kind === "pan" && d.moved) {
      // Let a flick carry on, then settle.
      const start = d.trail[0],
        end = d.trail.at(-1)!;
      const speed =
        now - end.t < 60 && end.t > start.t
          ? (end.x - start.x) / (end.t - start.t)
          : 0;
      aim.x = view.x - (speed * 240) / sx();
      glide = 0.2;
      clampView();
    } else if (d.from && d.moved) {
      actions.commit();
      fit(false);
      clampView();
    } else if (d.kind !== "seek" && !actions.locked()) tap(d, now);
    wake();
  }
  function tap(d: Drag, now: number) {
    if (d.from) {
      const again = lastTap.note === d.from && now - lastTap.t < 340;
      lastTap = { note: d.from, t: now };
      if (camera.lane === drumLane || again) remove(d.from);
      return;
    }
    if (d.x < camera.gutter) {
      actions.audition(pitchOf(camera.lane, rowAt(d.y)));
      return;
    }
    if (now - d.started > 500) return select();
    if (notes.length >= maxEvents)
      return actions.message(`This track is full at ${maxEvents} notes`);
    const at = Math.floor(stepAt(d.x));
    if (at < 0 || at >= total()) return;
    const pitch = pitchOf(camera.lane, rowAt(d.y));
    const length =
      camera.lane === drumLane ? 0.5 : Math.min(lastLength, total() - at);
    const note: Note = [at, pitch, length, 0.8];
    change(undefined, note);
    actions.commit();
    lastTap = { note: undefined, t: 0 };
    actions.audition(pitch);
  }
  function remove(note = selected) {
    if (!note || actions.locked()) return;
    change(note, undefined);
    actions.commit();
    select();
  }
  function up(e: PointerEvent) {
    fingers.delete(e.pointerId);
    if (pinch) {
      if (!fingers.size) {
        pinch = undefined;
        quietUntil = performance.now() + 1600;
      }
      return;
    }
    if (drag?.id === e.pointerId) stop(false, e.timeStamp);
  }
  function lost(e: PointerEvent) {
    fingers.delete(e.pointerId);
    if (!fingers.size) pinch = undefined;
    if (drag?.id === e.pointerId) stop(true);
  }
  function leave() {
    hover = undefined;
    wake();
  }
  function wheel(e: WheelEvent) {
    e.preventDefault();
    if (drag) return;
    const unit = e.deltaMode ? 16 : 1;
    quietUntil = performance.now() + 1600;
    glide = 0.05;
    if (e.ctrlKey || e.metaKey) {
      const x = e.clientX - host.getBoundingClientRect().left;
      const part = clamp(
        (x - camera.gutter) / (camera.width - camera.gutter),
        0,
        1,
      );
      const anchor = aim.x + part * aim.span;
      aim.span = camera.clampSpan(aim.span * Math.exp(e.deltaY * unit * 0.008));
      aim.x = anchor - part * aim.span;
    } else {
      const across = e.shiftKey ? e.deltaX || e.deltaY : e.deltaX;
      aim.x += (across * unit) / sx();
      if (!e.shiftKey && camera.lane !== drumLane)
        aim.mid -= (e.deltaY * unit) / sy();
    }
    clampView();
    wake();
  }
  host.addEventListener("pointerdown", down);
  host.addEventListener("pointermove", move);
  host.addEventListener("pointerup", up);
  host.addEventListener("pointercancel", lost);
  host.addEventListener("lostpointercapture", lost);
  host.addEventListener("pointerleave", leave);
  host.addEventListener("wheel", wheel, { passive: false });

  // Returns whether the key belonged to the editor.
  function key(e: KeyboardEvent) {
    if (drag) {
      if (e.key !== "Escape") return false;
      stop(true);
      return true;
    }
    if (e.key === "Escape" && selected) {
      select();
      return true;
    }
    if (actions.locked() || e.metaKey || e.ctrlKey) return false;
    if ((e.key === "Delete" || e.key === "Backspace") && selected) {
      remove();
      return true;
    }
    const x = +(e.key === "ArrowRight") - +(e.key === "ArrowLeft"),
      y = +(e.key === "ArrowUp") - +(e.key === "ArrowDown");
    if ((!x && !y) || !notes.length) return false;
    if (!selected || (e.altKey && x)) {
      const i = selected ? notes.indexOf(selected) + x : 0;
      const next = notes[(i + notes.length) % notes.length];
      select(next);
      reveal(next);
      actions.audition(next[1]);
      return true;
    }
    const from = selected;
    const to =
      e.shiftKey && x && camera.lane !== drumLane
        ? resized(actions.score(), from, x)
        : moved(
            actions.score(),
            camera.lane,
            from,
            x,
            y * (e.shiftKey && camera.lane !== drumLane ? 12 : 1),
          );
    // Never swallow another note while stepping across it.
    if (
      to.every((v, i) => v === from[i]) ||
      notes.some((n) => n !== from && n[0] === to[0] && n[1] === to[1])
    )
      return true;
    const sprite = sprites.find((s) => s.note === from);
    if (sprite) sprite.note = to;
    change(from, to);
    actions.commit(true);
    reveal(to);
    if (to[1] !== from[1]) actions.audition(to[1]);
    return true;
  }

  function wake() {
    if (!frame) frame = requestAnimationFrame(tick);
  }
  function tick(now: number) {
    frame = 0;
    if (draw(now)) wake();
    else last = 0;
  }
  function draw(now: number) {
    if (!camera.ratio || !camera.width) return false;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    const still = reducedMotion();
    let busy = actions.playing();
    const to = (
      from: number,
      target: number,
      seconds: number,
      near = 0.002,
    ) => {
      const next = still ? target : from + (target - from) * ease(dt, seconds);
      if (Math.abs(target - next) < near) return target;
      busy = true;
      return next;
    };

    if (drag?.from && drag.moved) {
      // Holding a note against an edge scrolls the view beneath it.
      const push = (at: number, low: number, high: number, zone: number) =>
        at < low + zone
          ? Math.max(-1, (at - low - zone) / zone)
          : at > high - zone
            ? Math.min(1, (at - high + zone) / zone)
            : 0;
      const x = drag.freeX
        ? push(drag.atX, camera.gutter, camera.width, 34)
        : 0;
      const y =
        camera.lane !== drumLane && drag.freeY
          ? push(drag.atY, ruler, camera.height, 20)
          : 0;
      const before = [aim.x, aim.mid];
      aim.x += (x * dt * 420) / sx();
      aim.mid -= y * dt * 13;
      clampView();
      if (aim.x !== before[0] || aim.mid !== before[1]) {
        view.x = aim.x;
        view.mid = aim.mid;
        drive();
        busy = true;
      }
    }
    const head = actions.playhead();
    if (actions.playing() && now > quietUntil && aim.span < total()) {
      // Turn the page just before the playhead runs out of it.
      if (head < aim.x || head > aim.x + aim.span * 0.94) {
        aim.x = head - aim.span * 0.06;
        glide = 0.13;
        clampView();
      }
    }
    // Rewinding or seeking elsewhere brings the view along.
    if (!actions.playing() && head !== seen && !drag) {
      if (head < aim.x || head >= aim.x + aim.span) {
        aim.x = head - aim.span * 0.06;
        clampView();
      }
    }
    seen = head;
    view.x = to(view.x, aim.x, glide);
    view.span = to(view.span, aim.span, glide);
    view.mid = to(view.mid, aim.mid, 0.1);
    view.rows = to(view.rows, aim.rows, 0.1);
    if (view.x === aim.x && !drag) glide = 0.09;
    actions.view(view.x, view.span);

    const color = colors[camera.lane];
    ctx.setTransform(camera.ratio, 0, 0, camera.ratio, 0, 0);
    ctx.clearRect(0, 0, camera.width, camera.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      camera.gutter - 6,
      0,
      camera.width - camera.gutter + 6,
      camera.height,
    );
    ctx.clip();
    painter.grid();

    // Where a click would put a note.
    const open =
      hover &&
      !drag &&
      !actions.locked() &&
      hover.x > camera.gutter &&
      hover.y > ruler
        ? !hit(hover.x, hover.y, false)
        : false;
    if (open) {
      const x = Math.floor(stepAt(hover!.x)),
        y = rowOf(camera.lane, pitchOf(camera.lane, rowAt(hover!.y)));
      if (!cell.alpha || still) Object.assign(cell, { x, y });
      cell.x = to(cell.x, x, 0.035);
      cell.y = to(cell.y, y, 0.035);
    }
    cell.alpha = to(cell.alpha, open ? 1 : 0, 0.05, 0.01);
    const h = thickness();
    if (cell.alpha) {
      ctx.globalAlpha = 0.16 * cell.alpha;
      ctx.fillStyle = color;
      painter.bar(
        px(cell.x),
        py(cell.y),
        (camera.lane === drumLane ? 0.78 : lastLength * 0.95) * sx(),
        h,
      );
    }

    ctx.fillStyle = color;
    for (const g of ghosts) {
      g.alpha = still ? 0 : g.alpha * (1 - ease(dt, 0.07));
      ctx.globalAlpha = g.alpha;
      painter.bar(g.x, g.y, g.w, g.h * (0.6 + 0.4 * g.alpha));
    }
    ghosts = ghosts.filter((g) => g.alpha > 0.02);
    if (ghosts.length) busy = true;

    ctx.textBaseline = "middle";
    ctx.font = font;
    const playing = actions.playing();
    const paint = (s: Sprite) =>
      painter.note(s, color, s.note === selected, !!drag?.touch);
    let held: Sprite | undefined;
    for (const s of sprites) {
      if (s.delay > 0 && !still) {
        s.delay -= dt;
        busy = true;
        continue;
      }
      const { note } = s;
      const grabbed = drag?.moved && drag.now === note;
      let x = note[0],
        y = row(note);
      if (grabbed && drag!.kind === "note" && !still) {
        // Lean toward the pointer between cells, so snapping feels magnetic.
        const lean = (v: number) => clamp(v, -0.5, 0.5) * 0.45;
        if (drag!.freeX)
          x += lean(stepAt(drag!.atX) - drag!.step + drag!.from![0] - x);
        if (drag!.freeY)
          y += lean(
            rowAt(drag!.atY) -
              drag!.row +
              rowOf(camera.lane, drag!.from![1]) -
              y,
          );
      }
      const pace = grabbed ? 0.028 : 0.07;
      s.x = to(s.x, x, pace);
      s.y = to(s.y, y, pace);
      s.w = to(s.w, shown(camera.lane, note), pace);
      s.alpha = to(s.alpha, 1, 0.07, 0.01);
      s.lift = to(s.lift, grabbed ? 1 : 0, 0.06, 0.01);
      const on =
        playing && head >= note[0] && head < note[0] + Math.max(1, note[2]);
      s.lit = to(s.lit, on ? 1 : 0, on ? 0.02 : 0.16, 0.01);
      if (s.lift || grabbed) {
        held = s;
        continue;
      }
      paint(s);
    }
    // The note in hand stays above its neighbors.
    if (held) paint(held);
    painter.playhead(head);

    ctx.restore();
    painter.names(color, selected && row(selected));
    return busy;
  }
  return {
    sync,
    key,
    remove: () => remove(),
    wake,
    center(step: number) {
      aim.x = step - aim.span / 2;
      clampView();
      wake();
    },
    dispose() {
      if (drag) stop(true);
      cancelAnimationFrame(frame);
      observer.disconnect();
      canvas.remove();
    },
  };
}
