import assert from "node:assert/strict";
import { test } from "node:test";
import { Detail } from "../src/art/detail.ts";

const run = (detail, ms, frames) => {
  let changes = 0;
  for (let i = 0; i < frames; i++) if (detail.sample(ms, 2)) changes++;
  return changes;
};

test("a steady display keeps full detail at any refresh rate", () => {
  for (const ms of [8.3, 16.7, 33.3]) {
    const detail = new Detail();
    assert.equal(run(detail, ms, 2000), 0);
    assert.equal(detail.ratio(2), 1.75);
  }
});

test("half-rate frames on a 60 Hz display lower detail to a floor", () => {
  const detail = new Detail();
  run(detail, 16.7, 60);
  run(detail, 33.3, 13);
  assert.ok(detail.ratio(2) < 1.75);
  run(detail, 33.3, 90);
  assert.ok(detail.ratio(2) >= 0.85);
});

test("a raise that fails is retried less and less often", () => {
  const detail = new Detail();
  run(detail, 16.7, 60);
  let changes = 0;
  // This machine only keeps up below a ratio of 1.3.
  for (let i = 0; i < 20000; i++)
    if (detail.sample(detail.ratio(2) > 1.3 ? 33.3 : 16.7, 2)) changes++;
  assert.ok(changes < 16, `${changes} changes`);
  assert.ok(changes > 2);
});
