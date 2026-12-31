import assert from "node:assert/strict";
import test from "node:test";
import { timingReference } from "../src/listen/timing.ts";

// Exercise the same attack pattern as sung syllables and mouth percussion.
function guides(times, strength = () => 0.8, tempo) {
  const notes = times.map((t, i) => [t, 55 + (i % 5), strength(i), 120]);
  const hits = times.map((t, i) => [t, 0.25, strength(i)]);
  return [
    timingReference(notes, [], tempo).guide,
    timingReference([], hits, tempo).guide,
  ];
}

test("a missed offbeat leaves a rest in a swung bar without reversing its feel", () => {
  const jitter = [0, 11, -8, 7, 5, -12, -1, 7];
  for (const bpm of [90, 100, 120, 155])
    for (const swing of [0.55, 0.6, 2 / 3]) {
      const times = jitter.map(
        (delta, i) =>
          Math.round(
            120 + ((Math.floor(i / 2) + (i % 2) * swing) * 60000) / bpm,
          ) + delta,
      );
      times.splice(3, 1);
      for (const guide of guides(times)) {
        assert.equal(guide.bpm, bpm);
        assert.equal(guide.bars, 1);
        const late = guide.grid[1];
        assert.ok(Math.abs(late - 4 * swing) < 0.05);
        assert.deepEqual(guide.grid, [
          0,
          late,
          4,
          8,
          Number((8 + late).toFixed(2)),
          12,
          Number((12 + late).toFixed(2)),
        ]);
      }
    }
});

test("a strong swing pattern leaves a deliberate late accent in place", () => {
  const times = Array.from(
    { length: 32 },
    (_, i) => Math.floor(i / 2) * 600 + (i % 2) * 360,
  );
  times[13] += 110;
  for (const guide of guides(times)) {
    assert.equal(guide.bpm, 100);
    assert.deepEqual(guide.grid.slice(12, 15), [24, 27.13, 28]);
  }
});

test("vocal and drum triplets keep their pulse through a crescendo and timing jitter", () => {
  const jitter = [-21, 10, 4, -15, 19, 3, 3, -12, 14, 6, -15, 19];
  const times = jitter.map((delta, i) => 120 + i * 200 + delta);
  const crescendo = (i) => (i % 3 ? 0.52 : 0.69) + Math.floor(i / 3) * 0.08;
  for (const guide of guides(times, crescendo)) {
    assert.ok(Math.abs(guide.bpm - 100) <= 2);
    assert.equal(guide.bars, 1);
    assert.deepEqual(
      guide.grid,
      [0, 1.33, 2.67, 4, 5.33, 6.67, 8, 9.33, 10.67, 12, 13.33, 14.67],
    );
  }
});

test("triplet rests preserve later accents without moving overdubs onto a new clock", () => {
  const jitter = [0, -12, 8, 4, -10, 11, -15, 18, -3, 10, -8, 16];
  const levels = [
    0.92, 0.61, 0.67, 0.79, 0.58, 0.71, 0.93, 0.67, 0.54, 0.83, 0.59, 0.7,
  ];
  for (const bpm of [80, 100, 125, 155])
    for (const rests of [[6], [4, 8], [3, 7]]) {
      const slots = jitter.map((_, i) => i).filter((i) => !rests.includes(i));
      const times = slots.map((i) => Math.round((i * 20000) / bpm) + jitter[i]);
      const strength = (i) => levels[slots[i]];
      for (const guide of guides(times, strength)) {
        assert.ok(Math.abs(guide.bpm - bpm) <= 2);
        assert.equal(guide.bars, 1);
        assert.deepEqual(
          guide.grid,
          slots.map((i) => Number(((4 * i) / 3).toFixed(2))),
        );
      }
      for (const guide of guides(times, strength, 108)) {
        assert.equal(guide.bpm, 108);
        guide.grid.forEach((at, i) =>
          assert.ok(Math.abs((at * 15000) / 108 - times[i]) < 1),
        );
      }
    }
});

test("straight eighths with a rest need clear three-way accents to suggest triplets", () => {
  const slots = [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11];
  const times = slots.map((i) => i * 200);
  for (const guide of guides(times, (i) => (slots[i] % 2 ? 0.6 : 0.9))) {
    assert.equal(guide.bpm, 150);
    assert.deepEqual(
      guide.grid,
      slots.map((i) => i * 2),
    );
  }
});

test("a solitary late syllable cannot force swing, and a fixed tempo preserves offbeats", () => {
  for (const guide of guides([0, 300, 600, 948, 1200, 1500, 1800, 2100])) {
    assert.deepEqual(guide.grid, [0, 2, 4, 6, 8, 10, 12, 14]);
  }
  const times = [0, 360, 600, 1200, 1560, 1800, 2160];
  for (const guide of guides(times, undefined, 104)) {
    assert.equal(guide.bpm, 104);
    guide.grid.forEach((step, i) =>
      assert.ok(Math.abs((step * 15000) / 104 - times[i]) < 1),
    );
  }
});
