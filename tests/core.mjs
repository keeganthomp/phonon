import { effectIds, processors } from "../src/score/effects.ts";
import { agent } from "../src/model/models.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { grid, master, mix, reuseLanes } from "../src/audio/schedule.ts";
import { demo, rawScore, roomTail } from "./fixture.js";
import { emptyScore, validate } from "../src/score/score.ts";
import { applyPatch } from "../src/score/patch.ts";
import { readFileSync } from "node:fs";

const wasm = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
function engine(score) {
  const e = new WebAssembly.Instance(wasm).exports;
  const data = new Float32Array(e.memory.buffer, e.grid(), e.grid_len());
  const output = new Float32Array(e.memory.buffer, e.output(), 4096);
  let previous;
  function update(p) {
    e.bars(p.bars);
    e.synth(p.synth);
    e.finish(...master(p));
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
  p.tracks[0] = [[0, 0, 0]];
  assert.throws(() => validate(p));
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
    const p = applyPatch(emptyScore(), {
      bars: 8,
      bpm: 180,
      tracks: { 3: hits },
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
  const second = (audio, first) => {
    const alone = render([first], 128);
    return audio.map((x, i) => x - alone[i]);
  };
  const accent = second(take, hits[1]);
  assert.equal(accent.findIndex(Boolean), 3584);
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
  const ratio = accent[3584] / second(full, hits[1])[3584];
  assert.ok(ratio >= 0.25 && ratio < 0.28);
});

test("WASM plays every chord tone and drum sharing a worklet boundary", () => {
  for (const [lane, pitches] of [
    [0, [60, 64, 67]],
    [3, [1, 2, 3]],
    [4, [60, 64, 67]],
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
  const score = (n) => applyPatch(demo(), { tracks: { 0: [n] } });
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
  const p = applyPatch(demo(), { tracks: { 4: [[0, 57, 8]] } });
  const { e } = engine(p);
  const peaks = new Float32Array(e.memory.buffer, e.peaks(), p.tracks.length);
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
  for (let i = 0; i < peaks.length; i++) e.lane(i, 0, 0, 0, 0, false);
  for (let n = 0; n < 6; n++) render();
  assert.ok(peaks.every((v) => v === 0));
});
test("editing one lane shares untouched lanes and leaves the undo snapshot intact", () => {
  const p = demo();
  const snapshot = structuredClone(p);
  const next = applyPatch(p, {
    tracks: { 2: p.tracks[2].map(([s, n, d]) => [s, n + 12, d]) },
  });
  for (const k of [0, 1, 3, 4]) assert.equal(next.tracks[k], p.tracks[k]);
  assert.equal(next.tracks[2][0][1], p.tracks[2][0][1] + 12);
  assert.deepEqual(p, snapshot);
  assert.throws(() => applyPatch(p, { tracks: { 2: [[0, -32, 1]] } }));
  assert.deepEqual(p, snapshot);
});

// How much of one frequency a sound holds.
function magnitude(audio, hz) {
  let x = 0,
    y = 0;
  for (let i = 0; i < audio.length; i++) {
    const phase = (2 * Math.PI * hz * i) / 48000;
    x += audio[i] * Math.cos(phase);
    y += audio[i] * Math.sin(phase);
  }
  return Math.hypot(x, y);
}

function hat(fx = {}) {
  const p = rawScore();
  p.tracks[3] = [[0, 3, 1]];
  Object.assign(p.effects[3], fx);
  return p;
}

test("dry bypass, a dotted-eighth echo, diffuse room and low-pass are independent per track", () => {
  const samples = (fx) => engine(hat(fx)).render(24000);
  const dry = samples();
  assert.equal(dry.subarray(6000).some(Boolean), false);
  const delay = samples({ delay: 1 });
  // Three sixteenths at 96 BPM.
  assert.deepEqual(delay.subarray(0, 22500), dry.subarray(0, 22500));
  assert.ok(delay[22501] !== 0);
  const room = samples({ reverb: 1 });
  assert.ok(room.subarray(6000, 12000).some(Boolean));
  const filtered = samples({ filter: 1 });
  const top = (x) => x.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  assert.ok(top(filtered) < top(dry) / 10);
  const other = hat();
  other.tracks[0] = [[32, 72, 1]];
  other.effects[0] = { delay: 1, reverb: 1, filter: 1 };
  assert.deepEqual(engine(other).render(24000), dry);
  const p = hat({ delay: 1, reverb: 1, filter: 0.4 });
  assert.deepEqual(engine(p).render(24000, 4096), engine(p).render(24000));
});

test("filter and room feedback settle to exact silence after a short hit", () => {
  const { render } = engine(hat({ filter: 0.9, reverb: 0.8 }));
  const samples = render(8 * 48000, 4096);
  assert.ok(samples.subarray(6000, 12000).some(Boolean));
  assert.equal(samples.subarray(-48000).some(Boolean), false);
});

test("seek, mute, replace and bypass discard old tails before effects are re-enabled", () => {
  for (const reset of ["seek", "mute", "replace", "bypass"]) {
    const p = hat({ delay: 1, reverb: 1, filter: 0.4 });
    const { e, update, render } = engine(p);
    render(4096);
    if (reset === "seek") e.seek(4);
    else {
      if (reset === "mute") update(applyPatch(p, { levels: { 3: 0 } }));
      if (reset === "replace")
        update(applyPatch(p, { tracks: { 3: [[73, 3, 1]] } }));
      if (reset === "bypass") update({ ...p, effects: rawScore().effects });
      update(p);
    }
    // Only a seek also silences the reflections. Edits let them ring out.
    if (reset !== "seek") render(roomTail());
    assert.equal(render(24000).some(Boolean), false, reset);
  }
});

test("three dry synth voices sound distinct and leave the original lanes unchanged", () => {
  const p = applyPatch(rawScore(), { tracks: { 4: [[0, 57, 4]] } });
  assert.deepEqual(p.effects[4], { delay: 0, reverb: 0, filter: 0 });
  const song = demo();
  const original = engine(song).render(9600);
  const voices = [];
  for (const synth of [0, 1, 2]) {
    const score = applyPatch(p, { synth });
    const audio = engine(score).render(9600);
    assert.ok(audio.every(Number.isFinite));
    assert.ok(audio.some((v) => Math.abs(v) > 0.01));
    for (const other of voices)
      assert.ok(audio.some((v, i) => Math.abs(v - other[i]) > 0.01));
    voices.push(audio);
    assert.deepEqual(engine({ ...song, synth }).render(9600), original);
  }
});

test("pads play the requested pitch alone", () => {
  const p = rawScore();
  p.tracks[1] = [[0, 69, 12]];
  const signal = engine(p).render(48000).subarray(12000);
  const level = (pitch) => magnitude(signal, 440 * 2 ** ((pitch - 69) / 12));
  for (let pitch = 45; pitch < 81; pitch++)
    if (pitch !== 69) assert.ok(level(pitch) < level(69) / 30, `${pitch}`);
});

test("short loops wrap on the downbeat without firing events outside the loop", () => {
  for (const bars of [1, 2, 3, 4, 8]) {
    const p = { ...rawScore(), bars, bpm: 120, style: 1 };
    p.tracks[0] = [[0, 69, 1]];
    const frames = bars * 96000;
    const { render } = engine(p);
    const audio = render(frames + 128, 4096);
    assert.ok(audio.subarray(0, 128).some(Boolean));
    assert.deepEqual(audio.subarray(frames), audio.subarray(0, 128));
  }
  // The event just past the loop must stay silent even if a sample straddles it.
  const p = { ...rawScore(), bars: 1 };
  p.tracks[0] = [[16, 60, 1]];
  const { e, render } = engine(p);
  e.seek(15.99999);
  assert.ok(!render(512).some(Boolean));
});

test("shortening a playing loop returns the clock and voices to a clean downbeat", () => {
  const p = rawScore();
  p.tracks[0] = [
    [0, 52, 1],
    [32, 67, 16],
  ];
  const { e, render } = engine(p);
  const first = render(2048);
  e.seek(32);
  render(1024);
  e.bars(2);
  assert.deepEqual(render(2048), first);
});

test("drum timbres are distinct and the closed hat chokes an open hat", () => {
  function drums(notes, block = 128) {
    const p = { ...rawScore(), bpm: 120 };
    p.tracks[3] = notes;
    return engine(p).render(24000, block);
  }
  const signatures = new Set();
  for (let id = 1; id <= 7; id++) {
    const notes = [[0, id, 1]];
    const audio = drums(notes);
    assert.deepEqual(audio, drums(notes, 4096));
    assert.ok(audio.every((x) => Math.abs(x) < 1));
    assert.ok(audio.some((x) => Math.abs(x) > 0.08));
    signatures.add(audio.slice(0, 16).join());
  }
  assert.equal(signatures.size, 7);
  assert.ok(
    drums([[0, 5, 1]])
      .subarray(12000)
      .some(Boolean),
  );
  assert.ok(
    !drums([
      [0, 5, 1],
      [1, 3, 1],
    ])
      .subarray(12000)
      .some(Boolean),
  );
});

test("bass projects above the fundamental and key accents change timbre", () => {
  const ratio = (lane, pitch, velocity, harmonic) => {
    const p = rawScore();
    p.tracks[lane] = [[0, pitch, 4, velocity]];
    const audio = engine(p).render(9600);
    // 200 ms includes whole periods of the test notes, 55 Hz and 220 Hz.
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    return magnitude(audio, hz * harmonic) / magnitude(audio, hz);
  };
  assert.ok(ratio(2, 33, 1, 3) > 0.16);
  assert.ok(ratio(0, 57, 1, 2) > 1.7 * ratio(0, 57, 0.2, 2));
});

test("all rack slots are audible and match across live and export block sizes", () => {
  const dry = demo();
  dry.tracks[4] = [[0, 48, 6, 0.8]];
  for (const rate of [44100, 48000, 96000]) {
    const frames = rate / 2;
    const ref = engine(dry).render(frames, 128, rate);
    const all = {};
    for (const id of effectIds) {
      all[id] = processors[id].suggested / 100;
      const score = applyPatch(dry, { effects: { 3: { [id]: all[id] } } });
      const result = engine(score).render(frames, 128, rate);
      assert.ok(result.every(Number.isFinite));
      assert.ok(
        result.some((v, i) => Math.abs(v - ref[i]) > 1e-4),
        id,
      );
    }
    const wet = applyPatch(dry, {
      effects: Object.fromEntries(dry.tracks.map((_, i) => [i, all])),
    });
    const mixed = engine(wet).render(frames, 128, rate);
    assert.ok(mixed.every((x) => Number.isFinite(x) && Math.abs(x) <= 1));
    assert.deepEqual(mixed, engine(wet).render(frames, 4096, rate));
  }
});
