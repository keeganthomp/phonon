import type { Timings } from "../model/latency.ts";
import type { Listener } from "../model/models.ts";
import { takes, type Phrase } from "../model/take.ts";
import { isolate, partLanes, type Part } from "../score/part.ts";
import { draft, synthLane, type Score } from "../score/score.ts";

// A take ready to send: what was measured, and the recording itself.
export type Prepared = { take: Phrase; audio: string };
export type Version = {
  base: Score;
  current: Score;
  result: Part;
  directModel?: string;
  take: Phrase;
  elapsed?: number;
};
export type Review = Prepared & {
  playhead?: number;
  timing?: Timings;
  directModel?: string;
  previous?: Version;
  base: Score;
  current: Score;
  provider: Listener;
  elapsed?: number;
  failure?: string;
  limited?: boolean;
  correction?: string;
  attempt?: Pick<Phrase, "target" | "shape">;
  result?: Part;
  skipped?: boolean;
};
// Two versions share the same recording. Keep snapshots flat so repeated
// comparisons never retain a chain of scores or old provider credentials.
export function version({
  base,
  current,
  result,
  directModel,
  take,
  elapsed,
}: Review): Version | undefined {
  return result
    ? { base, current, result, directModel, take, elapsed }
    : undefined;
}

// A move preserves the lead's note array. Only keep the take when that
// exact performance survives and no unrelated part or mixer setting changes.
export function changeSound(r: Review, current: Score) {
  if (!r.result) return;
  const before = r.current;
  const lanes = partLanes(r.result);
  const from = lanes[0];
  const to = current.tracks.indexOf(before.tracks[from]);
  const moved = to !== from;
  if (
    to < 0 ||
    before.bpm !== current.bpm ||
    before.bars !== current.bars ||
    (to !== synthLane && before.synth !== current.synth) ||
    (to !== 0 && before.style !== current.style) ||
    (moved && (before.tracks[to].length || current.tracks[from].length)) ||
    current.tracks.some(
      (notes, i) =>
        (i !== from && i !== to && notes !== before.tracks[i]) ||
        before.effects[i] !== current.effects[i] ||
        (before.levels[i] !== current.levels[i] && !(moved && i === to)),
    )
  )
    return;
  const base = draft(r.base);
  // A finish belongs to the whole loop, whichever reading of the take stays.
  base.finish = current.finish;
  // A moved overdub must not resurrect the notes it replaced on retry.
  if (moved) {
    base.tracks[from] = current.tracks[from];
    base.effects[from] = current.effects[from];
    base.levels[to] = current.levels[to];
  }
  if (to === 0) base.style = current.style;
  if (to === synthLane) base.synth = current.synth;
  lanes[0] = to;
  return {
    audio: r.audio,
    playhead: r.playhead,
    provider: r.provider,
    take: r.take.target === "Auto" ? r.take : { ...r.take, target: takes[to] },
    base,
    current,
    result: isolate(current, lanes, r.result.bars, r.result.shift),
    previous: version(r),
  };
}
