import assert from "node:assert/strict";
import test from "node:test";
import { responseSchema } from "../server/schema.ts";
import { applyPatch } from "../src/score/patch.ts";
import { interpretReply } from "../src/model/performance.ts";
import { applyRegion } from "../src/score/region.ts";
import { dry, emptyScore } from "../src/score/score.ts";

function session() {
  const score = emptyScore();
  score.bars = 3;
  score.tracks[0] = [
    [0, 60, 40, 0.8],
    [16, 67, 4],
    [20.25, 64, 1.5, 0.5],
    [32, 72, 2],
  ];
  score.tracks[3] = [
    [15.75, 5, 2],
    [16, 2, 1],
    [31.75, 3, 1, 0.6],
    [32, 1, 1],
  ];
  score.effects[0].delay = 0.2;
  score.effects[3].filter = 0.1;
  return score;
}

const middle = { from: 16, to: 32 };
const take = { target: "Auto", durationMs: 1200, hits: [], tones: [] };

test("cut leaves a gap, splits sustained notes and never retriggers drums", () => {
  const score = session();
  const cut = applyRegion(score, { op: "cut", ...middle });
  assert.equal(cut.bars, 3);
  assert.deepEqual(cut.tracks[0], [
    [0, 60, 16, 0.8],
    [32, 60, 8, 0.8],
    [32, 72, 2],
  ]);
  assert.deepEqual(cut.tracks[3], [
    [15.75, 5, 2],
    [32, 1, 1],
  ]);
  assert.equal(cut.tracks[0][2], score.tracks[0][3]);
  assert.equal(cut.levels, score.levels);
  assert.equal(cut.effects, score.effects);
  assert.deepEqual(score, session());
});

test("trim rebases chords, accents and rests and resizes only whole projects", () => {
  const score = session();
  const trim = applyRegion(score, { op: "trim", ...middle });
  assert.equal(trim.bars, 1);
  assert.deepEqual(trim.tracks[0], [
    [0, 60, 16, 0.8],
    [0, 67, 4],
    [4.25, 64, 1.5, 0.5],
  ]);
  assert.deepEqual(trim.tracks[3], [
    [0, 2, 1],
    [15.75, 3, 1, 0.6],
  ]);
  const lane = applyRegion(score, { op: "trim", lane: 0, ...middle });
  assert.equal(lane.bars, 3);
  assert.deepEqual(lane.tracks[0], trim.tracks[0]);
  assert.equal(lane.tracks[3], score.tracks[3]);
  assert.equal(applyRegion(score, { op: "trim", from: 15.5, to: 32 }).bars, 2);
});

test("copy reads overlapping sources before replacement and preserves surrounding notes", () => {
  const score = session();
  const pasted = applyRegion(score, { op: "copy", ...middle, at: 24 });
  assert.deepEqual(pasted.tracks[0], [
    [0, 60, 24, 0.8],
    [16, 67, 4],
    [20.25, 64, 1.5, 0.5],
    [24, 60, 16, 0.8],
    [24, 67, 4],
    [28.25, 64, 1.5, 0.5],
  ]);
  assert.deepEqual(pasted.tracks[3], [
    [15.75, 5, 2],
    [16, 2, 1],
    [24, 2, 1],
    [39.75, 3, 1, 0.6],
  ]);
  const appended = applyRegion(score, {
    op: "copy",
    lane: 3,
    ...middle,
    at: 48,
  });
  assert.equal(appended.bars, 4);
  assert.equal(appended.tracks[0], score.tracks[0]);
  assert.deepEqual(appended.tracks[3].slice(-2), [
    [48, 2, 1],
    [63.75, 3, 1, 0.6],
  ]);
  assert.deepEqual(score, session());
});

test("duplicate inserts a copy before the next bar and shifts the rest", () => {
  const next = applyRegion(session(), { op: "duplicate", ...middle });
  assert.equal(next.bars, 4);
  assert.deepEqual(next.tracks[0].slice(3), [
    [32, 60, 16, 0.8],
    [32, 67, 4],
    [36.25, 64, 1.5, 0.5],
    [48, 60, 8, 0.8],
    [48, 72, 2],
  ]);
  assert.deepEqual(next.tracks[3].slice(3), [
    [32, 2, 1],
    [47.75, 3, 1, 0.6],
    [48, 1, 1],
  ]);
});

test("delete closes time without a second attack on a held key", () => {
  const next = applyRegion(session(), { op: "delete", ...middle });
  assert.equal(next.bars, 2);
  assert.deepEqual(next.tracks[0], [
    [0, 60, 24, 0.8],
    [16, 72, 2],
  ]);
  assert.deepEqual(next.tracks[3], [
    [15.75, 5, 2],
    [16, 1, 1],
  ]);
  const cleared = applyRegion(next, { op: "delete", from: 0, to: 32 });
  assert.equal(cleared.bars, 1);
  assert.deepEqual(cleared.tracks, emptyScore().tracks);
});

