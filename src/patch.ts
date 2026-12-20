import { type Score, validate } from "./score.ts";

export const instructions = `Produce the requested edit to the supplied score. Return one compact JSON object with only changed fields. Preserve untouched parts, rhythm and harmonic context. Develop new patterns over the eight bars, with a natural loop back to bar one.
Allowed fields are bpm (40–220), wet (echo 0–1), bright (0.03–1), style (keys only, 0 piano, 1 synth, 2 bells), levels and tracks. Apply relative tempo changes proportionally to the current bpm. Leave note positions unchanged for tempo changes.
For levels and tracks, return only changed lanes keyed by index. 0 keys, 1 pads, 2 bass, 3 drums. Levels range from 0 to 1.5. Mute with level 0. Example {"levels":{"1":0,"2":0.8}}.
Each changed track replaces its whole lane with an array of [start,pitch,length] events. 4/4, 16 steps per bar. Start is in steps, 0 inclusive to 128 exclusive. Preserve fractional starts and optional fourth field velocity (0–1, excluding zero). Sort by start, maximum 128 unique starts per lane. Length 0.1–128 steps. Use integer MIDI 21–108, or for drums 1 kick, 2 snare, 3 hi-hat. Pads automatically layer a fifth and a ninth above each root. Example {"tracks":{"2":[[0,36,3],[6,43,2]]}}. An empty lane clears its notes. Return {} if the request cannot be represented.`;

const fields = new Set(["bpm", "wet", "bright", "style", "levels", "tracks"]);
const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function expand(value: unknown, previous: unknown[]) {
  if (Array.isArray(value)) return value;
  if (!isMap(value)) throw Error("Invalid lane edit. No changes applied.");
  const lanes = previous.slice();
  for (const [index, replacement] of Object.entries(value)) {
    if (!/^[0-3]$/.test(index))
      throw Error("Invalid lane index. No changes applied.");
    lanes[Number(index)] = replacement;
  }
  return lanes;
}

export function parseReply(raw: string) {
  let patch: unknown;
  try {
    const text = raw.trim();
    const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    patch = JSON.parse(fenced?.[1] ?? text);
  } catch {
    throw Error("Model returned invalid JSON. No changes applied.");
  }
  if (!isMap(patch))
    throw Error("Unexpected score format. No changes applied.");
  return patch;
}

export function applyPatch(score: Score, raw: unknown): Score {
  const patch = typeof raw === "string" ? parseReply(raw) : raw;
  if (!isMap(patch))
    throw Error("Unexpected score format. No changes applied.");
  if (Object.keys(patch).some((k) => !fields.has(k)))
    throw Error("Unexpected score format. No changes applied.");
  for (const key of ["levels", "tracks"] as const)
    if (Object.hasOwn(patch, key)) patch[key] = expand(patch[key], score[key]);
  return validate({ ...score, ...patch }, score);
}
