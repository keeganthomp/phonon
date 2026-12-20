import {
  type Score,
  dry,
  validate,
  kit,
  steps,
  occupiedBars,
  hasMusic,
} from "./score.ts";

// Increment when an older tab cannot safely apply a new score or reply.
export const protocolVersion = "3";
export const periods = [16, 32, 64];
export const transportCommands = [
  "play",
  "pause",
  "stop",
  "rewind",
  "undo",
  "redo",
];

export const drumMap = kit.map((name, i) => `${i + 1} ${name}`).join(", ");
export const editRules = `Change only requested fields. bpm 40–220. style for Keys: 0 piano, 1 synth, 2 bells. levels 0–1.5. Index tracks and levels by 0 Keys, 1 Pads, 2 Bass, 3 Drums. Example {"levels":{"1":0,"2":0.8}}.
Replace only changed lanes with [start,pitch,length,velocity] events in sixteenth notes. 4/4, 16 steps per bar. For the first music set bars to the musical loop length (1–8, usually 1 or 2). Keep later parts locked to the existing loop unless asked to extend it. Start 0 to under bars*16, length 0.1–128, optional velocity above 0 to 1. Keep fractional starts and accents. Integer MIDI 21–108 for pitched tracks. Drums use ONLY ${drumMap}. Chords and different drum sounds can share a start. No duplicate pitch at the same start. [] clears a lane.
For a loop, write the shortest pattern ONCE and set repeat to its length in steps (16, 32 or 64). This tiles changed tracks through the active loop. At most 128 events per lane after repeating. Example {"bars":2,"tracks":{"3":[[0,1,1],[0,3,1],[4,2,1],[8,1,1],[12,2,1]]},"repeat":16}. Omit repeat for a one-off phrase.
New music is dry. Only for an explicit follow-up effect request on existing tracks, send a separate effects-only edit like {"effects":{"0":{"reverb":0.18}}}. delay, reverb and filter (low-pass amount) are each 0–1. Zero bypasses. Never infer effects from mood or genre.`;

export const instructions = `Return one compact JSON object. No extra parts or decoration. Use {} if unclear. For playback return {"transport":"play"} with ${transportCommands.join(", ")}. For a musical change return the edit itself.
${editRules}`;

const fields = new Set(["bars", "bpm", "style", "levels", "tracks", "repeat"]);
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

// Loop at the period the model selected. When extending an arrangement,
// carry its untouched parts forward from the previous downbeat.
export function arrange(before: Score, result: Score, period?: number) {
  const end = steps(result);
  for (const [i, notes] of result.tracks.entries()) {
    const span = notes === before.tracks[i] ? steps(before) : period;
    if (!span || !notes.length || span >= end) continue;
    if (notes.some(([at]) => at >= span))
      throw Error("A note fell outside the pattern. No changes applied.");
    const lane = notes.slice();
    for (let offset = span; offset < end; offset += span)
      for (const [at, ...rest] of notes) {
        if (at + offset >= end) continue;
        if (lane.length >= 128)
          throw Error("That pattern is too dense. No changes applied.");
        lane.push([at + offset, ...rest]);
      }
    result.tracks[i] = lane;
  }
  return validate(result, before);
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
  let period: number | undefined;
  if (Object.hasOwn(patch, "repeat")) {
    if (
      typeof patch.repeat !== "number" ||
      !periods.includes(patch.repeat) ||
      !patch.tracks
    )
      invalid();
    period = patch.repeat;
  }
  if (
    !period &&
    patch.bars === undefined &&
    !hasMusic(score) &&
    hasMusic(result)
  )
    result.bars = Math.max(
      ...result.tracks.map((notes) => occupiedBars(notes, true)),
    );
  if (period || score.bars < result.bars) {
    result.tracks = result.tracks.slice();
    arrange(score, result, period);
  }
  if (result.tracks !== score.tracks)
    result.effects = result.effects.map((fx, i) =>
      !result.tracks[i].length || !score.tracks[i].length ? dry() : fx,
    );
  return result;
}
