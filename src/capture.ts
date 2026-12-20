import { createSignal, createEffect, onCleanup } from "solid-js";
import { openMic } from "./audio";
import WorkerClass from "./transcribe.worker?worker&inline";
import { PhraseGate } from "./phrase.ts";
import { emptyScore, type Score } from "./score.ts";
import {
  isolate,
  partLanes,
  interpretReply,
  type Part,
  type Take,
  type Target,
  type Phrase,
} from "./performance.ts";
import {
  ModelLimit,
  perform,
  receivesAudio,
  type Provider,
  type RetryNotice,
} from "./models.ts";

type Prepared = { take: Phrase; audio: string };
type Version = { current: Score; result: Part; take: Phrase; elapsed?: number };
type Review = Prepared & {
  previous?: Version;
  base: Score;
  current: Score;
  provider: Provider;
  elapsed?: number;
  failure?: string;
  limited?: boolean;
  correction?: string;
  result?: Part;
  skipped?: boolean;
};
// Two versions share the same recording. Keep snapshots flat so repeated
// comparisons never retain a chain of scores or old provider credentials.
function version({
  current,
  result,
  take,
  elapsed,
}: Review): Version | undefined {
  return result ? { current, result, take, elapsed } : undefined;
}
type Packet = { samples: Float32Array; sr: number; to: Target };
type Actions = {
  prepare: () => Promise<void>;
  score: () => Score;
  focus: (score: Score) => number | undefined;
  transport: (text: string) => Promise<void>;
  provider: () => Provider | undefined;
  commit: (score: Score, lanes: number[], model: string, part?: Score) => void;
  message: (s: string) => void;
  pause: () => void;
};

// A first take can establish its own tempo. Leave room for eight slow bars.
const windowBpm = (score: Score) =>
  score.tracks.some((track) => track.length) ? score.bpm : 40;
const needAudio = "Select an audio model before recording or importing a take.";
const modelChanged = "Model changed. Start Talk again.";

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
  const start = performance.now();
  const raw = await perform(base, take, provider, audio, {
    signal,
    correction,
    previous: correction ? result : undefined,
    onRetry,
    focus,
  });
  return { raw, elapsed: performance.now() - start };
}

