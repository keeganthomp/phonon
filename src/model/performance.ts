import { isIndex, within } from "../score/command.ts";
import type { Hit, Tone } from "../listen/listen.ts";
import { entranceShift, installPart, partLanes, type Part } from "../score/part.ts";
import { applyPatch, parseReply } from "../score/patch.ts";
import {
  activeLanes,
  barSteps,
  byTime,
  clamp,
  drumLane,
  emptyScore,
  maxBars,
  maxBpm,
  maxEvents,
  maxSteps,
  minBpm,
  minLength,
  names,
  occupiedBars,
  synthLane,
  synthNames,
  toSteps,
  type Note,
  type Score,
} from "../score/score.ts";
import { shapedPart } from "./shape.ts";
import {
  destinations,
  instruments,
  phraseStarts,
  spokenCommands,
  subdivisions,
  type Phrase,
} from "./take.ts";
import { quantizeNotes } from "../score/transform.ts";

// The studio, dialogs and model picker still import these from here.
export { audioCapable } from "./catalog.ts";
export { destinations, takes, type Take, type Target } from "./take.ts";

type Outcome =
  | { score: Score; lanes: number[]; partBars?: number; shift?: number }
  | { transport: string };

const timingFields = ["bars", "bpm", "grid", "swing", "strength", "offset"];

// The model specifies the pulse, subdivision, feel and pitch. The renderer
// applies the plan to measured onsets with no independent tempo or key guess.
function placement(value: unknown, sessionBpm: number) {
  const plan = value === undefined ? {} : parseReply(value);
  const {
    bpm = sessionBpm,
    bars,
    grid = 0,
    swing = 0.5,
    strength = 1,
    offset = 0,
  } = plan;
  if (
    Object.keys(plan).some((key) => !timingFields.includes(key)) ||
    (bars !== undefined &&
      !(Number.isInteger(bars) && within(bars, 1, maxBars))) ||
    !within(bpm, minBpm, maxBpm) ||
    typeof grid !== "number" ||
    !subdivisions.includes(grid) ||
    !within(swing, 0.5, 0.75) ||
    !within(strength, 0, 1) ||
    !within(offset, 0, barSteps) ||
    offset === barSteps
  )
    throw Error("The model missed the beat. Try a shorter phrase.");
  const place = (notes: Note[], origin: number, pitched: boolean) => {
    for (const note of notes) note[0] = toSteps(note[0] - origin, bpm) + offset;
    if (grid && strength)
      quantizeNotes(
        notes,
        { grid, swing, strength },
        (bars ?? maxBars) * barSteps,
        pitched ? toSteps(20, bpm) : 0,
      );
    if (notes.some(([at]) => at >= maxSteps))
      throw Error("Take exceeds eight bars. Try a shorter phrase.");
  };
  return { bpm, bars, place };
}

// Some models pad a spoken lead-in at the wrong end of the label list.
// Only realign if every selected event has exactly one label, in order.
function alignLabels(labels: unknown, events: (Hit | Tone)[], from: number) {
  if (Array.isArray(labels)) {
    if (!from && labels.length === events.length) return labels;
    if (from) {
      const start = events.findIndex(([ms]) => ms >= from);
      const skip = start < 0 ? events.length : start;
      if (
        labels.length === events.length &&
        labels.slice(0, skip).every((x) => x === 0)
      )
        return labels;
      const notes =
        labels.length === events.length
          ? labels.filter((x) => x !== 0)
          : labels;
      if (notes.length === events.length - skip)
        return [...Array(skip).fill(0), ...notes];
    }
  }
  throw Error("Model lost the timing. Try a shorter phrase.");
}

const misplaced = () => Error("Couldn’t place that sound. Try again.");

// The keys of a closer reply that aren't lists of labels.
const settings = ["timing", "extra", "startMs", "voice"];

