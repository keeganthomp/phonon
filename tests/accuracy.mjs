import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "../scripts/accuracy.ts";
import { isolate, phraseOrder } from "../src/score/part.ts";
import { interpretReply } from "../src/model/performance.ts";
import { validTake } from "../src/model/take.ts";
import { emptyScore } from "../src/score/score.ts";
import { sectionCue } from "../src/model/instructions.ts";
import { tunedTones } from "../src/listen/tuning.ts";

test("synthetic takes hold the tempo, pitch and entrance scores in the docs", () => {
  const { tempo, pitch, entrance } = evaluate();
  assert.equal(tempo.dotted, 0);
  assert.ok(pitch.steady >= 0.99);
  assert.ok(pitch.offset >= 0.93);
  assert.ok(pitch.wobble >= 0.95);
  assert.ok(pitch.drift >= 0.99);
  assert.equal(entrance.locked, entrance.total);
});

test("tuning never rewrites a short phrase or a take without cents", () => {
  const tones = [55, 57, 59, 60].map((n, i) => [i * 300, n, 0.8, 250]);
  assert.equal(tunedTones({ tones, hits: [] }), tones);
  assert.equal(tunedTones({ tones, hits: [], cents: [45, 45, 45, 45] }), tones);
});

test("a drifting take keeps its nearest keys and adds a second reading", () => {
  const notes = [60, 62, 64, 62, 60, 62, 64, 62, 60, 62, 64, 60];
  const sung = notes.map((n, i) => n - i / 11);
  const phrase = {
    target: "Hum",
    shape: true,
    durationMs: 6000,
    hits: [],
    tones: sung.map((p, i) => [i * 400, Math.round(p), 0.8, 300]),
    cents: sung.map((p) => Math.round(100 * (p - Math.round(p)))),
  };
  const nearest = phrase.tones.map((t) => t[1]);
  const { text } = sectionCue(phrase);
  assert.ok(text.includes(`MIDI contour [${nearest}]`));
  assert.ok(text.includes(`intended notes may be [${notes}]`));
  const steady = {
    ...phrase,
    tones: phrase.tones.map((t, i) => [t[0], notes[i], t[2], t[3]]),
    cents: notes.map(() => 0),
  };
  assert.doesNotMatch(sectionCue(steady).text, /drifted/);
});

test("cents must match the measured tones", () => {
  const take = {
    target: "Hum",
    durationMs: 900,
    hits: [],
    tones: [[0, 60, 0.8, 200]],
  };
  assert.ok(validTake({ ...take, cents: [-50] }));
  for (const cents of [[], [51], [0.5], [1, 2], "1"])
    assert.equal(validTake({ ...take, cents }), false);
});

const song = emptyScore();
song.bpm = 120;
song.bars = 2;
song.tracks[3] = [
  [0, 1, 1],
  [16, 1, 1],
];
const take = {
  target: "Auto",
  shape: true,
  durationMs: 2100,
  hits: [],
  tones: [0, 500, 1000, 1500].map((ms, i) => [ms + 125, 60 + i, 0.8, 400]),
};
const raw = JSON.stringify({
  lead: 0,
  bpm: 120,
  bars: 1,
  tracks: { 0: [0, 4, 8, 12].map((at, i) => [at, 60 + i, 3, 0.8]) },
});
const hear = (score, playhead, previous, reply = raw) =>
  interpretReply(score, take, reply, previous, !!previous, playhead);

test("an overdub lands where it was sung and wraps across the bar line", () => {
  // The first tone is one step into the clip, so it sounds on beat three.
  const { score, shift } = hear(song, 7);
  assert.equal(shift, 8);
  assert.deepEqual(
    score.tracks[0].map(([at, pitch]) => [at, pitch]),
    [0, 4, 8, 12, 16, 20, 24, 28].map((at, i) => [at, 60 + ((i + 2) % 4)]),
  );
  assert.deepEqual(score.tracks[3], song.tracks[3]);
});

test("a take stays at bar one without an audible part or a playhead", () => {
  const muted = { ...song, levels: song.levels.map(() => 0) };
  const alone = { ...emptyScore(), bpm: 120 };
  for (const result of [hear(song), hear(muted, 7), hear(alone, 7)]) {
    assert.equal(result.shift, undefined);
    assert.equal(result.score.tracks[0][0][1], 60);
  }
});

test("a correction counts notes in performed order and keeps the entrance", () => {
  const first = hear(song, 7);
  const part = isolate(first.score, first.lanes, first.partBars, first.shift);
  const previous = phraseOrder(part);
  assert.deepEqual(
    previous.tracks[0].map((n) => n[1]),
    [60, 61, 62, 63],
  );
  const fixed = hear(
    song,
    7,
    previous,
    '{"adjust":{"lane":0,"notes":[1],"transpose":12}}',
  );
  assert.deepEqual(
    fixed.score.tracks[0].slice(0, 4).map((n) => n[1]),
    [62, 63, 72, 61],
  );
});
