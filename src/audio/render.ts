import { grid, mix } from "./schedule.ts";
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
  lane: (lane: number, ...channel: number[]) => void;
  render: (frames: number, rate: number, bpm: number, style: number) => void;
};

export const frameCount = (p: Score, rate: number) =>
  Math.round((rate * 240 * p.bars) / p.bpm);

// Consume each block before the next render reuses the WASM output buffer.
export function renderLoop(
  mod: WebAssembly.Module,
  p: Score,
  rate: number,
  write: (block: Float32Array, offset: number) => void,
) {
  const e = new WebAssembly.Instance(mod).exports as Engine;
  new Float32Array(e.memory.buffer, e.grid(), e.grid_len()).set(grid(p));
  e.bars(p.bars);
  e.synth(p.synth);
  mix(p).forEach((lane, i) => e.lane(i, ...lane));
  const out = new Float32Array(e.memory.buffer, e.output(), 4096);
  const length = frameCount(p, rate);
  for (let i = 0; i < length; i += 4096) {
    const n = Math.min(length - i, 4096);
    e.render(n, rate, p.bpm, p.style);
    write(out.subarray(0, n), i);
  }
}

export function renderWave(mod: WebAssembly.Module, p: Score) {
  const length = frameCount(p, 48000),
    d = pcmWave(length, 48000);
  renderLoop(mod, p, 48000, (out, i) => {
    for (let j = 0; j < out.length; j++)
      d.setInt16(
        44 + (i + j) * 2,
        Math.max(-1, Math.min(out[j], 1)) *
          32767 *
          Math.min(1, (length - i - j) / 480),
        true,
      );
  });
  return new Blob([d.buffer], { type: "audio/wav" });
}
