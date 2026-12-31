import {
  byTime,
  drumLane,
  kit,
  maxEvents,
  names,
  validate,
  minPitch,
  maxPitch,
  maxSteps,
  type Note,
  type Score,
} from "./score.ts";
import { object, choice, range } from "./schema.ts";
import { invalid, isMap } from "./command.ts";

export const adjustRules = `For precise edits use only {"adjust":{"lane":0,"notes":[3],"transpose":-1}} (third note down a semitone). Select notes by 1-based time order (ties in listed order) OR match every occurrence of a pitch/drum ID. Set pitch to a new ID, shift by signed steps, multiply velocity by gain. Pitched only: transpose by semitones instead of pitch, stretch multiplies length. Example {"adjust":{"lane":3,"match":2,"shift":0.1,"gain":0.8}}.`;
// The pitches a note may use, shared with the schemas for whole parts.
export const midi = range(minPitch, maxPitch, "integer");
export const drum = choice(kit.map((_, i) => i + 1));
export const anyPitch = { anyOf: [drum, midi] };

export function adjustSchema(
  score: Pick<Score, "tracks">,
  active: number[],
  batch = false,
) {
  const pitched = active.some((i) => i !== drumLane);
  const pitch = !active.includes(drumLane) ? midi : pitched ? anyPitch : drum;
  const last = batch
    ? maxEvents
    : Math.max(...score.tracks.map((t) => t.length));
  return object(
    {
      lane: choice(active),
      notes: {
        type: "array",
        items: range(1, last, "integer"),
        minItems: 1,
      },
      match: pitch,
      pitch,
      shift: range(-maxSteps, maxSteps),
      gain: range(0.01, 4),
      ...(pitched && {
        transpose: range(-87, 87, "integer"),
        stretch: range(0.01, maxSteps),
      }),
    },
    "lane",
  );
}

export function applyAdjust(score: Score, change: unknown) {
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
    (lane === drumLane && (transpose !== undefined || stretch !== undefined)) ||
    (gain !== undefined && (gain < 0.01 || gain > 4)) ||
    (stretch !== undefined && (stretch < 0.01 || stretch > maxSteps))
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
