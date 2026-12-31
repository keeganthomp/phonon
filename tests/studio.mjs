import assert from "node:assert/strict";
import test from "node:test";
import { applyPatch } from "../src/score/patch.ts";
import { emptyScore, hasMusic } from "../src/score/score.ts";
import { createHistory } from "../src/studio/history.ts";
import { suggest } from "../src/studio/suggestions.ts";
import { count, reason, seconds, tempo } from "../src/ui/text.ts";

const withTracks = (...lanes) => {
  const score = emptyScore();
  for (const lane of lanes) score.tracks[lane] = [[0, lane === 3 ? 1 : 60, 1]];
  return score;
};

const texts = (score, connected) =>
  suggest(score, connected).map((idea) => idea.text);

test("suggestions fill the gaps in a loop, then vary it", () => {
  assert.equal(texts(emptyScore(), true)[0], "Start a house beat");
  assert.deepEqual(texts(withTracks(0), true), [
    "Keys to synth",
    "Add drums",
    "Add bass",
  ]);
  assert.deepEqual(texts(withTracks(0, 1, 2, 3, 4), true), [
    "Make synth plucky",
    "Vary the beat",
    "Change the groove",
  ]);
});

test("without a model every suggestion is an edit this device can make", () => {
  const short = (...lanes) => ({ ...withTracks(...lanes), bars: 2 });
  assert.equal(suggest(emptyScore(), false).length, 3);
  for (const score of [
    emptyScore(),
    short(0),
    short(4),
    short(0, 3),
    short(0, 1, 2, 3, 4),
  ])
    for (const { text, edit } of suggest(score, false)) {
      const next = applyPatch(score, edit);
      assert.notDeepEqual(next, score, text);
      assert.ok(hasMusic(next));
    }
  assert.equal(applyPatch(short(0), { bars: 4 }).tracks[0].length, 2);
});

test("history keeps the last 50 edits and a new edit clears redo", () => {
  const { undo, redo, record, move } = createHistory();
  const now = { score: emptyScore() };
  const steps = Array.from({ length: 60 }, () => ({ score: emptyScore() }));
  steps.forEach(record);
  assert.deepEqual(undo(), steps.slice(-50));
  move(true, now);
  assert.equal(undo().length, 49);
  assert.equal(redo()[0], now);
  record(now);
  assert.equal(redo().length, 0);
});

test("numbers and failures read naturally", () => {
  assert.equal(count(1, "bar") + ", " + count(2, "bar"), "1 bar, 2 bars");
  assert.equal(seconds(1234), "1.23 s");
  assert.equal(tempo(96.04), "96 BPM");
  assert.equal(reason(Error("Mic off")), "Mic off");
  assert.equal(reason("odd", "Try again."), "Try again.");
});
