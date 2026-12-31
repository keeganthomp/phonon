import {
  barSteps,
  byTime,
  drumLane,
  dry,
  maxSteps,
  minLength,
  steps,
  validate,
  type Note,
  type Score,
} from "./score.ts";
import { choice, object, range } from "./schema.ts";
import { isMap } from "./command.ts";

const regionOps = [
  "cut",
  "trim",
  "copy",
  "duplicate",
  "delete",
  "insert",
] as const;
export const regionRules = `For time edits use {"region":{"op":"cut","lane":3,"from":16,"to":32}} (silence drums in bar 2). Omit lane for all tracks. Zero-based sixteenth steps [from,to), 16 per bar. cut leaves a gap, trim keeps just the range and moves it to 0, delete closes the gap, insert opens silence. duplicate inserts a copy immediately after the range. Only copy requires "at", overwriting equal time there. Max 8 bars.`;

export function regionSchema(score: Score, active: number[], batch = false) {
  return object(
    {
      op: { type: "string", enum: regionOps },
      lane: choice(active),
      from: range(0, batch ? maxSteps : steps(score)),
      to: range(minLength, maxSteps),
      at: range(0, 127.9),
    },
    "op",
    "from",
    "to",
  );
}

type Region = {
  op: (typeof regionOps)[number];
  from: number;
  to: number;
  lane?: number;
  at?: number;
};

function fail(reason: string): never {
  throw Error(reason + ". No changes applied.");
}

function checkedRegion(score: Score, command: unknown) {
  if (!isMap(command)) fail("Check the region edit");
  const { op, from, to, lane, at, ...unknown } = { ...command } as Region;
  if (
    !regionOps.includes(op) ||
    Object.keys(unknown).length ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from < 0 ||
    from > steps(score) ||
    to - from < minLength - epsilon ||
    to > (op === "insert" ? maxSteps : steps(score)) ||
    (Object.hasOwn(command, "lane") &&
      (lane === undefined ||
        !Number.isInteger(lane) ||
        !score.tracks[lane]?.length)) ||
    (op === "copy"
      ? at === undefined || !Number.isFinite(at) || at < 0
      : Object.hasOwn(command, "at"))
  )
    fail("Check the track and region boundaries");
  return { op, from, to, lane, at };
}

// Each output segment reads the original score, including on overlapping copies.
type Segment = [from: number, to: number, offset: number];
const epsilon = 1e-9;

function fragment(note: Note, drum: boolean, [from, to, offset]: Segment) {
  const [start, , length] = note;
  if (start >= to - epsilon) return;
  // Kit sounds are one-shot triggers. A boundary through a ringing cymbal
  // must not generate another hit on the far side of the cut.
  if (drum && start < from - epsilon) return;
  const at = start >= from - epsilon ? start : from;
  const duration =
    drum || (start === at && start + length <= to + epsilon)
      ? length
      : Math.min(to, start + length) - at;
  if (duration <= epsilon) return;
  if (!offset && start === at && duration === length) return note;
  const result: Note = [...note];
  result[0] = Math.max(0, at + offset);
  result[2] = noteLength(duration);
  return result;
}

function noteLength(duration: number) {
  if (duration < minLength - epsilon)
    fail("Move the cut slightly to avoid a note shorter than 0.1 steps");
  return Math.max(minLength, duration);
}

export function applyRegion(score: Score, command: unknown): Score {
  const { op, from, to, lane, at } = checkedRegion(score, command);
  if (op === "copy" && at === from) return score;
  const width = to - from;
  const end = steps(score);
  const insert = op === "duplicate" || op === "insert";
  const paste = op === "copy" || op === "duplicate";
  const left = at ?? (op === "duplicate" ? to : from);
  const right = insert ? left : op === "copy" ? left + width : to;
  const delta = insert ? width : op === "delete" ? -width : 0;
  const source: Segment = [from, to, (op === "trim" ? 0 : left) - from];
  const plan: Segment[] = [];
  if (op !== "trim" && left > 0) plan.push([0, left, 0]);
  if (op === "trim" || paste) plan.push(source);
  if (op !== "trim" && right < end) plan.push([right, Infinity, delta]);

  // A single track can use existing empty space. A whole-song insertion
  // must shift the timeline itself, including silent bars.
  let extent = lane !== undefined ? end : op === "trim" ? width : end + delta;
  if (insert || paste) extent = Math.max(extent, left + width);
  const next = { ...score, tracks: score.tracks.slice() };
  let selected = false;
  for (const [i, original] of score.tracks.entries()) {
    if ((lane !== undefined && lane !== i) || !original.length) continue;
    const drum = i === drumLane;
    const notes: Note[] = [];
    for (const note of original) {
      // Ripple deletion joins the surviving halves of one held note.
      if (
        op === "delete" &&
        !drum &&
        to < end &&
        note[0] < from &&
        note[0] + note[2] > to
      ) {
        const joined: Note = [...note];
        joined[2] = noteLength(note[2] - width);
        notes.push(joined);
        continue;
      }
      for (const segment of plan) {
        const part = fragment(note, drum, segment);
        if (!part) continue;
        if (segment === source) selected = true;
        // Check the full shifted tail before rounding to bars. Drums need
        // only their onset and its containing bar, even on a downbeat.
        if (insert && lane !== undefined)
          extent = Math.max(
            extent,
            drum
              ? barSteps * (1 + Math.floor(Math.fround(part[0]) / barSteps))
              : Math.min(end + width, part[0] + part[2]),
          );
        notes.push(part);
      }
    }
    if (
      notes.length === original.length &&
      notes.every((n, j) => n === original[j])
    )
      continue;
    next.tracks[i] = notes.sort(byTime);
    if (!notes.length) {
      if (next.effects === score.effects) next.effects = score.effects.slice();
      next.effects[i] = dry();
    }
  }
  if ((paste || op === "trim") && !selected) fail("Select a region with notes");
  if (extent > maxSteps + epsilon) fail("That edit would exceed eight bars");
  next.bars = Math.max(1, Math.ceil((extent - epsilon) / barSteps));
  return validate(next, score);
}
