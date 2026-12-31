import assert from "node:assert/strict";
import test from "node:test";
import { emptyScore } from "../src/score/score.ts";
import { createHistory } from "../src/studio/history.ts";
import { suggest } from "../src/studio/suggestions.ts";
import { count, reason, seconds, tempo } from "../src/ui/text.ts";

const withTracks = (...lanes) => {
  const score = emptyScore();
  for (const lane of lanes) score.tracks[lane] = [[0, 1, 1]];
  return score;
};

test("suggestions fill the gaps in a loop, then vary it", () => {
  assert.equal(suggest(emptyScore())[0], "Start a house beat");
  assert.deepEqual(suggest(withTracks(0)), [
    "Keys to synth",
    "Add drums",
    "Add bass",
  ]);
  assert.deepEqual(suggest(withTracks(0, 1, 2, 3, 4)), [
    "Make synth plucky",
    "Vary the beat",
    "Change the groove",
  ]);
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
