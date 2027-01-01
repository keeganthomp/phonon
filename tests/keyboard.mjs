import test from "node:test";
import { rawFinish } from "../src/score/finish.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { withLane } from "../src/editor/edit.ts";
import { readMessage } from "../src/keyboard/midi-input.ts";
import { place, trimLoop } from "../src/keyboard/overdub.ts";
import {
  codeFor,
  drumPads,
  follow,
  offsetOf,
  pianoKeys,
  pitchFor,
  touch,
  whites,
} from "../src/keyboard/piano.ts";
import { createRecorder } from "../src/keyboard/recorder.ts";
import { liveMix } from "../src/audio/schedule.ts";
import {
  drumLane,
  emptyScore,
  hasMusic,
  validate,
} from "../src/score/score.ts";
import {
  soundOf,
  sounds,
  withClick,
  withSound,
} from "../src/keyboard/sounds.ts";

const score = { ...emptyScore(), bars: 2, bpm: 150 };
const play = (at, length, options = {}) =>
  place(
    { at, length, pitch: 60, velocity: 0.8, ...options },
    score,
    options.lane ?? 0,
    options.snap ?? true,
  );

test("computer keys follow a piano from the lowest C on show", () => {
  assert.equal(pitchFor("KeyA", 0, 60), 60);
  assert.equal(pitchFor("KeyW", 0, 60), 61);
  assert.equal(pitchFor("KeyK", 0, 48), 60);
  assert.equal(pitchFor("KeyQ", 0, 60), undefined);
  assert.equal(pitchFor("KeyA", drumLane, 60), 1);
  assert.equal(pitchFor("KeyK", drumLane, 60), undefined);
  for (let pitch = 60; pitch < 78; pitch++)
    assert.equal(pitchFor(codeFor(pitch, 0, 60), 0, 60), pitch);
});

test("a finger finds the key it can see", () => {
  const middle = offsetOf(60);
  assert.equal(whites, 50);
  assert.equal(touch(pianoKeys, middle + 0.5, 0.9).pitch, 60);
  assert.equal(touch(pianoKeys, middle + 0.95, 0.3).pitch, 61);
  assert.equal(touch(pianoKeys, middle + 0.95, 0.9).pitch, 60);
  // No sharp between E and F.
  assert.equal(touch(pianoKeys, middle + 2.99, 0.1).pitch, 64);
  assert.equal(touch(pianoKeys, -1, 0.5), undefined);
  assert.equal(touch(drumPads, 6.5, 0.5).pitch, 7);
  const [soft, hard] = [0.65, 1].map((y) => touch(pianoKeys, middle, y));
  assert.ok(soft.velocity < hard.velocity && hard.velocity === 1);
});

test("the view moves by octaves only when a note falls outside it", () => {
  assert.equal(follow(60, 2, 84), 60);
  assert.equal(follow(60, 2, 85), 72);
  assert.equal(follow(60, 2, 40), 36);
  assert.equal(follow(60, 2, 21), 24);
  assert.equal(follow(60, 2, 108), 84);
});

test("MIDI messages become notes, releases and the pedal", () => {
  assert.deepEqual(readMessage([0x93, 60, 127]), {
    type: "on",
    key: 60,
    velocity: 1,
  });
  assert.deepEqual(readMessage([0x90, 60, 0]), { type: "off", key: 60 });
  assert.deepEqual(readMessage([0x80, 60, 64]), { type: "off", key: 60 });
  assert.deepEqual(readMessage([0xb0, 64, 127]), { type: "pedal", down: true });
  assert.equal(readMessage([0xf8]), undefined);
});

test("snap pulls a note to the grid without changing how long it was held", () => {
  assert.deepEqual(play(3.8, 1.5), { note: [4, 60, 1.5, 0.8], ahead: 0.2 });
  assert.deepEqual(play(4.3, 1.5), { note: [4, 60, 1.5, 0.8], ahead: 0 });
  assert.deepEqual(play(4.3, 1.5, { snap: false }).note, [4.3, 60, 1.5, 0.8]);
});

test("a note on the turn of the loop lands in the pass it was aimed at", () => {
  assert.equal(play(31.7, 1).note[0], 0);
  assert.equal(play(-0.2, 1).note[0], 0);
  assert.equal(play(-0.2, 1, { snap: false }).note[0], 31.8);
  // Held across the end, it stops with the loop.
  assert.deepEqual(play(30, 9).note, [30, 60, 2, 0.8]);
  for (const at of [31.9996, -0.0001, 63.99])
    for (const snap of [true, false]) {
      const { note } = play(at, 0.01, { snap });
      validate(withLane(score, 0, [note]), score);
    }
});

