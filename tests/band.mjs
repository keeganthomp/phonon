import assert from "node:assert/strict";
import test from "node:test";
import { joinBand, longestGap, needsBand } from "../src/band/band.ts";
import { planEntrance } from "../src/band/entrance.ts";
import { chordNames, harmonize } from "../src/band/harmony.ts";
import { emptyScore, maxEvents, validate } from "../src/score/score.ts";
import { worklet } from "./fixture.js";

// "pitch:steps" from the top, in one track.
function loop(line, { lane = 0, bars = 2, bpm = 100 } = {}) {
  const score = { ...emptyScore(), bars, bpm };
  let at = 0;
  score.tracks[lane] = line.split(" ").map((note) => {
    const [pitch, length] = note.split(":").map(Number);
    at += length;
    return [at - length, pitch, 0.9 * length, 0.8];
  });
  return score;
}
const riff = "57:3 60:3 64:2 62:3 60:3 59:2 57:3 60:3 64:2 67:4 64:4";
const ode =
  "64:4 64:4 65:4 67:4 67:4 65:4 64:4 62:4 60:4 60:4 62:4 64:4 64:6 62:2 62:8";

test("a hum gets a full band and keeps every note", () => {
  const base = loop(riff);
  const { score, lanes } = joinBand(base);
  assert.deepEqual(lanes, [1, 2, 3, 4]);
  assert.equal(score.bars, 4);
  assert.deepEqual(score.tracks[0].slice(0, 11), base.tracks[0]);
  assert.ok(score.tracks.every((notes) => notes.length));
  assert.deepEqual(joinBand(base), joinBand(base));
});

test("the chords suit the tune", () => {
  const keyOf = (score) => harmonize(score).key;
  assert.equal(keyOf(loop(ode, { bars: 4 })), "C major");
  assert.equal(keyOf(loop(riff)), "A minor");
  const bass = "45:8 41:8 36:8 43:8";
  const names = chordNames(joinBand(loop(bass, { lane: 2 })).score);
  assert.deepEqual(
    names.slice(0, 4).map(({ name }) => name[0]),
    ["A", "F", "C", "G"],
  );
  // Every chord holds a note of the tune sung over it.
  for (const score of [loop(ode, { bars: 4 }), loop(riff)])
    harmonize(score).chords.forEach(({ tones }, i) =>
      assert.ok(
        score.tracks[0].some(
          ([at, pitch, length]) =>
            at < 8 * i + 8 && at + length > 8 * i && tones.includes(pitch % 12),
        ),
      ),
    );
});

test("transposing the hum transposes the band", () => {
  const up = (score, by) => ({
    ...score,
    tracks: score.tracks.with(
      0,
      score.tracks[0].map(([at, pitch, ...rest]) => [at, pitch + by, ...rest]),
    ),
  });
  const roots = (score) => harmonize(score).chords.map(({ root }) => root);
  const base = loop(riff);
  for (const by of [1, 5, 11])
    assert.deepEqual(
      roots(up(base, by)),
      roots(base).map((root) => (root + by) % 12),
    );
});

test("the band is valid for any part, length and take", () => {
  for (const lane of [0, 1, 2, 3, 4])
    for (let bars = 1; bars <= 8; bars++)
      for (const bpm of [60, 110, 160])
        for (const take of [0, 1, 2, 5]) {
          const line = lane === 3 ? "1:4 2:4 1:4 2:4" : riff.slice(0, 24);
          const base = loop(line, { lane, bars, bpm });
          const { score } = joinBand(base, take);
          validate(score);
          assert.ok(score.tracks.every((n) => n.length && n.length <= 128));
          assert.deepEqual(
            score.tracks[lane].slice(0, base.tracks[lane].length),
            base.tracks[lane],
          );
        }
});

test("another take plays something else around the same hum", () => {
  const base = loop(riff);
  const [first, second] = [0, 1].map((take) => joinBand(base, take).score);
  assert.deepEqual(first.tracks[0], second.tracks[0]);
  for (const lane of [1, 2, 3])
    assert.notDeepEqual(first.tracks[lane], second.tracks[lane]);
});

test("the band leans with a swung tune", () => {
  const base = loop("60:4", { bars: 1 });
  base.tracks[0] = [0, 1, 2, 3].flatMap((beat) => [
    [4 * beat, 60, 2, 0.8],
    [4 * beat + 2.67, 62, 1, 0.8],
  ]);
  const hats = joinBand(base).score.tracks[3].filter(([, id]) => id === 3);
  assert.ok(hats.some(([at]) => Math.abs((at % 4) - 2.67) < 0.01));
  assert.ok(!hats.some(([at]) => at % 4 === 2));
});

test("a dense loop keeps its length instead of overflowing", () => {
  const base = { ...emptyScore(), bars: 1 };
  base.tracks[0] = Array.from({ length: 40 }, (_, i) => [0.4 * i, 60, 0.3]);
  const { score } = joinBand(base);
  assert.equal(score.bars, 1);
  assert.ok(score.tracks[0].length <= maxEvents);
});

test("the offer needs music and two empty tracks side by side", () => {
  assert.equal(needsBand(emptyScore()), false);
  const base = loop(riff);
  assert.deepEqual(longestGap(base), [1, 2, 3, 4]);
  assert.equal(needsBand(base), true);
  assert.equal(needsBand(joinBand(base).score), false);
});

test("new parts stay silent until the bar, then play from it", () => {
  const before = loop(riff);
  const { score: next, lanes } = joinBand(before);
  for (const from of [0, 5.3, 15.8, 27]) {
    const { tracks, cues } = planEntrance(before, next, lanes, from);
    const [drop, late] = cues.map(({ after }) => from + after);
    assert.equal(drop % 16, 0);
    assert.equal(late, drop + 16);
    assert.ok(drop - from <= 16.5);
    const { node, queue, sampleRate } = worklet();
    queue.submit(before, true, from);
    queue.submit({ ...next, tracks }, true);
    const ears = [new Float32Array(128), new Float32Array(128)];
    const heard = Array(5).fill(Infinity);
    const perBlock = (128 / sampleRate) * (next.bpm / 15);
    for (let at = from; at < late + 1; at += perBlock) {
      node.process([], [ears]);
      node.peaks.forEach((peak, lane) => {
        if (peak > 0.001) heard[lane] = Math.min(heard[lane], at);
      });
    }
    for (const lane of [1, 2])
      assert.ok(heard[lane] > drop - 0.1 && heard[lane] < drop + 0.5);
    // The drums lead everyone in.
    assert.ok(heard[3] < drop && heard[3] >= Math.min(from, drop - 8));
    assert.ok(heard[4] >= late - 0.1);
  }
});

test("swapping bands leaves no gap between them", () => {
  const base = loop(riff);
  const [before, next] = [0, 1].map((take) => joinBand(base, take).score);
  const { tracks, cues } = planEntrance(before, next, [1, 2, 3, 4], 20);
  assert.equal(cues[0].after, 12);
  const starts = (notes, from, to) =>
    notes.filter(([at]) => at >= from && at < to).map(([at, id]) => [at, id]);
  assert.deepEqual(starts(tracks[3], 20, 32), starts(before.tracks[3], 20, 32));
  assert.deepEqual(starts(tracks[3], 32, 64), starts(next.tracks[3], 32, 64));
});
