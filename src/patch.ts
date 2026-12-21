import {
  type Note,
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
export const protocolVersion = "6";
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
export const adjustRules = `For precise edits use only {"adjust":{"lane":0,"notes":[3],"transpose":-1}} (third note down a semitone). Select notes by 1-based time order (ties in listed order) OR match every occurrence of a pitch/drum ID. Set pitch to a new ID, shift by signed steps, multiply velocity by gain. Pitched only: transpose by semitones instead of pitch, stretch multiplies length. Example {"adjust":{"lane":3,"match":2,"shift":0.1,"gain":0.8}}.`;
export const patternRules = `Change only requested fields. bpm 40–220, levels 0–1.5. Index tracks, levels and effects by ${indexed(names)}. Example {"levels":{"1":0,"2":0.8}}.
Keys style: 0 piano, 1 synth keys, 2 bells. Track 4 synth: ${indexed(synthNames)}.
New patterns: replace only changed tracks with [start,pitch,length,velocity] in sixteenth steps (16 per bar). First loop sets bars 1–8. Keep later parts locked unless asked. 0≤start<bars*16, length 0.1–128, optional velocity >0 to 1. Preserve fractional starts and accents. Integer MIDI 21–108 or drums: ${drumMap}. Allow chords, no duplicate pitch at same start.
For loops write shortest pattern once and repeat by step count 16, 32 or 64. Max 128 events per lane after tiling. Example {"bars":2,"tracks":{"3":[[0,1,1],[0,3,1],[4,2,1],[8,1,1],[12,2,1]]},"repeat":16}. Start dry.`;
export const editRules = `${patternRules}
"That" means focus unless named. To change sound keep all notes: "make that a pluck" on Synth → {"synth":1}, on Keys → {"move":[0,4],"synth":1}. move:[from,to] transfers between pitched tracks only to an empty destination, combinable only with synth or style. Keep unrelated layers. Clear only by explicit removal ([]) or move.
${adjustRules}
Only for explicit follow-up effects on existing parts use a separate edit e.g. {"effects":{"0":{"reverb":0.18}}}. delay, reverb and filter (low-pass) 0–1, zero bypasses.`;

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

const byTime = (a: Note, b: Note) => a[0] - b[0];
function adjust(score: Score, change: unknown) {
  if (!isMap(change)) invalid();
  const { lane, notes, match, ...changes } = change;
  const controls = ["pitch", "transpose", "shift", "stretch", "gain"];
  const edits = Object.entries(changes);
  if (
    typeof lane !== "number" ||
    !Number.isInteger(lane) ||
    !score.tracks[lane]?.length ||
    (notes === undefined) === (match === undefined) ||
    !edits.length ||
    edits.some(([k, v]) => !controls.includes(k) || !Number.isFinite(v))
  )
    invalid();
  const params = changes as Partial<Record<string, number>>;
  const { pitch, transpose, shift, stretch, gain } = params;
  if (
    (transpose !== undefined &&
      (!Number.isInteger(transpose) || pitch !== undefined)) ||
    (lane === 3 && (transpose !== undefined || stretch !== undefined)) ||
    (gain !== undefined && (gain < 0.01 || gain > 4)) ||
    (stretch !== undefined && (stretch < 0.01 || stretch > 128))
  )
    invalid();
  // Resolve every selector before shifting events past one another.
  const events = score.tracks[lane].toSorted(byTime);
  const selected =
    match === undefined
      ? notes
      : events.flatMap((n, i) => (n[1] === match ? [i + 1] : []));
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > events.length ||
    new Set(selected).size !== selected.length ||
    selected.some((i) => !Number.isInteger(i) || i < 1 || i > events.length)
  )
    throw Error(
      `Check the note selection on ${names[lane]}. No changes applied.`,
    );
  for (const i of selected) {
    const note: Note = [...events[i - 1]];
    if (pitch !== undefined) note[1] = pitch;
    if (transpose !== undefined) note[1] += transpose;
    if (shift !== undefined) note[0] += shift;
    if (stretch !== undefined) note[2] *= stretch;
    if (gain !== undefined) note[3] = Math.min(1, (note[3] ?? 1) * gain);
    events[i - 1] = note;
  }
  const tracks = score.tracks.slice();
  tracks[lane] = shift ? events.sort(byTime) : events;
  return validate({ ...score, tracks }, score);
}

export function applyPatch(score: Score, raw: unknown): Score {
  const patch = parseReply(raw);
  if (Object.hasOwn(patch, "adjust")) {
    if (Object.keys(patch).length !== 1) invalid();
    return adjust(score, patch.adjust);
  }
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
