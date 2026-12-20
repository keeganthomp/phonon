import { agent } from "../src/models.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { grid, mix, reuseLanes } from "../src/schedule.ts";
import { demo } from "./fixture.js";
import { emptyScore, validate } from "../src/score.ts";
import { applyPatch } from "../src/patch.ts";
import { readFileSync } from "node:fs";

const wasm = new WebAssembly.Module(readFileSync("src/core.wasm"));
function engine(score) {
  const e = new WebAssembly.Instance(wasm).exports;
  const data = new Float32Array(e.memory.buffer, e.grid(), e.grid_len());
  const output = new Float32Array(e.memory.buffer, e.output(), 4096);
  let previous;
  function update(p) {
    data.set(grid(p));
    mix(p, previous).forEach((lane, i) => e.lane(i, ...lane));
    previous = p;
  }
  function render(frames, block = 128, sr = 48000) {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i += block) {
      const n = Math.min(frames - i, block);
      e.render(n, sr, previous.bpm, previous.style);
      out.set(output.subarray(0, n), i);
    }
    return out;
  }
  update(score);
  return { e, render, update };
}

test("edit isolation and validation", () => {
  const p = demo(),
    x = applyPatch(p, { levels: { 3: 0 } });
  assert.equal(x.levels[3], 0);
  assert.ok(p.levels[3] > 0);
  assert.throws(() => applyPatch(p, { bpm: 900 }));
  assert.throws(() => validate({ ...p, tracks: [[[0, 0, 0]], [], [], []] }));
});
test("WASM render and seek", () => {
  const { e } = engine(demo());
  const audio = new Float32Array(e.memory.buffer, e.output(), 128);
  for (const pos of [0, 10, 127]) {
    e.seek(pos);
    const clock = e.render(128, 48000, 96, 0);
    assert.ok(clock > pos);
    assert.ok(audio.every(Number.isFinite));
    if (!pos) assert.ok(audio.some((v) => v > 0.1));
  }
});
test("WASM preserves two hits in a step and their accents across blocks and loop wraps", () => {
  // 4096 frames per step. Both onsets land exactly on worklet boundaries.
  function render(hits, block, seek = 0) {
    const p = validate({
      ...emptyScore(),
      bpm: 180,
      tracks: [[], [], [], hits],
    });
    const take = engine(p);
    take.e.seek(seek);
    return take.render(4096, block, 49152);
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

test("WASM plays every chord tone and drum sharing a worklet boundary", () => {
  for (const [lane, pitches] of [
    [0, [60, 64, 67]],
    [3, [1, 2, 3]],
  ]) {
    const render = (notes, block = 128) => {
      const p = applyPatch(emptyScore(), {
        bpm: 180,
        tracks: { [lane]: notes.map((pitch) => [0.25, pitch, 1]) },
      });
      return engine(p).render(4096, block, 49152);
    };
    const stack = render(pitches);
    assert.deepEqual(stack, render(pitches, 4096));
    assert.ok(!stack.subarray(0, 1024).some(Boolean));
    for (const pitch of pitches) {
      const without = render(pitches.filter((n) => n !== pitch));
      assert.ok(stack.some((s, i) => Math.abs(s - without[i]) > 0.01));
    }
  }
});

test("validation and lane reuse preserve expressive notes", () => {
  const score = (n) => validate({ ...demo(), tracks: [[n], [], [], []] });
  const a = score([127.5, 60, 0.75, 0.4]);
  const b = score([127.5, 60, 0.75, 0.8]);
  assert.equal(reuseLanes(a, b).tracks[0][0][3], 0.8);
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
  const { e } = engine(demo());
  const peaks = new Float32Array(e.memory.buffer, e.peaks(), 4);
  const render = () => e.render(128, 48000, 96, 0);
  render();
  assert.ok(peaks.every((v) => v > 0));
  e.lane(0, 0, 0, 0, 0, false);
  render();
  assert.ok(peaks[0] > 0);
  for (let n = 0; n < 4; n++) render();
  assert.equal(peaks[0], 0);
  assert.ok(peaks[1] > 0);
  e.lane(0, 1, 0, 0, 0, false);
  render();
  assert.ok(peaks[0] > 0);
  for (let i = 0; i < 4; i++) e.lane(i, 0, 0, 0, 0, false);
  for (let n = 0; n < 6; n++) render();
  assert.ok(peaks.every((v) => v === 0));
});
test("editing one lane shares untouched lanes and leaves the undo snapshot intact", () => {
  const p = demo();
  const snapshot = structuredClone(p);
  const next = applyPatch(p, {
    tracks: { 2: p.tracks[2].map(([s, n, d]) => [s, n + 12, d]) },
  });
  for (const k of [0, 1, 3]) assert.equal(next.tracks[k], p.tracks[k]);
  assert.equal(next.tracks[2][0][1], p.tracks[2][0][1] + 12);
  assert.deepEqual(p, snapshot);
  assert.throws(() => applyPatch(p, { tracks: { 2: [[0, -32, 1]] } }));
  assert.deepEqual(p, snapshot);
});

function hat(fx = {}) {
  const p = emptyScore();
  p.tracks[3] = [[0, 3, 1]];
  Object.assign(p.effects[3], fx);
  return p;
}

test("dry bypass, quarter-second delay, diffuse room and low-pass are independent per track", () => {
  const samples = (fx) => engine(hat(fx)).render(24000);
  const dry = samples();
  assert.equal(dry.subarray(3000).some(Boolean), false);
  const delay = samples({ delay: 1 });
  assert.deepEqual(delay.subarray(0, 12000), dry.subarray(0, 12000));
  assert.ok(delay[12000] !== 0);
  const room = samples({ reverb: 1 });
  assert.ok(room.subarray(3000, 12000).some(Boolean));
  const filtered = samples({ filter: 1 });
  assert.ok(Math.abs(filtered[0]) < Math.abs(dry[0]) / 10);
  const other = hat();
  other.tracks[0] = [[32, 72, 1]];
  other.effects[0] = { delay: 1, reverb: 1, filter: 1 };
  assert.deepEqual(engine(other).render(24000), dry);
  const p = hat({ delay: 1, reverb: 1, filter: 0.4 });
  assert.deepEqual(engine(p).render(24000, 4096), engine(p).render(24000));
});

test("seek, mute, replace and bypass discard old tails before effects are re-enabled", () => {
  for (const reset of ["seek", "mute", "replace", "bypass"]) {
    const p = hat({ delay: 1, reverb: 1, filter: 0.4 });
    const { e, update, render } = engine(p);
    render(4096);
    if (reset === "seek") e.seek(4);
    else {
      if (reset === "mute") update({ ...p, levels: [1, 1, 1, 0] });
      if (reset === "replace")
        update({ ...p, tracks: [[], [], [], [[73, 3, 1]]] });
      if (reset === "bypass") update({ ...p, effects: emptyScore().effects });
      update(p);
    }
    assert.equal(render(24000).some(Boolean), false, reset);
  }
});

test("pads play the requested pitch alone", () => {
  const p = emptyScore();
  p.tracks[1] = [[0, 69, 12]];
  const signal = engine(p).render(24000).subarray(12000);
  let crossings = 0;
  for (let i = 1; i < signal.length; i++)
    if (signal[i - 1] < 0 && signal[i] >= 0) crossings++;
  assert.ok(Math.abs(crossings - 110) <= 1);
});
