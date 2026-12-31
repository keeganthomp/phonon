import {
  batch,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import { audition } from "../audio/audio.ts";
import { withLane } from "./edit.ts";
import { createEditor } from "./editor.ts";
import type { Gestures } from "./gesture.ts";
import {
  noteName,
  steps,
  barSteps,
  type Note,
  type Score,
} from "../score/score.ts";

type Transport = {
  playing: () => boolean;
  position: () => number;
  playhead: () => number;
  seek: (step: number) => void;
  // Unlock audio inside the tap that opens the editor.
  prepare: () => Promise<void>;
};
export type StageRefs = {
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
    batch(() => {
      setEditing(lane);
      setEditorLane(lane);
    });
  }
  function close() {
    if (editing() === undefined) return;
    gestures.commit();
    setEditing(undefined);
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
        audition: (pitch) => audition(score(), lane(), pitch),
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
    const bar = Math.floor(at / barSteps) + 1,
      beat = Math.floor((at % barSteps) / 4) + 1;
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
