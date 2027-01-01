import { isIndex, isMap, within } from "./command.ts";
import { dry, validRack } from "./effects.ts";
import { finishes } from "./finish.ts";
export { dry };
export type Note = [
  step: number,
  pitch: number,
  length: number,
  velocity?: number,
];
export type Score = {
  bars: number;
  bpm: number;
  effects: ReturnType<typeof dry>[];
  style: number;
  synth: number;
  finish: number;
  levels: number[];
  tracks: Note[][];
};
export const names = ["Keys", "Pads", "Bass", "Drums", "Synth"];
export const drumLane = 3;
export const synthLane = 4;
export const pitchedLanes = names
  .map((_, i) => i)
  .filter((i) => i !== drumLane);

// Time runs in sixteenth steps, 16 to a bar. These bounds hold for every score,
// whoever wrote it.
export const barSteps = 16;
export const maxBars = 8;
export const maxSteps = maxBars * barSteps;
export const maxEvents = 128;
export const minLength = 0.1;
export const minBpm = 40;
export const maxBpm = 220;
export const minPitch = 21;
export const maxPitch = 108;
export const maxLevel = 1.5;
export const toSteps = (ms: number, bpm: number) => (ms * bpm) / 15000;
export const toMs = (step: number, bpm: number) => (15000 * step) / bpm;
export const toSeconds = (step: number, bpm: number) => (step * 15) / bpm;
export const synthNames = ["Lead", "Pluck", "Brass"];
const synthLevel = 0.73;
export const kit = [
  "kick",
  "snare",
  "closed hat",
  "clap",
  "open hat",
  "low tom",
  "rimshot",
];
export const keyNames = ["Keys", "Pulse", "Bells"];
export const pitches = "C C♯ D D♯ E F F♯ G G♯ A A♯ B".split(" ");
const drumRows = [74, 45, 14, 35, 4, 61, 26];

export function trackName(score: Score, lane: number) {
  if (lane === 0) return keyNames[score.style];
  if (lane === synthLane && score.tracks[lane].length)
    return synthNames[score.synth];
  return names[lane];
}
export function noteName(lane: number, pitch: number) {
  return lane === drumLane
    ? kit[pitch - 1]
    : pitches[pitch % 12] + (Math.floor(pitch / 12) - 1);
}
// Percent from the top of the roll. A minimum octave keeps a single
// semitone from looking like a leap. Drums stay on fixed kit rows.
export function pitchScale(lane: number, notes: Note[]) {
  if (lane === drumLane) return (id: number) => drumRows[id - 1];
  let low = notes[0]?.[1] ?? 60,
    high = low;
  for (const [, pitch] of notes) {
    low = Math.min(low, pitch);
    high = Math.max(high, pitch);
  }
  const center = (high + low) / 2;
  const scale = 64 / Math.max(12, high - low);
  return (pitch: number) => 43 + (center - pitch) * scale;
}
export const hasMusic = (p: Pick<Score, "tracks">) =>
  p.tracks.some((t) => t.length > 0);
export const steps = (p: Score) => p.bars * barSteps;
export const activeLanes = ({ tracks }: Pick<Score, "tracks">) =>
  tracks.flatMap((notes, i) => (notes.length ? [i] : []));
type Timed = readonly [at: number, ...rest: unknown[]];
export const byTime = (a: Timed, b: Timed) => a[0] - b[0];
// Leave room for the last sung note. An overhang up to one sixteenth
// can be trimmed at the loop boundary without adding a nearly silent bar.
export function phraseBars(last: number, length: number) {
  return Math.min(
    maxBars,
    Math.max(
      1 + Math.floor(last / barSteps),
      Math.ceil((last + length - 1) / barSteps),
    ),
  );
}

// Find the visible span of a part without changing its notes or its tempo.
export function occupiedBars(notes: Note[], includeTails: boolean) {
  let bars = 1;
  for (const [at, , duration] of notes) {
    bars = Math.max(bars, 1 + Math.floor(at / barSteps));
    if (includeTails)
      bars = Math.max(bars, Math.ceil((at + duration) / barSteps));
  }
  return Math.min(maxBars, bars);
}
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x));
export function emptyScore(): Score {
  return {
    bars: maxBars,
    bpm: 96,
    style: 0,
    synth: 0,
    finish: 0,
    levels: [0.86, 0.68, 0.84, 0.79, synthLevel],
    tracks: names.map(() => []),
    effects: names.map(dry),
  };
}

