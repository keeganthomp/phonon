import { grid, master, mix } from "./schedule.ts";
import type { Score } from "../score/score.ts";
import { pcmWave } from "../listen/wave.ts";

// What the Rust engine exports.
type Engine = WebAssembly.Exports & {
  memory: WebAssembly.Memory;
  grid: () => number;
  grid_len: () => number;
  output: () => number;
  bars: (bars: number) => void;
  synth: (synth: number) => void;
  finish: (...master: number[]) => void;
  lane: (lane: number, ...channel: number[]) => void;
  render: (frames: number, rate: number, bpm: number, style: number) => void;
};

// The engine's largest block. Its output holds the whole left channel, then
// the whole right.
const blockSize = 4096;
export type Stereo = [left: Float32Array, right: Float32Array];

export const frameCount = (p: Score, rate: number) =>
  Math.round((rate * 240 * p.bars) / p.bpm);

// Consume each block before the next render reuses the WASM output buffer.
export function renderLoop(
  mod: WebAssembly.Module,
  p: Score,
  rate: number,
  write: (block: Stereo, offset: number) => void,
) {
  const e = new WebAssembly.Instance(mod).exports as Engine;
  new Float32Array(e.memory.buffer, e.grid(), e.grid_len()).set(grid(p));
  e.bars(p.bars);
  e.synth(p.synth);
  e.finish(...master(p));
  mix(p).forEach((lane, i) => e.lane(i, ...lane));
  const out = new Float32Array(e.memory.buffer, e.output(), 2 * blockSize);
  const length = frameCount(p, rate);
  for (let i = 0; i < length; i += blockSize) {
    const n = Math.min(length - i, blockSize);
    e.render(n, rate, p.bpm, p.style);
    write([out.subarray(0, n), out.subarray(blockSize, blockSize + n)], i);
  }
}

// What one speaker would play.
export function renderMono(mod: WebAssembly.Module, p: Score, rate: number) {
  const samples = new Float32Array(frameCount(p, rate));
  renderLoop(mod, p, rate, ([left, right], offset) => {
    for (let i = 0; i < left.length; i++)
      samples[offset + i] = (left[i] + right[i]) / 2;
  });
  return samples;
}

export function renderWave(mod: WebAssembly.Module, p: Score) {
  const length = frameCount(p, 48000),
    d = pcmWave(length, 48000, 2);
  renderLoop(mod, p, 48000, (ears, offset) => {
    ears.forEach((ear, channel) => {
      for (let i = 0; i < ear.length; i++) {
        const frame = offset + i;
        const fade = Math.min(1, (length - frame) / 480);
        d.setInt16(
          44 + (2 * frame + channel) * 2,
          Math.max(-1, Math.min(ear[i], 1)) * 32767 * fade,
          true,
        );
      }
    });
  });
  return new Blob([d.buffer], { type: "audio/wav" });
}