export function createCapture(actions: Actions) {
  // One worker per listening session. One-shot imports also use this path.
  let worker: Worker | undefined;
  function destroyWorker() {
    worker?.terminate();
    worker = undefined;
  }
  function prepareTake(
    samples: Float32Array,
    sr: number,
    bpm: number,
    mode: Target,
    signal: AbortSignal,
  ) {
    const w = (worker ??= new WorkerClass());
    return new Promise<Prepared>((resolve, reject) => {
      signal.onabort = () => reject(signal.reason);
      w.onmessage = (event) => resolve(event.data);
      w.onerror = () => {
        destroyWorker();
        reject(Error("Can't read that take. Try again."));
      };
      w.postMessage({ samples, sr, bpm, mode }, [samples.buffer]);
    }).finally(() => {
      signal.onabort = w.onmessage = w.onerror = null;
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

  let pending: AbortController | undefined;
  const [queue, enqueue] = createSignal<Packet>();
  const [mode, setMode] = createSignal<Take | "Talk" | "">("");
  const [target, setTarget] = createSignal<Target>("Auto");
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
    gate: PhraseGate | undefined;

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
  async function interpret(source: Packet | Review, correction?: string) {
    const chosen = actions.provider();
    if (!chosen || !receivesAudio(chosen)) throw Error(needAudio);
    if (input && chosen !== input.provider) throw Error(modelChanged);
    const prior = "base" in source ? review() : undefined;
    const current = actions.score();
    const score = "base" in source ? source.base : current;
    const controller = (pending = new AbortController());
    const { signal } = controller;
    const stale = () =>
      signal.aborted ||
      actions.score() !== current ||
      actions.provider() !== chosen;
    let clip: Review | undefined;
    try {
      const { take: measured, audio } =
        "base" in source
          ? source
          : await prepareTake(
              source.samples,
              source.sr,
              windowBpm(score),
              source.to,
              signal,
            );
      if (stale()) return;
      const take = "base" in source ? measured : { ...measured, shape: true };
      clip = {
        take,
        audio,
        base: score,
        current,
        provider: chosen,
        correction,
        result: "base" in source ? source.result : undefined,
      };
      if (!prior) remember(clip);
      const { raw, elapsed } = await submit(
        clip,
        signal,
        report,
        correction,
        actions.focus(score),
      );
      if (stale()) return;
      const reply = interpretReply(
        score,
        take,
        raw,
        correction ? clip.result : undefined,
        !!correction,
      );
      if ("transport" in reply) {
        remember(undefined);
        if (reply.transport === "stop listening") {
          cancel();
          actions.message("Mic off");
        } else await actions.transport(reply.transport);
      } else {
        const part = reply.partBars
          ? isolate(reply.score, reply.lanes, reply.partBars)
          : undefined;
        actions.commit(reply.score, reply.lanes, chosen.model, part);
        remember(
          reply.lanes.length ||
            reply.score.tracks.some(
              (lane, i) => lane.length && lane !== score.tracks[i],
            )
            ? {
                ...clip,
                current: actions.score(),
                previous:
                  part && prior && prior.current !== actions.score()
                    ? (version(prior) ?? prior.previous)
                    : prior?.previous,
                elapsed,
                result: part,
                correction: undefined,
              }
            : undefined,
        );
      }
    } catch (error) {
      if (
        !stale() &&
        clip &&
        (prior ?? clip) === review() &&
        error instanceof Error
      )
        remember({
          ...clip,
          previous:
            prior && !clip.result
              ? (version(prior) ?? prior.previous)
              : prior?.previous,
          failure: error.message,
          limited: error instanceof ModelLimit,
          skipped: !!queue() || active(),
        });
      throw error;
    } finally {
      if (pending === controller) {
        pending = undefined;
        report("");
      }
    }
  }
  async function resolvePhrase(source: Packet | Review, correction?: string) {
    const current = session;
    work(true);
    try {
      await interpret(source, correction);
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
        const next = queue();
        if (next) {
          enqueue(undefined);
          void resolvePhrase(next);
        } else {
          work(false);
          if (!input) destroyWorker();
        }
      }
    }
  }
  function ready(samples: Float32Array) {
    if (!input) return;
    const to = automatic() ? target() : (mode() as Take);
    const packet = { samples, sr: input.sr, to };
    if (working()) enqueue(packet);
    else void resolvePhrase(packet);
  }
  function sendPhrase() {
    const samples = gate?.finish();
    mark(false);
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
    const phrase = gate.push(
      block,
      rms,
      score.bpm,
      windowBpm(score),
      target() !== "Auto",
    );
    if (was !== gate.active) mark(gate.active);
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
      worker ??= new WorkerClass();
      if (!auto) actions.pause();
      setMode(m);
      request(false);
    } catch {
      if (current === session) {
        cancel();
        actions.message(
          "Mic unavailable. Allow microphone access or import audio.",
        );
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
  return {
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
    usePrevious() {
      const r = review();
      if (!r?.previous || mode() || working()) return;
      const { previous } = r;
      actions.commit(
        previous.current,
        partLanes(previous.result),
        r.provider.model,
        previous.result,
      );
      remember({
        audio: r.audio,
        base: r.base,
        provider: r.provider,
        ...previous,
        current: actions.score(),
        previous: version(r),
      });
    },
    feedback(correction: string, target: Target) {
      const clip = review();
      if (clip)
        remember({ ...clip, correction, take: { ...clip.take, target } });
    },
    retarget(provider: Provider) {
      const r = review();
      if (r && receivesAudio(provider))
        remember({
          ...r,
          provider,
          elapsed: undefined,
          failure: undefined,
          limited: undefined,
        });
    },
    discard: () => remember(undefined),
    retry(correction: string, target: Target, shape?: boolean) {
      const r = review();
      if (r && !mode() && !working())
        void resolvePhrase(
          {
            ...r,
            take: { ...r.take, target, shape: shape ?? r.take.shape },
            result: shape === undefined ? r.result : undefined,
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
      const { raw, elapsed } = await submit(
        { ...clip, provider, base },
        signal,
        onRetry,
      );
      const reply = interpretReply(base, clip.take, raw);
      if ("transport" in reply || !reply.lanes.length)
        throw Error("The model heard a command instead of music.");
      return { score: reply.score, elapsed };
    },
    music: (samples: Float32Array, sr: number, to: Target) =>
      resolvePhrase({ samples, sr, to }),
  };
}
