import { effectIds } from "../score/effects.ts";
import { finished, finishes } from "../score/finish.ts";
import type { OnSound } from "../model/latency.ts";
import {
  emptyScore,
  hasMusic,
  byTime,
  drumLane,
  maxEvents,
  synthLane,
  type Note,
  type Score,
} from "../score/score.ts";

// Rust reads up to 128 sorted [step, pitch, length, velocity] events per lane.
// Only changed lanes cross the real-time boundary. The worklet owns its grid.
const laneSize = maxEvents * 4;
export function changes(next: Score, previous?: Score) {
  const patches: { offset: number; values: Float32Array }[] = [];
  next.tracks.forEach((lane, i) => {
    if (lane === previous?.tracks[i]) return;
    const values = new Float32Array(laneSize);
    let cursor = 0;
    for (const [step, note, length, velocity = 1] of lane.toSorted(byTime)) {
      values[cursor++] = step;
      values[cursor++] = note;
      values[cursor++] = length;
      values[cursor++] = velocity;
    }
    patches.push({ offset: i * laneSize, values });
  });
  return patches;
}
export function grid(score: Score) {
  const values = new Float32Array(laneSize * score.tracks.length);
  for (const patch of changes(score)) values.set(patch.values, patch.offset);
  return values;
}
const inserts = effectIds.slice(3);
// One lane's level and effects, in the order of the engine's arguments.
function channel(score: Score, lane: number, level: number, replaced = false) {
  const effects = finished(score.finish, lane, score.effects[lane]);
  const { delay, reverb, filter } = effects;
  return [
    level,
    delay,
    reverb,
    filter,
    +replaced,
    ...inserts.map((id) => effects[id] ?? 0),
  ];
}
export const mix = (score: Score, previous?: Score) =>
  score.tracks.map((notes, i) =>
    channel(
      score,
      i,
      notes.length ? score.levels[i] : 0,
      !!previous && previous.tracks[i] !== notes,
    ),
  );
// The settings of the whole mix, in the order of the engine's arguments.
export function master(score: Score) {
  const { duck, glue, tape, space, lift } = finishes[score.finish].master;
  return [duck, glue, tape, space, lift];
}
// A player hears every sound, even on an empty or muted track.
const { levels: openLevels } = emptyScore();
export const liveMix = (score: Score) =>
  openLevels.map((level, i) => channel(score, i, score.levels[i] || level));
function timbreChanged(before: Score, after: Score, lane: number) {
  return (
    (lane === 0 && before.style !== after.style) ||
    (lane === synthLane && before.synth !== after.synth)
  );
}
export function partChanged(before: Score, after: Score, lane: number) {
  return (
    before.tracks[lane] !== after.tracks[lane] ||
    timbreChanged(before, after, lane)
  );
}
function sameNote([s, n, d, v = 1]: Note, b: Note) {
  return s === b[0] && n === b[1] && d === b[2] && v === (b[3] ?? 1);
}

// Live edits join the current loop if any changed note can be heard in it.
// The engine picks up a new sustain, but timbre alone waits for note-on.
export function auditionEdit(
  before: Score,
  after: Score,
  playing: boolean,
  position: number,
) {
  const live = playing && hasMusic(before);
  let changed = false;
  for (const [i, lane] of after.tracks.entries()) {
    if (!partChanged(before, after, i)) continue;
    const timbre = timbreChanged(before, after, i);
    for (const note of lane) {
      const same =
        lane === before.tracks[i] ||
        before.tracks[i].some((old) => sameNote(note, old));
      if (same && !timbre) continue;
      if (!live) return true;
      const [at, , duration] = note;
      if (
        at >= position ||
        (!same && i !== drumLane && at + duration > position)
      )
        return false;
      changed = true;
    }
  }
  return changed;
}
export function reuseLanes(prev: Score, next: Score) {
  const equal = (a: Note[], b: Note[]) =>
    a === b ||
    (a.length === b.length && a.every((note, i) => sameNote(note, b[i])));
  const tracks = next.tracks.map((lane, i) =>
    equal(lane, prev.tracks[i]) ? prev.tracks[i] : lane,
  );
  const effects = next.effects.map((fx, i) => {
    const last = prev.effects[i];
    return effectIds.every((id) => (fx[id] ?? 0) === (last[id] ?? 0))
      ? last
      : fx;
  });
  if (
    prev.bars === next.bars &&
    prev.bpm === next.bpm &&
    prev.style === next.style &&
    prev.synth === next.synth &&
    prev.finish === next.finish &&
    tracks.every(
      (t, i) =>
        t === prev.tracks[i] &&
        prev.levels[i] === next.levels[i] &&
        effects[i] === prev.effects[i],
    )
  )
    return prev;
  return { ...next, tracks, effects };
}
type State = { score: Score; play: boolean; seek?: number; loop: boolean };
type Update = {
  patches: ReturnType<typeof changes>;
  mix: ReturnType<typeof mix>;
  master: ReturnType<typeof master>;
  p: Pick<Score, "bpm" | "style" | "bars" | "synth">;
  play: boolean;
  seek?: number;
  loop: boolean;
  onset: boolean;
};
// Project an audio frame onto the same clock as mic capture. At startup the
// device timestamp can still be zero, so fall back to the render clock.
export function outputTime(ctx: AudioContext, seconds: number) {
  const stamp = ctx.getOutputTimestamp?.();
  if (stamp?.performanceTime && stamp.contextTime !== undefined)
    return stamp.performanceTime + (seconds - stamp.contextTime) * 1000;
  const delay = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
  return performance.now() + (seconds - ctx.currentTime + delay) * 1000;
}

// Scope this queue to one audio context. If UI edits outrun the audio thread,
// retain only the newest state and any outstanding seek.
export function schedule(post: (message: Update) => void) {
  let applied: State | undefined,
    inFlight: State | undefined,
    pending: State | undefined,
    report: OnSound | undefined;
  function flush() {
    if (inFlight || !pending) return;
    const previous = applied?.score;
    const { score, play, seek, loop } = pending;
    const { bpm, style, bars, synth } = score;
    inFlight = pending;
    pending = undefined;
    post({
      p: { bpm, style, bars, synth },
      mix: mix(score, previous),
      master: master(score),
      play,
      seek,
      loop,
      onset: !!report,
      patches: changes(score, previous),
    });
  }
  // Acknowledgements and playback events share one FIFO port. A meter or
  // end notice ahead of a pending transport change belongs to the old clock.
  function moved(next?: State) {
    return (
      next &&
      (next.seek !== undefined ||
        next.play !== applied?.play ||
        next.loop !== applied?.loop)
    );
  }
  return {
    submit(
      score: Score,
      play: boolean,
      seek?: number,
      loop = true,
      onSound?: OnSound,
    ) {
      report = play && seek === 0 ? onSound : undefined;
      pending = { score, play, seek: seek ?? pending?.seek, loop };
      flush();
    },
    sounded(atMs: number) {
      // A new score may already be queued when the old onset arrives.
      if (inFlight || pending) return;
      const done = report;
      report = undefined;
      done?.(atMs);
    },
    acknowledge() {
      if (!inFlight) return;
      applied = inFlight;
      inFlight = undefined;
      flush();
    },
    current() {
      return !moved(inFlight) && !moved(pending);
    },
  };
}
