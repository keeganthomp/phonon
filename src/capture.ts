import { createSignal, onCleanup } from "solid-js";
import { openMic } from "./audio";
import WorkerClass from "./transcribe.worker?worker&inline";
import type { Interpretation } from "./listen.ts";
import { PhraseGate } from "./phrase.ts";
import { speechInput, spokenIntent, type Spoken } from "./speech.ts";
import { type Score, draft, validate } from "./score.ts";

export const destinations = { Hum: 0, Bass: 2, Beatbox: 3 } as const;
export type Take = keyof typeof destinations;
export type Target = Take | "Auto";
type Actions = {
  prepare: () => Promise<void>;
  score: () => Score;
  command: (intent: Spoken) => Promise<void>;
  commit: (score: Score, lane: number, count: number) => void;
  message: (s: string) => void;
  pause: () => void;
};

export function createCapture(actions: Actions) {
  // One worker per listening session. One-shot imports also use this path.
  let worker: Worker | undefined;
  function destroyWorker() {
    worker?.terminate();
    worker = undefined;
  }
  function transcribe(
    samples: Float32Array,
    sr: number,
    bpm: number,
    mode: Target,
  ) {
    const w = (worker ??= new WorkerClass());
    return new Promise<Interpretation>((resolve, reject) => {
      w.onmessage = (e) => {
        w.onmessage = w.onerror = null;
        resolve(e.data);
      };
      w.onerror = () => {
        destroyWorker();
        reject(Error("Can't read that take. Try again."));
      };
      w.postMessage({ samples, sr, bpm, mode }, [samples.buffer]);
    });
  }
  const [mode, setMode] = createSignal<Take | "Talk" | "">("");
  const [target, setTarget] = createSignal<Target>("Auto");
  const [speech, setSpeech] = createSignal(false);
  const [active, mark] = createSignal(false);
  const [working, work] = createSignal(false);
  const [opening, request] = createSignal(false);
  const [words, show] = createSignal("");
  const automatic = () => mode() === "Talk";
  const recording = () => (active() ? mode() : "");
  const manual = () => !!mode() && !automatic();
  let session = 0,
    input: Awaited<ReturnType<typeof openMic>> | undefined,
    gate: PhraseGate | undefined;
  let closeSpeech: (() => void) | undefined,
    commandReady = false,
    final = false;
  function resetText() {
    show("");
    final = commandReady = false;
  }
  function release() {
    closeSpeech?.();
    closeSpeech = undefined;
    setSpeech(false);
    input?.close();
    input = undefined;
    gate = undefined;
    if (!working()) destroyWorker();
    setMode("");
    mark(false);
    request(false);
    resetText();
  }
  function cancel() {
    session++;
    work(false);
    release();
  }
  function fail() {
    cancel();
    actions.message("Microphone disconnected. Tap Talk to retry.");
  }
  async function music(
    samples: Float32Array,
    sr: number,
    to: Target,
    version = session,
  ) {
    const score = actions.score();
    const result = await transcribe(samples, sr, score.bpm, to).finally(() => {
      if (!input) destroyWorker();
    });
    if (session !== version || actions.score() !== score) return;
    if (
      result.mode === "Unsure" ||
      !result.notes.length ||
      result.confidence < 0.64
    ) {
      actions.message("Unclear take. Try again or choose a track.");
      return;
    }
    const lane = destinations[result.mode];
    const x = draft(score);
    if (lane === 2)
      for (const note of result.notes) while (note[1] > 48) note[1] -= 12;
    x.tracks[lane] = result.notes;
    x.levels[lane] = 0.9;
    actions.commit(validate(x, score), lane, result.notes.length);
  }
  async function resolvePhrase(
    samples: Float32Array,
    sr: number,
    to: Target,
    text: string,
    isFinal: boolean,
  ) {
    const current = session;
    work(true);
    try {
      const intent = spokenIntent(text);
      if (intent.kind !== "ignore") {
        if (!isFinal) {
          actions.message("Couldn’t confirm the words. Please repeat.");
          return;
        }
        if (intent.text === "stop listening") {
          cancel();
          actions.message("Mic off");
          return;
        }
        await actions.command(intent);
      } else if (
        text &&
        /\b(?:the|and|to|please|it|can you|make|my|this|that|i want)\b/i.test(
          text,
        )
      ) {
        actions.message("No edit made. Try “mute drums”.");
      } else await music(samples, sr, to, current);
    } catch (error) {
      if (current === session)
        actions.message(
          error instanceof Error ? error.message : "Try another take.",
        );
    } finally {
      if (current === session) work(false);
    }
  }
  function ready(samples: Float32Array, sr: number, to: Target) {
    const text = words(),
      confirmed = final;
    resetText();
    void resolvePhrase(samples, sr, to, text, confirmed);
  }
  function finish() {
    if (opening()) {
      cancel();
      return;
    }
    const samples = gate?.finish(),
      sr = input?.sr,
      to = automatic() ? target() : (mode() as Take);
    if (samples && sr && !working()) {
      ready(samples, sr, to);
    }
    release();
  }
  function packet(block: Float32Array, rms: number) {
    if (!gate || !input) return;
    if (working()) return;
    const was = gate.active;
    // Speech recognition and silence detection share the same sample clock.
    // A final command can take effect without waiting for a music-length rest.
    const phrase = gate.push(
      block,
      rms,
      actions.score().bpm,
      commandReady
        ? "command"
        : !speech() || final
          ? "off"
          : words()
            ? "partial"
            : "waiting",
    );
    if (gate.active && !was) mark(true);
    if (!gate.active && was) {
      mark(false);
      if (!phrase) {
        resetText();
        return;
      }
      ready(phrase, input.sr, automatic() ? target() : (mode() as Take));
      if (!automatic()) release();
    }
  }
  async function begin(m: Take | "Talk", withSpeech = false) {
    if (input || opening() || working()) return;
    const current = ++session,
      auto = m === "Talk";
    request(true);
    setTarget("Auto");
    try {
      await actions.prepare();
      if (current !== session) return;
      const device = await openMic(auto, packet, fail);
      if (current !== session) {
        device.close();
        return;
      }
      input = device;
      gate = new PhraseGate(device.sr, auto);
      worker ??= new WorkerClass();
      if (!auto) actions.pause();
      setMode(m);
      request(false);
      if (auto && withSpeech) {
        setSpeech(true);
        closeSpeech = speechInput(
          device.track,
          (s, confirmed) => {
            if (!active()) return;
            show(s);
            final = confirmed;
            commandReady = confirmed && spokenIntent(s).kind !== "ignore";
          },
          () => {
            setSpeech(false);
            resetText();
            actions.message("Speech unavailable. Music detection is still on.");
          },
        );
      }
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
    if (document.hidden && (mode() || opening())) cancel();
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
    speech,
    active,
    words,
    opening,
    working,
    begin,
    finish,
    music,
  };
}
