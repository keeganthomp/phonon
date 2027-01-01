import {
  barSteps,
  drumLane,
  steps,
  type Note,
  type Score,
} from "../score/score.ts";
import { countIn } from "./band.ts";

// Brings new parts in on the bar without stopping the loop. Until they have
// all entered, the engine plays a rewritten pass of the loop: what each track
// had before its entrance, then what it has after. The score itself is
// already finished.
export type Entrance = {
  // The music to play for the rest of this pass.
  tracks: Note[][];
  // When each new part enters, in steps after the playhead.
  cues: { after: number; lanes: number[] }[];
};

// The top line waits for the others to settle in.
const lastLane = 4;

// Steps from the playhead to a note, the next time the loop reaches it.
const until = (at: number, from: number, end: number) =>
  at >= from ? at - from : at + end - from;

export function planEntrance(
  before: Score,
  next: Score,
  lanes: number[],
  from: number,
): Entrance {
  const end = steps(next);
  const bar = until(Math.ceil((from + 0.5) / barSteps) * barSteps, from, end);
  const late = bar + barSteps;
  const staggered =
    lanes.length > 1 && lanes.includes(lastLane) && late < end - 1;
  const cues = staggered
    ? [
        { after: bar, lanes: lanes.filter((lane) => lane !== lastLane) },
        { after: late, lanes: [lastLane] },
      ]
    : [{ after: bar, lanes }];
  const tracks = next.tracks.slice();
  for (const { after, lanes } of cues)
    for (const lane of lanes) {
      const earlier = before.tracks[lane].flatMap(
        ([at, pitch, length, ...rest]): Note[] => {
          const wait = until(at, from, end);
          // Notes already sounding ring on until the change.
          const left = wait < after ? after - wait : after - (wait - end);
          const sounding = at < from && at + length > from;
          return wait < after || sounding
            ? [[at, pitch, Math.min(length, left), ...rest]]
            : [];
        },
      );
      const later = next.tracks[lane].filter(
        ([at, , length]) =>
          until(at, from, end) >= after && !(at < from && at + length > from),
      );
      tracks[lane] = [...earlier, ...later];
    }
  // Without a beat to lean on, a fill says something is coming.
  if (lanes.includes(drumLane) && !before.tracks[drumLane].length)
    tracks[drumLane] = [
      ...tracks[drumLane],
      ...countIn(0.6, bar).map(([wait, ...rest]): Note => [
        (from + wait) % end,
        ...rest,
      ]),
    ];
  return { tracks, cues };
}
