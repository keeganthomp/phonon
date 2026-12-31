import { createEffect, createSignal, onCleanup } from "solid-js";
import { openMic } from "../audio/audio.ts";
import { LiveTrace } from "../listen/live.ts";
import { PhraseGate } from "../listen/phrase.ts";
import {
  createLatencyMeter,
  type CaptureTime,
  type OnSound,
} from "../model/latency.ts";
import {
  ModelLimit,
  receivesAudio,
  type Provider,
  type RetryNotice,
} from "../model/models.ts";
import { interpretReply } from "../model/performance.ts";
import type { Take, Target } from "../model/take.ts";
import { isolate, partLanes, phraseOrder } from "../score/part.ts";
import {
  activeLanes,
  emptyScore,
  hasMusic,
  maxBpm,
  maxSteps,
  minBpm,
  toSeconds,
  type Score,
} from "../score/score.ts";
import { reason } from "../ui/text.ts";
import { createAnalyzer, readError } from "./analyzer.ts";
import type { Playhead } from "./player.ts";
import { audition, submit } from "./request.ts";
import {
  changeSound,
  version,
  type Prepared,
  type Review,
  type Version,
} from "./review.ts";

type Packet = {
  samples: Float32Array;
  sr: number;
  to: Target;
  time?: CaptureTime;
  // Loop position of the first sample, in sixteenths.
  playhead?: number;
  prepared?: Promise<Prepared | Error>;
};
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
const windowBpm = (score: Score) => (hasMusic(score) ? score.bpm : minBpm);
// Seconds that fit in eight bars at any tempo.
const shortest = toSeconds(maxSteps, maxBpm);
const needAudio = "Select an audio model before recording or importing a take.";
const modelChanged = "Model changed. Start Talk again.";

export function createCapture(actions: Actions) {
  const measure = createLatencyMeter();
  const analyzer = createAnalyzer(() => !!input);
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
  const listening = () => !!mode() || opening();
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
    if (!working()) analyzer.close();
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
            analyzer.prepare(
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
          activeLanes(reply.score).every(
            (i) => !reply.score.levels[i] || reply.lanes.includes(i),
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
        actions.message(reason(error, "Try another take."));
      }
    } finally {
      if (current === session) {
        pending = undefined;
        report("");
        work(false);
        if (!input) analyzer.close();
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
      analyzer.idle() && pending && samples.length <= shortest * sr
        ? analyzer
            .prepare(samples, sr, minBpm, to, pending.signal)
            .catch(readError)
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
      analyzer.warm();
      if (!auto) actions.pause();
      setMode(m);
      request(false);
    } catch {
      if (current === session) {
        const failure = input
          ? "Couldn’t start audio analysis. Reload and try again."
          : "Mic unavailable. Allow microphone access or import audio.";
        cancel();
        actions.message(failure);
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
    listening,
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
      const clip = await analyzer.prepare(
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
