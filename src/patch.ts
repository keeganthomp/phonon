import {
  type Score,
  dry,
  validate,
  kit,
  names,
  pitchedLanes,
  synthNames,
  steps,
  occupiedBars,
  hasMusic,
} from "./score.ts";

// Increment when an older tab cannot safely apply a new score or reply.
export const protocolVersion = "4";
export const periods = [16, 32, 64];
export const transportCommands = [
  "play",
  "pause",
  "stop",
  "rewind",
  "undo",
  "redo",
];

const indexed = (values: string[], start = 0) =>
  values.map((name, i) => `${i + start} ${name}`).join(", ");
export const drumMap = indexed(kit, 1);
export const editRules = `Change only requested fields. bpm 40–220. levels 0–1.5. Index tracks, levels and effects by ${indexed(names)}. Example {"levels":{"1":0,"2":0.8}}.
Choose the instrument by intent. Keys style: 0 piano, 1 synth keys, 2 bells. Use track 4 for synth melodies, leads, plucks or brass. Its independent synth setting is ${indexed(synthNames)}. For a new layer, keep existing parts.
Optional focus is the last active track. Resolve "that" to focus unless the user names another part. To change a pitched part's instrument, keep every note. For "make that a pluck" on Synth send {"synth":1}. With focus 0 and empty Synth send {"move":[0,4],"synth":1}. move:[from,to] transfers a pitched lane to an empty pitched lane, clearing the source. Combine move only with synth or style. Never regenerate notes for a sound change or overwrite an occupied destination. Clear a lane only on an explicit move or removal.
Replace only changed lanes with [start,pitch,length,velocity] events in sixteenth notes. 4/4, 16 steps per bar. For the first music set bars to the musical loop length (1–8, usually 1 or 2). Keep later parts locked to the existing loop unless asked to extend it. Start 0 to under bars*16, length 0.1–128, optional velocity above 0 to 1. Keep fractional starts and accents. Integer MIDI 21–108 for pitched tracks. Drums use ONLY ${drumMap}. Chords and different drum sounds can share a start. No duplicate pitch at the same start. [] clears a lane.
For a loop, write the shortest pattern ONCE and set repeat to its length in steps (16, 32 or 64). This tiles changed tracks through the active loop. At most 128 events per lane after repeating. Example {"bars":2,"tracks":{"3":[[0,1,1],[0,3,1],[4,2,1],[8,1,1],[12,2,1]]},"repeat":16}. Omit repeat for a one-off phrase.
New music is dry. Only for an explicit follow-up effect request on existing tracks, send a separate effects-only edit like {"effects":{"0":{"reverb":0.18}}}. delay, reverb and filter (low-pass amount) are each 0–1. Zero bypasses. Never infer effects from mood or genre.`;

export const instructions = `Return one compact JSON object. No extra parts or decoration. Use {} if unclear. For playback return {"transport":"play"} with ${transportCommands.join(", ")}. For a musical change return the edit itself.
${editRules}`;

const fields = new Set([
  "bars",
  "bpm",
  "style",
  "synth",
  "levels",
  "tracks",
  "repeat",
  "move",
]);
const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function invalid(): never {
  throw Error("The model mixed up the controls. No changes applied.");
}
function laneIndex(key: string) {
  if (!/^\d$/.test(key) || Number(key) >= names.length) invalid();
  return Number(key);
}

function expand(value: unknown, previous: unknown[]) {
  // A full array from an older model must leave the Synth part untouched.
  if (Array.isArray(value))
    return value.length === 4 ? [...value, previous[4]] : value;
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
  if (Object.hasOwn(patch, "move")) {
    const { move } = patch;
    if (
      Object.keys(patch).some((k) => !["move", "synth", "style"].includes(k)) ||
      !Array.isArray(move) ||
      move.length !== 2 ||
      !pitchedLanes.includes(move[0]) ||
      !pitchedLanes.includes(move[1])
    )
      invalid();
    const [from, to] = move;
    if (!score.tracks[from].length)
      throw Error(`${names[from]} is empty. No changes applied.`);
    if (score.tracks[to].length)
      throw Error(`${names[to]} already has notes. No changes applied.`);
    next.tracks = score.tracks.slice();
    if (!score.levels[to]) {
      next.levels = score.levels.slice();
      next.levels[to] = score.levels[from] || 0.9;
    }
    next.tracks[to] = score.tracks[from];
    next.tracks[from] = [];
  }
  for (const key of ["levels", "tracks"] as const)
    if (Object.hasOwn(patch, key))
      Object.assign(next, { [key]: expand(patch[key], score[key]) });
  const result = validate(next, score);
  if (patch.synth !== undefined && !result.tracks[4].length)
    throw Error("Synth has no notes. Name the part to move to Synth.");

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
