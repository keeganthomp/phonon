export type Note = [
  step: number,
  pitch: number,
  length: number,
  velocity?: number,
];
export const dry = () => ({ delay: 0, reverb: 0, filter: 0 });
export type Score = {
  bpm: number;
  effects: ReturnType<typeof dry>[];
  style: number;
  levels: number[];
  tracks: Note[][];
};
export const names = ["Keys", "Pads", "Bass", "Drums"];
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x));
export function emptyScore(): Score {
  return {
    bpm: 96,
    style: 0,
    levels: [0.86, 0.68, 0.84, 0.79],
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
    "bright" in value
  )
    return validate({ ...value, effects: names.map(dry) });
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
  const inRange = (v: any, a: number, b: number) =>
    Number.isFinite(v) && v >= a && v <= b;
  if (
    !p ||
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
    !Array.isArray(p.levels) ||
    p.levels.length !== 4 ||
    !p.levels.every((v: any) => inRange(v, 0, 1.5)) ||
    !Array.isArray(p.tracks) ||
    p.tracks.length !== names.length
  )
    throw Error("Check the tempo and mixer settings. No changes applied.");
  for (let i = 0; i < names.length; i++) {
    const lane = p.tracks[i];
    if (previous && lane === previous.tracks[i]) continue;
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
        Math.fround(step) >= 128 ||
        !inRange(length, 0.1, 128)
      )
        reject("has a note outside the loop");
      if (
        !Number.isInteger(pitch) ||
        !inRange(pitch, i === 3 ? 1 : 21, i === 3 ? 3 : 108)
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
    bpm: p.bpm,
    style: p.style,
    effects: p.effects,
    levels: p.levels,
    tracks: p.tracks,
  };
}
