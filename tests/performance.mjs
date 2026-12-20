import assert from "node:assert/strict";
import test from "node:test";
import { demo } from "../src/score.ts";
import { interpretReply, validTake } from "../src/performance.ts";
import { PhraseGate } from "../src/phrase.ts";
import { perform } from "../src/models.ts";

const times = [0, 90, 200, 305, 400, 500];
const take = {
  target: "Auto",
  durationMs: 920,
  hits: times.map((ms, i) => [ms + 120, 1, i % 2 ? 0.6 : 1]),
  tones: [
    [120, 55, 1, 180],
    [320, 57, 0.8, 220],
  ],
};
test("labels correct measured hits without quantizing accents or the spaces between them", () => {
  const before = demo();
  const labels = [1, 3, 2, 3, 1, 2];
  const { score, lanes } = interpretReply(
    before,
    take,
    JSON.stringify({ drums: labels }),
  );
  assert.deepEqual(lanes, [3]);
  for (let lane = 0; lane < 3; lane++)
    assert.equal(score.tracks[lane], before.tracks[lane]);
  assert.deepEqual(
    score.tracks[3],
    times.map((ms, i) => [
      (ms * before.bpm) / 15000,
      labels[i],
      1,
      take.hits[i][2],
    ]),
  );
  const mixed = interpretReply(
    before,
    take,
    '{"drums":[1,0,0,0,0,3],"keys":[0,59]}',
  );
  assert.deepEqual(mixed.score.tracks[0], [
    [(200 * before.bpm) / 15000, 59, (220 * before.bpm) / 15000, 0.8],
  ]);
  assert.deepEqual(
    mixed.score.tracks[3].map((n) => n[1]),
    [1, 3],
  );
});
test("Auto handles spoken edits and transport without requiring a wake word", () => {
  const before = demo();
  assert.deepEqual(interpretReply(before, take, '{"transport":"undo"}'), {
    transport: "undo",
  });
  const next = interpretReply(
    before,
    take,
    '{"edit":{"levels":{"3":0},"bpm":104}}',
  );
  assert.equal(next.score.bpm, 104);
  assert.equal(next.score.levels[3], 0);
  assert.equal(next.score.tracks, before.tracks);
  assert.deepEqual(next.lanes, []);
});
test("invalid, ambiguous and off-target model replies keep the score intact", () => {
  const before = demo();
  const expected = structuredClone(before);
  for (const raw of [
    "{}",
    '{"transport":"stop"}',
    '{"edit":{"bpm":99}}',
    '{"keys":[58,61]}',
    '{"drums":[1]}',
    '{"drums":[1,3,4,2,3,1]}',
    '{"drums":[0,0,0,0,0,0]}',
    '{"__proto__":{}}',
  ])
    assert.throws(() =>
      interpretReply(before, { ...take, target: "Beatbox" }, raw),
    );
  assert.deepEqual(before, expected);
  assert.ok(validTake(take));
  for (const bad of [
    { target: ["Auto"] },
    { durationMs: 52001 },
    { audio: "not allowed" },
    {
      hits: [
        [1, 1, 1],
        [1, 2, 1],
      ],
    },
    { tones: [[0, 55, 1, 0]] },
  ])
    assert.ok(!validTake({ ...take, ...bad }));
});
test("a breath mid-sentence stays in one model request", () => {
  const gate = new PhraseGate(48000, true);
  const push = (r) => gate.push(new Float32Array(960).fill(r), r, 120, "model");
  for (let i = 0; i < 45; i++) push(0.1);
  for (let i = 0; i < 26; i++) assert.equal(push(0), undefined);
  for (let i = 0; i < 10; i++) push(0.1);
  for (let i = 0; i < 30; i++) assert.equal(push(0), undefined);
  assert.ok(push(0));
});
test("custom endpoint gets events only, including for a take with no local pitch match", async (t) => {
  const custom = {
    url: "http://localhost:1234/v1",
    model: "local-model",
    key: "",
  };
  const score = demo();
  const input = { ...take, tones: [] };
  const mock = t.mock.method(globalThis, "fetch", async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(url, custom.url + "/chat/completions");
    assert.equal(body.model, custom.model);
    assert.deepEqual(JSON.parse(body.messages[1].content), {
      score,
      take: input,
    });
    return Response.json({
      choices: [{ message: { content: '{"drums":[1,3,2,3,1,2]}' } }],
    });
  });
  const raw = await perform(score, input, custom);
  assert.equal(interpretReply(score, input, raw).score.tracks[3].length, 6);
  assert.throws(() => perform(score, input, custom, "forbidden"));
  assert.equal(mock.mock.callCount(), 1);
});
