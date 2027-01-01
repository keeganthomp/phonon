import { isMap, invalid } from "./command.ts";
import { toolRules, runTool, isTool, editLimit } from "./tools.ts";
import { finishes } from "./finish.ts";
import {
  dry,
  validate,
  kit,
  names,
  pitchedLanes,
  synthNames,
  steps,
  occupiedBars,
  hasMusic,
  maxEvents,
  synthLane,
  type Score,
} from "./score.ts";

// Increment when an older tab cannot safely apply a new score or reply.
export const protocolVersion = "9";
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
export const patternRules = `Change only requested fields. bpm 40–220, levels 0–1.5. Index tracks, levels and effects by ${indexed(names)}. Example {"levels":{"1":0,"2":0.8}}.
finish sets the mix of the whole loop: ${finishes.map(({ name, detail }, i) => `${i} ${name} (${detail.toLowerCase()})`).join(", ")}. Use it for an overall mood or sound, like "make it dreamy" → {"finish":1}.
Keys style: 0 piano, 1 synth keys, 2 bells. Track 4 synth: ${indexed(synthNames)}.
New patterns: replace only changed tracks with [start,pitch,length,velocity] in sixteenth steps (16 per bar). First loop sets bars 1–8. Keep later parts locked unless asked. 0≤start<bars*16, length 0.1–128, optional velocity >0 to 1. Preserve fractional starts and accents. Integer MIDI 21–108 or drums: ${drumMap}. Allow chords, no duplicate pitch at same start.
For loops write shortest pattern once and repeat by step count 16, 32 or 64. Max 128 events per lane after tiling. Example {"bars":2,"tracks":{"3":[[0,1,1],[0,3,1],[4,2,1],[8,1,1],[12,2,1]]},"repeat":16}. Start dry.`;
export const editRules = `${patternRules}
"That" means focus unless named. To change sound keep all notes: "make that a pluck" on Synth → {"synth":1}, on Keys → {"move":[0,4],"synth":1}. move:[from,to] transfers between pitched tracks only to an empty destination, combinable only with synth or style. Keep unrelated layers. Clear only by explicit removal ([]) or move.
${toolRules}`;

export const instructions = (
  score: Score,
) => `Return one compact JSON object. No extra parts or decoration. Use {} if unclear. For playback return {"transport":"play"} with ${transportCommands.join(", ")}. For a musical change return the edit itself.
${hasMusic(score) ? editRules : patternRules}`;

const fields = new Set([
  "bars",
  "bpm",
  "style",
  "synth",
  "finish",
  "levels",
  "tracks",
  "repeat",
  "move",
]);
function laneIndex(key: string) {
  if (!/^\d$/.test(key) || Number(key) >= names.length) invalid();
  return Number(key);
}

function expand(value: unknown, previous: unknown[]) {
  // A full array from an older model must leave the Synth part untouched.
  if (Array.isArray(value))
    return value.length === 4 ? [...value, previous[synthLane]] : value;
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
        if (lane.length >= maxEvents)
          throw Error("That pattern is too dense. No changes applied.");
        lane.push([at + offset, ...rest]);
      }
    result.tracks[i] = lane;
  }
  return validate(result, before);
}

export function applyPatch(score: Score, raw: unknown): Score {
  const patch = parseReply(raw);
  const keys = Object.keys(patch);
  if (keys.length === 1 && isTool(keys[0])) return runTool(score, patch);
  if (keys.length === 1 && keys[0] === "edits") {
    const { edits } = patch;
    if (!Array.isArray(edits) || !edits.length || edits.length > editLimit)
      invalid();
    // Only commit the final immutable score. A failed step never enters history.
    for (const command of edits) score = runTool(score, command);
    return score;
  }
  if (keys.some((k) => !fields.has(k))) invalid();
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
  if (patch.synth !== undefined && !result.tracks[synthLane].length)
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
