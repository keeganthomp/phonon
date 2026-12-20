import test from "node:test";
import assert from "node:assert/strict";
import { analyze, interpret } from "../src/listen.ts";

function wave(sr, seconds, sample) {
  return Float32Array.from({ length: Math.round(sr * seconds) }, (_, i) =>
    sample(i / sr),
  );
}
const sine = (f, t) => Math.sin(2 * Math.PI * f * t);
function noise() {
  let seed = 1842;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}

test("sustained bass and melody survive different input sample rates", () => {
  for (const sr of [8000, 16000, 44100, 48000, 96000]) {
    for (const [f, key, mode] of [
      [82.41, 40, "Bass"],
      [110, 45, "Bass"],
      [220, 57, "Hum"],
      [523.25, 72, "Hum"],
    ]) {
      const result = interpret(
        wave(sr, 0.5, (t) => 0.6 * sine(f, t) + 0.15 * sine(2 * f, t)),
        sr,
        120,
      );
      assert.equal(result.mode, mode);
      assert.deepEqual(result.notes, [[0, key, 4]]);
      assert.ok(result.confidence >= 0.7 && result.confidence <= 1);
    }
  }
});
test("separated scat syllables preserve repeated pitch, rests and rhythm", () => {
  const n = noise(),
    samples = wave(44100, 1.4, (t) => {
      const time = t - 0.1,
        k = Math.floor(time / 0.25),
        u = time % 0.25;
      const f = [220, 220, null, 330, 440][k];
      if (!f || u > 0.17) return 0.01 * n();
      if (u < 0.02) return 0.25 * n();
      return 0.01 * n() + 0.28 * sine(f, u) + 0.18 * sine(2 * f, u);
    });
  const result = interpret(samples, 44100, 120);
  assert.equal(result.mode, "Hum");
  assert.deepEqual(
    result.notes.map((a) => a.slice(0, 2)),
    [
      [0, 57],
      [2, 57],
      [6, 64],
      [8, 69],
    ],
  );
});
test("percussive consonants map to kick, snare and hats across tempo changes", () => {
  for (const bpm of [80, 120, 180]) {
    const sr = 48000,
      n = noise(),
      eighth = 30 / bpm;
    const samples = wave(sr, 4 * eighth, (t) => {
      const u = t % eighth;
      if (u > 0.05) return 0;
      const sound = [sine(105, u), n(), sine(2900, u), n()][
        Math.floor(t / eighth)
      ];
      return sound * 0.58 * Math.exp(-35 * u);
    });
    const { mode, notes } = interpret(samples, sr, bpm);
    assert.equal(mode, "Beatbox");
    assert.deepEqual(notes, [
      [0, 1, 1],
      [2, 3, 1],
      [4, 2, 1],
      [6, 3, 1],
    ]);
    assert.deepEqual(analyze(samples, sr, bpm, true), notes);
  }
});
test("stationary noise, silence, and accidental clicks remain unassigned", () => {
  const n = noise();
  for (const samples of [
    new Float32Array(0),
    new Float32Array(16000),
    wave(16000, 1, (t) => (t < 0.004 ? 0.8 : 0)),
    wave(16000, 1, () => n() * 0.1),
  ]) {
    assert.deepEqual(interpret(samples, 16000, 98), {
      mode: "Unsure",
      notes: [],
      confidence: 0,
    });
  }
});
test("utterances are bounded by the eight-bar grid", () => {
  const result = interpret(
    wave(16000, 12, (t) => (t % 0.15 < 0.04 ? sine(110, t) : 0)),
    16000,
    200,
  );
  assert.equal(result.mode, "Beatbox");
  assert.equal(result.notes.length, 64);
  assert.equal(result.notes.at(-1)[0], 126);
});
test("chromatic runs retain semitones while continuous pitch sweeps are uncertain", () => {
  let phase = 0;
  const chromatic = wave(48000, 1, (t) =>
    Math.sin(
      (phase += (2 * Math.PI * 220 * 2 ** (Math.floor(t * 4) / 12)) / 48000),
    ),
  );
  assert.deepEqual(interpret(chromatic, 48000, 120).notes, [
    [0, 57, 2],
    [2, 58, 2],
    [4, 59, 2],
    [6, 60, 2],
  ]);
  const sweep = wave(48000, 1, (t) => sine(100 + 60 * t, t));
  assert.equal(interpret(sweep, 48000, 120).mode, "Unsure");
});
test("brief microphone gaps do not retrigger a sustained pitch, intentional rests do", () => {
  for (const ms of [0, 4, 10, 20, 25, 30, 90]) {
    const samples = wave(48000, 0.5, (t) =>
      t > 0.1875 && t < 0.1875 + ms / 1000 ? 0 : 0.4 * sine(220, t),
    );
    const notes = interpret(samples, 48000, 96).notes;
    assert.equal(notes.length, ms === 90 ? 2 : 1, ms + " ms gap");
    if (ms !== 90) assert.deepEqual(notes, [[0, 57, 3]]);
  }
});
