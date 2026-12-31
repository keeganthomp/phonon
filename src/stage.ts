import {
  batch,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import { audition } from "./audio";
import { withLane } from "./edit.ts";
import { createEditor } from "./editor.ts";
import type { Gestures } from "./gesture.ts";
import { noteName, steps, type Note, type Score } from "./score.ts";

type Transport = {
  playing: () => boolean;
  position: () => number;
  playhead: () => number;
  seek: (step: number) => void;
  // Unlock audio inside the tap that opens the editor.
  prepare: () => Promise<void>;
};
export type StageRefs = {
  desk: HTMLElement;
  art: HTMLElement;
  window?: HTMLElement;
};
type Session = {
  score: () => Score;
  locked: () => boolean;
  message: (text: string) => void;
  refs: StageRefs;
  gestures: Gestures;
  transport: Transport;
};

const fade = 200;
const glide: KeyframeAnimationOptions = {
  id: "slide",
  duration: 420,
  easing: "cubic-bezier(.2,.8,.2,1)",
};
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function slideFrom(el: HTMLElement, transform: string) {
  el.animate([{ transform }, { transform: "none" }], glide);
}
function settle(el: HTMLElement) {
  for (const a of el.getAnimations()) if (a.id === glide.id) a.cancel();
}

// Opens one track's notes over the stage and keeps the editor fed.
export function createStage(session: Session) {
  const { score, locked, message, refs, gestures, transport } = session;
  const [editing, setEditing] = createSignal<number>();
  // Outlasts "editing" while the editor fades away.
  const [editorLane, setEditorLane] = createSignal<number>();
  const [chosen, choose] = createSignal<Note>();
  let editor: ReturnType<typeof createEditor> | undefined,
    openAt: number | undefined,
    leaving = 0;
  onCleanup(() => clearTimeout(leaving));

  // The stage grows as the prompts step aside. Lay out once, then slide from
  // the old position, so nothing reflows while it moves.
  function relayout(change: () => void) {
    const { desk, art } = refs;
    const top = desk.getBoundingClientRect().top,
      tall = art.clientHeight;
    change();
    settle(desk);
    settle(art);
    const by = top - desk.getBoundingClientRect().top;
    if (!by || reduced()) return;
    slideFrom(desk, `translateY(${by}px)`);
    slideFrom(art, `scaleY(${tall / art.clientHeight})`);
  }
  function edit(lane: number, at?: number) {
    if (locked()) return;
    void transport.prepare().catch(() => {});
    clearTimeout(leaving);
    if (editing() === lane) {
      if (at !== undefined) editor?.center(at);
      return;
    }
    openAt = at;
    message("");
    const show = () =>
      batch(() => {
        setEditing(lane);
        setEditorLane(lane);
      });
    if (editing() === undefined) relayout(show);
    else show();
  }
  function close() {
    if (editing() === undefined) return;
    gestures.commit();
    relayout(() => setEditing(undefined));
    leaving = window.setTimeout(() => setEditorLane(undefined), fade);
  }

  // Mark the part of the loop on show in the overview.
  let seen = "";
  function mark(from: number, span: number) {
    const all = steps(score());
    const next = `translateX(${(100 * from) / all}%) scaleX(${span / all})`;
    if (!refs.window || next === seen) return;
    refs.window.style.transform = seen = next;
  }
  function mount(host: HTMLElement) {
    onMount(() => {
      seen = "";
      const lane = () => editorLane()!;
      const made = (editor = createEditor(host, {
        score,
        playing: transport.playing,
        playhead: transport.playhead,
        locked,
        preview: (notes) => gestures.preview(withLane(score(), lane(), notes)),
        commit: (nudge) => gestures.commit({ lane: lane(), nudge }),
        revert: gestures.revert,
        audition: (pitch) => void audition(score(), lane(), pitch),
        seek: transport.seek,
        message,
        select: choose,
        view: mark,
      }));
      createEffect(() => {
        const open = editorLane();
        if (open === undefined) return;
        made.sync(score().tracks[open], open, openAt);
        openAt = undefined;
      });
      createEffect(() => {
        transport.playing();
        transport.position();
        made.wake();
      });
      onCleanup(() => {
        made.dispose();
        editor = undefined;
      });
    });
  }
  function describe() {
    const note = chosen(),
      lane = editorLane();
    if (!note || lane === undefined) return "";
    const [at, pitch] = note;
    const bar = Math.floor(at / 16) + 1,
      beat = Math.floor((at % 16) / 4) + 1;
    return `${noteName(lane, pitch)}, bar ${bar}, beat ${beat}`;
  }

  return {
    editing,
    editorLane,
    chosen,
    describe,
    edit,
    close,
    mount,
    remove: () => editor?.remove(),
    // Returns whether the open editor used the key.
    key: (e: KeyboardEvent) =>
      editing() !== undefined && (editor?.key(e) ?? false),
  };
}
