import assert from "node:assert/strict";
import test from "node:test";
import { applyPatch, instructions } from "../src/score/patch.ts";
import { editLimit, editTools } from "../src/score/tools.ts";
import { dry, emptyScore, readScore } from "../src/score/score.ts";
import { changes, reuseLanes } from "../src/audio/schedule.ts";
import { effectIds, processors } from "../src/score/effects.ts";
import { responseSchema } from "../server/schema.ts";
import { demo } from "./fixture.js";

test("ordered edits see newly created notes and fail as one unit", () => {
  const score = applyPatch(emptyScore(), {
    bars: 1,
    tracks: { 0: [[0, 60, 2]] },
  });
  const before = structuredClone(score);
  const first = { region: { op: "duplicate", from: 0, to: 16 } };
  const second = { adjust: { lane: 0, notes: [2], transpose: 2 } };
  const third = { effects: { 0: { chorus: 0.2 } } };
  const edits = [first, second, third];
  const next = applyPatch(score, { edits });
  assert.deepEqual(next.tracks[0], [
    [0, 60, 2],
    [16, 62, 2],
  ]);
  assert.equal(next.effects[0].chorus, 0.2);
  const schema = responseSchema({ score }).anyOf.find((s) => s.properties.edits)
    .properties.edits.items;
  assert.equal(
    schema.anyOf.find((s) => s.properties.region).properties.region.properties
      .from.maximum,
    128,
  );
  for (const patch of [
    { edits: [] },
    { edits: [second, first] },
    { edits: Array(editLimit + 1).fill(third) },
    { edits, bpm: 88 },
    ...[
      {},
      null,
      { ...second, ...third },
      { edits },
      { tracks: { 0: [] } },
      { transport: "undo" },
      { constructor: {} },
      { effects: { 0: { drive: 1.001 } } },
    ].map((bad) => ({ edits: [...edits, bad] })),
  ]) {
    assert.throws(() => applyPatch(score, patch), /No changes applied/);
    assert.deepEqual(score, before);
  }
});

test("model vocabulary, effect slots and the saved mixer agree, even after resets", () => {
  const score = demo();
  const schema = responseSchema({ score });
  for (const key of Object.keys(editTools)) {
    assert.ok(schema.anyOf.some((s) => s.properties[key]));
    assert.ok(
      !responseSchema({ score: emptyScore() }).anyOf.some(
        (s) => s.properties[key],
      ),
    );
  }
  assert.equal(instructions(emptyScore()).includes("arpeggiate"), false);
  const effects = Object.fromEntries(
    effectIds.map((id) => [id, processors[id].suggested / 100]),
  );
  for (const id of effectIds) {
    assert.ok(instructions(score).includes(id));
    assert.ok(schema.$defs.rack.properties[id]);
    const fx = applyPatch(score, { effects: { 0: { [id]: effects[id] } } });
    assert.notEqual(reuseLanes(score, fx), score);
    assert.deepEqual(changes(fx, score), []);
    assert.equal(reuseLanes(fx, readScore(JSON.parse(JSON.stringify(fx)))), fx);
    assert.equal(
      reuseLanes(score, applyPatch(fx, { effects: { 0: { [id]: 0 } } })),
      score,
    );
  }
  const stacked = applyPatch(score, {
    effects: { 0: effects, 1: { drive: 0.5 } },
  });
  const updated = applyPatch(stacked, {
    effects: { 0: { reset: true, air: 0.2 }, 1: { reset: false, air: 0.2 } },
  });
  assert.deepEqual(updated.effects[0], { ...dry(), air: 0.2 });
  assert.deepEqual(updated.effects[1], { ...dry(), air: 0.2, drive: 0.5 });
  for (const change of [
    { reset: 1 },
    null,
    {},
    [],
    { crush: -0.1 },
    { air: NaN },
    { bass: Infinity },
    { delay: "1" },
    { highpass: true },
    { toString: 0 },
    JSON.parse('{"__proto__":1}'),
  ])
    assert.throws(() => applyPatch(score, { effects: { 0: change } }));
});