test("the first recording starts on the bar it came in and repeats evenly", () => {
  const { notes, bars } = trimLoop([
    [16, 60, 2, 0.8],
    [36, 62, 4, 0.8],
    [56, 64, 7, 0.8],
  ]);
  assert.equal(bars, 4);
  assert.deepEqual(
    notes.map(([at]) => at),
    [0, 20, 40],
  );
  // A slightly early first note still counts as the downbeat.
  assert.equal(trimLoop([[15.8, 60, 1, 0.8]]).notes[0][0], 0);
  assert.equal(trimLoop([[16, 60, 16.8, 0.8]]).bars, 1);
  assert.equal(trimLoop([[16, 60, 16.8, 0.8]]).notes[0][2], 16);
});

test("every sound names its track and round trips through a score", () => {
  assert.equal(sounds.length, 9);
  for (const sound of sounds)
    assert.equal(soundOf(withSound(score, sound), sound.lane), sound);
});

test("the click marks each beat and never enters the project", () => {
  const drums = [
    [0, 1, 1],
    [4, 7, 1],
  ];
  const own = withLane(score, drumLane, drums);
  const clicked = withClick(own);
  assert.equal(clicked.tracks[drumLane].length, 9);
  validate(clicked, own);
  assert.equal(own.tracks[drumLane], drums);
  assert.equal(clicked.tracks[0], own.tracks[0]);
});

test("a player hears muted and empty tracks", () => {
  const muted = { ...score, levels: score.levels.map(() => 0) };
  assert.ok(liveMix(muted).every(([level]) => level > 0));
});

function session(start) {
  let current = start,
    base,
    playing = false,
    snap = true;
  const history = [];
  const recorder = createRecorder({
    score: () => current,
    snap: () => snap,
    message: assert.fail,
    gestures: {
      preview(next) {
        base ??= current;
        current = next;
      },
      commit() {
        if (base) history.push(base);
        base = undefined;
      },
      revert() {
        current = base ?? current;
        base = undefined;
      },
    },
    transport: {
      prepare: async () => {},
      playing: () => playing,
      roll: () => (playing = true),
      restart: () => {},
      stop: () => (playing = false),
      heard: (at) => at / 100,
    },
  });
  return {
    recorder,
    history,
    score: () => current,
    playing: () => playing,
    // At 150 BPM a step lasts 100 ms.
    note(pitch, at, until) {
      const strike = { pitch, velocity: 0.8, at, step: recorder.stepAt(at) };
      recorder.keep(strike, until);
    },
  };
}

test("one recording is one undo step, however much was played", async () => {
  const empty = { ...emptyScore(), bpm: 150 };
  const s = session(empty);
  s.note(60, 0, 100);
  assert.equal(hasMusic(s.score()), false, "ignored before recording");
  await s.recorder.start(sounds[2]);
  s.note(60, 1610, 1800);
  s.note(64, 1990, 2200);
  s.recorder.finish();
  assert.equal(s.score().bars, 1);
  assert.equal(s.score().style, 2);
  assert.deepEqual(
    s.score().tracks[0].map(([at, pitch]) => [at, pitch]),
    [
      [0, 60],
      [4, 64],
    ],
  );
  assert.deepEqual(s.history, [empty]);
  assert.ok(s.playing());
});

test("an empty take leaves the project as it was", async () => {
  const empty = emptyScore();
  const s = session(empty);
  await s.recorder.start(sounds[1]);
  s.recorder.finish();
  assert.equal(s.score(), empty);
  assert.deepEqual(s.history, []);
  assert.equal(s.playing(), false);
});

test("an overdub keeps the loop length and the notes already there", async () => {
  const s = session(withLane(score, 0, [[0, 60, 1, 0.8]]));
  await s.recorder.start(sounds[0]);
  s.note(67, 810, 900);
  s.recorder.finish();
  assert.equal(s.score().bars, 2);
  assert.deepEqual(
    s.score().tracks[0].map(([at]) => at),
    [0, 8],
  );
});

test("the engine sounds a struck key in the next block and holds it", async () => {
  const core = await WebAssembly.compile(
    await readFile(new URL("../src/audio/core.wasm", import.meta.url)),
  );
  const { exports: e } = new WebAssembly.Instance(core);
  const block = new Float32Array(e.memory.buffer, e.output(), 128);
  const peak = (blocks) => {
    let top = 0;
    for (let i = 0; i < blocks; i++) {
      e.render(128, 48000, 96, 0);
      for (const x of block) top = Math.max(top, Math.abs(x));
    }
    return top;
  };
  liveMix({ ...score, finish: rawFinish }).forEach((lane, i) =>
    e.lane(i, ...lane),
  );
  assert.equal(peak(1), 0);
  e.strike(1, 60, 0.8, Infinity);
  assert.ok(peak(1) > 0);
  assert.ok(peak(4000) > 0.05);
  e.lift(1, 60);
  peak(300);
  assert.equal(peak(1), 0);
});
