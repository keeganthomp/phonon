import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
} from "solid-js";
import { live } from "../audio/audio.ts";
import type { Gestures } from "../editor/gesture.ts";
import { kitSound } from "../score/midi.ts";
import { createMidiInput, type MidiEvent } from "./midi-input.ts";
import { follow, highest, lowest, pitchFor } from "./piano.ts";
import { createRecorder, type Strike, type Transport } from "./recorder.ts";
import { drumLane, minPitch, type Score } from "../score/score.ts";
import { hasBeat, soundOf, sounds, withSound, type Sound } from "./sounds.ts";

type Session = {
  score: () => Score;
  locked: () => boolean;
  message: (text: string) => void;
  gestures: Gestures;
  transport: Transport & {
    toggle: () => void;
    // Count the beat aloud while recording.
    click: (on: boolean) => void;
  };
  undo: () => void;
  // The part last worked on, so the player starts there.
  focus: () => number | undefined;
};
// Draws what is sounding. Called in the same task as the note itself.
export type Light = {
  press: (pitch: number, velocity: number) => void;
  release: (pitch: number) => void;
};

// Computer keys have no strength. Leave room for an accent from a real one.
const typed = 0.8;
const homes = [60, 48, 36, 60, 60];

// Phonon's sounds under the player's hands. Computer keys, fingers and MIDI
// all share one path from press to sound.
export function createInstrument(session: Session) {
  const { score, gestures, transport } = session;
  const [shown, show] = createSignal(false);
  const [sound, setSound] = createSignal<Sound>(sounds[0]);
  const [bases, setBases] = createSignal(homes);
  const [octaves, setOctaves] = createSignal(2);
  const [snap, setSnap] = createSignal(true);
  const [clickChoice, chooseClick] = createSignal<boolean>();
  const [touched, setTouched] = createSignal(false);
  const lane = () => sound().lane;
  const highestBase = () => highest - 12 * octaves();
  const base = createMemo(() => Math.min(bases()[lane()], highestBase()));

  const recorder = createRecorder({
    score,
    gestures,
    transport,
    snap,
    message: session.message,
  });
  const midi = createMidiInput(hear);
  // Drums keep time by themselves. Hold that choice for a whole take, or the
  // first drum recorded would silence the click.
  const beatless = createMemo<boolean>(
    (last) => (recorder.recording() ? last : !hasBeat(score())),
    true,
  );
  const click = () => clickChoice() ?? beatless();
  createEffect(() => transport.click(recorder.recording() && click()));

  let light: Light | undefined,
    pedal = false;
  // Which finger, key or controller holds each pitch.
  const held = new Map<string, number>();
  const sounding = new Map<number, Strike>();

  function press(source: string, pitch: number, velocity: number, at: number) {
    release(source, at);
    end(pitch, at);
    held.set(source, pitch);
    live.strike(lane(), pitch, velocity);
    light?.press(pitch, velocity);
    sounding.set(pitch, { pitch, velocity, at, step: recorder.stepAt(at) });
    setTouched(true);
  }
  function release(source: string, at: number) {
    const pitch = held.get(source);
    if (pitch === undefined) return;
    held.delete(source);
    if (!pedal) settle(pitch, at);
  }
  // Two hands can share a key. It lifts with the last of them.
  function settle(pitch: number, at: number) {
    for (const other of held.values()) if (other === pitch) return;
    if (sounding.has(pitch)) live.lift(lane(), pitch);
    end(pitch, at);
  }
  function end(pitch: number, at: number) {
    const strike = sounding.get(pitch);
    if (!strike) return;
    sounding.delete(pitch);
    light?.release(pitch);
    recorder.keep(strike, at);
  }
  function silence(at = performance.now()) {
    pedal = false;
    held.clear();
    for (const pitch of [...sounding.keys()]) settle(pitch, at);
  }

  function hear(event: MidiEvent, at: number) {
    if (event.type === "pedal") {
      pedal = event.down;
      if (!pedal) for (const pitch of [...sounding.keys()]) settle(pitch, at);
      return;
    }
    const source = "midi " + event.key;
    if (event.type === "off") return release(source, at);
    const pitch = lane() === drumLane ? kitSound(event.key) : event.key;
    if (pitch === undefined || pitch < minPitch || pitch > highest) return;
    if (lane() !== drumLane) setBase(follow(base(), octaves(), pitch));
    press(source, pitch, event.velocity, at);
  }

  const setBase = (next: number) => {
    if (next < lowest || next > highestBase() || next === base()) return;
    setBases(bases().with(lane(), next));
  };
  const shift = (by: number) => {
    if (lane() !== drumLane) setBase(base() + 12 * by);
  };
  function choose(next: Sound) {
    if (recorder.recording() || next === sound()) return;
    silence();
    setSound(next);
  }
  function record() {
    if (!recorder.recording()) return void recorder.start(sound());
    silence();
    recorder.finish();
  }

  function keydown(e: KeyboardEvent) {
    const typing = (e.target as HTMLElement).tagName === "INPUT";
    if (typing || e.key === "Escape" || e.key === "Tab") return;
    if (e.metaKey || e.ctrlKey || e.altKey) {
      // The system keeps the key-up of a shortcut to itself.
      silence();
      if (e.key.toLowerCase() !== "z" || e.shiftKey) return;
      e.preventDefault();
      return session.undo();
    }
    const pitch = pitchFor(e.code, lane(), base());
    if (pitch !== undefined) {
      e.preventDefault();
      if (!e.repeat) press(e.code, pitch, typed, e.timeStamp);
      return;
    }
    const focused = (e.target as HTMLElement).matches("button:focus-visible");
    const action = {
      KeyZ: () => shift(-1),
      KeyX: () => shift(1),
      KeyR: record,
      Space: focused ? undefined : playPause,
    }[e.code];
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) action();
  }
  const keyup = (e: KeyboardEvent) => release(e.code, e.timeStamp);
  const interrupt = () => silence();
  function playPause() {
    if (recorder.recording()) record();
    else transport.toggle();
  }

  function open() {
    if (shown() || session.locked()) return;
    const last = session.focus();
    batch(() => {
      if (last !== undefined) setSound(soundOf(score(), last));
      show(true);
    });
    // Start audio inside the tap, so the first note has nothing to wait for.
    void transport
      .prepare()
      .then(() => live.sound(withSound(score(), sound())))
      .catch(() => session.message("Couldn’t start audio."));
    void midi.start();
    addEventListener("keyup", keyup);
    addEventListener("blur", interrupt);
    document.addEventListener("visibilitychange", interrupt);
  }
  function close() {
    if (!shown()) return;
    silence();
    recorder.finish();
    midi.stop();
    show(false);
    removeEventListener("keyup", keyup);
    removeEventListener("blur", interrupt);
    document.removeEventListener("visibilitychange", interrupt);
  }
  onCleanup(close);

  createEffect(() => {
    if (shown()) live.sound(withSound(score(), sound()));
  });
  // Pausing ends the take. There is no loop left to play into.
  createEffect(
    on(
      transport.playing,
      (playing) => {
        if (!playing && recorder.recording()) record();
      },
      { defer: true },
    ),
  );

  return {
    shown,
    open,
    close,
    sound,
    choose,
    lane,
    base,
    shift,
    canShift: (by: number) =>
      lane() !== drumLane &&
      base() + 12 * by >= lowest &&
      base() + 12 * by <= highestBase(),
    octaves,
    setOctaves,
    snap,
    setSnap,
    click,
    chooseClick,
    touched,
    recording: recorder.recording,
    record,
    playPause,
    press,
    release,
    keydown,
    midi,
    connectLight(next: Light) {
      light = next;
      onCleanup(() => (light = undefined));
    },
  };
}
export type Instrument = ReturnType<typeof createInstrument>;
