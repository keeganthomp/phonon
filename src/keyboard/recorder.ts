import { createSignal, onCleanup } from "solid-js";
import { replace, withLane } from "../editor/edit.ts";
import type { Gestures } from "../editor/gesture.ts";
import { place, trimLoop } from "./overdub.ts";
import {
  hasMusic,
  toMs,
  toSteps,
  maxEvents,
  type Note,
  type Score,
} from "../score/score.ts";
import { matches, withSound, type Sound } from "./sounds.ts";

export type Transport = {
  prepare: () => Promise<void>;
  playing: () => boolean;
  // Loop from the top, or stay on the current pass if already playing.
  roll: () => void;
  restart: () => void;
  stop: () => void;
  // The step the player was hearing at a moment in performance time.
  heard: (at: number) => number;
};
type Session = {
  score: () => Score;
  gestures: Gestures;
  transport: Transport;
  snap: () => boolean;
  message: (text: string) => void;
};
type Take = { sound: Sound; first: boolean; kept: number };
export type Strike = {
  pitch: number;
  velocity: number;
  at: number;
  // Set while recording: where in the loop the key went down.
  step?: number;
};

// Let the loop pass a note before adding it, with room for a late timer.
const margin = 40;

// Lays what is played into the loop as it turns. One recording is one undo
// step, however many passes it takes.
export function createRecorder(session: Session) {
  const { score, gestures, transport, message } = session;
  const [take, setTake] = createSignal<Take>();
  const waiting = new Map<ReturnType<typeof setTimeout>, Note>();
  onCleanup(() => waiting.forEach((_, timer) => clearTimeout(timer)));

  async function start(sound: Sound) {
    if (take()) return;
    setTake({ sound, first: !hasMusic(score()), kept: 0 });
    await transport.prepare();
    // Closed again before the audio was ready.
    if (!take()) return;
    if (!matches(score(), sound)) gestures.preview(withSound(score(), sound));
    transport.roll();
  }
  function add(note: Note) {
    const current = take()!;
    const { lane } = current.sound;
    const notes = replace(score().tracks[lane], undefined, note);
    if (notes.length > maxEvents) return message("This track is full.");
    current.kept++;
    gestures.preview(withLane(score(), lane, notes));
  }
  function keep({ step, at, pitch, velocity }: Strike, until: number) {
    const current = take();
    if (!current || step === undefined) return;
    const { note, ahead } = place(
      { at: step, length: toSteps(until - at, score().bpm), pitch, velocity },
      score(),
      current.sound.lane,
      session.snap(),
    );
    if (!ahead) return add(note);
    const timer = setTimeout(
      () => {
        waiting.delete(timer);
        add(note);
      },
      toMs(ahead, score().bpm) + margin,
    );
    waiting.set(timer, note);
  }
  function finish() {
    const current = take();
    if (!current) return;
    for (const [timer, note] of waiting) {
      clearTimeout(timer);
      add(note);
    }
    waiting.clear();
    const { lane } = current.sound;
    // Nothing played leaves nothing behind.
    if (!current.kept) gestures.revert();
    else if (current.first) {
      const { notes, bars } = trimLoop(score().tracks[lane]);
      gestures.preview({ ...withLane(score(), lane, notes), bars });
      transport.restart();
    }
    if (!hasMusic(score())) transport.stop();
    setTake(undefined);
    gestures.commit({ lane });
  }
  return {
    recording: () => take() !== undefined,
    start,
    keep,
    finish,
    // A note only counts if it started inside the take.
    stepAt: (at: number) =>
      take() && transport.playing() ? transport.heard(at) : undefined,
  };
}
