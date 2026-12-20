import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { frameCount, renderLoop } from "../src/render.ts";
import { emptyScore } from "../src/score.ts";

const mod = new WebAssembly.Module(readFileSync("src/core.wasm"));
const rms = (a) => Math.sqrt(a.reduce((sum, x) => sum + x * x, 0) / a.length);

async function pads(notes, bpm = 120, rate = 48000) {
  const score = { ...emptyScore(), bars: 1, bpm };
  score.tracks[1] = notes;
  const pcm = new Float32Array(frameCount(score, rate));
  await renderLoop(mod, score, rate, (block, offset) => pcm.set(block, offset));
  return pcm;
}

test("repeated pads neither cancel nor stack, including within chords", async () => {
  // A sixteenth at 120 BPM is 27.5 cycles of A3 and 55 cycles of A4.
  for (const pitches of [[57], [69], [57, 60, 64, 69]]) {
    const chord = (at, length) => pitches.map((p) => [at, p, length, 0.85]);
    const held = await pads(chord(0, 16));
    const repeated = await pads(
      Array.from({ length: 16 }, (_, i) => chord(i, 1)).flat(),
    );
    for (let i = 6000; i < held.length; i += 6000) {
      const level = (a) => rms(a.subarray(i, i + 6000));
      // Allow the slight variation of the pad's slow harmonic bloom.
      const db = 20 * Math.log10(level(repeated) / level(held));
      assert.ok(Math.abs(db) < 0.5, `${pitches} at frame ${i}: ${db} dB`);
    }
  }
});

test("pads change accents smoothly from a partial attack or tail and release on time", async () => {
  // Exactly 8192 frames per sixteenth, including the retrigger sample.
  const render = (notes) => pads(notes, 90, 49152);
  const harmony = [0, 67, 12, 0.6];
  const alone = await render([harmony]);
  const before = await render([harmony, [0, 62, 1]]);
  const quiet = await render([harmony, [0, 62, 8, 0.3]]);
  for (const step of [0.25, 2]) {
    const after = await render([harmony, [0, 62, 1], [step, 62, 2, 0.3]]);
    const at = step * 8192;
    assert.ok(Math.abs(after[at] - before[at]) < 1e-6);
    const settled = after.subarray(at + 10240, at + 16384);
    assert.ok(
      settled.every((s, i) => Math.abs(s - quiet[at + 10240 + i]) < 0.001),
    );
    assert.deepEqual(
      after.subarray(at + 5 * 8192),
      alone.subarray(at + 5 * 8192),
    );
  }
});
