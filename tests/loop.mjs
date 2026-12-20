import test from "node:test";
import assert from "node:assert/strict";
import { emptyScore } from "../src/score.ts";
import { worklet } from "./fixture.js";

function render(node, frames) {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i += 128)
    node.process([], [[out.subarray(i, i + 128)]]);
  return out;
}

test("one-shot playback stops on the audio thread, even with a stalled UI", () => {
  for (const [sr, bpm] of [
    [48000, 120],
    [44100, 113],
    [96000, 97.25],
  ]) {
    const score = { ...emptyScore(), bars: 1, bpm };
    score.tracks[1] = [[0, 60, 16]];
    score.tracks[3] = [[0, 1, 1]];
    const frames = Math.floor((sr * 240) / bpm);
    let ended = 0;
    // Withhold all meter acks. Switch looping off during the first bar.
    const { node, queue } = worklet(
      (m) => {
        if (!m) ended++;
      },
      undefined,
      sr,
    );
    queue.submit(score, true, 0);
    render(node, 256);
    queue.submit(score, true, undefined, false);
    const tail = render(node, frames + 1024).subarray(frames - 256 - 128);
    assert.equal(ended, 1);
    assert.ok(tail.subarray(0, 127).some(Boolean));
    assert.ok(!tail.subarray(127).some(Boolean));
    queue.submit(score, true, 0);
    assert.ok(
      render(node, frames + 1024)
        .subarray(frames)
        .some(Boolean),
    );
    assert.equal(ended, 1);
  }
});

test("a future edit preserves the held key and a removal releases it in 4 ms", () => {
  const score = emptyScore();
  const held = [0, 60, 8],
    future = [9, 72, 4];
  score.tracks[0] = [held, future];
  function afterEdit(notes, style = 0) {
    const { node, queue } = worklet();
    queue.submit(score, true, 0);
    render(node, 4800);
    if (notes)
      queue.submit(
        { ...score, style, tracks: [notes, ...score.tracks.slice(1)] },
        true,
      );
    return render(node, 4096);
  }
  const reference = afterEdit();
  assert.ok(reference[0] > 0.1);
  assert.deepEqual(afterEdit([held, [9, 70, 4]]), reference);
  assert.deepEqual(afterEdit(score.tracks[0], 2), reference);
  const cut = afterEdit([future]);
  assert.equal(cut[0], reference[0]);
  assert.ok(!cut.subarray(192).some(Boolean));
});

test("a sustained pad survives more than 64 short hits when voices are free", () => {
  const score = { ...emptyScore(), bpm: 120 };
  score.tracks[1] = [[0, 60, 128]];
  function ending() {
    const { node, queue } = worklet();
    queue.submit(score, true, 0);
    return render(node, 98 * 6000).slice(-512);
  }
  const pad = ending();
  assert.ok(pad.some(Boolean));
  score.tracks[3] = Array.from({ length: 96 }, (_, i) => [i, 3, 1]);
  assert.deepEqual(ending(), pad);
});

test("a live tempo change retimes only the remaining sustain", () => {
  function held(length, bpm) {
    const score = { ...emptyScore(), bpm: 120 };
    score.tracks[4] = [[0, 60, length]];
    const { node, queue } = worklet();
    queue.submit(score, true, 0);
    render(node, 12000); // Two steps have already played.
    queue.submit({ ...score, bpm }, true);
    return render(node, 96000);
  }
  // Six steps remain. At 180 BPM they last four original steps, at 60 BPM twelve.
  for (const [tempo, length] of [
    [180, 6],
    [60, 14],
  ]) {
    const actual = held(8, tempo),
      expected = held(length, 120);
    assert.ok(actual.every((x, i) => Math.abs(x - expected[i]) < 1e-6));
  }
});
