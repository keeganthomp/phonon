import test from "node:test";
import assert from "node:assert/strict";
import { applyPatch } from "../src/patch.ts";
import { demo } from "./fixture.js";

test("partial edits preserve untouched lanes, snapshot and mix", () => {
  const score = demo();
  const copy = structuredClone(score);
  const bass = [
    [0, 36, 3],
    [6, 43, 2],
  ];
  const raw = JSON.stringify({
    bpm: 110,
    levels: { 1: 0 },
    tracks: { 2: bass },
  });
  const next = applyPatch(score, "```json\n" + raw + "\n```");
  assert.equal(next.bpm, 110);
  assert.deepEqual(next.levels, [0.86, 0, 0.84, 0.79]);
  assert.deepEqual(next.tracks[2], bass);
  for (const i of [0, 1, 3]) assert.equal(next.tracks[i], score.tracks[i]);
  assert.deepEqual(score, copy);
  assert.deepEqual(applyPatch(next, '{"tracks":{"2":[]}}').tracks[2], []);
});

test("full lane arrays and empty edits remain compatible", () => {
  const score = demo();
  const edit = {
    levels: [1, 0.1, 0.9, 0.8],
    tracks: [[], [], [], [[10, 2, 1]]],
  };
  const next = applyPatch(score, JSON.stringify(edit));
  assert.deepEqual(next, { ...score, ...edit });
  assert.deepEqual(applyPatch(next, "{}"), next);
});

test("a lane can contain 128 events including chords and layered drums", () => {
  const keys = Array.from({ length: 128 }, (_, i) => [
    Math.floor(i / 4) * 4,
    [60, 64, 67, 71][i % 4],
    4,
  ]);
  const drums = [
    [0, 1, 1],
    [0, 3, 1, 0.6],
  ];
  const next = applyPatch(demo(), { tracks: { 0: keys, 3: drums } });
  assert.deepEqual(next.tracks[0], keys);
  assert.deepEqual(next.tracks[3], drums);
  assert.throws(() =>
    applyPatch(next, { tracks: { 0: [...keys, [127, 72, 1]] } }),
  );
});

test("invalid model edits fail atomically with no inherited property writes", () => {
  const score = demo();
  const copy = structuredClone(score);
  for (const raw of [
    "not JSON",
    '["bpm"]',
    "null",
    '{"__proto__":{"bpm":80}}',
    '{"constructor":{}}',
    '{"tracks":{"__proto__":[]}}',
    '{"levels":{"01":1}}',
    '{"levels":{"4":0.4}}',
    '{"tracks":{"0":[[0,60,2],[0,64,1],[0,60,1,0.5]]}}',
    '{"tracks":{"3":[[0,1,1],[0,1,1]]}}',
    '{"tracks":{"0":[[64,60,2],[64.0000001,60,1]]}}',
    '{"tracks":{"0":[[127.9999999,60,2]]}}',
    '{"tracks":{"3":[[0,60,1]]}}',
    '{"levels":{"1":3},"bpm":120}',
    '{"bpm":"100"}',
    '{"tracks":[[]]}',
    '{"tracks":null}',
  ])
    assert.throws(() => applyPatch(score, raw), /No changes applied/);
  assert.deepEqual(score, copy);
});

test("new work and legacy sessions start dry, per-track effects require a separate edit", async () => {
  const { emptyScore, readScore, dry } = await import("../src/score.ts");
  const empty = emptyScore();
  assert.deepEqual(empty.tracks, [[], [], [], []]);
  assert.ok(
    empty.effects.every((fx) => Object.values(fx).every((x) => x === 0)),
  );
  const { effects, ...legacy } = demo();
  const restored = readScore({ ...legacy, wet: 0.24, bright: 0.72 });
  assert.deepEqual(restored, demo());
  const verb = { effects: { 0: { reverb: 0.22 } } };
  const result = applyPatch(restored, verb);
  assert.deepEqual(result.effects[0], { ...dry(), reverb: 0.22 });
  assert.deepEqual(result.effects.slice(1), effects.slice(1));
  assert.equal(result.tracks, restored.tracks);
  const echo = applyPatch(result, { effects: { 0: { delay: 0.2 } } });
  assert.equal(echo.effects[0].reverb, 0.22);
  assert.deepEqual(applyPatch(echo, { tracks: { 0: [] } }).effects[0], dry());
  assert.throws(() => applyPatch(empty, verb));
  for (const change of [
    { wet: 0.3 },
    { bright: 0.8 },
    { ...verb, tracks: { 1: [] } },
    { ...verb, bpm: 100 },
    { effects: { 4: { reverb: 1 } } },
    { effects: { 0: { reverb: 1.1 } } },
    { effects: { 0: { other: 1 } } },
  ])
    assert.throws(() => applyPatch(restored, change));
});

test("only model-requested lanes repeat, preserving chords, groove and accents", () => {
  const before = demo();
  const bar = [
    [0, 1, 1],
    [0, 3, 0.5, 0.8],
    [4.25, 2, 1],
  ];
  for (const repeat of [16, 32, 64]) {
    const result = applyPatch(before, { tracks: { 3: bar }, repeat });
    assert.equal(result.tracks[0], before.tracks[0]);
    assert.equal(result.tracks[3].length, (128 / repeat) * bar.length);
    assert.deepEqual(result.tracks[3].slice(0, 3), bar);
    assert.deepEqual(result.tracks[3].at(-1), [128 - repeat + 4.25, 2, 1]);
  }
  assert.deepEqual(applyPatch(before, { tracks: { 3: bar } }).tracks[3], bar);
  assert.deepEqual(before, demo());
});

test("bad patterns fail atomically, including collisions after float32 conversion", () => {
  const score = demo();
  for (const bad of [
    { repeat: 16 },
    { repeat: 0, tracks: { 0: [[0, 60, 1]] } },
    { repeat: "16", tracks: { 0: [[0, 60, 1]] } },
    { repeat: 16, tracks: { 0: [[16, 60, 1]] } },
    { repeat: 16, tracks: { 0: [[15.999999, 60, 1]] } },
    {
      repeat: 16,
      tracks: {
        0: [
          [0, 60, 1],
          [0.000001, 60, 1],
        ],
      },
    },
    {
      repeat: 16,
      tracks: { 0: Array.from({ length: 17 }, (_, i) => [0, 60 + i, 1]) },
    },
  ])
    assert.throws(() => applyPatch(score, bad), /No changes applied/);
  assert.deepEqual(score, demo());
});

test("short loops survive loading and extension without mutating the source", async () => {
  const { emptyScore, readScore } = await import("../src/score.ts");
  const { reuseLanes } = await import("../src/schedule.ts");
  const { bars, ...legacy } = demo();
  assert.equal(readScore(legacy).bars, 8);
  const first = applyPatch(emptyScore(), {
    tracks: {
      0: [
        [0, 60, 2],
        [4, 64, 2],
        [8, 67, 2],
      ],
    },
  });
  assert.equal(first.bars, 1);
  assert.equal(readScore(first).bars, 1);
  const next = applyPatch(first, { bars: 2 });
  assert.equal(reuseLanes(first, next).bars, 2);
  assert.equal(first.tracks[0].length, 3);
  assert.equal(next.tracks[0].length, 6);
  for (const value of [0, 1.5, 9, null, "1"])
    assert.throws(() => applyPatch(first, { bars: value }));
  assert.throws(() => applyPatch(next, { bars: 1 }));
});
