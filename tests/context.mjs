import assert from "node:assert/strict";
import test from "node:test";
import { modelText } from "../src/model/context.ts";
import { agent } from "../src/model/models.ts";
import { emptyScore, validate } from "../src/score/score.ts";
import { demo } from "./fixture.js";

function expand(text) {
  const input = JSON.parse(text);
  const { loops, loopGuide, ...score } = input.score;
  assert.match(loopGuide, /1-based time order across all cycles/);
  for (const [lane, { repeatEverySteps, totalNotes }] of Object.entries(
    loops,
  )) {
    const pattern = score.tracks[lane];
    const track = [];
    for (let at = 0; at < score.bars * 16; at += repeatEverySteps)
      for (const [start, ...rest] of pattern) track.push([at + start, ...rest]);
    assert.equal(track.length, totalNotes);
    score.tracks[lane] = track;
  }
  return { ...input, score };
}

function fullLoop() {
  const score = emptyScore();
  score.tracks = score.tracks.map((_, lane) =>
    Array.from({ length: 128 }, (_, i) => [
      i - (i % 2) + 0.125,
      (lane === 3 ? 3 : 72) - (i % 2),
      1.25,
      i % 2 ? 0.63 : 0.89,
    ]),
  );
  return validate(score);
}

test("exact cycles preserve all voices and accents and save bytes on dense scores", () => {
  for (const [score, ratio] of [
    [demo(), 0.8],
    [fullLoop(), 0.2],
  ]) {
    const input = { score, focus: 2, request: "Shorten the last note" };
    const original = JSON.stringify(input);
    const text = modelText(input);
    assert.ok(Buffer.byteLength(text) < Buffer.byteLength(original) * ratio);
    assert.deepEqual(expand(text), JSON.parse(original));
    assert.equal(JSON.stringify(input), original);
  }
});

test("even small variations or reordering keep the entire track", () => {
  const score = fullLoop();
  score.tracks[0][127][0] += 0.001;
  score.tracks[1][127][1]--;
  score.tracks[2][127][2] += 0.001;
  score.tracks[3][127][3] += 0.001;
  score.tracks[4].push(...score.tracks[4].splice(-2).reverse());
  const input = { score: validate(score) };
  assert.equal(modelText(input), JSON.stringify(input));
});

test("short scores, feedback and previous takes stay verbatim", () => {
  const score = emptyScore();
  score.tracks[0] = Array.from({ length: 8 }, (_, i) => [i * 16, 60, 1]);
  for (const input of [
    { score },
    { score: demo(), correction: "A little lower" },
    { score: demo(), previous: fullLoop() },
  ])
    assert.equal(modelText(input), JSON.stringify(input));
});

test("custom model sees one cycle and can still edit just the final chord", async (t) => {
  const score = fullLoop();
  const request = "Raise the last chord a semitone";
  t.mock.method(globalThis, "fetch", async (_, options) => {
    const text = JSON.parse(options.body).messages[1].content;
    assert.deepEqual(expand(text), { score, request, focus: 0 });
    assert.equal(JSON.parse(text).score.tracks[0].length, 16);
    const content = '{"adjust":{"lane":0,"notes":[127,128],"transpose":1}}';
    return Response.json({ choices: [{ message: { content } }] });
  });
  const result = await agent(
    score,
    request,
    { url: "https://model.test", model: "test", key: "" },
    { focus: 0 },
  );
  const expected = fullLoop();
  for (const note of expected.tracks[0].slice(-2)) note[1]++;
  assert.deepEqual(result, expected);
});
