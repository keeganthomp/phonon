import assert from "node:assert/strict";
import test from "node:test";
import { LiveTrace } from "../src/listen/live.ts";

const sr = 48000;
const block = 960;

// Feed 20 ms packets, exactly as the microphone worklet does.
function play(trace, samples) {
  for (let i = 0; i + block <= samples.length; i += block) {
    const part = samples.subarray(i, i + block);
    const rms = Math.hypot(...part) / Math.sqrt(block);
    trace.push(part, rms, sr, i / 48);
  }
}
function hum(notes, seconds = 0.4) {
  const samples = new Float32Array(notes.length * seconds * sr);
  notes.forEach((pitch, n) => {
    const count = seconds * sr;
    let phase = 0;
    for (let i = 0; i < count - 0.06 * sr; i++) {
      const t = i / sr;
      const midi = pitch + 0.3 * Math.sin(2 * Math.PI * 5.5 * t);
      phase += (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12)) / sr;
      samples[n * count + i] =
        0.2 *
        Math.min(1, t / 0.02) *
        (Math.sin(phase) + 0.4 * Math.sin(2 * phase));
    }
  });
  return samples;
}

test("sung notes settle on their keys while the phrase is still open", () => {
  for (const line of [
    [48, 50, 52, 55],
    [60, 60, 64, 67],
    [72, 71, 69, 72],
  ]) {
    const trace = new LiveTrace();
    trace.start();
    play(trace, hum(line));
    assert.deepEqual(
      trace.notes.map((n) => n.pitch),
      line,
    );
    trace.notes.forEach((n, i) => {
      assert.ok(Math.abs(n.from - i * 400) <= 60, `${n.from}`);
      assert.ok(n.to > n.from + 200);
    });
  }
});

test("mouth percussion marks attacks without inventing notes", () => {
  const samples = new Float32Array(sr * 1.6);
  let seed = 1;
  for (let hit = 0; hit < 4; hit++)
    for (let i = 0; i < 0.08 * sr; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      samples[hit * 19200 + i] =
        0.3 * (seed / 2 ** 31 - 1) * Math.exp(-i / (0.02 * sr));
    }
  const trace = new LiveTrace();
  trace.start();
  play(trace, samples);
  assert.equal(trace.hits.length, 4);
  assert.deepEqual(trace.notes, []);
});

test("the trace ignores the room, holds for the model and restarts clean", () => {
  const trace = new LiveTrace();
  play(trace, hum([60]));
  assert.equal(trace.points.length, 0);
  trace.start();
  play(trace, hum([60]));
  trace.hold();
  const { length } = trace;
  play(trace, hum([67]));
  assert.equal(trace.length, length);
  trace.leave(10);
  trace.leave(20);
  assert.equal(trace.left, 10);
  trace.start();
  assert.equal(trace.state, "singing");
  assert.deepEqual([trace.points, trace.notes, trace.hits], [[], [], []]);
});
