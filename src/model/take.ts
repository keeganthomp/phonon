import { isIndex, isMap, within } from "../score/command.ts";
import type { Measurements } from "../listen/listen.ts";
import { transportCommands } from "../score/patch.ts";
import { byTime, maxEvents } from "../score/score.ts";
import { grids } from "../score/transform.ts";

// What a performer can record into, and the lane each one fills.
export const destinations = {
  Hum: 0,
  Pads: 1,
  Bass: 2,
  Beatbox: 3,
  Synth: 4,
} as const;
export const instruments = {
  keys: "Hum",
  pads: "Pads",
  bass: "Bass",
  drums: "Beatbox",
  synth: "Synth",
} as const;
export const takes = Object.keys(destinations) as Take[];
export type Take = keyof typeof destinations;
export type Target = Take | "Auto";
export type Phrase = Measurements & {
  target: Target;
  durationMs: number;
  shape?: boolean;
};

const fields = ["target", "durationMs", "hits", "tones", "cents", "shape"];

const isRecord = (row: unknown, size: number): row is number[] =>
  Array.isArray(row) && row.length === size && row.every(Number.isFinite);

// Check a take from outside. Events must be in time order and inside the clip.
export function validTake(take: unknown): take is Phrase {
  if (!isMap(take)) return false;
  const { target, shape, durationMs, hits, tones, cents } = take;
  if (
    typeof target !== "string" ||
    (target !== "Auto" && !Object.hasOwn(destinations, target)) ||
    (shape !== undefined && typeof shape !== "boolean") ||
    !within(durationMs, 1, 52000) ||
    Object.keys(take).some((key) => !fields.includes(key))
  )
    return false;
  const valid = (
    events: unknown,
    size: number,
    check: (event: number[]) => boolean,
  ): events is number[][] =>
    Array.isArray(events) &&
    events.length <= maxEvents &&
    events.every(
      (event, i) =>
        isRecord(event, size) &&
        event[0] >= 0 &&
        event[0] < durationMs &&
        (!i || event[0] > events[i - 1][0]) &&
        event[2] > 0 &&
        event[2] <= 1 &&
        check(event),
    );
  return (
    valid(hits, 3, ([, brightness]) => within(brightness, 0, 16)) &&
    valid(
      tones,
      4,
      ([, pitch, , length]) =>
        isIndex(pitch - 1, 127) && length > 0 && length <= durationMs + 50,
    ) &&
    (cents === undefined ||
      (Array.isArray(cents) &&
        cents.length === tones.length &&
        cents.every((c) => Number.isInteger(c) && within(c, -50, 50))))
  );
}

export const subdivisions = [0, ...grids];
export const spokenCommands = [...transportCommands, "stop listening"];

// Expose breaks between clusters of measurements. Only the selected model
// decides whether a break separates a spoken direction from the performance.
export function phraseStarts({ hits, tones, target }: Phrase) {
  const starts = [0];
  if (target !== "Auto") return starts;
  const events = [...hits, ...tones].sort(byTime);
  let end = events[0]?.[0] ?? 0;
  for (const [ms, , , duration = 150] of events) {
    if (ms - end >= 260 && starts.length < 12) starts.push(ms);
    end = Math.max(end, ms + duration);
  }
  return starts;
}