// Older files used a global delay and filter, including on untouched recordings.
// Keep their notes and mix, but start each track with effects bypassed.
export function readScore(value: unknown): Score {
  if (
    isMap(value) &&
    !("effects" in value) &&
    "wet" in value &&
    "bright" in value &&
    "tracks" in value &&
    Array.isArray(value.tracks)
  )
    return validate({ ...value, effects: value.tracks.map(dry) });
  return validate(value);
}
// Lanes are immutable once submitted. Only copy the arrays an edit replaces.
export function draft(p: Score): Score {
  return {
    ...p,
    tracks: p.tracks.slice(),
    levels: p.levels.slice(),
    effects: p.effects.slice(),
  };
}

const isMixer = (value: unknown, size = names.length): value is unknown[] =>
  Array.isArray(value) && value.length === size;

// Upgrade complete projects only. Never infer a missing lane during an edit.
function upgrade(value: unknown) {
  if (!isMap(value) || value.synth !== undefined) return value;
  const { tracks, levels, effects } = value;
  if (!isMixer(tracks, 4) || !isMixer(levels, 4) || !isMixer(effects, 4))
    return value;
  return {
    ...value,
    synth: 0,
    tracks: [...tracks, []],
    levels: [...levels, synthLevel],
    effects: [...effects, dry()],
  };
}

function checkLane(notes: unknown, lane: number, bars: number) {
  const reject = (reason: string) =>
    Error(`${names[lane]} ${reason}. No changes applied.`);
  if (!Array.isArray(notes)) throw reject("needs a list of notes");
  if (notes.length > maxEvents) throw reject(`exceeds ${maxEvents} events`);
  const drums = lane === drumLane;
  const seen = new Set<string>();
  for (const note of notes) {
    if (!Array.isArray(note) || (note.length !== 3 && note.length !== 4))
      throw reject("has an incomplete note");
    const [step, pitch, length, velocity]: unknown[] = note;
    if (
      !within(step, 0, maxSteps) ||
      Math.fround(step) >= bars * barSteps ||
      !within(length, minLength, maxSteps)
    )
      throw reject("has a note outside the loop");
    if (
      !Number.isInteger(pitch) ||
      !within(pitch, drums ? 1 : minPitch, drums ? kit.length : maxPitch)
    )
      throw reject(
        drums ? "has an unknown kit sound" : "has an out-of-range pitch",
      );
    if (note.length === 4 && !(within(velocity, 0, 1) && velocity > 0))
      throw reject("has an out-of-range accent");
    // Simultaneous voices are valid. Compare at the worklet's precision.
    const key = `${Math.fround(step)}:${pitch}`;
    if (seen.has(key)) throw reject("has a duplicate note");
    seen.add(key);
  }
}

export function validate(value: unknown, previous?: Score): Score {
  const score = previous ? value : upgrade(value);
  const fail = () =>
    Error("Check the tempo and mixer settings. No changes applied.");
  if (!isMap(score)) throw fail();
  // Sessions made before adjustable loops always spanned eight bars.
  // The ones made before finishes get the default.
  const {
    bars = maxBars,
    bpm,
    style,
    synth,
    finish = 0,
    effects,
    levels,
    tracks,
  } = score;
  if (
    !Number.isInteger(bars) ||
    !within(bars, 1, maxBars) ||
    !within(bpm, minBpm, maxBpm) ||
    !isMixer(effects) ||
    !effects.every(validRack) ||
    !isIndex(style, keyNames.length) ||
    !isIndex(synth, synthNames.length) ||
    !isIndex(finish, finishes.length) ||
    !isMixer(levels) ||
    !levels.every((level) => within(level, 0, maxLevel)) ||
    !isMixer(tracks)
  )
    throw fail();
  tracks.forEach((notes, lane) => {
    const kept = previous && notes === previous.tracks[lane];
    if (!kept || bars < previous.bars) checkLane(notes, lane, bars);
  });
  // Return the same array. Edits compare it to see whether any notes changed.
  return {
    bars,
    bpm,
    style,
    synth,
    finish,
    effects,
    levels,
    tracks: tracks as Note[][],
  };
}
