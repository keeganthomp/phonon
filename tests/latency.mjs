import test from "node:test";
import assert from "node:assert/strict";
import { createLatencyMeter } from "../src/model/latency.ts";

test("latency ignores stale timestamps and retains bounded same-model percentiles", () => {
  const measure = createLatencyMeter();
  const probe = (model = "a") =>
    measure({ closed: 400, tail: 400 }, model, 450, 810);
  const first = probe();
  first.onSound(NaN);
  first.onSound(805);
  assert.equal(first.reading(), undefined);
  first.onSound(1000);
  first.onSound(1600);
  assert.deepEqual(first.reading(), {
    tail: 400,
    preparation: 50,
    request: 360,
    output: 190,
    total: 1000,
  });
  for (let i = 1; i < 4; i++) probe().onSound(1000 + i);
  probe("b").onSound(5500);
  assert.equal(first.summary(), undefined);
  probe().onSound(1004);
  assert.deepEqual(first.summary(), { count: 5, p50: 1002, p95: 1004 });
  for (let i = 0; i < 50; i++) probe().onSound(1200 - i);
  assert.deepEqual(first.summary(), { count: 50, p50: 1175, p95: 1198 });
  assert.equal(probe("b").summary(), undefined);
});
