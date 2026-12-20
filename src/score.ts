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
    p.tracks.length !== 4 ||
    !p.tracks.every(
      (t: any, k: number) =>
        (previous && t === previous.tracks[k]) ||
        (Array.isArray(t) &&
          t.length <= 128 &&
          t.every(
            (a: any) =>
              Array.isArray(a) &&
              (a.length === 3 ||
                (a.length === 4 &&
                  Number.isFinite(a[3]) &&
                  a[3] > 0 &&
                  a[3] <= 1)) &&
              Number.isFinite(a[0]) &&
              a[0] >= 0 &&
              a[0] < 128 &&
              Number.isInteger(a[1]) &&
              inRange(a[1], k === 3 ? 1 : 21, k === 3 ? 3 : 108) &&
              inRange(a[2], 0.1, 128),
          ) &&
          new Set(t.map((n: any) => n[0])).size === t.length),
    )
  )
    throw Error("Invalid score. No changes applied.");
  return {
    bpm: p.bpm,
    style: p.style,
    effects: p.effects,
    levels: p.levels,
    tracks: p.tracks,
  };
}
