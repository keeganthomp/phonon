import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { reference, compare, swungHum } from "../src/model/model-check.ts";
import { emptyScore } from "../src/score/score.ts";
import { renderMono } from "../src/audio/render.ts";
import { sectionCue } from "../src/model/instructions.ts";
import { interpretReply } from "../src/model/performance.ts";
import { validTake } from "../src/model/take.ts";
import { validAudio } from "../src/listen/wave.ts";

const wasm = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
for (const lane of [0, 3])
  test(
    "model check renders and measures " +
      (lane ? "drums" : "melody") +
      " through the take worker",
    async (t) => {
      const source = reference(lane);
      const notes = source.tracks[lane];
      const sr = 16000;
      const samples = renderMono(wasm, source, sr);
      assert.equal(samples.length, 2 * sr);
      assert.ok(samples.every(Number.isFinite));
      assert.ok(samples.some((x) => Math.abs(x) > 0.05));
      const base = emptyScore();
      const self = (globalThis.self ??= {});
      await import("../src/listen/transcribe.worker.ts");
      let clip;
      self.postMessage = (result) => (clip = result);
      t.after(() => {
        delete self.postMessage;
      });
      self.onmessage({ data: { samples, sr, bpm: 40, mode: "Auto" } });
      const { take, audio } = clip;
      take.shape = true;
      assert.ok(validTake(take));
      assert.ok(validAudio(audio, 2000));
      const actual = lane === 3 ? take.hits : take.tones;
      assert.equal(actual.length, notes.length);
      // A hit over the tail of a kick can read a few milliseconds early.
      for (const [i, [ms]] of actual.entries())
        assert.ok(Math.abs(ms - notes[i][0] * 125) <= 12, `${i}: ${ms}`);
      if (lane === 0)
        assert.deepEqual(
          actual.map((row) => row[1]),
          [60, 64, 67, 62],
        );
      const raw = JSON.stringify({
        bars: 1,
        bpm: 120,
        lead: lane,
        tracks: { [lane]: notes },
      });
      const { score, lanes } = interpretReply(base, take, raw);
      const result = compare(lane, score, lanes[0]);
      assert.equal(result.matches, lane === 3 ? 8 : 4);
      assert.equal(result.extra, 0);
      assert.equal(result.sent, result.heard);
      assert.deepEqual(base, emptyScore());
    },
  );

test("model check follows a melody to another instrument and excludes backing", () => {
  const p = reference(0);
  p.tracks[4] = p.tracks[0];
  p.tracks[0] = [];
  p.synth = 1;
  p.tracks[2] = [[0, 36, 8]];
  const result = compare(0, p, 4);
  assert.equal(result.matches, 4);
  assert.equal(result.extra, 0);
  assert.equal(result.sound, "Pluck + Bass");
  assert.equal(compare(0, p, 2).matches, 0);
});

test("model check counts misplaced, missing and doubled notes independently", () => {
  const p = reference(0);
  p.tracks[0] = [
    [0, 60, 1],
    [0.5, 60, 1],
    [4.65, 64, 1],
    [8, 66, 1],
  ];
  p.tracks[2] = [[12, 62, 1]];
  const result = compare(0, p, 0);
  assert.equal(result.matches, 1);
  assert.equal(result.extra, 3);
  assert.equal(result.expected, 4);
  assert.equal(result.heard, "C4 · C4 · E4 · F♯4");
  const d = reference(3);
  d.bpm = 60;
  assert.ok(compare(3, d, 3).matches < 8);
});

test("the synthetic swung hum keeps its repeated pitch, accents, and offbeats in the Talk guide", async (t) => {
  const source = reference(4);
  const notes = source.tracks[4];
  const self = (globalThis.self ??= {});
  await import("../src/listen/transcribe.worker.ts");
  let clip;
  self.postMessage = (result) => (clip = result);
  t.after(() => {
    delete self.postMessage;
  });
  for (const sr of [16000, 44100, 48000]) {
    const samples = swungHum(sr);
    self.onmessage({ data: { samples, sr, bpm: 40, mode: "Auto" } });
    const { take, audio } = clip;
    take.shape = true;
    assert.ok(validAudio(audio, 2000) && validTake(take));
    assert.deepEqual(
      take.tones.map((t) => t[1]),
      notes.map((n) => n[1]),
    );
    const { guide } = sectionCue(take);
    assert.equal(guide.bpm, 120);
    assert.equal(guide.bars, 1);
    assert.equal(guide.grid.length, 8);
    notes.forEach(([at], i) => {
      assert.ok(Math.abs(guide.grid[i] - at) * 125 < 20);
      if (i % 2) assert.ok(take.tones[i][2] < take.tones[i - 1][2]);
    });
  }
  assert.equal(compare(4, source, 4).matches, 8);
  const straight = reference(4);
  straight.tracks[4].forEach((n, i) => (n[0] = i * 2));
  assert.equal(compare(4, straight, 4).matches, 4);
});

test("edit check exercises the selected provider with an isolated loop and detects collateral changes", async (t) => {
  const { checkEdit } = await import("../src/model/model-check.ts");
  const provider = { vendor: "openai", model: "gpt-6.3-astra", models: [] };
  const calls = [];
  let response = { bpm: 100 };
  t.mock.method(globalThis, "fetch", async (path, { body }) => {
    calls.push({ path, ...JSON.parse(body) });
    return Response.json({ raw: JSON.stringify(response) });
  });
  const run = () => checkEdit(provider, new AbortController().signal, () => {});
  const { elapsed } = await run();
  assert.ok(elapsed >= 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/edit");
  assert.equal(calls[0].model, provider.model);
  assert.equal(calls[0].audio, undefined);
  assert.deepEqual(calls[0].score, reference(0));
  response = { bpm: 100, tracks: { 0: [[2, 60, 3]] } };
  await assert.rejects(run, /also changed/);
  response = { transport: "play" };
  await assert.rejects(run, /missed the tempo/);
  response = { bpm: 103 };
  await assert.rejects(run, /missed the tempo/);
});

test("comparison choices follow discovery, filter text models and avoid duplicate aliases", async () => {
  const { createModels, comparisonModels } =
    await import("../src/model/connections.ts");
  const models = createModels();
  const ids = () => comparisonModels(models).map((c) => c.model);
  assert.deepEqual(ids(), []);
  models.save({
    vendor: "openai",
    models: ["text-only", "gpt-6.3-astra-2026-12-01", "gpt-audio-1.5"],
  });
  assert.deepEqual(ids(), ["gpt-6.3-astra-2026-12-01", "gpt-audio-1.5"]);
  models.save({
    vendor: "gemini",
    models: ["gemini-helium", "gemini-3.5-flash-lite"],
  });
  models.choose({ ...models.cloud("gemini"), model: "gemini-helium" });
  assert.deepEqual(ids(), [
    "gemini-helium",
    "gpt-6.3-astra-2026-12-01",
    "gpt-audio-1.5",
    "gemini-3.5-flash-lite",
  ]);
  models.disconnect("gemini");
  assert.equal(ids().length, 2);
});
