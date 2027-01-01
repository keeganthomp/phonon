import { createMemo, createSignal, type Accessor } from "solid-js";
import { init, outputDelay, update } from "../audio/audio.ts";
import { withClick } from "../keyboard/sounds.ts";
import type { OnSound } from "../model/latency.ts";
import {
  names,
  steps,
  toSteps,
  type Note,
  type Score,
} from "../score/score.ts";

// The loop position heard at a given time. The run changes whenever playback
// jumps, stops or changes speed, so a phrase never mixes two timelines.
export type Playhead = { step: number; run: number };

// Notes to play in place of a score's own, for as long as it stays the same.
export type Cue = { of: Score; tracks: Note[][] };
const sameMusic = (a: Score, b: Score) =>
  a.bpm === b.bpm &&
  a.bars === b.bars &&
  a.tracks.every((notes, i) => notes === b.tracks[i]);

// The transport: what plays, from where, and what is being heard right now.
export function createPlayer(score: Accessor<Score>) {
  const [playing, play] = createSignal(false);
  const [position, setPosition] = createSignal(0);
  const [loop, setLoop] = createSignal(true);
  const [clicking, setClicking] = createSignal(false);
  const [queued, cue] = createSignal<Cue>();
  const cued = createMemo(() => {
    const next = queued();
    return next && sameMusic(next.of, score()) ? next : undefined;
  });
  const audible = createMemo(() => {
    const tracks = cued()?.tracks;
    const heard = tracks ? { ...score(), tracks } : score();
    return clicking() ? withClick(heard) : heard;
  });
  // The loudest each track has been since it was last drawn.
  const peaks = new Float32Array(names.length);
  let run = 0,
    sampled = 0,
    started = false;

  function sync(at?: number, onSound?: OnSound) {
    update(audible(), playing(), at, loop(), onSound);
  }
  function jump(step = 0, onSound?: OnSound) {
    run++;
    sampled = performance.now();
    peaks.fill(0);
    cue(undefined);
    setPosition(step);
    sync(step, onSound);
  }
  // Starting and pausing reach the engine with the next sync or jump.
  function start() {
    started = true;
    play(true);
  }
  function restart() {
    start();
    jump();
  }
  function stop() {
    play(false);
    jump();
  }
  // Unlock audio. Call it inside the gesture that asked for sound.
  const prepare = () =>
    init((meter) => {
      if (!playing()) return;
      if (!meter) return stop();
      sampled = performance.now();
      for (let i = 0; i < names.length; i++)
        peaks[i] = Math.max(peaks[i], meter[i + 1]);
      setPosition(meter[0]);
    });
  async function toggle() {
    await prepare();
    sampled = performance.now();
    run++;
    play(!playing());
    const fromTop = playing() && position() === 0;
    sync(!started || fromTop ? position() : undefined);
    started = true;
  }
  // The step leaving the speakers at a moment in performance time.
  const heard = (at: number) =>
    position() + toSteps(at - sampled - outputDelay(), score().bpm);

  return {
    playing,
    position,
    loop,
    peaks,
    prepare,
    sync,
    jump,
    start,
    restart,
    stop,
    toggle,
    heard,
    // The step to draw. Meters arrive in blocks, so advance between them.
    playhead() {
      const elapsed = playing()
        ? Math.max(0, Math.min(35, performance.now() - sampled))
        : 0;
      return Math.min(
        steps(score()),
        position() + toSteps(elapsed, score().bpm),
      );
    },
    clock(at: number): Playhead | undefined {
      if (playing()) return { step: heard(at), run };
    },
    pause: () => play(false),
    cued,
    // Without an argument, the score plays as written again.
    cue(next?: Cue) {
      cue(next);
      if (!next) sync();
    },
    // A new tempo or length breaks the current pass of the loop.
    breakRun: () => void run++,
    repeat(value: boolean) {
      setLoop(value);
      sync();
    },
    // Join the loop where it is, or start it from the top.
    roll() {
      setLoop(true);
      if (playing()) sync();
      else restart();
    },
    click(on: boolean) {
      if (on === clicking()) return;
      setClicking(on);
      sync();
    },
  };
}
export type Player = ReturnType<typeof createPlayer>;
