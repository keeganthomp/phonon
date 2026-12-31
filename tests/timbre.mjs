import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { effectIds } from "../src/score/effects.ts";
import { frameCount, renderLoop } from "../src/audio/render.ts";
import { emptyScore } from "../src/score/score.ts";
import { worklet } from "./fixture.js";

const mod = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
const rms = (a) => Math.sqrt(a.reduce((sum, x) => sum + x * x, 0) / a.length);

function afterEdit(before, after, at, frames, rate = 48000) {
  const { node, queue } = worklet(undefined, undefined, rate);
  queue.submit(before, true, 0);
  const audio = new Float32Array(at + frames);
  for (let i = 0; i < audio.length; i += 128) {
    if (i === at && after) queue.submit(after, true);
    node.process([], [[audio.subarray(i, i + 128)]]);
  }
  return audio.subarray(at);
}

test("editing a later note leaves the current tone and its effects intact", () => {
  for (const [lane, pitch, next] of [
    [0, 60, 64],
    [3, 3, 1],
  ]) {
    const score = { ...emptyScore(), bars: 1, bpm: 120 };
    const phrase = (later) => [
      [0, pitch, 4],
      [4, later, 1],
    ];
    score.tracks[lane] = phrase(next);
    score.effects[lane] = Object.fromEntries(effectIds.map((id) => [id, 0.5]));
    const tracks = score.tracks.slice();
    tracks[lane] = phrase(pitch);
    // The hat has stopped by now, but its first echo is still pending.
    const reference = afterEdit(score, null, 8192, 16384);
    assert.ok(reference.subarray(12000 - 8192, 24000 - 8192).some(Boolean));
    const edited = afterEdit({ ...score, tracks }, score, 8192, 16384);
    const change = edited.findIndex((x, i) => x !== reference[i]);
    assert.equal(change, -1, `lane ${lane} diverged at sample ${change}`);
  }
});

test("a shared delay remembers simultaneous hits independent of order and count", () => {
  const hat = [0, 3, 1],
    rim = [0, 7, 1, 0.01];
  function kit(notes) {
    const score = { ...emptyScore(), bars: 1, bpm: 120 };
    score.tracks[3] = notes;
    score.effects[3].delay = 1;
    return score;
  }
  const echo = (from, to, at = 8192) =>
    afterEdit(kit(from), to && kit(to), at, 8192);
  const reference = echo([hat, rim]);
  assert.ok(reference.some(Boolean));
  assert.equal(
    echo([hat, rim], [rim, hat]).findIndex((x, i) => x !== reference[i]),
    -1,
  );
  for (const notes of [
    [hat, rim],
    [rim, hat],
    [hat, hat, rim],
  ]) {
    const kept = notes.filter((_, i) => i !== notes.indexOf(hat));
    assert.ok(!echo(notes, kept).some(Boolean));
  }
  // The last beat can still be in the delay line after the bar wraps.
  const late = [15, 3, 1];
  const silent = echo([rim, late], [rim], 96000 + 5632);
  assert.ok(!silent.some(Boolean));
});

test("switching delay on mid-hit tracks the sounding voice", () => {
  const dry = emptyScore();
  dry.tracks[3] = [[0, 3, 1]];
  const wet = { ...dry, effects: emptyScore().effects };
  wet.effects[3].delay = 1;
  const removed = { ...wet, tracks: emptyScore().tracks };
  removed.tracks[3] = [[8, 1, 1]];
  const { node, queue } = worklet();
  const block = new Float32Array(128);
  queue.submit(dry, true, 0);
  for (let i = 0; i < 16384; i += 128) {
    if (i === 512) queue.submit(wet, true);
    if (i === 8192) queue.submit(removed, true);
    node.process([], [[block]]);
    if (i >= 8192) assert.ok(!block.some(Boolean));
  }
});

test("resizing a note held across a loop uses its original attack", () => {
  // At 180 BPM and 49152 Hz a sixteenth is exactly 4096 samples.
  const synth = (len) => {
    const score = { ...emptyScore(), bars: 1, bpm: 180 };
    score.tracks[4] = [[14, 69, len]];
    return score;
  };
  const render = (a, b) =>
    afterEdit(synth(a), b && synth(b), 17 * 4096, 4 * 4096, 49152);
  for (const [old, next] of [
    [5, 6],
    [6, 4],
  ]) {
    const expected = render(next);
    assert.ok(expected.subarray(512, 4096).some(Boolean));
    assert.equal(
      render(old, next).findIndex((x, i) => x !== expected[i]),
      -1,
    );
  }
});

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
