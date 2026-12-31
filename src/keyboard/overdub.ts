import {
  barSteps,
  clamp,
  drumLane,
  minLength,
  phraseBars,
  steps,
  type Note,
  type Score,
} from "../score/score.ts";

// Where a played note sits, and how much of it is still ahead of the player.
export type Placed = { note: Note; ahead: number };
type Played = { at: number; length: number; pitch: number; velocity: number };

const round = (x: number) => Math.round(x * 1000) / 1000;

// A key can go down just before the loop turns over. Snapped or not, it
// belongs to the pass it was aimed at.
export function place(
  { at, length, pitch, velocity }: Played,
  score: Score,
  lane: number,
  snap: boolean,
): Placed {
  const end = steps(score);
  const aimed = snap ? Math.round(at) : at;
  const start = round(((aimed % end) + end) % end) % end;
  const held = lane === drumLane ? 1 : Math.max(0.25, length);
  const kept = round(clamp(held, minLength, end - start));
  return {
    note: [start, pitch, kept, round(clamp(velocity, 0.01, 1))],
    // Added early, the loop would strike the note a second time.
    ahead: Math.max(0, round(aimed + kept - at - length)),
  };
}

// The first recording sets the loop. Start on the bar the player came in and
// keep a length that repeats evenly.
export function trimLoop(notes: Note[]): { notes: Note[]; bars: number } {
  const first = Math.min(...notes.map(([at]) => at));
  const lead = barSteps * Math.floor(Math.round(first) / barSteps);
  const moved = notes.map(([at, pitch, length, velocity]): Note => [
    Math.max(0, round(at - lead)),
    pitch,
    length,
    velocity,
  ]);
  const needed = Math.max(...moved.map(([at, , len]) => phraseBars(at, len)));
  const bars = 2 ** Math.ceil(Math.log2(needed));
  const end = barSteps * bars;
  return {
    bars,
    notes: moved.map(([at, pitch, length, velocity]) => [
      at,
      pitch,
      Math.min(length, round(end - at)),
      velocity,
    ]),
  };
}
