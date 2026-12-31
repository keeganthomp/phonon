import { renderLoop, frameCount } from "./render.ts";
import RenderWorker from "./render.worker?worker&inline";
import file from "./core.wasm?url";
import js from "./worklet.js?raw";
import { outputTime, schedule } from "./schedule.ts";
import type { OnSound } from "./latency.ts";
import { dry, type Score } from "./score.ts";
const mod = fetch(file)
  .then((r) => r.arrayBuffer())
  .then((b) => WebAssembly.compile(b));
let ctx: AudioContext,
  ready: Promise<void>,
  output: ReturnType<typeof schedule> | undefined;
export async function init(cb: (meter: Float64Array | null) => void) {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    const url = "data:text/javascript;base64," + btoa(js);
    ready = Promise.all([ctx.audioWorklet.addModule(url), mod]).then(
      ([, m]) => {
        const node = new AudioWorkletNode(ctx, "music", {
          outputChannelCount: [1],
          processorOptions: { mod: m },
        });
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
        node.connect(ctx.destination);
      },
    );
  }
  await ctx.resume();
  await ready;
}
// Play one note outside the loop, so an edit can be heard while paused.
// Rendered through the same engine, then kept for the next pass over the key.
const heard = new Map<string, AudioBuffer>();
let ringing: GainNode | undefined;
export async function audition(p: Score, lane: number, pitch: number) {
  if (!ctx || ctx.state !== "running") return;
  const key = [lane, pitch, p.style, p.synth].join();
  const core = await mod;
  let buffer = heard.get(key);
  if (!buffer) {
    const note: Score = {
      ...p,
      bars: 1,
      bpm: 220,
      effects: p.effects.map(dry),
      levels: p.levels.map(() => 1),
      tracks: p.tracks.map((_, i) => (i === lane ? [[0, pitch, 4, 0.8]] : [])),
    };
    buffer = ctx.createBuffer(
      1,
      frameCount(note, ctx.sampleRate),
      ctx.sampleRate,
    );
    const samples = buffer.getChannelData(0);
    renderLoop(core, note, ctx.sampleRate, (block, i) => samples.set(block, i));
    if (heard.size > 63) heard.delete(heard.keys().next().value!);
    heard.set(key, buffer);
  }
  const now = ctx.currentTime;
  // Hand over between keys without a click.
  ringing?.gain.setTargetAtTime(0, now, 0.012);
  const gain = (ringing = ctx.createGain());
  gain.gain.value = 0.8 * (p.levels[lane] || 0.7);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(gain).connect(ctx.destination);
  source.onended = () => gain.disconnect();
  source.start();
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
      delay: 1000 * (Number((track.getSettings() as any).latency) || 0),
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
