import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderLoop } from "../src/audio/render.ts";
import { grid, master, mix } from "../src/audio/schedule.ts";
import { joinBand } from "../src/band/band.ts";
import { dry, validRack } from "../src/score/effects.ts";
import { finished, finishes, rawFinish } from "../src/score/finish.ts";
import { applyPatch, editRules } from "../src/score/patch.ts";
import { emptyScore, readScore } from "../src/score/score.ts";
import { responseSchema } from "../server/schema.ts";
import { demo, rawScore, worklet } from "./fixture.js";

const mod = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
const top = (ear) => ear.reduce((most, x) => Math.max(most, Math.abs(x)), 0);

// A full band at the default levels.
function band() {
  const score = demo();
  score.bars = 4;
  score.tracks = score.tracks.map((notes) => notes.filter(([at]) => at < 64));
  score.tracks[4] = Array.from({ length: 16 }, (_, i) => [
    4 * i + 2,
    69 + [0, 3, 7, 5][i % 4],
    1.5,
    0.8,
  ]);
  return score;
}
function measure(score) {
  let power = 0,
    peak = 0,
    frames = 0;
  renderLoop(mod, score, 48000, (ears) => {
    for (const ear of ears) {
      peak = Math.max(peak, top(ear));
      for (const x of ear) power += x * x;
      frames += ear.length;
    }
  });
  return { peak, db: 10 * Math.log10(power / frames) };
}

test("every finish keeps a full band loud, clear of full scale and comparable", () => {
  const levels = finishes.map((_, finish) => measure({ ...band(), finish }));
  for (const [i, { peak, db }] of levels.entries()) {
    assert.ok(peak < 0.97, `${finishes[i].name} peaks at ${peak}`);
    // Close enough that switching compares the sound, not the volume.
    assert.ok(
      Math.abs(db - levels[0].db) < 2.5,
      `${finishes[i].name} ${db} dB against ${levels[0].db} dB`,
    );
  }
});

test("a finish sits under a track's own effects and never leaks into the project", () => {
  for (const [finish, { racks }] of finishes.entries())
    for (const lane of racks.keys()) {
      assert.ok(validRack(finished(finish, lane, dry())));
      const own = { ...dry(), reverb: 0.5, crush: 1 };
      const rack = finished(finish, lane, own);
      assert.ok(rack.reverb >= 0.5 && rack.reverb <= 1 && rack.crush === 1);
      assert.deepEqual(own, { ...dry(), reverb: 0.5, crush: 1 });
    }
  const score = emptyScore();
  assert.deepEqual(score.effects[0], dry());
  assert.notDeepEqual(mix(score), mix(rawScore()));
  assert.deepEqual(finished(rawFinish, 0, dry()), dry());
});

test("old projects get the default finish and unknown ones are rejected", () => {
  const { finish, ...old } = demo();
  assert.equal(readScore(old).finish, 0);
  assert.equal(readScore({ ...old, finish: 3 }).finish, 3);
  for (const bad of [-1, finishes.length, 0.5, "Dream"])
    assert.throws(() => readScore({ ...old, finish: bad }));
});

test("a model can set the finish by name and nothing else moves", () => {
  const score = demo();
  const next = applyPatch(score, { finish: 1 });
  assert.deepEqual(next, { ...score, finish: 1 });
  for (const [i, { name }] of finishes.entries())
    assert.ok(editRules.includes(`${i} ${name}`));
  const schema = JSON.stringify(responseSchema({ score, request: "dreamy" }));
  assert.ok(schema.includes('"finish"'));
});

test("a held pad dips under a kick and comes back", () => {
  // The track's own meter, so the kick itself never counts.
  function meter(finish) {
    const score = { ...rawScore(), bars: 1, bpm: 120, finish };
    score.tracks[1] = [[0, 60, 16]];
    score.tracks[3] = [[8, 1, 1]];
    const e = new WebAssembly.Instance(mod).exports;
    new Float32Array(e.memory.buffer, e.grid(), e.grid_len()).set(grid(score));
    e.bars(score.bars);
    e.finish(...master(score));
    mix(score).forEach((lane, i) => e.lane(i, ...lane));
    const peaks = new Float32Array(e.memory.buffer, e.peaks(), 5);
    // Fifty milliseconds to a reading. The kick lands at the twentieth.
    return Array.from({ length: 40 }, () => {
      e.render(2400, 48000, score.bpm, score.style);
      return peaks[1];
    });
  }
  const club = meter(finishes.findIndex(({ name }) => name === "Club"));
  const raw = meter(rawFinish);
  const before = (x) => Math.min(...x.slice(14, 20));
  assert.ok(club[21] < 0.6 * before(club));
  assert.ok(Math.max(...club.slice(30)) > 0.85 * before(club));
  assert.ok(raw[21] > 0.75 * before(raw));
});

test("changing the finish mid-loop never clicks", () => {
  const score = { ...emptyScore(), bars: 2 };
  score.tracks[1] = [[0, 57, 32]];
  const steepest = (x) => {
    let most = 0;
    for (let i = 1; i < x.length; i++)
      most = Math.max(most, Math.abs(x[i] - x[i - 1]));
    return most;
  };
  for (const finish of finishes.keys()) {
    const { node, queue } = worklet();
    queue.submit(score, true, 0);
    const audio = new Float32Array(96000);
    for (let i = 0; i < audio.length; i += 128) {
      if (i === 48000) queue.submit({ ...score, finish }, true);
      node.process([], [[audio.subarray(i, i + 128)]]);
    }
    const change = steepest(audio.subarray(47990, 52800));
    const around = Math.max(
      steepest(audio.subarray(24000, 47990)),
      steepest(audio.subarray(52800)),
    );
    assert.ok(change < 1.5 * around, `${finishes[finish].name} ${change}`);
  }
});

test("a band at its default levels stays clear of full scale in every finish", () => {
  const hum = { ...emptyScore(), bars: 2, bpm: 100 };
  hum.tracks[0] = [57, 60, 64, 62, 60, 64, 67, 64].map((pitch, i) => [
    4 * i,
    pitch,
    3.5,
    0.8,
  ]);
  const { score, lanes } = joinBand(hum);
  assert.equal(lanes.length, 4);
  for (const [finish, { name }] of finishes.entries()) {
    const { peak, db } = measure({ ...score, finish });
    assert.ok(peak < 0.97 && db > -20, `${name}: ${peak}, ${db} dB`);
  }
});
