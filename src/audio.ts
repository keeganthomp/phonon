import file from "./core.wasm?url";
import js from "./worklet.js?raw";
import { grid, schedule } from "./schedule.ts";
import type { Score } from "./score.ts";
const mod = fetch(file)
  .then((r) => r.arrayBuffer())
  .then((b) => WebAssembly.compile(b));
let ctx: AudioContext,
  ready: Promise<void>,
  output: ReturnType<typeof schedule> | undefined;
export async function init(cb: (meter: Float64Array) => void) {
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
          node.port.postMessage(false);
          cb(data);
        };
        node.connect(ctx.destination);
      },
    );
  }
  await ctx.resume();
  await ready;
}
export function update(p: Score, play: boolean, seek?: number) {
  output?.submit(p, play, seek);
}
export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export async function wav(p: Score, name: string) {
  const e: any = new WebAssembly.Instance(await mod).exports;
  new Float32Array(e.memory.buffer, e.grid(), 1024).set(grid(p));
  new Float32Array(e.memory.buffer, e.levels(), 4).set(p.levels);
  const out = new Float32Array(e.memory.buffer, e.output(), 4096);
  const length = Math.round((48000 * 1920) / p.bpm),
    buf = new ArrayBuffer(length * 2 + 44),
    d = new DataView(buf);
  const str = (at: number, s: string) =>
    [...s].forEach((v, i) => d.setUint8(at + i, v.charCodeAt(0)));
  str(0, "RIFF");
  d.setUint32(4, length * 2 + 36, true);
  str(8, "WAVEfmt ");
  [16, 65537, 48000, 96000, 1048578].forEach((v, i) =>
    d.setUint32(16 + i * 4, v, true),
  );
  str(36, "data");
  d.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i += 4096) {
    const n = Math.min(length - i, 4096);
    e.render(n, 48000, p.bpm, p.wet, p.style, p.bright);
    for (let j = 0; j < n; j++)
      d.setInt16(
        44 + (i + j) * 2,
        Math.max(-1, Math.min(out[j], 1)) *
          32767 *
          Math.min(1, (length - i - j) / 480),
        true,
      );
    if (i % 131072 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  download(new Blob([buf], { type: "audio/wav" }), name + ".wav");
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
      track,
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
