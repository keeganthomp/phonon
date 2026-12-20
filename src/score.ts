export type Note = [
  step: number,
  pitch: number,
  length: number,
  velocity?: number,
];
export const dry = () => ({ delay: 0, reverb: 0, filter: 0 });
export type Score = {
  bars: number;
  bpm: number;
  effects: ReturnType<typeof dry>[];
  style: number;
  synth: number;
  levels: number[];
  tracks: Note[][];
};
export const names = ["Keys", "Pads", "Bass", "Drums", "Synth"];
export const pitchedLanes = names.map((_, i) => i).filter((i) => i !== 3);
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
const keys = ["Keys", "Pulse", "Bells"];
const pitches = "C C♯ D D♯ E F F♯ G G♯ A A♯ B".split(" ");
const drumRows = [74, 45, 14, 35, 4, 61, 26];

export function trackName(score: Score, lane: number) {
  if (lane === 0) return keys[score.style];
  if (lane === 4 && score.tracks[lane].length) return synthNames[score.synth];
  return names[lane];
}
export function noteName(lane: number, pitch: number) {
  return lane === 3
    ? kit[pitch - 1]
    : pitches[pitch % 12] + (Math.floor(pitch / 12) - 1);
}
// Percent from the top of the roll. A minimum octave keeps a single
// semitone from looking like a leap. Drums stay on fixed kit rows.
export function pitchScale(lane: number, notes: Note[]) {
  if (lane === 3) return (id: number) => drumRows[id - 1];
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
export const hasMusic = (p: Score) => p.tracks.some((t) => t.length > 0);
export const steps = (p: Score) => p.bars * 16;
// Leave room for the last sung note. An overhang up to one sixteenth
// can be trimmed at the loop boundary without adding a nearly silent bar.
export function phraseBars(last: number, length: number) {
  return Math.min(
    8,
    Math.max(1 + Math.floor(last / 16), Math.ceil((last + length - 1) / 16)),
  );
}

// Find the visible span of a part without changing its notes or its tempo.
export function occupiedBars(notes: Note[], includeTails: boolean) {
  let bars = 1;
  for (const [at, , duration] of notes) {
    bars = Math.max(bars, 1 + Math.floor(at / 16));
    if (includeTails) bars = Math.max(bars, Math.ceil((at + duration) / 16));
  }
  return Math.min(8, bars);
}
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x));
export function emptyScore(): Score {
  return {
    bars: 8,
    bpm: 96,
    style: 0,
    synth: 0,
    levels: [0.86, 0.68, 0.84, 0.79, synthLevel],
    tracks: names.map(() => []),
    effects: names.map(dry),
  };
}

// Older files used a global delay and filter, including on untouched recordings.
// Keep their notes and mix, but start each track with effects bypassed.
export function readScore(value: unknown): Score {
  if (
    value &&
    typeof value === "object" &&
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
export function validate(p: any, previous?: Score): Score {
  // Upgrade complete projects only. Never infer a missing lane during an edit.
  if (
    !previous &&
    p?.synth === undefined &&
    [p?.tracks, p?.levels, p?.effects].every(
      (lanes) => Array.isArray(lanes) && lanes.length === 4,
    )
  )
    p = {
      ...p,
      synth: 0,
      tracks: [...p.tracks, []],
      levels: [...p.levels, synthLevel],
      effects: [...p.effects, dry()],
    };
  // Sessions made before adjustable loops always spanned eight bars.
  const bars = p?.bars === undefined ? 8 : p.bars;
  const inRange = (v: any, a: number, b: number) =>
    Number.isFinite(v) && v >= a && v <= b;
  if (
    !p ||
    !Number.isInteger(bars) ||
    !inRange(bars, 1, 8) ||
    !inRange(p.bpm, 40, 220) ||
    !Array.isArray(p.effects) ||
    p.effects.length !== names.length ||
    !p.effects.every(
      (e: any) =>
        e &&
        Object.keys(e).length === 3 &&
        inRange(e.delay, 0, 1) &&
        inRange(e.filter, 0, 1) &&
        inRange(e.reverb, 0, 1),
    ) ||
    ![0, 1, 2].includes(p.style) ||
    !Number.isInteger(p.synth) ||
    !inRange(p.synth, 0, synthNames.length - 1) ||
    !Array.isArray(p.levels) ||
    p.levels.length !== names.length ||
    !p.levels.every((v: any) => inRange(v, 0, 1.5)) ||
    !Array.isArray(p.tracks) ||
    p.tracks.length !== names.length
  )
    throw Error("Check the tempo and mixer settings. No changes applied.");
  for (let i = 0; i < names.length; i++) {
    const lane = p.tracks[i];
    if (previous && lane === previous.tracks[i] && bars >= previous.bars)
      continue;
    const reject = (reason: string): never => {
      throw Error(`${names[i]} ${reason}. No changes applied.`);
    };
    if (!Array.isArray(lane)) reject("needs a list of notes");
    if (lane.length > 128) reject("exceeds 128 events");
    const seen = new Set<string>();
    for (const note of lane) {
      if (!Array.isArray(note) || (note.length !== 3 && note.length !== 4))
        reject("has an incomplete note");
      const [step, pitch, length, velocity] = note;
      if (
        !Number.isFinite(step) ||
        step < 0 ||
        Math.fround(step) >= bars * 16 ||
        !inRange(length, 0.1, 128)
      )
        reject("has a note outside the loop");
      if (
        !Number.isInteger(pitch) ||
        !inRange(pitch, i === 3 ? 1 : 21, i === 3 ? kit.length : 108)
      )
        reject(
          i === 3 ? "has an unknown kit sound" : "has an out-of-range pitch",
        );
      if (
        note.length === 4 &&
        !(Number.isFinite(velocity) && velocity > 0 && velocity <= 1)
      )
        reject("has an out-of-range accent");
      // Simultaneous voices are valid. Compare at the worklet's precision.
      const key = `${Math.fround(step)}:${pitch}`;
      if (seen.has(key)) reject("has a duplicate note");
      seen.add(key);
    }
  }
  return {
    bars,
    bpm: p.bpm,
    style: p.style,
    synth: p.synth,
    effects: p.effects,
    levels: p.levels,
    tracks: p.tracks,
  };
}
