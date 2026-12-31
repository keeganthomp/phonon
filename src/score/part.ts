import { arrange } from "./patch.ts";
import {
  activeLanes,
  barSteps,
  byTime,
  draft,
  drumLane,
  dry,
  hasMusic,
  steps,
  synthLane,
  toMs,
  type Note,
  type Score,
} from "./score.ts";
import { destinations, phraseStarts, type Phrase } from "../model/take.ts";

// The session may have tiled a single performed bar across a longer arrangement.
// Use only the performed part for comparison and feedback.
// Shift is how far the phrase was turned to match the playhead, in steps.
export type Part = Score & { lead?: number; shift?: number };
export function partLanes({ tracks, lead }: Part) {
  const lanes = activeLanes({ tracks }).filter((i) => i !== lead);
  if (lead !== undefined && tracks[lead]?.length) lanes.unshift(lead);
  return lanes;
}
export function isolate(
  score: Score,
  lanes: number[],
  bars: number,
  shift = 0,
): Part {
  return {
    ...score,
    lead: lanes[0],
    ...(shift && { shift }),
    bars,
    tracks: score.tracks.map((notes, i) =>
      lanes.includes(i) ? notes.filter(([at]) => at < bars * barSteps) : [],
    ),
  };
}

// Turn a loop around its own length. A phrase that crosses the bar line wraps
// to the downbeat, where it sounded against the playing loop.
function turn(score: Score, lanes: number[], by: number): Score {
  const end = steps(score);
  const tracks = score.tracks.slice();
  for (const lane of lanes)
    tracks[lane] = tracks[lane]
      .map(([at, ...rest]): Note => {
        const step = Math.round((((at + by) % end) + end) * 1000) / 1000;
        return [step % end, ...rest];
      })
      .sort(byTime);
  return { ...score, tracks };
}

// Show the model a phrase in the order it was performed. Keep the shift so a
// correction can return to the same entrance.
export function phraseOrder(part: Part): Part {
  if (!part.shift) return part;
  return { ...part, ...turn(part, partLanes(part), -part.shift) };
}

// Compare the lead with each possible entrance to skip a spoken direction,
// then use the attack's place in the loop. Whole steps absorb device latency
// and keep the swing and phrasing inside the performance.
export function entranceShift(
  take: Phrase,
  part: Score,
  lead: number,
  clock: number,
) {
  const notes = part.tracks[lead].map(([at]) => at).sort((a, b) => a - b);
  const events =
    lead !== drumLane && take.tones.length ? take.tones : take.hits;
  const step = toMs(1, part.bpm);
  let first: number | undefined,
    best = Infinity;
  for (const from of phraseStarts(take)) {
    const times = events.filter(([ms]) => ms >= from).map(([ms]) => ms);
    if (!times.length) continue;
    const near = (ms: number, list: number[]) =>
      Math.min(200, ...list.map((t) => Math.abs(t - ms)));
    const heard = notes.map((at) => times[0] + (at - notes[0]) * step);
    // Count notes without an attack and attacks without a note.
    const miss =
      heard.reduce((sum, ms) => sum + near(ms, times), 0) / heard.length +
      times.reduce((sum, ms) => sum + near(ms, heard), 0) / times.length;
    if (miss < best) {
      best = miss;
      first = times[0];
    }
  }
  if (first === undefined) return 0;
  return Math.round(clock + first / step - notes[0]);
}

// Both a new performance and its later corrections enter the same arrangement.
export function installPart(
  score: Score,
  take: Phrase,
  part: Score,
  lanes: number[],
  repeat = true,
  shift = 0,
) {
  shift %= steps(part);
  if (shift) part = turn(part, lanes, shift);
  const result = draft(score);
  if (!hasMusic(score)) result.bpm = part.bpm;
  for (const lane of lanes) {
    if (take.target !== "Auto" && destinations[take.target] !== lane)
      throw Error("The model chose another track. Take unchanged.");
    result.tracks[lane] = part.tracks[lane];
    if (!result.levels[lane]) result.levels[lane] = 0.9;
    result.effects[lane] = dry();
    if (lane === synthLane) result.synth = part.synth;
  }
  const { bars } = part;
  const layered = activeLanes(score).some((i) => !lanes.includes(i));
  result.bars = layered ? Math.max(score.bars, bars) : bars;
  return {
    score: arrange(score, result, repeat ? steps(part) : undefined),
    lanes,
    partBars: bars,
    ...(shift && { shift }),
  };
}
