import test from "node:test";
import assert from "node:assert/strict";
import { applyPatch } from "../src/score/patch.ts";
import { auditionEdit } from "../src/audio/schedule.ts";
import { rawScore, roomTail, worklet } from "./fixture.js";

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
    const score = { ...rawScore(), bars: 1, bpm };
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
  const score = rawScore();
  const held = [0, 60, 8],
    future = [9, 72, 4];
  score.tracks[0] = [held, future];
  function afterEdit(notes, style = 0, frames = 4800) {
    const { node, queue } = worklet();
    queue.submit(score, true, 0);
    render(node, frames);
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
  // Changing the next key exactly at note-off preserves the entire release.
  const end = (held[2] * 15 * 48000) / score.bpm;
  assert.deepEqual(
    afterEdit([held, [9, 70, 4]], 0, end),
    afterEdit(undefined, 0, end),
  );
  assert.deepEqual(afterEdit(score.tracks[0], 2), reference);
  const cut = afterEdit([future]);
  assert.equal(cut[0], reference[0]);
  assert.ok(!cut.subarray(192 + roomTail()).some(Boolean));
});

// At 180 BPM and 49,152 Hz each step is exactly 4096 frames.
function editAtTwo(score, next = score, seek) {
  const { node, queue } = worklet(undefined, undefined, 49152);
  queue.submit(score, true, 0);
  render(node, 8192);
  assert.equal(auditionEdit(score, next, true, 2), false);
  queue.submit(next, true, seek);
  return render(node, 32768);
}

test("a new pitch or instrument joins a held note for its remaining time", () => {
  const p = { ...rawScore(), bpm: 180 };
  p.tracks[0] = [
    [0, 60, 5],
    [112, 65, 4],
  ];
  const settled = 384 + roomTail(49152);
  for (const next of [
    applyPatch(p, { adjust: { lane: 0, notes: [1], transpose: 2 } }),
    applyPatch(p, { move: [0, 4], synth: 2 }),
  ]) {
    const expected = structuredClone(next);
    const held = expected.tracks.find((t) => t.length)[0];
    held[0] = 2;
    held[2] -= 2;
    const output = editAtTwo(p, next);
    assert.ok(output.slice(384, 1024).some(Boolean));
    assert.deepEqual(output.slice(settled), editAtTwo(expected).slice(settled));
    assert.ok(!output.slice(-4096).some(Boolean));
  }
});

test("changing a held note's length preserves its attack, phase and release", () => {
  const p = { ...rawScore(), bpm: 180 };
  p.tracks[4] = [[0, 69, 4]];
  for (const stretch of [0.75, 1.5]) {
    const next = applyPatch(p, { adjust: { lane: 4, notes: [1], stretch } });
    assert.deepEqual(editAtTwo(p, next), editAtTwo(next));
  }
});

test("live edits never revive a drum, a superseded key or a skipped attack", () => {
  const p = { ...rawScore(), bpm: 180 };
  p.tracks[4] = [
    [0, 69, 8],
    [0.25, 69, 0.25],
  ];
  const future = applyPatch(p, {
    tracks: {
      4: [...p.tracks[4], [12, 72, 1]],
      3: [
        [0, 1, 4],
        [12, 2, 1],
      ],
    },
  });
  const released = editAtTwo(p, future).subarray(roomTail(49152));
  assert.ok(!released.some(Boolean));
  const shifted = applyPatch(p, { tracks: { 4: [[0, 68, 8]] } });
  // A seek fades whatever was sounding over 4 ms.
  assert.ok(!editAtTwo(p, shifted, 3).subarray(256).some(Boolean));
});

test("a sustained pad survives more than 64 short hits when voices are free", () => {
  const score = { ...rawScore(), bpm: 120 };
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

test("repeated attacks preserve accents without choking a chord or the pad underneath", () => {
  // At 120 BPM, a sixteenth is 27.5 cycles of A3 and 55 cycles of A4.
  // An overlapping oscillator cancels one attack and doubles the other.
  function attack(lane, pitch, repeat, harmony) {
    const score = { ...rawScore(), bpm: 120 };
    if (harmony === "chord") score.tracks[lane].push([0, pitch + 7, 4]);
    if (harmony === "pad") score.tracks[1].push([0, pitch, 4]);
    if (repeat) score.tracks[lane].push([0, pitch, 1]);
    score.tracks[lane].push([1, pitch, 1, 0.7]);
    const { node, queue } = worklet();
    queue.submit(score, true, 0);
    return render(node, 12000).subarray(6000 + 192 + roomTail()); // 4 ms taper
  }
  for (const lane of [0, 2, 4]) {
    for (const pitch of [57, 69])
      assert.deepEqual(attack(lane, pitch, true), attack(lane, pitch, false));
    for (const harmony of ["chord", "pad"]) {
      const layered = attack(lane, 57, true, harmony);
      assert.deepEqual(layered, attack(lane, 57, false, harmony));
      assert.notDeepEqual(layered, attack(lane, 57, false));
    }
  }
  assert.notDeepEqual(attack(1, 57, true), attack(1, 57, false));
});

test("a live tempo change retimes only the remaining sustain", () => {
  function held(length, bpm) {
    const score = { ...rawScore(), bpm: 120 };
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
