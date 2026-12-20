import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reference, compare } from "../src/model-check.ts";
import { emptyScore } from "../src/score.ts";
import { renderLoop, frameCount } from "../src/render.ts";
import { interpretReply, validTake } from "../src/performance.ts";
import { validAudio } from "../src/wave.ts";

const wasm = new WebAssembly.Module(readFileSync("src/core.wasm"));
for (const lane of [0, 3])
  test(
    "model check renders and measures " +
      (lane ? "drums" : "melody") +
      " through the take worker",
    async (t) => {
      const source = reference(lane);
      const notes = source.tracks[lane];
      const sr = 16000;
      const samples = new Float32Array(frameCount(source, sr));
      await renderLoop(wasm, source, sr, (block, offset) =>
        samples.set(block, offset),
      );
      assert.equal(samples.length, 2 * sr);
      assert.ok(samples.every(Number.isFinite));
      assert.ok(samples.some((x) => Math.abs(x) > 0.05));
      const base = emptyScore();
      const self = (globalThis.self ??= {});
      await import("../src/transcribe.worker.ts");
      let clip;
      self.postMessage = (result) => (clip = result);
      t.after(() => {
        delete self.postMessage;
      });
      self.onmessage({ data: { samples, sr, bpm: 40, mode: "Auto" } });
      const { take, audio } = clip;
      assert.ok(validTake(take));
      assert.ok(validAudio(audio, 2000));
      const actual = lane === 3 ? take.hits : take.tones;
      assert.deepEqual(
        actual.map((row) => row[0]),
        notes.map((n) => n[0] * 125),
      );
      if (lane === 0)
        assert.deepEqual(
          actual.map((row) => row[1]),
          [60, 64, 67, 62],
        );
      const raw = JSON.stringify({
        timing: { bars: 1, bpm: 120, grid: 8 },
        [lane === 3 ? "drums" : "keys"]: notes.map((n) => n[1]),
      });
      const { score } = interpretReply(base, take, raw);
      const result = compare(lane, score);
      assert.equal(result.matches, lane === 3 ? 8 : 4);
      assert.equal(result.extra, 0);
      assert.equal(result.sent, result.heard);
      assert.deepEqual(base, emptyScore());
    },
  );

test("model check counts misplaced, missing, doubled and off-track notes independently", () => {
  const p = reference(0);
  p.tracks[0] = [
    [0, 60, 1],
    [0.5, 60, 1],
    [4.65, 64, 1],
    [8, 66, 1],
  ];
  p.tracks[2] = [[12, 62, 1]];
  const result = compare(0, p);
  assert.equal(result.matches, 1);
  assert.equal(result.extra, 4);
  assert.equal(result.expected, 4);
  assert.equal(result.heard, "C4 · C4 · E4 · F♯4");
  const d = reference(3);
  d.bpm = 60;
  assert.ok(compare(3, d).matches < 8);
});
