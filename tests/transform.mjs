import assert from "node:assert/strict";
import test from "node:test";
import { emptyScore } from "../src/score/score.ts";
import {
  applyTransform,
  transformRules,
  transformSchema,
} from "../src/score/transform.ts";

function session(notes, drums = []) {
  const score = emptyScore();
  score.bars = 1;
  score.bpm = 120;
  score.tracks[0] = notes;
  score.tracks[3] = drums;
  return score;
}
const edit = (score, op, args = {}) =>
  applyTransform(score, { lane: 0, op, ...args }).tracks[0];
const starts = (notes) => notes.map((n) => n[0]);
const pitches = (notes) => notes.map((n) => n[1]);

test("swing and triplets move chords together, protecting flams and the last pickup", () => {
  const score = session([
    [2.1, 64, 1],
    [1, 60, 1, 0.7],
    [1, 67, 1, 0.4],
    [2.2, 64, 1],
    [15.95, 60, 0.25],
  ]);
  const before = structuredClone(score);
  const next = applyTransform(score, {
    op: "quantize",
    lane: 0,
    swing: 0.625,
    strength: 0.5,
  });
  assert.deepEqual(starts(next.tracks[0]), [1.125, 1.125, 2.1, 2.2, 15.95]);
  assert.deepEqual(next.tracks[0][1], [1.125, 67, 1, 0.4]);
  assert.equal(next.tracks[1], score.tracks[1]);
  assert.equal(next.effects, score.effects);
  assert.equal(next.levels, score.levels);
  assert.deepEqual(score, before);
  const melody = session([
    [0, 60, 1.25],
    [1.25, 62, 1.5],
    [2.75, 64, 1],
  ]);
  assert.deepEqual(edit(melody, "quantize", { grid: 12 }), [
    [0, 60, 4 / 3],
    [4 / 3, 62, 4 / 3],
    [8 / 3, 64, 1],
  ]);
  assert.deepEqual(edit(melody, "quantize", { strength: 0 }), melody.tracks[0]);
});

test("groove follows the strongest matching hits without filling absent beats or changing accents", () => {
  const score = session(
    [
      [0, 45, 1, 0.7],
      [4, 48, 1, 0.5],
      [7.9, 52, 1],
    ],
    [
      [0.1, 1, 1],
      [3.9, 3, 1, 0.3],
      [4.25, 2, 1, 0.9],
    ],
  );
  assert.deepEqual(edit(score, "groove", { source: 3 }), [
    [0.1, 45, 1, 0.7],
    [4.25, 48, 1, 0.5],
    [7.9, 52, 1],
  ]);
  assert.deepEqual(
    starts(edit(score, "groove", { source: 3, strength: 0.5 })),
    [0.05, 4.125, 7.9],
  );
});

test("humanize is repeatable and bounded by tempo, neighbors and loop", () => {
  const score = session([
    [0, 65, 1],
    [1, 67, 0.5, 0.8],
    [1, 70, 0.5, 0.4],
    [1.01, 72, 0.5],
    [15.99, 60, 1],
  ]);
  for (const seed of [1, 22, 512, 234411]) {
    const args = { seed, ms: 10, velocity: 0.2 };
    const notes = edit(score, "humanize", args);
    assert.deepEqual(notes, edit(score, "humanize", args));
    assert.equal(notes[1][0], notes[2][0]);
    assert.equal(notes[1][3], notes[2][3] * 2);
    assert.ok(notes[2][0] < notes[3][0]);
    for (const [i, [at, , , velocity]] of notes.entries()) {
      assert.ok(
        at >= 0 && at < 16 && Math.abs(at - score.tracks[0][i][0]) <= 0.08,
      );
      assert.ok(velocity > 0 && velocity <= 1);
    }
  }
  assert.notDeepEqual(
    edit(score, "humanize"),
    edit(score, "humanize", { seed: 2 }),
  );
  const pair = session([
    [15.999997, 60, 1],
    [15.999998, 60, 1],
  ]);
  const [a, b] = starts(edit(pair, "humanize", { seed: 694 })).map(Math.fround);
  assert.ok(a < b && b < 16);
});

test("legato closes chord gaps only to the next attack and gate preserves articulation", () => {
  const score = session([
    [0, 60, 1],
    [0, 67, 2, 0.8],
    [3, 65, 1.5],
  ]);
  assert.deepEqual(edit(score, "legato"), [
    [0, 60, 3],
    [0, 67, 3, 0.8],
    [3, 65, 1.5],
  ]);
  assert.deepEqual(edit(score, "gate", { ratio: 0.5 }), [
    [0, 60, 0.5],
    [0, 67, 1, 0.8],
    [3, 65, 0.75],
  ]);
  assert.deepEqual(edit(score, "reverse"), [
    [11.5, 65, 1.5],
    [14, 67, 2, 0.8],
    [15, 60, 1],
  ]);
});

