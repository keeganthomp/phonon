import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyScore,
  kit,
  noteName,
  pitchScale,
  pitchedLanes,
  synthNames,
  trackName,
} from "../src/score/score.ts";

const notes = (...pitches) => pitches.map((pitch, i) => [i, pitch, 1]);
function noteRows(lane, events) {
  const scale = pitchScale(lane, events);
  return events.map(([, pitch]) => scale(pitch));
}

test("a rising tune never folds back down at an octave boundary", () => {
  const scale = notes(...Array.from({ length: 88 }, (_, i) => i + 21));
  for (const lane of pitchedLanes) {
    const rows = noteRows(lane, scale);
    assert.ok(
      rows.every((row, i) => row > 0 && row < 80 && (!i || row < rows[i - 1])),
    );
    const [a, b, c] = noteRows(lane, notes(66, 67, 66));
    assert.equal(a, c);
    assert.ok(a > b && a - b < 6);
    assert.deepEqual(noteRows(lane, []), []);
    assert.deepEqual(noteRows(lane, notes(21)), noteRows(lane, notes(108)));
  }
});

test("drum rows stay fixed regardless of the other hits in a take", () => {
  const ids = kit.map((_, i) => i + 1);
  const rows = noteRows(3, notes(...ids));
  assert.equal(new Set(rows).size, ids.length);
  for (const id of ids) {
    assert.deepEqual(noteRows(3, notes(id)), [rows[id - 1]]);
    assert.equal(noteName(3, id), kit[id - 1]);
  }
});

test("note and instrument names describe the played sound", () => {
  const score = emptyScore();
  assert.equal(trackName(score, 4), "Synth");
  score.tracks[4] = notes(66, 67);
  for (const [i, voice] of synthNames.entries()) {
    score.synth = i;
    assert.equal(trackName(score, 4), voice);
  }
  score.style = 2;
  assert.equal(trackName(score, 0), "Bells");
  assert.deepEqual(
    [21, 60, 66, 67, 108].map((n) => noteName(4, n)),
    ["A0", "C4", "F♯4", "G4", "C8"],
  );
});