// A closer take keeps every measured attack. The model labels each one with a
// pitch or a drum, and can add sounds that the measurements missed.
function labeledPart(
  reply: Record<string, unknown>,
  take: Phrase,
  session: Score,
) {
  const { startMs: from = 0, timing, extra, voice } = reply;
  if (typeof from !== "number" || !phraseStarts(take).includes(from))
    throw Error("The model missed the start of the phrase. Try again.");
  const plan = placement(timing, session.bpm);
  const score = emptyScore();
  score.bpm = plan.bpm;
  score.synth = session.synth;
  const lanes: number[] = [];
  let start = Infinity;
  const add = (
    lane: number,
    ms: number,
    id: number,
    duration: number,
    velocity: number,
  ) => {
    if (ms < from) return;
    if (!score.tracks[lane].length) lanes.push(lane);
    start = Math.min(start, ms);
    const length =
      lane === drumLane
        ? 1
        : clamp(toSteps(duration, plan.bpm), minLength, maxSteps);
    score.tracks[lane].push([ms, id, length, velocity]);
  };

  const assigned = new Set<number>();
  for (const [key, labels] of Object.entries(reply)) {
    if (settings.includes(key)) continue;
    if (!Object.hasOwn(instruments, key))
      throw Error("Unexpected instrument. Take unchanged.");
    const lane = destinations[instruments[key as keyof typeof instruments]];
    const events = lane === drumLane ? take.hits : take.tones;
    alignLabels(labels, events, from).forEach((label, i) => {
      if (label === 0) return;
      if (lane !== drumLane) {
        if (assigned.has(i))
          throw Error(
            "Two tracks claimed the same note. Choose one instrument and retry.",
          );
        assigned.add(i);
      }
      const [ms, , velocity, duration = 0] = events[i];
      add(lane, ms, label, duration, velocity);
    });
  }
  if (extra !== undefined) {
    if (!Array.isArray(extra) || extra.length > maxEvents)
      throw Error("The model returned too many notes.");
    for (const row of extra) {
      if (
        !Array.isArray(row) ||
        row.length !== 5 ||
        !row.every(Number.isFinite)
      )
        throw misplaced();
      const [lane, ms, id, duration, velocity] = row;
      if (
        !isIndex(lane, names.length) ||
        ms < 0 ||
        ms >= take.durationMs ||
        duration <= 0 ||
        duration > take.durationMs ||
        velocity <= 0 ||
        velocity > 1
      )
        throw misplaced();
      add(lane, ms, id, duration, velocity);
    }
  }
  if (voice !== undefined) {
    if (!lanes.includes(synthLane) || !isIndex(voice, synthNames.length))
      throw Error("The model picked an unknown synth sound. Try again.");
    score.synth = voice;
  }
  if (!lanes.length) throw Error("No clear idea detected. Try a target track.");
  // Keep every attack. The model sets the bar count, with the occupied
  // timeline as a lower bound, even for a loose pickup crossing a bar line.
  score.bars = plan.bars ?? 1;
  for (const lane of lanes) {
    const notes = score.tracks[lane].sort(byTime);
    plan.place(notes, start, lane !== drumLane);
    score.bars = Math.max(score.bars, occupiedBars(notes, !plan.bars));
  }
  return { score, lanes, repeat: !!plan.bars };
}
export function interpretReply(
  score: Score,
  take: Phrase,
  raw: string,
  previous?: Part,
  correcting = !!previous,
  playhead?: number,
): Outcome {
  const reply = parseReply(raw);
  if (previous && Object.hasOwn(reply, "adjust")) {
    const adjusted = applyPatch(previous, reply);
    const lanes = partLanes({ ...adjusted, lead: previous.lead });
    return installPart(score, take, adjusted, lanes, true, previous.shift);
  }
  const keys = Object.keys(reply);
  if (!correcting && take.target === "Auto" && keys.length === 1) {
    const { transport } = reply;
    if (Object.hasOwn(reply, "edit"))
      return { score: applyPatch(score, reply.edit), lanes: [] };
    if (typeof transport === "string" && spokenCommands.includes(transport))
      return { transport };
  }
  if (!keys.length)
    throw Error("No clear idea detected. Try humming a short phrase.");
  const {
    score: part,
    lanes,
    repeat,
  } = take.shape
    ? { ...shapedPart(reply, take, score), repeat: true }
    : labeledPart(reply, take, score);
  // Only another audible part gives the performer something to play along to.
  const accompanied = activeLanes(score).some(
    (i) => score.levels[i] && !lanes.includes(i),
  );
  const shift =
    playhead !== undefined && part.bpm === score.bpm && accompanied
      ? entranceShift(take, part, lanes[0], playhead)
      : 0;
  return installPart(score, take, part, lanes, repeat, shift);
}