test("insert opens silence, can append empty bars and respects track scope", () => {
  const score = session();
  const inserted = applyRegion(score, { op: "insert", ...middle });
  assert.equal(inserted.bars, 4);
  assert.deepEqual(inserted.tracks[0].slice(0, 3), [
    [0, 60, 16, 0.8],
    [32, 60, 24, 0.8],
    [32, 67, 4],
  ]);
  assert.deepEqual(inserted.tracks[3].slice(0, 2), [
    [15.75, 5, 2],
    [32, 2, 1],
  ]);
  const lane = applyRegion(score, { op: "insert", ...middle, lane: 0 });
  assert.equal(lane.bars, 4);
  assert.equal(lane.tracks[3], score.tracks[3]);
  const appended = applyRegion(score, { op: "insert", from: 48, to: 128 });
  assert.equal(appended.bars, 8);
  assert.deepEqual(appended.tracks, score.tracks);
});

test("lane inserts count downbeat hits and reject a shifted tail crossing bar eight", () => {
  const score = emptyScore();
  score.bars = 7;
  score.tracks[0] = [[106, 67, 6]];
  score.tracks[3] = [[96, 3, 2]];
  const insert = { op: "insert", from: 0, to: 16 };
  assert.equal(applyRegion(score, { ...insert, lane: 3 }).bars, 8);
  const pitched = applyRegion(score, { ...insert, lane: 0 });
  assert.equal(pitched.bars, 8);
  assert.deepEqual(pitched.tracks[0], [[122, 67, 6]]);
  assert.throws(
    () => applyRegion(score, { ...insert, lane: 0, to: 17 }),
    /exceed eight bars/,
  );
  assert.deepEqual(score.tracks[0], [[106, 67, 6]]);
});

test("fractional boundaries never erase or double a hit at the end of a paste", () => {
  const score = emptyScore();
  score.tracks[3] = [
    [0, 1, 1],
    [0.3, 2, 1],
  ];
  const paste = applyRegion(score, { op: "copy", from: 0, to: 0.1, at: 0.2 });
  assert.deepEqual(paste.tracks[3], [
    [0, 1, 1],
    [0.2, 1, 1],
    [0.3, 2, 1],
  ]);
});

test("spoken and written model edits use the same tool and clear FX only on erased tracks", () => {
  const score = session();
  const edit = { region: { op: "cut", from: 0, to: 48, lane: 3 } };
  const spoken = interpretReply(score, take, JSON.stringify({ edit })).score;
  assert.deepEqual(spoken, applyPatch(score, edit));
  assert.equal(spoken.tracks[0], score.tracks[0]);
  assert.equal(spoken.effects[0], score.effects[0]);
  assert.deepEqual(spoken.tracks[3], []);
  assert.deepEqual(spoken.effects[3], dry());
  assert.throws(() => applyPatch(score, { ...edit, bpm: 120 }));
  assert.deepEqual(score, session());
});

test("model schema exposes time edits only for sessions with music and active lanes", () => {
  const schema = (list) =>
    list.find((s) => s.properties.region)?.properties.region;
  assert.equal(
    schema(responseSchema({ score: emptyScore() }).anyOf),
    undefined,
  );
  const score = session();
  const written = schema(responseSchema({ score }).anyOf);
  const spoken = responseSchema({ score, take }).anyOf.find(
    (s) => s.properties.edit,
  ).properties.edit;
  assert.deepEqual(schema(spoken.anyOf), written);
  assert.deepEqual(written.properties.lane.enum, [0, 3]);
  assert.equal(written.properties.from.maximum, 48);
  assert.deepEqual(written.required, ["op", "from", "to"]);
  assert.equal(written.additionalProperties, false);
});

test("bad commands, empty copies and overflow are rejected atomically", () => {
  const score = session();
  const cut = { op: "cut", ...middle };
  for (const command of [
    null,
    [],
    {},
    { ...cut, op: "erase" },
    { ...cut, all: true },
    { ...cut, lane: "0" },
    { ...cut, lane: 2 },
    { ...cut, lane: 5 },
    { ...cut, lane: undefined },
    { ...cut, from: -1 },
    { ...cut, from: NaN },
    { ...cut, to: Infinity },
    { ...cut, to: 50 },
    { ...cut, to: 16 },
    { ...cut, at: 8 },
    { ...cut, from: 0.05 },
    { op: "copy", ...middle },
    { op: "copy", ...middle, at: 113 },
    { op: "copy", from: 42, to: 48, at: 0 },
    { op: "trim", from: 42, to: 48 },
    { op: "insert", from: 0, to: 81 },
  ])
    assert.throws(() => applyRegion(score, command), /No changes applied/);
  assert.deepEqual(score, session());
  score.tracks[0] = Array.from({ length: 65 }, (_, i) => [i / 8, 60, 0.125]);
  const before = structuredClone(score);
  assert.throws(
    () => applyRegion(score, { op: "duplicate", from: 0, to: 16 }),
    /128 events/,
  );
  assert.deepEqual(score, before);
});
