import { perform, type Provider, type RetryNotice } from "../model/models.ts";
import { interpretReply } from "../model/performance.ts";
import { isolate, phraseOrder, type Part } from "../score/part.ts";
import type { Score } from "../score/score.ts";
import type { Prepared } from "./review.ts";

// Send one take to a model and time the round trip.
export async function submit(
  {
    base,
    take,
    provider,
    audio,
    result,
  }: Prepared & { base: Score; provider: Provider; result?: Part },
  signal: AbortSignal,
  onRetry: RetryNotice,
  correction?: string,
  focus?: number,
) {
  signal.throwIfAborted();
  const sent = performance.now();
  const raw = await perform(base, take, provider, audio, {
    signal,
    correction,
    previous: correction && result ? phraseOrder(result) : undefined,
    onRetry,
    focus,
  });
  const answered = performance.now();
  return { raw, sent, answered, elapsed: answered - sent };
}

// A diagnostic never commits an edit, runs a command or changes the active model.
export async function audition(
  { take, audio, playhead }: Prepared & { playhead?: number },
  base: Score,
  provider: Provider,
  signal: AbortSignal,
  onRetry: RetryNotice,
  focus?: number,
) {
  const { raw, elapsed } = await submit(
    { take, audio, provider, base },
    signal,
    onRetry,
    undefined,
    focus,
  );
  signal.throwIfAborted();
  const reply = interpretReply(base, take, raw, undefined, false, playhead);
  if ("transport" in reply || !reply.partBars)
    throw Error("The model heard a command instead of music.");
  return {
    current: reply.score,
    score: isolate(reply.score, reply.lanes, reply.partBars, reply.shift),
    lead: reply.lanes[0],
    elapsed,
  };
}
