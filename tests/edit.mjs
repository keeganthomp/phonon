import test from "node:test";
import assert from "node:assert/strict";
import {
  moved,
  pitchOf,
  replace,
  resized,
  rowOf,
  setLevel,
  setTempo,
  withLane,
} from "../src/editor/edit.ts";
import { emptyScore, kit, validate } from "../src/score/score.ts";
import { demo } from "./fixture.js";

const score = { ...emptyScore(), bars: 2 };

test("a moved note keeps its feel, length and accent", () => {
  const note = [3.16, 60, 1.4, 0.62];
  assert.deepEqual(moved(score, 0, note, 2.4, 3), [5.16, 63, 1.4, 0.62]);
  assert.deepEqual(moved(score, 0, note, 0.3, 0), note);
});

test("moves stop at the edges of the loop and the keyboard", () => {
  const note = [3.25, 60, 1];
  assert.deepEqual(moved(score, 0, note, -99, 99), [0.25, 108, 1]);
  assert.deepEqual(moved(score, 0, note, 99, -99), [31.25, 21, 1]);
  assert.equal(moved(score, 3, [0, 1, 1], 0, -4)[1], 1);
});

test("kit rows cover every sound once", () => {
  const rows = kit.map((_, i) => rowOf(3, i + 1));
  assert.deepEqual(rows.toSorted(), [0, 1, 2, 3, 4, 5, 6]);
  kit.forEach((_, i) => assert.equal(pitchOf(3, rowOf(3, i + 1)), i + 1));
  assert.equal(pitchOf(0, 60.4), 60);
});

test("lengths change in sixteenths and stay inside the loop", () => {
  assert.deepEqual(resized(score, [4, 60, 1.4, 0.5], 2), [4, 60, 3.4, 0.5]);
  assert.equal(resized(score, [4, 60, 1.4], -5)[2], 0.5);
  assert.equal(resized(score, [30, 60, 1], 9)[2], 2);
  // Neither end moves a note that was already shorter or longer than allowed.
  assert.equal(resized(score, [4, 60, 0.2], -1)[2], 0.2);
  assert.equal(resized(score, [30, 60, 5], 1)[2], 5);
});

test("dropping a note on its twin leaves one valid note", () => {
  const a = [0, 60, 1],
    b = [4, 60, 1];
  const notes = replace([a, b], a, [4, 60, 2]);
  assert.deepEqual(notes, [[4, 60, 2]]);
  assert.doesNotThrow(() => validate(withLane(score, 0, notes)));
  assert.deepEqual(replace([a, b], a), [b]);
  assert.deepEqual(replace([b], undefined, a), [a, b]);
});

test("mix and tempo edits share every lane", () => {
  const before = demo();
  const after = setTempo(setLevel(before, 2, 9), 300);
  assert.equal(after.bpm, 220);
  assert.equal(after.levels[2], 1.5);
  assert.notEqual(before.levels[2], 1.5);
  after.tracks.forEach((lane, i) => assert.equal(lane, before.tracks[i]));
});
