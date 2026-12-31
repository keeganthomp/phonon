import { clamp, drumLane, kit, maxPitch } from "../score/score.ts";

// The instrument's shape, measured in white keys from its lowest C.
export const lowest = 24;
export const highest = maxPitch;
const octave = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
const sharps = new Set([1, 3, 6, 8, 10]);
const sharpWidth = 0.58;
export const sharpDepth = 0.62;
// Sharps lean away from the middle of their group, as on a real keyboard.
const lean: Record<number, number> = { 1: -0.07, 3: 0.07, 6: -0.09, 10: 0.09 };

export type Key = { pitch: number; x: number; width: number; sharp: boolean };

function pianoKey(pitch: number): Key {
  const tone = pitch % 12;
  const x = 7 * Math.floor((pitch - lowest) / 12) + octave[tone];
  if (!sharps.has(tone)) return { pitch, x, width: 1, sharp: false };
  const center = x + (lean[tone] ?? 0);
  return {
    pitch,
    x: center - sharpWidth / 2,
    width: sharpWidth,
    sharp: true,
  };
}
export const pianoKeys = Array.from({ length: highest - lowest + 1 }, (_, i) =>
  pianoKey(lowest + i),
);
export const drumPads: Key[] = kit.map((_, i) => ({
  pitch: i + 1,
  x: i,
  width: 1,
  sharp: false,
}));
export const keysOf = (lane: number) =>
  lane === drumLane ? drumPads : pianoKeys;
export const whites = pianoKeys.filter((key) => !key.sharp).length;
export const offsetOf = (pitch: number) => pianoKey(pitch).x;

// The key under a point: x in white keys, y from the back edge (0) to the
// front (1). Lower on a key strikes harder.
export function touch(keys: Key[], x: number, y: number) {
  const under = (key: Key) => x >= key.x && x < key.x + key.width;
  const key =
    (y < sharpDepth && keys.find((key) => key.sharp && under(key))) ||
    keys.find((key) => !key.sharp && under(key));
  if (!key) return;
  const depth = clamp(y / (key.sharp ? sharpDepth : 1), 0, 1);
  return { pitch: key.pitch, velocity: 0.45 + 0.55 * depth };
}

// Computer keys by position, so the piano keeps its shape on every layout.
const pianoCodes =
  "KeyA KeyW KeyS KeyE KeyD KeyF KeyT KeyG KeyY KeyH KeyU KeyJ KeyK KeyO KeyL KeyP Semicolon Quote".split(
    " ",
  );
const drumCodes = "KeyA KeyS KeyD KeyF KeyG KeyH KeyJ".split(" ");

export function pitchFor(code: string, lane: number, base: number) {
  const index = (lane === drumLane ? drumCodes : pianoCodes).indexOf(code);
  return index < 0 ? undefined : index + (lane === drumLane ? 1 : base);
}
export const codeFor = (
  pitch: number,
  lane: number,
  base: number,
): string | undefined =>
  lane === drumLane ? drumCodes[pitch - 1] : pianoCodes[pitch - base];

// Move by whole octaves until a pitch is in view.
export function follow(base: number, octaves: number, pitch: number) {
  while (pitch < base && base - 12 >= lowest) base -= 12;
  while (pitch > base + 12 * octaves && base + 12 * (octaves + 1) <= highest)
    base += 12;
  return base;
}
