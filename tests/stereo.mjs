import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { frameCount, renderLoop } from "../src/audio/render.ts";
import { liveMix, master } from "../src/audio/schedule.ts";
import { effectIds, processors } from "../src/score/effects.ts";
import { demo, rawScore, worklet } from "./fixture.js";

const mod = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
const names = ["keys", "pads", "bass", "drums", "synth"];
const db = (ratio) => 10 * Math.log10(ratio);

function measure(score) {
  const energy = { left: 0, right: 0, mid: 0, side: 0 };
  renderLoop(mod, score, 48000, ([left, right]) => {
    left.forEach((l, i) => {
      const r = right[i];
      energy.left += l * l;
      energy.right += r * r;
      energy.mid += (l + r) ** 2 / 4;
      energy.side += (l - r) ** 2 / 4;
    });
  });
  return energy;
}
function solo(lane, notes, effects = {}) {
  const score = { ...rawScore(), bars: 2, bpm: 120 };
  score.tracks[lane] = notes;
  Object.assign(score.effects[lane], effects);
  return score;
}
// Every key of two octaves, so no single pitch decides the balance.
const scale = (from) =>
  Array.from({ length: 24 }, (_, i) => [i * 1.25, from + i, 1.2, 0.8]);
const kit = Array.from({ length: 28 }, (_, i) => [i, 1 + (i % 7), 1]);
const parts = [scale(48), scale(48), scale(28), kit, scale(48)];

test("dry parts are wide around a solid center, and bass stays in the middle", () => {
  for (const [lane, notes] of parts.entries()) {
    const { left, right, mid, side } = measure(solo(lane, notes));
    const width = db(side / mid);
    if (lane === 2) assert.ok(width < -20, `bass ${width} dB`);
    // The mid must win everywhere, or the part fades on one speaker.
    else assert.ok(width > -14 && width < -3, `${names[lane]} ${width} dB`);
    const lean = Math.abs(db(left / right));
    assert.ok(lean < 1.5, `${names[lane]} leans ${lean} dB`);
  }
});

test("a held note stays put, whatever its pitch", () => {
  for (const lane of [1, 4])
    for (let pitch = 45; pitch < 85; pitch++) {
      const { left, right } = measure(solo(lane, [[0, pitch, 24, 0.8]]));
      const lean = Math.abs(db(left / right));
      assert.ok(lean < 3.5, `${names[lane]} ${pitch} leans ${lean} dB`);
    }
});

test("a kick stays centered under a wide clap", () => {
  const drum = (id) => {
    const { mid, side } = measure(solo(3, [[0, id, 1]]));
    return db(side / mid);
  };
  assert.ok(drum(1) < -14);
  assert.ok(drum(4) > -6);
});

test("reverb, delay and chorus keep a part wide without leaning to one side", () => {
  for (const [lane, notes] of parts.entries()) {
    const dry = measure(solo(lane, notes));
    for (const id of ["reverb", "delay", "chorus"]) {
      const wet = measure(solo(lane, notes, { [id]: 0.5 }));
      const label = `${id} on ${names[lane]}`;
      // A part that is already wide only has to stay that way.
      const wider = db(wet.side / wet.mid) - db(dry.side / dry.mid);
      assert.ok(wider > (lane === 2 ? 3 : -0.5), `${label} ${wider} dB`);
      assert.ok(wet.side < wet.mid, label);
      assert.ok(Math.abs(db(wet.left / wet.right)) < 2, label);
    }
  }
});

test("both ears stay in range with every effect on every part", () => {
  const score = demo();
  score.tracks[4] = scale(48);
  score.levels.fill(1.5);
  const rack = Object.fromEntries(
    effectIds.map((id) => [id, processors[id].suggested / 100]),
  );
  score.effects = score.effects.map(() => ({ ...rack, filter: 0 }));
  renderLoop(mod, score, 48000, (ears) => {
    for (const ear of ears)
      assert.ok(ear.every((x) => Number.isFinite(x) && Math.abs(x) <= 1));
  });
});

test("playback delivers the exported left and right, then stops both", () => {
  const score = { ...demo(), bars: 1 };
  score.tracks = score.tracks.map((notes) => notes.filter(([at]) => at < 16));
  const frames = frameCount(score, 48000);
  const expected = [new Float32Array(frames), new Float32Array(frames)];
  renderLoop(mod, score, 48000, (ears, offset) =>
    ears.forEach((ear, i) => expected[i].set(ear, offset)),
  );
  const { node, queue } = worklet();
  queue.submit(score, true, 0);
  const ears = [new Float32Array(128), new Float32Array(128)];
  for (let i = 0; i + 128 <= 48000; i += 128) {
    node.process([], [ears]);
    // The first 4 ms fade in.
    if (i < 256) continue;
    ears.forEach((ear, k) =>
      assert.deepEqual(ear, expected[k].slice(i, i + 128)),
    );
  }
  const last = ears.map((ear) => ear[127]);
  assert.notEqual(last[0], last[1]);
  queue.submit(score, false);
  node.process([], [ears]);
  ears.forEach((ear, k) => {
    assert.ok(Math.abs(ear[0] - last[k]) <= Math.abs(last[k]) / 100);
    assert.equal(ear[127], 0);
  });
});

test("a played note sounds in stereo in its first block, over an untouched loop", () => {
  let Live;
  vm.runInNewContext(readFileSync("src/audio/live-worklet.js", "utf8"), {
    sampleRate: 48000,
    registerProcessor: (_, cls) => (Live = cls),
    AudioWorkletProcessor: class {
      port = {};
    },
  });
  const node = new Live({ processorOptions: { mod } });
  const send = (data) => node.port.onmessage({ data });
  const score = rawScore();
  const { bpm, style, synth } = score;
  send({
    type: "sound",
    bpm,
    style,
    synth,
    mix: liveMix(score),
    master: master(score),
  });
  const loop = [0.3, -0.2].map((level) => new Float32Array(128).fill(level));
  const ears = [new Float32Array(128), new Float32Array(128)];
  node.process([loop], [ears]);
  assert.deepEqual(ears, loop);
  send({ type: "strike", lane: 0, pitch: 72, velocity: 0.8, steps: 4 });
  node.process([loop], [ears]);
  const played = ears.map((ear, k) => ear.map((x, i) => x - loop[k][i]));
  for (const ear of played) assert.ok(ear.some((x) => Math.abs(x) > 0.01));
  assert.notDeepEqual(played[0], played[1]);
});