test("scale correction respects the keyboard edges, transpose and harmony preserve dynamics", () => {
  const score = session([
    [0, 61, 1, 0.8],
    [2, 65, 1],
  ]);
  assert.deepEqual(
    pitches(edit(score, "scale", { root: 0, scale: "major" })),
    [60, 65],
  );
  assert.deepEqual(
    pitches(edit(score, "scale", { root: 2, scale: "major" })),
    [61, 64],
  );
  assert.deepEqual(
    pitches(
      edit(
        session([
          [0, 21, 1],
          [4, 108, 1],
        ]),
        "scale",
        { root: 11, scale: "majorPentatonic" },
      ),
    ),
    [23, 107],
  );
  assert.deepEqual(edit(score, "transpose", { interval: 12 }), [
    [0, 73, 1, 0.8],
    [2, 77, 1],
  ]);
  assert.deepEqual(edit(score, "harmonize", { interval: -12 }), [
    [0, 61, 1, 0.8],
    [0, 49, 1, 0.8 * 0.75],
    [2, 65, 1],
    [2, 53, 1, 0.75],
  ]);
  assert.deepEqual(edit(score, "velocity", { gain: 1.1 }), [
    [0, 61, 1, 0.8 * 1.1],
    [2, 65, 1, 1],
  ]);
});

test("arpeggiator cycles held notes, resets across rests and honors release, order and gate", () => {
  const score = session([
    [0.25, 67, 4, 0.7],
    [0.25, 60, 4],
    [0.25, 64, 4, 0.4],
    [8, 57, 1.25, 0.6],
  ]);
  const notes = edit(score, "arpeggiate", { direction: "upDown", gate: 0.5 });
  assert.deepEqual(notes, [
    [0.25, 60, 0.5],
    [1.25, 64, 0.5, 0.4],
    [2.25, 67, 0.5, 0.7],
    [3.25, 64, 0.5, 0.4],
    [8, 57, 0.5, 0.6],
    [9, 57, 0.25, 0.6],
  ]);
  assert.deepEqual(
    pitches(edit(score, "arpeggiate", { direction: "down", grid: 8 })),
    [67, 64, 57],
  );
  assert.deepEqual(
    pitches(edit(score, "arpeggiate", { direction: "asPlayed" })),
    [67, 60, 64, 67, 57, 57],
  );
  assert.deepEqual(
    pitches(
      edit(
        session([
          [0, 60, 4],
          [0, 67, 1],
          [2, 69, 2],
        ]),
        "arpeggiate",
      ),
    ),
    [60, 60, 60, 69],
  );
});

test("schema and model vocabulary agree, with pitched tools and groove gated by actual tracks", () => {
  const drums = transformSchema(session([], [[0, 1, 1]])).properties;
  assert.deepEqual(drums.lane.enum, [3]);
  assert.deepEqual(drums.op.enum, [
    "quantize",
    "humanize",
    "velocity",
    "reverse",
  ]);
  assert.ok(!drums.scale && !drums.interval && !drums.source);
  const both = transformSchema(session([[0, 60, 1]], [[0, 1, 1]]));
  assert.equal(both.additionalProperties, false);
  assert.deepEqual(both.properties.source.enum, [0, 3]);
  for (const op of both.properties.op.enum)
    assert.ok(transformRules.includes(op));
});

test("unsupported controls, out-of-range notes, collisions and dense patterns fail atomically", () => {
  const score = session(
    [
      [0, 60, 1],
      [0, 61, 1],
    ],
    [[0, 1, 1]],
  );
  const before = structuredClone(score);
  for (const args of [
    {},
    { op: "constructor" },
    { op: "gate" },
    { op: "legato", lane: 3 },
    { op: "reverse", lane: 4 },
    { op: "reverse", lane: "0" },
    { op: "reverse", grid: 16 },
    { op: "quantize", grid: 7 },
    { op: "quantize", strength: NaN },
    { op: "quantize", swing: 0.9 },
    { op: "groove", source: 0 },
    { op: "groove", source: 1 },
    { op: "humanize", seed: 3.2 },
    { op: "humanize", ms: Infinity },
    { op: "scale", root: 0, scale: "major" },
    { op: "scale", root: 1, scale: "unknown" },
    { op: "harmonize", interval: 0 },
    { op: "transpose", interval: 48 },
    { op: "arpeggiate", direction: "unknown" },
    { op: "velocity", gain: "1" },
  ])
    assert.throws(
      () => applyTransform(score, { lane: 0, ...args }),
      /No changes applied/,
    );
  assert.deepEqual(score, before);
  const long = session([[0, 60, 128]]);
  long.bars = 8;
  assert.throws(() => edit(long, "arpeggiate", { grid: 32 }), /128 events/);
  assert.deepEqual(long.tracks[0], [[0, 60, 128]]);
});

test("harmony keeps an existing fifth and drum reversal keeps layered hits together", () => {
  const score = session(
    [
      [0, 60, 3],
      [0, 64, 3],
      [0, 67, 2, 0.9],
    ],
    [
      [0, 1, 1],
      [0, 3, 0.1],
      [12, 2, 0.3],
    ],
  );
  const harmony = edit(score, "harmonize", { interval: 7 });
  assert.deepEqual(
    harmony.filter((n) => n[1] === 67),
    [[0, 67, 2, 0.9]],
  );
  assert.deepEqual(pitches(harmony).sort(), [60, 64, 67, 71, 74]);
  const flip = (s) => applyTransform(s, { lane: 3, op: "reverse" });
  assert.deepEqual(flip(score).tracks[3], [
    [0, 2, 0.3],
    [12, 1, 1],
    [12, 3, 0.1],
  ]);
  assert.deepEqual(flip(flip(score)), score);
});
