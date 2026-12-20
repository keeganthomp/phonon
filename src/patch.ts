import { type Score, dry, validate } from "./score.ts";

export const instructions = `Interpret the user's musical intent using only these studio tools. Return one compact JSON object. Keep all unmentioned tracks and controls unchanged. Do not add decoration or extra instruments. Return {} when unclear.
For playback commands use {"transport":"play"} with play, pause, stop, rewind, undo or redo.
For score edits return only changed fields. bpm 40–220, style (keys only, 0 piano, 1 synth, 2 bells), levels and tracks. Changing tempo keeps note positions. Levels range from 0 to 1.5. Tracks and levels are objects keyed by index. 0 keys, 1 pads, 2 bass, 3 drums. Example {"levels":{"1":0,"2":0.8}}.
Replace a track with [start,pitch,length,velocity] events. Start and length are in sixteenth notes, 4/4, 16 steps per bar. Keep fractional starts and accents. Use at most 128 unique starts in [0,128), lengths 0.1–128, optional velocity above 0 and at most 1. Integer MIDI 21–108 or drum ID 1 kick, 2 snare, 3 hat. Example {"tracks":{"2":[[0,36,3,1],[6,43,2,0.7]]}}. An empty array clears a lane.
New music is always dry. Only for an explicit follow-up effect request on existing tracks, return a separate effects-only object like {"effects":{"0":{"reverb":0.18}}}. No master effects. Each track supports delay, reverb and filter (low-pass amount), all 0–1. Zero bypasses that processor. To dry a track set all three to 0. Never add effects for a genre, mood or performance.`;

const fields = new Set(["bpm", "style", "levels", "tracks"]);
const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function invalid(): never {
  throw Error("Invalid model edit. No changes applied.");
}
function laneIndex(key: string) {
  if (!/^[0-3]$/.test(key)) invalid();
  return Number(key);
}

function expand(value: unknown, previous: unknown[]) {
  if (Array.isArray(value)) return value;
  if (!isMap(value)) invalid();
  const lanes = previous.slice();
  for (const [index, replacement] of Object.entries(value))
    lanes[laneIndex(index)] = replacement;
  return lanes;
}

export function parseReply(raw: unknown) {
  let patch = raw;
  if (typeof raw === "string") {
    try {
      const text = raw.trim();
      const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
      patch = JSON.parse(fenced?.[1] ?? text);
    } catch {
      throw Error("Model returned invalid JSON. No changes applied.");
    }
  }
  if (!isMap(patch)) invalid();
  return patch;
}

export function applyPatch(score: Score, raw: unknown): Score {
  const patch = parseReply(raw);
  if (Object.hasOwn(patch, "effects")) {
    if (Object.keys(patch).length !== 1 || !isMap(patch.effects)) invalid();
    const effects = score.effects.slice();
    for (const [key, change] of Object.entries(patch.effects)) {
      const i = laneIndex(key);
      if (!score.tracks[i].length || !isMap(change)) invalid();
      effects[i] = { ...effects[i], ...change };
    }
    return validate({ ...score, effects }, score);
  }
  if (Object.keys(patch).some((k) => !fields.has(k))) invalid();
  const next = { ...score, ...patch };
  for (const key of ["levels", "tracks"] as const)
    if (Object.hasOwn(patch, key))
      Object.assign(next, { [key]: expand(patch[key], score[key]) });
  const result = validate(next, score);
  if (result.tracks !== score.tracks)
    result.effects = result.effects.map((fx, i) =>
      !result.tracks[i].length || !score.tracks[i].length ? dry() : fx,
    );
  return result;
}
