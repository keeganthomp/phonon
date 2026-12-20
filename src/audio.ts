import { renderLoop, frameCount } from "./render.ts";
import { pcmWave } from "./wave.ts";
import file from "./core.wasm?url";
import js from "./worklet.js?raw";
import { schedule } from "./schedule.ts";
import type { Score } from "./score.ts";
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
          if (data) node.port.postMessage(false);
          cb(data);
        };
        node.connect(ctx.destination);
      },
    );
  }
  await ctx.resume();
  await ready;
}
export function update(
  p: Score,
  play: boolean,
  seek: number | undefined,
  loop: boolean,
) {
  output?.submit(p, play, seek, loop);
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
  await renderLoop(await mod, p, rate, (block, i) => samples.set(block, i));
  return samples;
}

export async function renderWave(p: Score) {
  const length = frameCount(p, 48000),
    d = pcmWave(length, 48000);
  await renderLoop(await mod, p, 48000, (out, i) => {
    for (let j = 0; j < out.length; j++)
      d.setInt16(
        44 + (i + j) * 2,
        Math.max(-1, Math.min(out[j], 1)) *
          32767 *
          Math.min(1, (length - i - j) / 480),
        true,
      );
  });
  return new Blob([d.buffer as ArrayBuffer], { type: "audio/wav" });
}
export async function wav(p: Score, name: string) {
  download(await renderWave(p), name + ".wav");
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
      level = Math.min(1, rms * 6);
      onBlock(data, rms);
    };
    input.onprocessorerror = onLost;
    track.onended = onLost;
    source.connect(input);
    return {
      sr: ctx.sampleRate,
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
