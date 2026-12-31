import assert from "node:assert/strict";
import test from "node:test";
import { responseSchema } from "../server/schema.ts";
import { applyPatch } from "../src/score/patch.ts";
import { interpretReply } from "../src/model/performance.ts";
import { emptyScore } from "../src/score/score.ts";

function session() {
  const score = emptyScore();
  score.bars = 1;
  score.tracks[0] = [
    [9, 67, 1],
    [0, 60, 1.5],
    [0, 64, 2],
    [4.125, 69, 2.4, 0.7],
  ];
  score.tracks[3] = [
    [0, 1, 1],
    [2, 3, 1, 0.6],
    [4.25, 2, 1, 0.8],
    [12, 2, 1],
  ];
  score.effects[0].delay = 0.2;
  return score;
}

test("adjust uses stable time order across chords and preserves untouched notes and mixer", () => {
  const score = session();
  const next = applyPatch(score, {
    adjust: { lane: 0, notes: [3], transpose: -1, stretch: 2 },
  });
  const [last, first, second] = score.tracks[0];
  assert.deepEqual(next.tracks[0], [
    first,
    second,
    [4.125, 68, 4.8, 0.7],
    last,
  ]);
  assert.equal(next.tracks[0][1], second);
  assert.equal(next.tracks[3], score.tracks[3]);
  assert.equal(next.effects, score.effects);
  assert.equal(next.levels, score.levels);
  assert.deepEqual(score, session());
});

const take = { target: "Auto", durationMs: 1200, hits: [], tones: [] };
test("a spoken correction applies to the second hit and later edits keep its own accent", () => {
  const { score } = interpretReply(
    session(),
    take,
    '{"edit":{"adjust":{"lane":3,"notes":[2],"pitch":2}}}',
  );
  assert.deepEqual(score.tracks[3][1], [2, 2, 1, 0.6]);
  const late = applyPatch(score, {
    adjust: { lane: 3, match: 2, shift: 0.125 },
  });
  const soft = applyPatch(late, {
    adjust: { lane: 3, notes: [3, 4], gain: 0.5 },
  });
  assert.deepEqual(soft.tracks[3], [
    [0, 1, 1],
    [2.125, 2, 1, 0.6],
    [4.375, 2, 1, 0.4],
    [12.125, 2, 1, 0.5],
  ]);
  const loud = applyPatch(soft, { adjust: { lane: 3, notes: [2], gain: 2 } });
  assert.equal(loud.tracks[3][1][3], 1);
});

test("timing changes resolve all indices before notes cross", () => {
  const score = applyPatch(session(), {
    adjust: { lane: 3, notes: [1, 2], shift: 5 },
  });
  assert.deepEqual(score.tracks[3], [
    [4.25, 2, 1, 0.8],
    [5, 1, 1],
    [7, 3, 1, 0.6],
    [12, 2, 1],
  ]);
});

test("invalid selections, conflicting edits and collisions never change a project", () => {
  const score = session();
  const base = { lane: 0, notes: [1], pitch: 65 };
  for (const change of [
    null,
    {},
    { lane: 0, notes: [2] },
    { lane: 0, pitch: 65 },
    { ...base, lane: 4 },
    { ...base, lane: "0" },
    { ...base, match: 60 },
    { lane: 0, match: 71, transpose: 1 },
    { ...base, transpose: 1 },
    { ...base, gain: "0.5" },
    { ...base, shift: NaN },
    { ...base, foo: 1 },
    { ...base, pitch: 64 },
    { ...base, shift: -1 },
    { ...base, pitch: 109 },
    { lane: 0, notes: [1], transpose: 0.5 },
    { lane: 3, match: 2, stretch: 2 },
    { lane: 3, match: 2, transpose: 1 },
    { lane: 3, match: 2, pitch: 8 },
    { lane: 3, notes: [1, 4], shift: 4 },
    ...[[], [0], [2, 2], [1, 5], [1.1], ["2"], null, 2].map((notes) => ({
      ...base,
      notes,
    })),
  ])
    assert.throws(
      () => applyPatch(score, { adjust: change }),
      /No changes applied/,
    );
  assert.throws(() => applyPatch(score, { adjust: base, bpm: 100 }));
  assert.deepEqual(score, session());
});

test("only prompts and Auto expose adjust and only for populated lanes", () => {
  const adjust = (list) =>
    list.find((s) => s.properties.adjust)?.properties.adjust;
  const score = emptyScore();
  assert.equal(adjust(responseSchema({ score }).anyOf), undefined);
  score.tracks[3] = session().tracks[3];
  const drums = adjust(responseSchema({ score }).anyOf).properties;
  assert.deepEqual(drums.lane.enum, [3]);
  assert.equal(drums.transpose, undefined);
  assert.equal(drums.notes.items.maximum, 4);
  const auto = responseSchema({ score: session(), take }).anyOf.find(
    (s) => s.properties.edit,
  ).properties.edit;
  assert.deepEqual(adjust(auto.anyOf).properties.lane.enum, [0, 3]);
  assert.ok(
    !JSON.stringify(
      responseSchema({ score, take: { ...take, target: "Hum" } }),
    ).includes("adjust"),
  );
});
