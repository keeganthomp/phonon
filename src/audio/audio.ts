import { renderLoop, frameCount } from "./render.ts";
import RenderWorker from "./render.worker.ts?worker&inline";
import file from "./core.wasm?url";
import js from "./worklet.js?raw";
import liveJs from "./live-worklet.js?raw";
import { liveMix, outputTime, schedule } from "./schedule.ts";
import type { OnSound } from "../model/latency.ts";
import type { Score } from "../score/score.ts";
const mod = fetch(file)
  .then((r) => r.arrayBuffer())
  .then((b) => WebAssembly.compile(b));
let ctx: AudioContext,
  ready: Promise<void>,
  output: ReturnType<typeof schedule> | undefined,
  hands: AudioWorkletNode | undefined;
const script = (source: string) =>
  "data:text/javascript;base64," + btoa(source);
export async function init(cb: (meter: Float64Array | null) => void) {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    ready = Promise.all([
      mod,
      ctx.audioWorklet.addModule(script(js)),
      ctx.audioWorklet.addModule(script(liveJs)),
    ]).then(([mod]) => {
      const options = { outputChannelCount: [1], processorOptions: { mod } };
      const node = new AudioWorkletNode(ctx, "music", options);
      hands = new AudioWorkletNode(ctx, "live", options);
      output = schedule((message) => node.port.postMessage(message));
      node.port.onmessage = ({ data }) => {
        if (data === true) {
          output?.acknowledge();
          return;
        }
        if (typeof data === "number") {
          output?.sounded(outputTime(ctx, data));
          return;
        }
        if (data) node.port.postMessage(false);
        if (output?.current()) cb(data);
      };
      node.connect(hands).connect(ctx.destination);
    });
  }
  await ctx.resume();
  await ready;
}
type LiveMessage =
  | {
      type: "strike";
      lane: number;
      pitch: number;
      velocity: number;
      steps: number;
    }
  | { type: "lift"; lane: number; pitch: number }
  | ({ type: "sound"; mix: number[][] } & Pick<
      Score,
      "bpm" | "style" | "synth"
    >);
const tell = (message: LiveMessage) => hands?.port.postMessage(message);
// Notes outside the loop, through each track's own sound, level and effects.
export const live = {
  sound(p: Score) {
    const { bpm, style, synth } = p;
    tell({ type: "sound", bpm, style, synth, mix: liveMix(p) });
  },
  // Without a length, a note sustains until its key lifts.
  strike(lane: number, pitch: number, velocity: number, steps = Infinity) {
    // Phones suspend audio behind a call or a locked screen.
    if (hands && ctx.state !== "running") void ctx.resume();
    tell({ type: "strike", lane, pitch, velocity, steps });
  },
  lift(lane: number, pitch: number) {
    tell({ type: "lift", lane, pitch });
  },
};
// Let an edit be heard while paused, one short note at a time.
let auditioned: [lane: number, pitch: number] | undefined;
export function audition(p: Score, lane: number, pitch: number) {
  if (auditioned) live.lift(...auditioned);
  auditioned = [lane, pitch];
  live.sound(p);
  live.strike(lane, pitch, 0.8, (0.27 * p.bpm) / 15);
}
// How long a sound takes to leave the speakers after the engine renders it.
export function outputDelay() {
  return ctx
    ? Math.max(0, outputTime(ctx, ctx.currentTime) - performance.now())
    : 0;
}
export function update(
  p: Score,
  play: boolean,
  seek: number | undefined,
  loop: boolean,
  onSound?: OnSound,
) {
  output?.submit(p, play, seek, loop, onSound);
}
export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export async function sample(p: Score, rate: number) {
  const samples = new Float32Array(frameCount(p, rate));
  renderLoop(await mod, p, rate, (block, i) => samples.set(block, i));
  return samples;
}

// Deliver the current take as soon as it's ready, then reuse the worker for
// the previous version. Each pass gets a fresh instance of the compiled core.
export async function renderWaves(
  scores: Score[],
  receive: (blob: Blob, index: number) => void,
  signal?: AbortSignal,
) {
  const core = await mod;
  signal?.throwIfAborted();
  const worker = new RenderWorker();
  try {
    for (const [index, score] of scores.entries()) {
      const blob = await new Promise<Blob>((resolve, reject) => {
        if (signal) signal.onabort = () => reject(signal.reason);
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = worker.onmessageerror = () =>
          reject(Error("Couldn’t render audio."));
        worker.postMessage({ core, score });
      });
      receive(blob, index);
      signal?.throwIfAborted();
    }
  } finally {
    if (signal) signal.onabort = null;
    worker.terminate();
  }
}
export async function wav(p: Score, name: string) {
  await renderWaves([p], (blob) => download(blob, name + ".wav"));
}
let level = 0;
export const micLevel = () => level;
export async function openMic(
  automatic: boolean,
  onBlock: (block: Float32Array, rms: number) => void,
  onLost: () => void,
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      noiseSuppression: false,
      autoGainControl: false,
      echoCancellation: automatic,
    },
  });
  const track = stream.getAudioTracks()[0];
  // Chromium reports how long the mic takes to deliver a sample.
  const settings: MediaTrackSettings & { latency?: number } =
    track.getSettings();
  const release = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const source = ctx.createMediaStreamSource(stream);
    const input = new AudioWorkletNode(ctx, "input", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
    });
    input.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (!data) {
        onLost();
        return;
      }
      input.port.postMessage(true);
      let power = 0;
      for (let i = 0; i < data.length; i++) power += data[i] * data[i];
      const rms = Math.sqrt(power / data.length);
      // Keep quiet syllables visible without boosting the recorded signal.
      level = Math.min(1, Math.sqrt(rms * 6));
      onBlock(data, rms);
    };
    input.onprocessorerror = onLost;
    track.onended = onLost;
    source.connect(input);
    return {
      sr: ctx.sampleRate,
      delay: 1000 * (Number(settings.latency) || 0),
      close() {
        track.onended = null;
        input.onprocessorerror = null;
        input.port.onmessage = null;
        input.port.postMessage("stop");
        input.port.close();
        source.disconnect();
        level = 0;
        release();
      },
    };
  } catch (e) {
    release();
    throw e;
  }
}
