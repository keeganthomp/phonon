import test from "node:test";
import assert from "node:assert/strict";
import { outputTime, schedule } from "../src/audio/schedule.ts";
import { emptyScore } from "../src/score/score.ts";
import { worklet } from "./fixture.js";

function phrase(step = 0) {
  const score = { ...emptyScore(), bars: 1, bpm: 120 };
  score.tracks[0] = [[step, 60, 2]];
  return score;
}

test("first sound follows the actual output sample, including leading rests", () => {
  for (const [rate, block, step] of [
    [8000, 128, 0],
    [44100, 128, 1],
    [48000, 256, 1.5],
    [96000, 64, 0],
  ]) {
    const { node, queue, scope } = worklet(undefined, undefined, rate);
    const heard = [];
    queue.submit(phrase(step), true, 0, true, (t) => heard.push(t));
    scope.currentFrame = rate * 3;
    let first;
    const out = new Float32Array(block);
    while (scope.currentFrame < rate * 5.5) {
      node.process([], [[out]]);
      if (first === undefined) {
        const i = out.findIndex((v) => Math.abs(v) >= 0.001);
        if (i >= 0) first = scope.currentFrame + i;
      }
      scope.currentFrame += block;
    }
    assert.ok(first >= rate * (3 + step / 8));
    assert.deepEqual(heard, [(first / rate) * 1000]);
  }
});

test("a fading old note and silent loops cannot report a new onset", () => {
  const { node, queue } = worklet();
  const out = new Float32Array(128);
  queue.submit(phrase(), true, 0);
  for (let i = 0; i < 20; i++) node.process([], [[out]]);
  const silent = phrase();
  silent.levels.fill(0);
  queue.submit(silent, true, 0, true, () => assert.fail("spurious onset"));
  node.process([], [[out]]);
  assert.ok(out.some((v) => Math.abs(v) >= 0.001));
  for (let i = 0; i < 750; i++) node.process([], [[out]]);
  assert.equal(node.probe, 0);
});

test("a delayed onset cannot be attributed to a newer take, edit or pause", () => {
  const mail = [],
    results = [];
  const queue = schedule((m) => mail.push(m.onset));
  const done = (t) => results.push(t);
  queue.submit(phrase(), true, 0, true, done);
  queue.submit(phrase(2), true, 0, true, done);
  queue.acknowledge();
  queue.sounded(100);
  queue.acknowledge();
  queue.sounded(200);
  queue.sounded(201);
  for (const [play, seek] of [
    [true, undefined],
    [false, 0],
    [true, 3],
  ]) {
    queue.submit(phrase(), true, 0, true, done);
    queue.acknowledge();
    queue.submit(phrase(), play, seek, true, done);
    queue.sounded(300);
    queue.acknowledge();
    queue.sounded(400);
  }
  assert.deepEqual(results, [200]);
  assert.deepEqual(mail, [true, true, true, false, true, false, true, false]);
});

test("device timestamps include output latency exactly once, with a startup fallback", () => {
  const ctx = { currentTime: 12, baseLatency: 0.005, outputLatency: 0.02 };
  for (const getOutputTimestamp of [
    undefined,
    () => ({ contextTime: 0, performanceTime: 0 }),
  ]) {
    const now = performance.now();
    const at = outputTime({ ...ctx, getOutputTimestamp }, 11.99);
    assert.ok(at >= now + 14.99 && at <= performance.now() + 15.01);
  }
  ctx.getOutputTimestamp = () => ({
    contextTime: 11.5,
    performanceTime: 15500,
  });
  assert.equal(outputTime(ctx, 11.75), 15750);
});
