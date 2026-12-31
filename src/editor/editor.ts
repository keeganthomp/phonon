import { reducedMotion } from "../ui/motion.ts";
import { moved, pitchOf, replace, resized, rowOf } from "./edit.ts";
import { colors, ground, paper, red } from "../art/palette.ts";
import {
  clamp,
  noteName,
  steps,
  drumLane,
  kit,
  maxEvents,
  maxPitch,
  minPitch,
  type Note,
  type Score,
} from "../score/score.ts";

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
// What is on screen glides toward what is in the score. Positions are in
// steps and rows, so scrolling never disturbs a note in motion.
type Sprite = {
  note: Note;
  x: number;
  y: number;
  w: number;
  alpha: number;
  lit: number;
  lift: number;
  delay: number;
};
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

const ruler = 24;
const sharps = [1, 3, 6, 8, 10];
const ease = (dt: number, seconds: number) => 1 - Math.exp(-dt / seconds);
// A drum hit has no length to edit. Draw every one the same size.
const shown = (lane: number, note: Note) =>
  lane === drumLane ? 0.78 : Math.max(0.3, note[2] * 0.95);

export function createEditor(host: HTMLElement, actions: Actions) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  host.append(canvas);
  let lane = 0,
    notes: Note[] = [],
    sprites: Sprite[] = [],
    ghosts: Ghost[] = [],
    selected: Note | undefined,
    drag: Drag | undefined,
    hover: { x: number; y: number } | undefined,
    cell = { x: 0, y: 0, alpha: 0 },
    width = 0,
    height = 0,
    ratio = 0,
    gutter = 44,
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
  const view = { x: 0, span: 64, mid: 60, rows: 16 };
  const aim = { ...view };

  const total = () => steps(actions.score());
  const sx = () => (width - gutter) / view.span;
  const sy = () => (height - ruler) / view.rows;
  const px = (step: number) => gutter + (step - view.x) * sx();
  const py = (row: number) => ruler + (view.mid + view.rows / 2 - row) * sy();
  const stepAt = (x: number) => view.x + (x - gutter) / sx();
  const rowAt = (y: number) => view.mid + view.rows / 2 - (y - ruler) / sy();

  function clampView() {
    aim.span = clamp(aim.span, Math.min(8, total()), total());
    aim.x = clamp(aim.x, 0, total() - aim.span);
    if (lane !== drumLane)
      aim.mid = clamp(
        aim.mid,
        minPitch + aim.rows / 2 - 1,
        maxPitch - aim.rows / 2 + 1,
      );
  }
  // Frame the part when it opens. Afterwards move only as far as needed, so a
  // note stays under the finger that placed it.
  function fit(whole: boolean) {
    if (lane === drumLane) {
      aim.rows = kit.length;
      aim.mid = 3;
      return;
    }
    let low = Infinity,
      high = -Infinity;
    for (const [, pitch] of notes) {
      low = Math.min(low, pitch);
      high = Math.max(high, pitch);
    }
    if (low === Infinity) low = high = lane === 2 ? 43 : 64;
    const most = Math.max(14, Math.floor((height - ruler) / 9));
    if (whole) {
      aim.rows = clamp(high - low + 6, 14, most);
      aim.mid = (low + high) / 2;
    } else if (high - low + 3 <= aim.rows) {
      const half = aim.rows / 2 - 1.5;
      aim.mid = clamp(aim.mid, high - half, low + half);
    }
  }
  function size() {
    ratio = Math.min(2, devicePixelRatio);
    width = host.clientWidth;
    height = host.clientHeight;
    gutter = width < 600 ? 40 : 56;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const observer = new ResizeObserver(() => {
    size();
    fit(false);
    clampView();
    // Resizing clears the bitmap, so redraw within the same frame.
    draw(performance.now());
    wake();
  });
  size();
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
    if (note && lane !== drumLane) lastLength = note[2];
    actions.select(note);
    wake();
  }
  const row = (note: Note) => rowOf(lane, note[1]);
  function born(note: Note, delay = 0, drop = 0): Sprite {
    return {
      note,
      x: note[0],
      y: row(note) - drop,
      w: drop ? shown(lane, note) : 0.1,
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
    if (nextLane !== lane || fresh) {
      if (drag) stop(true);
      for (const s of sprites) retire(s);
      lane = nextLane;
      notes = next;
      const wide = width > 700 ? 64 : 32;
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
      Math.abs(note[0] - n[0]) + Math.abs(rowOf(lane, note[1]) - row(n));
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

  const thickness = () => clamp(sy() * 0.76, 6, lane === drumLane ? 30 : 22);
  const tone = (n: Note) => 0.45 + 0.55 * (n[3] ?? 1);

  function hit(x: number, y: number, touch: boolean) {
    if (x < gutter || y < ruler) return;
    const slop = touch ? 13 : 3;
    const tall = Math.max(thickness() / 2, sy() / 2) + (touch ? 8 : 0);
    let best: { note: Note; edge: boolean } | undefined,
      cost = Infinity;
    for (const { note } of sprites) {
      const left = px(note[0]),
        right = left + shown(lane, note) * sx();
      const dy = Math.abs(y - py(row(note)));
      if (dy > tall || x < left - slop || x > right + slop + 3) continue;
      const dx = Math.max(0, left - x, x - right);
      // On a tie, prefer the note already in hand.
      const c = dy + dx * 1.5 - (note === selected ? 2 : 0);
      if (c >= cost) continue;
      cost = c;
      const grip = Math.min(touch ? 16 : 9, (right - left) * 0.3);
      best = { note, edge: lane !== drumLane && x > right - grip };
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
        lane,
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
    if (e.button || !ratio) return;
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
      if (lane !== drumLane && !actions.playing())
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
      const limit = Math.min(8, total());
      aim.span = clamp(
        (pinch.span * pinch.gap) / Math.max(30, Math.abs(a.x - b.x)),
        limit,
        total(),
      );
      aim.x =
        pinch.step - (((a.x + b.x) / 2 - gutter) / (width - gutter)) * aim.span;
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
      if (lane !== drumLane) {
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
      if (lane === drumLane || again) remove(d.from);
      return;
    }
    if (d.x < gutter) {
      actions.audition(pitchOf(lane, rowAt(d.y)));
      return;
    }
    if (now - d.started > 500) return select();
    if (notes.length >= maxEvents)
      return actions.message(`This track is full at ${maxEvents} notes`);
    const at = Math.floor(stepAt(d.x));
    if (at < 0 || at >= total()) return;
    const pitch = pitchOf(lane, rowAt(d.y));
    const length = lane === drumLane ? 0.5 : Math.min(lastLength, total() - at);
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
      const part = clamp((x - gutter) / (width - gutter), 0, 1);
      const anchor = aim.x + part * aim.span;
      aim.span = clamp(
        aim.span * Math.exp(e.deltaY * unit * 0.008),
        Math.min(8, total()),
        total(),
      );
      aim.x = anchor - part * aim.span;
    } else {
      const across = e.shiftKey ? e.deltaX || e.deltaY : e.deltaX;
      aim.x += (across * unit) / sx();
      if (!e.shiftKey && lane !== drumLane) aim.mid -= (e.deltaY * unit) / sy();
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
      e.shiftKey && x && lane !== drumLane
        ? resized(actions.score(), from, x)
        : moved(
            actions.score(),
            lane,
            from,
            x,
            y * (e.shiftKey && lane !== drumLane ? 12 : 1),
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
    if (!ratio || !width) return false;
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
      const x = drag.freeX ? push(drag.atX, gutter, width, 34) : 0;
      const y =
        lane !== drumLane && drag.freeY ? push(drag.atY, ruler, height, 20) : 0;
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

    const color = colors[lane];
    const sw = sx(),
      sh = sy();
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(gutter - 6, 0, width - gutter + 6, height);
    ctx.clip();
    grid(sw, sh);

    // Where a click would put a note.
    const open =
      hover && !drag && !actions.locked() && hover.x > gutter && hover.y > ruler
        ? !hit(hover.x, hover.y, false)
        : false;
    if (open) {
      const x = Math.floor(stepAt(hover!.x)),
        y = rowOf(lane, pitchOf(lane, rowAt(hover!.y)));
      if (!cell.alpha || still) Object.assign(cell, { x, y });
      cell.x = to(cell.x, x, 0.035);
      cell.y = to(cell.y, y, 0.035);
    }
    cell.alpha = to(cell.alpha, open ? 1 : 0, 0.05, 0.01);
    const h = thickness();
    if (cell.alpha) {
      ctx.globalAlpha = 0.16 * cell.alpha;
      ctx.fillStyle = color;
      bar(
        px(cell.x),
        py(cell.y),
        (lane === drumLane ? 0.78 : lastLength * 0.95) * sw,
        h,
      );
    }

    ctx.fillStyle = color;
    for (const g of ghosts) {
      g.alpha = still ? 0 : g.alpha * (1 - ease(dt, 0.07));
      ctx.globalAlpha = g.alpha;
      bar(g.x, g.y, g.w, g.h * (0.6 + 0.4 * g.alpha));
    }
    ghosts = ghosts.filter((g) => g.alpha > 0.02);
    if (ghosts.length) busy = true;

    ctx.textBaseline = "middle";
    ctx.font = "10px Plex, monospace";
    const playing = actions.playing();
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
            rowAt(drag!.atY) - drag!.row + rowOf(lane, drag!.from![1]) - y,
          );
      }
      const pace = grabbed ? 0.028 : 0.07;
      s.x = to(s.x, x, pace);
      s.y = to(s.y, y, pace);
      s.w = to(s.w, shown(lane, note), pace);
      s.alpha = to(s.alpha, 1, 0.07, 0.01);
      s.lift = to(s.lift, grabbed ? 1 : 0, 0.06, 0.01);
      const on =
        playing && head >= note[0] && head < note[0] + Math.max(1, note[2]);
      s.lit = to(s.lit, on ? 1 : 0, on ? 0.02 : 0.16, 0.01);
      if (s.lift || grabbed) {
        held = s;
        continue;
      }
      paint(s, h, sw, color);
    }
    // The note in hand stays above its neighbors.
    if (held) paint(held, h, sw, color);

    const hx = px(head);
    ctx.globalAlpha = 1;
    ctx.fillStyle = red;
    ctx.fillRect(hx - 0.5, 10, 1, height - 10);
    ctx.beginPath();
    ctx.moveTo(hx - 5, 8);
    ctx.lineTo(hx + 5, 8);
    ctx.lineTo(hx, 17);
    ctx.fill();
    ctx.restore();
    names(sh, color);
    return busy;
  }
  function bar(x: number, y: number, w: number, h: number) {
    ctx.beginPath();
    ctx.roundRect(x, y - h / 2, Math.max(4, w), h, Math.min(4, h / 2));
    ctx.fill();
  }
  function paint(s: Sprite, h: number, sw: number, color: string) {
    const x = px(s.x),
      w = Math.max(4, s.w * sw - 1),
      tall = h * (1 + 0.16 * s.lift),
      y = py(s.y);
    if (x + w < gutter - 12 || x > width + 12) return;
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
    const chosen = s.note === selected;
    if (chosen) {
      ctx.globalAlpha = s.alpha;
      ctx.strokeStyle = paper;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x - 2.5, y - tall / 2 - 2.5, w + 5, tall + 5, 6);
      ctx.stroke();
      if (lane !== drumLane && w > 18) {
        ctx.fillStyle = ground;
        ctx.globalAlpha = 0.5;
        ctx.fillRect(x + w - 6, y - tall / 4, 1.5, tall / 2);
      }
    }
    const text = noteName(lane, s.note[1]);
    if (lane !== drumLane && tall >= 13 && w > 34) {
      ctx.globalAlpha = 0.72 * s.alpha;
      ctx.fillStyle = ground;
      ctx.fillText(text, x + 6, y + 0.5);
    }
    if (s.lift > 0.02) {
      // Lift the name clear of a finger.
      const up = y - tall / 2 - (drag?.touch ? 30 : 14);
      const ty = up < ruler + 6 ? y + tall / 2 + 16 : up;
      const wide = ctx.measureText(text).width + 14;
      ctx.globalAlpha = 0.94 * s.lift;
      ctx.fillStyle = paper;
      bar(x, ty, wide, 19);
      ctx.fillStyle = ground;
      ctx.fillText(text, x + 7, ty + 0.5);
    }
  }
  function grid(sw: number, sh: number) {
    const top = view.mid + view.rows / 2,
      end = Math.min(px(total()), width);
    const left = Math.max(gutter, px(0));
    ctx.fillStyle = "#fff";
    for (let r = Math.ceil(top - view.rows - 0.5); r <= top + 0.5; r++) {
      const y = py(r) - sh / 2;
      const dark =
        lane === drumLane ? r % 2 !== 0 : sharps.includes(((r % 12) + 12) % 12);
      if (!dark || y + sh < ruler) continue;
      ctx.globalAlpha = 0.026;
      ctx.fillRect(
        left,
        Math.max(ruler, y),
        end - left,
        sh - Math.max(0, ruler - y),
      );
    }
    ctx.font = "10px Plex, monospace";
    ctx.textBaseline = "alphabetic";
    // Thin out the finer lines as they crowd together.
    const fine = clamp((sw - 6) / 10, 0, 1);
    for (
      let s = Math.max(0, Math.floor(view.x));
      s <= Math.min(total(), view.x + view.span + 1);
      s++
    ) {
      const level = s % 16 === 0 ? 2 : s % 4 === 0 ? 1 : 0;
      const alpha = [0.035 * fine, 0.07, 0.17][level];
      if (alpha < 0.004) continue;
      const x = px(s);
      ctx.globalAlpha = alpha;
      ctx.fillRect(x, level === 2 ? 0 : ruler, 1, height);
      if (level === 2 && s < total()) {
        ctx.globalAlpha = 0.5;
        ctx.fillText(String(s / 16 + 1), x + 6, 14);
      }
    }
    ctx.globalAlpha = 0.12;
    ctx.fillRect(left, ruler, end - left, 1);
  }
  function names(sh: number, color: string) {
    const top = view.mid + view.rows / 2;
    const current = selected && row(selected);
    ctx.font = "10px Plex, monospace";
    ctx.textBaseline = "middle";
    for (let r = Math.ceil(top - view.rows); r <= top; r++) {
      if (
        lane === drumLane
          ? r < 0 || r >= kit.length
          : r < minPitch || r > maxPitch
      )
        continue;
      const note = ((r % 12) + 12) % 12;
      const mine = r === current;
      if (
        lane !== drumLane &&
        !mine &&
        note &&
        (sharps.includes(note) || sh < 13)
      )
        continue;
      const y = py(r);
      if (y < ruler + 4 || y > height - 4) continue;
      let text = noteName(lane, pitchOf(lane, r));
      if (gutter < 50)
        text = text.replace("closed", "cl").replace("open", "op");
      ctx.globalAlpha = mine ? 1 : lane === drumLane || !note ? 0.62 : 0.34;
      ctx.fillStyle = mine ? color : paper;
      ctx.fillText(text, 0, y + 0.5, gutter - 6);
    }
    ctx.globalAlpha = 1;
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
