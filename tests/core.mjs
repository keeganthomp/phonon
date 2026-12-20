import { agent } from "../src/models.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { grid, reuseLanes } from "../src/schedule.ts";
import { demo, command, validate } from "../src/score.ts";
import { analyze } from "../src/listen.ts";
import { readFileSync } from "node:fs";
test("monophonic notes", () => {
  for (const f of [110, 220, 330, 440, 523]) {
    const samples = Float32Array.from({ length: 48000 }, (_, i) =>
      Math.sin((2 * Math.PI * i * f) / 48000),
    );
    const notes = analyze(samples, 48000, 96, false);
    assert.equal(notes.length, 1);
    assert.equal(notes[0][1], Math.round(69 + 12 * Math.log2(f / 440)));
  }
});
test("beat timing", () => {
  const samples = Float32Array.from({ length: 48000 }, (_, i) =>
    i % 12000 < 2000 ? Math.sin(i * 0.02) : 0,
  );
  assert.deepEqual(
    analyze(samples, 48000, 120, true).map((n) => n[0]),
    [0, 2, 4, 6],
  );
});
test("edit isolation and validation", () => {
  const p = demo(),
    x = command(p, "mute drums");
  assert.equal(x.levels[3], 0);
  assert.ok(p.levels[3] > 0);
  assert.throws(() => command(p, "900 bpm"));
  assert.throws(() => validate({ ...p, tracks: [[[0, 0, 0]], [], [], []] }));
});
test("WASM render and seek", () => {
  const e = new WebAssembly.Instance(
    new WebAssembly.Module(readFileSync("src/core.wasm")),
  ).exports;
  const audio = new Float32Array(e.memory.buffer, e.output(), 128);
  for (const pos of [0, 10, 127]) {
    e.seek(pos);
    new Float32Array(e.memory.buffer, e.grid(), e.grid_len()).set(grid(demo()));
    const clock = e.render(128, 48000, 96, 0.3, 0, 0.8);
    assert.ok(clock > pos);
    assert.ok(audio.every(Number.isFinite));
    if (!pos) assert.ok(audio.some((v) => v > 0.1));
  }
});
test("WASM preserves two hits in a step and their accents across blocks and loop wraps", () => {
  // 4096 frames per step. Both onsets land exactly on worklet boundaries.
  function render(hits, block, seek = 0) {
    const e = new WebAssembly.Instance(
      new WebAssembly.Module(readFileSync("src/core.wasm")),
    ).exports;
    const p = validate({ ...demo(), tracks: [[], [], [], hits] });
    new Float32Array(e.memory.buffer, e.grid(), e.grid_len()).set(grid(p));
    const out = new Float32Array(4096);
    const chunk = new Float32Array(e.memory.buffer, e.output(), block);
    e.seek(seek);
    for (let i = 0; i < out.length; i += block) {
      e.render(block, 49152, 180, 0, 0, 1);
      out.set(chunk, i);
    }
    return out;
  }
  const hits = [
    [0.875, 3, 1, 0.25],
    [0.0625, 3, 1],
  ];
  const take = render(hits, 128);
  assert.equal(take.findIndex(Boolean), 256);
  assert.equal(
    take.findIndex((x, i) => i >= 3250 && x !== 0),
    3584,
  );
  assert.deepEqual(take, render(hits, 4096));
  assert.deepEqual(
    take,
    render(
      [
        [127.1875, 3, 1],
        [0, 3, 1, 0.25],
      ],
      128,
      127.125,
    ),
  );
  const full = render(
    [
      [0.875, 3, 1],
      [0.0625, 3, 1],
    ],
    128,
  );
  const ratio = take[3584] / full[3584];
  assert.ok(ratio >= 0.25 && ratio < 0.28);
});

test("validation, transposition and lane reuse preserve expressive notes", () => {
  const score = (n) => validate({ ...demo(), tracks: [[n], [], [], []] });
  const a = score([127.5, 60, 0.75, 0.4]);
  const b = score([127.5, 60, 0.75, 0.8]);
  assert.equal(reuseLanes(a, b).tracks[0][0][3], 0.8);
  assert.deepEqual(command(a, "keys up an octave").tracks[0], [
    [127.5, 72, 0.75, 0.4],
  ]);
  for (const velocity of [0, -1, 1.01, NaN, Infinity, null]) {
    assert.throws(() => score([0, 60, 1, velocity]));
  }
  for (const step of [-0.1, 128, NaN, Infinity]) {
    assert.throws(() => score([step, 60, 1]));
  }
});
test("provider contract and invalid reply", async (t) => {
  const c = { url: "http://localhost/v1", model: "example", key: "" };
  for (const bpm of [115, 999]) {
    t.mock.method(globalThis, "fetch", async (url, o) => {
      assert.equal(url, c.url + "/chat/completions");
      assert.equal(JSON.parse(o.body).model, c.model);
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ bpm }) } }],
      });
    });
    if (bpm === 115) assert.equal((await agent(demo(), "faster", c)).bpm, 115);
    else await assert.rejects(agent(demo(), "faster", c));
  }
});
test("live gain changes fade sustained notes and expose independent meters", () => {
  const e = new WebAssembly.Instance(
    new WebAssembly.Module(readFileSync("src/core.wasm")),
  ).exports;
  const levels = new Float32Array(e.memory.buffer, e.levels(), 4);
  const peaks = new Float32Array(e.memory.buffer, e.peaks(), 4);
  const data = new Float32Array(e.memory.buffer, e.grid(), e.grid_len());
  data.set(grid(demo()));
  const render = () => e.render(128, 48000, 96, 0, 0, 1);
  render();
  assert.ok(peaks.every((v) => v > 0));
  levels[0] = 0;
  render();
  assert.ok(peaks[0] > 0);
  for (let n = 0; n < 4; n++) render();
  assert.equal(peaks[0], 0);
  assert.ok(peaks[1] > 0);
  levels[0] = 1;
  render();
  assert.ok(peaks[0] > 0);
  levels.fill(0);
  for (let n = 0; n < 6; n++) render();
  assert.ok(peaks.every((v) => v === 0));
});
test("editing one lane shares untouched lanes and leaves the undo snapshot intact", () => {
  const p = demo();
  const snapshot = structuredClone(p);
  const next = command(p, "bass up an octave");
  for (const k of [0, 1, 3]) assert.equal(next.tracks[k], p.tracks[k]);
  assert.equal(next.tracks[2][0][1], p.tracks[2][0][1] + 12);
  assert.deepEqual(p, snapshot);
  assert.throws(() => command(p, "lower bass 90 semitones"));
  assert.deepEqual(p, snapshot);
});
