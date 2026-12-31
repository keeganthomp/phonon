import { createSignal, createEffect, onCleanup } from "solid-js";
import { openMic } from "../audio/audio.ts";
import WorkerClass from "../listen/transcribe.worker.ts?worker&inline";
import {
  createLatencyMeter,
  type CaptureTime,
  type OnSound,
  type Timings,
} from "../model/latency.ts";
import { PhraseGate } from "../listen/phrase.ts";
import { LiveTrace } from "../listen/live.ts";
import { draft, emptyScore, type Score } from "../score/score.ts";
import { interpretReply } from "../model/performance.ts";
import { isolate, partLanes, phraseOrder, type Part } from "../score/part.ts";
import { takes, type Phrase, type Take, type Target } from "../model/take.ts";
import {
  ModelLimit,
  perform,
  receivesAudio,
  type Provider,
  type RetryNotice,
} from "../model/models.ts";

type Prepared = { take: Phrase; audio: string };
type Version = {
  base: Score;
  current: Score;
  result: Part;
  directModel?: string;
  take: Phrase;
  elapsed?: number;
};
type Review = Prepared & {
  playhead?: number;
  timing?: Timings;
  directModel?: string;
  previous?: Version;
  base: Score;
  current: Score;
  provider: Provider;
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
function version({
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
function changeSound(r: Review, current: Score) {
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
    (to !== 4 && before.synth !== current.synth) ||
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
  // A moved overdub must not resurrect the notes it replaced on retry.
  if (moved) {
    base.tracks[from] = current.tracks[from];
    base.effects[from] = current.effects[from];
    base.levels[to] = current.levels[to];
  }
  if (to === 0) base.style = current.style;
  if (to === 4) base.synth = current.synth;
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
type Packet = {
  samples: Float32Array;
  sr: number;
  to: Target;
  time?: CaptureTime;
  // Loop position of the first sample, in sixteenths.
  playhead?: number;
  prepared?: Promise<Prepared | Error>;
};
// The loop position heard at a given time. The run changes whenever playback
// jumps, stops or changes speed, so a phrase never mixes two timelines.
export type Playhead = { step: number; run: number };
type Actions = {
  playhead?: (at: number) => Playhead | undefined;
  prepare: () => Promise<void>;
  score: () => Score;
  focus: (score: Score) => number | undefined;
  transport: (text: string) => Promise<void>;
  provider: () => Provider | undefined;
  commit: (
    score: Score,
    lanes: number[],
    model: string,
    part?: Score,
    onSound?: OnSound,
  ) => void;
  message: (s: string) => void;
  pause: () => void;
};

// A first take can establish its own tempo. Leave room for eight slow bars.
const windowBpm = (score: Score) =>
  score.tracks.some((track) => track.length) ? score.bpm : 40;
const needAudio = "Select an audio model before recording or importing a take.";
const modelChanged = "Model changed. Start Talk again.";
const readError = () => Error("Can't read that take. Try again.");

async function submit(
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
async function audition(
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

export function createCapture(actions: Actions) {
  const measure = createLatencyMeter();
  // One worker per listening session. One-shot imports also use this path.
  let worker: Worker | undefined;
  function destroyWorker() {
    worker?.terminate();
    worker = undefined;
  }
  // A module can fail to load while the mic is idle. Never keep a failed
  // worker around for the next phrase, which would wait for it forever.
  function analyzer() {
    if (worker) return worker;
    try {
      const idle = new WorkerClass();
      idle.onerror = () => {
        if (worker === idle) destroyWorker();
      };
      worker = idle;
      return idle;
    } catch {
      throw readError();
    }
  }
  function prepareTake(
    samples: Float32Array,
    sr: number,
    bpm: number,
    mode: Target,
    signal: AbortSignal,
  ) {
    const w = analyzer();
    const idle = w.onerror;
    return new Promise<Prepared>((resolve, reject) => {
      signal.onabort = () => reject(signal.reason);
      w.onmessage = ({ data }: MessageEvent<Prepared>) => {
        data.take.shape = true;
        resolve(data);
      };
      w.onerror = w.onmessageerror = () => {
        if (worker === w) destroyWorker();
        reject(readError());
      };
      w.postMessage({ samples, sr, bpm, mode }, [samples.buffer]);
    }).finally(() => {
      signal.onabort = w.onmessage = w.onmessageerror = null;
      w.onerror = idle;
      if (!input && worker === w) destroyWorker();
    });
  }

  // One volatile clip, bound to the provider and the score it produced.
  // A retry starts at the original score so it cannot double a part.
  const [last, remember] = createSignal<Review>();
  const review = () => {
    const r = last();
    return r &&
      r.current === actions.score() &&
      r.provider === actions.provider()
      ? r
      : undefined;
  };
  createEffect(() => {
    if (last() && !review()) remember(undefined);
  });

  function edit(commit: () => void) {
    const previous = review();
    commit();
    if (previous && previous.current !== actions.score())
      remember(changeSound(previous, actions.score()));
  }

  let pending: AbortController | undefined;
  const [queue, enqueue] = createSignal<Packet & { provider: Provider }>();
  const [mode, setMode] = createSignal<Take | "Talk" | "">("");
  const [target, setTarget] = createSignal<Target>("Auto");
  const live = new LiveTrace();
  const [active, mark] = createSignal(false);
  const [notice, report] = createSignal("");
  const [working, work] = createSignal(false);
  const [opening, request] = createSignal(false);
  const automatic = () => mode() === "Talk";
  const recording = () => (active() ? mode() : "");
  const manual = () => !!mode() && !automatic();
  let session = 0,
    input:
      | (Awaited<ReturnType<typeof openMic>> & { provider: Provider })
      | undefined,
    gate: PhraseGate | undefined,
    entrance: Playhead | undefined;

  function release() {
    input?.close();
    input = undefined;
    gate = undefined;
    if (!working()) destroyWorker();
    setMode("");
    mark(false);
    request(false);
  }
  function cancel() {
    session++;
    live.leave(performance.now());
    report("");
    pending?.abort();
    pending = undefined;
    enqueue(undefined);
    work(false);
    release();
  }
  function fail() {
    cancel();
    actions.message("Microphone disconnected. Tap Talk to retry.");
  }
  function sameProvider(chosen: Provider) {
    if (chosen === actions.provider()) return true;
    cancel();
    actions.message(modelChanged);
    return false;
  }
  async function interpret(
    source: Packet | Review,
    signal: AbortSignal,
    correction?: string,
  ) {
    const chosen = actions.provider();
    if (!chosen || !receivesAudio(chosen)) throw Error(needAudio);
    if (input && chosen !== input.provider) throw Error(modelChanged);
    const prior = review();
    const retry = "base" in source;
    const current = actions.score();
    const score = retry ? source.base : current;
    const stale = () =>
      signal.aborted ||
      actions.score() !== current ||
      actions.provider() !== chosen ||
      prior !== review();
    function ensureCurrent() {
      if (stale())
        throw Error(
          actions.provider() !== chosen
            ? modelChanged
            : "Project changed. Try again.",
        );
    }
    let clip: Review | undefined;
    try {
      const prepared = retry
        ? source
        : await (source.prepared ??
            prepareTake(
              source.samples,
              source.sr,
              windowBpm(score),
              source.to,
              signal,
            ));
      if (prepared instanceof Error) throw prepared;
      ensureCurrent();
      const { take, audio } = prepared;
      clip = {
        take,
        audio,
        playhead: source.playhead,
        base: score,
        current,
        provider: chosen,
        correction,
        result: retry ? source.result : undefined,
      };
      const { raw, sent, answered, elapsed } = await submit(
        clip,
        signal,
        report,
        correction,
        actions.focus(score),
      );
      ensureCurrent();
      const reply = interpretReply(
        score,
        take,
        raw,
        correction && clip.result ? phraseOrder(clip.result) : undefined,
        // Never run an edit or undo against a successful take's older base.
        !!correction || (retry && !!prior?.result),
        clip.playhead,
      );
      if ("transport" in reply) {
        // Keep the performance across pause, play, rewind and mic commands.
        // Undo/redo invalidate it through the score identity check.
        if (!prior?.result) remember(undefined);
        if (reply.transport === "stop listening") {
          cancel();
          actions.message("Mic off");
        } else await actions.transport(reply.transport);
      } else {
        const part = reply.partBars
          ? isolate(reply.score, reply.lanes, reply.partBars, reply.shift)
          : undefined;
        // A backing lane could trigger the output detector before the new part.
        const timing =
          !retry &&
          source.time &&
          part &&
          reply.score.tracks.every(
            (notes, i) =>
              !notes.length ||
              !reply.score.levels[i] ||
              reply.lanes.includes(i),
          )
            ? measure(source.time, chosen.model, sent, answered)
            : undefined;
        const commit = () =>
          actions.commit(
            reply.score,
            reply.lanes,
            chosen.model,
            part,
            timing?.onSound,
          );
        if (!part) return edit(commit);
        commit();
        const current = actions.score();
        remember({
          ...clip,
          current,
          previous:
            retry && prior
              ? prior.current !== current
                ? version(prior)
                : prior.previous
              : undefined,
          elapsed,
          timing,
          directModel: correction ? undefined : chosen.model,
          result: part,
          correction: undefined,
        });
      }
    } catch (error) {
      if (!stale() && clip && error instanceof Error)
        remember({
          // Keep both committed versions intact if a new interpretation fails.
          ...(retry && prior?.result ? prior : clip),
          attempt: { target: clip.take.target, shape: clip.take.shape },
          correction,
          failure: error.message,
          limited: error instanceof ModelLimit,
          skipped: !!queue() || active(),
        });
      throw error;
    }
  }
  async function resolvePhrase(source: Packet | Review, correction?: string) {
    const current = session;
    const { signal } = (pending = new AbortController());
    work(true);
    try {
      // Only one request may commit at a time. Each follow-up reads the
      // resulting score, even when Stop has already closed the mic.
      for (;;) {
        await interpret(source, signal, correction);
        // Another phrase may already be drawing over this one.
        if (live.state === "held" && !queue()) live.leave(performance.now());
        if (signal.aborted) return;
        const next = queue();
        if (!next || !sameProvider(next.provider)) break;
        report("");
        enqueue(undefined);
        source = next;
        correction = undefined;
      }
    } catch (error) {
      if (current === session) {
        // A queued "change that" must never target an unrelated earlier part.
        // Close the mic and keep the failed take available for explicit retry.
        cancel();
        actions.message(
          error instanceof Error ? error.message : "Try another take.",
        );
      }
    } finally {
      if (current === session) {
        pending = undefined;
        report("");
        work(false);
        if (!input) destroyWorker();
      }
    }
  }
  function ready(samples: Float32Array) {
    if (!input) return;
    const to = automatic() ? target() : (mode() as Take);
    const { sr, provider } = input;
    const time =
      automatic() && gate
        ? { closed: performance.now(), tail: gate.lastTailMs }
        : undefined;
    const now = automatic() && actions.playhead?.(performance.now());
    const playhead =
      entrance && now && now.run === entrance.run ? entrance.step : undefined;
    entrance = undefined;
    const packet = { samples, sr, to, time, playhead };
    if (!working()) return void resolvePhrase(packet);
    // BPM only bounds analysis at eight bars. Shorter clips fit even the
    // fastest possible response, so measure them while the model is busy.
    // Transfer the original PCM once. Never send the queued clip early.
    const prepared =
      worker &&
      !worker.onmessage &&
      pending &&
      samples.length <= (1920 / 220) * sr
        ? prepareTake(samples, sr, 40, to, pending.signal).catch(readError)
        : undefined;
    enqueue({ ...packet, provider, prepared });
  }
  function sendPhrase() {
    const samples = gate?.finish();
    mark(false);
    if (samples) live.hold();
    else if (live.state === "singing") live.clear();
    if (samples) ready(samples);
    return !!samples;
  }
  function finish() {
    if (opening()) return cancel();
    // Close the mic without aborting an already submitted phrase.
    if (!sendPhrase() && !working()) actions.message("Mic off");
    release();
  }
  function packet(block: Float32Array, rms: number) {
    if (!gate || !input || !sameProvider(input.provider)) return;
    // Buffer one next phrase while the model answers. Apply edits in order.
    if (queue()) return;
    const was = gate.active;
    const score = actions.score();
    const phrase = gate.push(block, rms, score.bpm, windowBpm(score));
    if (was !== gate.active) {
      mark(gate.active);
      if (gate.active) live.start();
      else if (phrase) live.hold();
      else live.clear();
      // The packet that just arrived ends now. Count back to the first sample.
      if (gate.active)
        entrance = actions.playhead?.(
          performance.now() - gate.elapsedMs - (input.delay ?? 0),
        );
    }
    live.push(block, rms, input.sr, performance.now());
    if (phrase) {
      ready(phrase);
      if (!automatic()) release();
    }
  }
  async function begin(m: Take | "Talk") {
    if (input || opening() || working()) return;
    const chosen = actions.provider();
    if (!chosen || !receivesAudio(chosen)) {
      actions.message(needAudio);
      return;
    }
    const current = ++session,
      auto = m === "Talk";
    request(true);
    setTarget("Auto");
    try {
      await actions.prepare();
      if (current !== session || !sameProvider(chosen)) return;
      const device = await openMic(auto, packet, fail);
      if (current !== session || !sameProvider(chosen)) {
        device.close();
        return;
      }
      input = { ...device, provider: chosen };
      gate = new PhraseGate(device.sr, auto);
      analyzer();
      if (!auto) actions.pause();
      setMode(m);
      request(false);
    } catch {
      if (current === session) {
        const reason = input
          ? "Couldn’t start audio analysis. Reload and try again."
          : "Mic unavailable. Allow microphone access or import audio.";
        cancel();
        actions.message(reason);
      }
    }
  }
  const hide = () => {
    if (document.hidden) {
      remember(undefined);
      if (mode() || opening() || pending) cancel();
    }
  };
  document.addEventListener("visibilitychange", hide);
  window.addEventListener("pagehide", cancel);
  onCleanup(() => {
    document.removeEventListener("visibilitychange", hide);
    window.removeEventListener("pagehide", cancel);
    cancel();
  });
  // Use the validated score that produced the preview, including any
  // pre-existing backing. The selected connection stays in charge of edits.
  function useVersion(r: Review, next: Version) {
    if (review() !== r || mode() || working() || opening()) return false;
    actions.commit(
      next.current,
      partLanes(next.result),
      next.directModel ?? r.provider.model,
      next.result,
    );
    remember({
      audio: r.audio,
      playhead: r.playhead,
      provider: r.provider,
      ...next,
      current: actions.score(),
      previous: version(r),
    });
    return true;
  }

  return {
    live,
    mode,
    automatic,
    manual,
    recording,
    target,
    setTarget,
    active,
    opening,
    working,
    queued: () => !!queue(),
    begin,
    sendPhrase,
    finish,
    cancel,
    notice,
    review,
    edit,
    usePrevious() {
      const r = review();
      if (r?.previous) useVersion(r, r.previous);
    },
    feedback(correction: string, target: Target) {
      const clip = review();
      if (clip)
        remember({ ...clip, correction, attempt: { ...clip.attempt, target } });
    },
    retarget(provider: Provider) {
      const r = review();
      if (r && receivesAudio(provider))
        remember({
          ...r,
          provider,
          elapsed: undefined,
          timing: undefined,
          failure: undefined,
          limited: undefined,
        });
    },
    discard: () => remember(undefined),
    retry(correction: string, target: Target, shape?: boolean) {
      const r = review();
      if (r && !mode() && !working())
        return resolvePhrase(
          {
            ...r,
            take: { ...r.take, target, shape: shape ?? r.take.shape },
            result:
              shape === undefined || shape === r.take.shape
                ? r.result
                : undefined,
          },
          correction.trim() || undefined,
        );
    },
    async check(
      samples: Float32Array,
      sr: number,
      provider: Provider,
      signal: AbortSignal,
      onRetry: RetryNotice,
    ) {
      signal.throwIfAborted();
      if (input || opening() || working() || pending)
        throw Error("Finish the current take first.");
      const base = emptyScore();
      const clip = await prepareTake(
        samples,
        sr,
        windowBpm(base),
        "Auto",
        signal,
      );
      return audition(clip, base, provider, signal, onRetry);
    },
    async compare(
      provider: Provider,
      signal: AbortSignal,
      onRetry: RetryNotice,
    ) {
      const clip = review();
      if (!clip || input || opening() || pending)
        throw Error("This take is no longer available.");
      const { score, current, elapsed, lead } = await audition(
        clip,
        clip.base,
        provider,
        signal,
        onRetry,
        actions.focus(clip.base),
      );
      const next = {
        base: clip.base,
        current,
        result: score,
        take: clip.take,
        elapsed,
        directModel: provider.model,
      };
      return {
        score,
        lead,
        elapsed,
        use: () => !signal.aborted && useVersion(clip, next),
      };
    },
    music: (samples: Float32Array, sr: number, to: Target) =>
      resolvePhrase({ samples, sr, to }),
  };
}
