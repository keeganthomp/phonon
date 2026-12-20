import { type Note, type Score, dry, validate } from "./score.ts";

// Increment when an older tab cannot safely apply a new score or reply.
export const protocolVersion = "2";
export const periods = [16, 32, 64];
export const transportCommands = [
  "play",
  "pause",
  "stop",
  "rewind",
  "undo",
  "redo",
];

export const editRules = `Change only requested fields. bpm 40–220. style for Keys: 0 piano, 1 synth, 2 bells. levels 0–1.5. Index tracks and levels by 0 Keys, 1 Pads, 2 Bass, 3 Drums. Example {"levels":{"1":0,"2":0.8}}.
Replace only changed lanes with [start,pitch,length,velocity] events in sixteenth notes. 4/4, 16 steps per bar, 8 bars. Start 0 to under 128, length 0.1–128, optional velocity above 0 to 1. Keep fractional starts and accents. Integer MIDI 21–108 for pitched tracks. Drums use ONLY 1 kick, 2 snare, 3 hat. Chords and different drum sounds can share a start. No duplicate pitch at the same start. [] clears a lane.
For a loop, write the shortest pattern ONCE and set repeat to its length in steps (16, 32 or 64). This tiles changed tracks through bar eight. At most 128 events per lane after repeating. Example {"tracks":{"3":[[0,1,1],[0,3,1],[4,2,1],[8,1,1],[12,2,1]]},"repeat":16}. Omit repeat for a one-off phrase.
New music is dry. Only for an explicit follow-up effect request on existing tracks, send a separate effects-only edit like {"effects":{"0":{"reverb":0.18}}}. delay, reverb and filter (low-pass amount) are each 0–1. Zero bypasses. Never infer effects from mood or genre.`;

export const instructions = `Return one compact JSON object. No extra parts or decoration. Use {} if unclear. For playback return {"transport":"play"} with ${transportCommands.join(", ")}. For a musical change return the edit itself.
${editRules}`;

const fields = new Set(["bpm", "style", "levels", "tracks", "repeat"]);
const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function invalid(): never {
  throw Error("The model mixed up the controls. No changes applied.");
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
      throw Error("The model sent an unreadable edit. No changes applied.");
    }
  }
  if (!isMap(patch)) invalid();
  return patch;
}

// Only expand a pattern when the model explicitly requested repetition.
// Every source event has already passed normal score validation.
function tile(notes: Note[], period: number): Note[] {
  if (notes.length > period || notes.some(([at]) => at >= period))
    throw Error("That pattern is too dense or too long. No changes applied.");
  const result = notes.slice();
  for (let offset = period; offset < 128; offset += period)
    for (const [at, ...rest] of notes) result.push([at + offset, ...rest]);
  return result;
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
  if (Object.hasOwn(patch, "repeat")) {
    const period = patch.repeat;
    if (
      typeof period !== "number" ||
      !periods.includes(period) ||
      !patch.tracks
    )
      invalid();
    result.tracks = result.tracks.map((notes, i) =>
      notes === score.tracks[i] ? notes : tile(notes, period),
    );
    // A valid fractional attack can round onto the next bar after tiling.
    validate(result, score);
  }
  if (result.tracks !== score.tracks)
    result.effects = result.effects.map((fx, i) =>
      !result.tracks[i].length || !score.tracks[i].length ? dry() : fx,
    );
  return result;
}
