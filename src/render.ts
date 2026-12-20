import { grid, mix } from "./schedule.ts";
import type { Score } from "./score.ts";

export const frameCount = (p: Score, rate: number) =>
  Math.round((rate * 240 * p.bars) / p.bpm);

// Consume each block before the next render reuses the WASM output buffer.
export async function renderLoop(
  mod: WebAssembly.Module,
  p: Score,
  rate: number,
  write: (block: Float32Array, offset: number) => void,
) {
  const e: any = new WebAssembly.Instance(mod).exports;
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
    if ((i + 4096) % 131072 === 0) await new Promise((r) => setTimeout(r, 0));
  }
}
