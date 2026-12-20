import { createSignal, createEffect, onCleanup } from "solid-js";
import { openMic } from "./audio";
import WorkerClass from "./transcribe.worker?worker&inline";
import { PhraseGate } from "./phrase.ts";
import type { Score } from "./score.ts";
import {
  interpretReply,
  type Take,
  type Target,
  type Phrase,
} from "./performance.ts";
import { perform, receivesAudio, type Provider } from "./models.ts";

type Prepared = { take: Phrase; audio: string };
type Review = Prepared & { base: Score; current: Score; provider: Provider };
type Packet = { samples: Float32Array; sr: number; to: Target };
type Actions = {
  prepare: () => Promise<void>;
  score: () => Score;
  transport: (text: string) => Promise<void>;
  provider: () => Provider | undefined;
  commit: (score: Score, lanes: number[], model: string) => void;
  message: (s: string) => void;
  pause: () => void;
};

// A first take can establish its own tempo. Leave room for eight slow bars.
const windowBpm = (score: Score) =>
  score.tracks.some((track) => track.length) ? score.bpm : 40;
const needAudio = "Select an audio model before recording or importing a take.";
const modelChanged = "Model changed. Start Talk again.";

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
    const current = actions.score();
    const score = "base" in source ? source.base : current;
    const controller = (pending = new AbortController());
    const { signal } = controller;
    const stale = () =>
      signal.aborted ||
      actions.score() !== current ||
      actions.provider() !== chosen;
    try {
      const { take, audio } =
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
      const clip = { take, audio, base: score, current, provider: chosen };
      remember(clip);
      const raw = await perform(score, take, chosen, audio, signal, correction);
      if (stale()) return;
      const reply = interpretReply(score, take, raw);
      if ("transport" in reply) {
        remember(undefined);
        if (reply.transport === "stop listening") {
          cancel();
          actions.message("Mic off");
        } else await actions.transport(reply.transport);
      } else {
        actions.commit(reply.score, reply.lanes, chosen.model);
        remember(
          reply.lanes.length
            ? { ...clip, current: actions.score() }
            : undefined,
        );
      }
    } finally {
      if (pending === controller) pending = undefined;
    }
  }
  async function resolvePhrase(source: Packet | Review, correction?: string) {
    const current = session;
    work(true);
    try {
      await interpret(source, correction);
    } catch (error) {
      if (current === session)
        actions.message(
          error instanceof Error ? error.message : "Try another take.",
        );
    } finally {
      if (current === session) {
        const next = queue();
        if (next) {
          enqueue(undefined);
          void resolvePhrase(next);
        } else work(false);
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
  function finish() {
    if (opening()) return cancel();
    // Close the mic without aborting an already submitted phrase.
    const samples = gate?.finish();
    if (samples) ready(samples);
    else if (!working()) actions.message("Mic off");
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
    finish,
    cancel,
    review,
    discard: () => remember(undefined),
    retry(correction: string) {
      const r = review();
      if (r && !mode() && !working())
        void resolvePhrase(r, correction.trim() || undefined);
    },
    music: (samples: Float32Array, sr: number, to: Target) =>
      interpret({ samples, sr, to }),
  };
}
