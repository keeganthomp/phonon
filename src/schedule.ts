import type { Note, Score } from "./score.ts";

// Rust reads up to 128 sorted [step, pitch, length, velocity] events per lane.
// Only changed lanes cross the real-time boundary. The worklet owns its grid.
const laneSize = 128 * 4;
export function changes(next: Score, previous?: Score) {
  const patches: { offset: number; values: Float32Array }[] = [];
  next.tracks.forEach((lane, i) => {
    if (lane === previous?.tracks[i]) return;
    const values = new Float32Array(laneSize);
    let cursor = 0;
    for (const [step, note, length, velocity = 1] of lane.toSorted(
      (a, b) => a[0] - b[0],
    )) {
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
export function mix(score: Score, previous?: Score) {
  return score.effects.map(({ delay, reverb, filter }, i) => [
    score.tracks[i].length ? score.levels[i] : 0,
    delay,
    reverb,
    filter,
    previous && previous.tracks[i] !== score.tracks[i] ? 1 : 0,
  ]);
}
export function reuseLanes(prev: Score, next: Score) {
  const equal = (a: Note[], b: Note[]) =>
    a === b ||
    (a.length === b.length &&
      a.every(
        ([s, n, d, v = 1], i) =>
          s === b[i][0] &&
          n === b[i][1] &&
          d === b[i][2] &&
          v === (b[i][3] ?? 1),
      ));
  const tracks = next.tracks.map((lane, i) =>
    equal(lane, prev.tracks[i]) ? prev.tracks[i] : lane,
  );
  const effects = next.effects.map((fx, i) => {
    const last = prev.effects[i];
    return fx.delay === last.delay &&
      fx.reverb === last.reverb &&
      fx.filter === last.filter
      ? last
      : fx;
  });
  if (
    prev.bars === next.bars &&
    prev.bpm === next.bpm &&
    prev.style === next.style &&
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
type State = { score: Score; play: boolean; seek?: number };
type Update = {
  patches: ReturnType<typeof changes>;
  mix: ReturnType<typeof mix>;
  p: Pick<Score, "bpm" | "style" | "bars">;
  play: boolean;
  seek?: number;
};
// Scope this queue to one audio context. If UI edits outrun the audio thread,
// retain only the newest state and any outstanding seek.
export function schedule(post: (message: Update) => void) {
  let previous: Score | undefined,
    inFlight = false,
    pending: State | undefined;
  function flush() {
    if (inFlight || !pending) return;
    const { score, play, seek } = pending;
    const { bpm, style, bars } = score;
    pending = undefined;
    inFlight = true;
    post({
      p: { bpm, style, bars },
      mix: mix(score, previous),
      play,
      seek,
      patches: changes(score, previous),
    });
    previous = score;
  }
  return {
    submit(score: Score, play: boolean, seek?: number) {
      pending = { score, play, seek: seek ?? pending?.seek };
      flush();
    },
    acknowledge() {
      inFlight = false;
      flush();
    },
  };
}
