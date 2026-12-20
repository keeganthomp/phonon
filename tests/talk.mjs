import test from "node:test";
import assert from "node:assert/strict";
import { spokenIntent } from "../src/speech.ts";
import { PhraseGate } from "../src/phrase.ts";
import { demo, command } from "../src/score.ts";
import { changes, grid, reuseLanes, schedule } from "../src/schedule.ts";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("speech routes English transport, edits and explicitly addressed model prompts", () => {
  for (const [s, kind, text] of [
    ["Pause.", "transport", "pause"],
    ["Stop listening", "transport", "stop listening"],
    ["Mute the drums!", "edit", "mute the drums"],
    ["Please un mute base", "edit", "unmute bass"],
    ["one hundred and twelve beats per minute", "edit", "112 bpm"],
    ["ninety-six b p m", "edit", "96 bpm"],
    ["Phonon, make it feel cinematic", "agent", "make it feel cinematic"],
    ["la da ba", "ignore", "la da ba"],
    ["do not mute the drums", "ignore", "do not mute the drums"],
  ])
    assert.deepEqual(spokenIntent(s), { kind, text });
});
test("gate preserves isolated hits, closes sustained notes quickly, ignores clicks and caps memory", () => {
  const gate = new PhraseGate(48000, true);
  const chunk = (r) => gate.push(new Float32Array(960).fill(r), r, 96);
  for (let n = 0; n < 500; n++) assert.equal(chunk(0.0001), undefined);
  chunk(0.1);
  for (let n = 0; n < 60; n++) assert.equal(chunk(0), undefined);
  for (let n = 0; n < 40; n++) chunk(0.1);
  for (let n = 0; n < 7; n++) assert.equal(chunk(0), undefined);
  assert.ok(chunk(0));
  for (let j = 0; j < 2; j++) {
    for (let i = 0; i < 4; i++) chunk(0.25);
    for (let i = 0; i < 27; i++) assert.equal(chunk(0), undefined);
  }
  const phrase = gate.finish();
  assert.equal(phrase.length, 37920);
  assert.equal(phrase.filter((x) => x !== 0).length, 8 * 960);
  let count = 0;
  while (!chunk(0.2)) assert.ok(count++ < 1015);
  assert.equal(gate.active, false);
});
test("cadence respects earlier rests, including a late hit after a shorter pattern", () => {
  for (const sr of [44100, 48000, 96000]) {
    const gate = new PhraseGate(sr, true);
    const push = (r) => gate.push(new Float32Array(sr / 50).fill(r), r, 96);
    for (const gap of [7, 12, 6, 15]) {
      for (let i = 0; i < 4; i++) assert.equal(push(0.15), undefined);
      for (let i = 0; i < gap; i++) assert.equal(push(0), undefined);
    }
    assert.ok(push(0));
  }
});
test("command confirmation uses elapsed quiet time without another timer", () => {
  const gate = new PhraseGate(48000, true);
  const push = (r, state) =>
    gate.push(new Float32Array(960).fill(r), r, 96, state);
  for (let n = 0; n < 40; n++) push(0.1, "waiting");
  for (let n = 0; n < 20; n++) assert.equal(push(0, "waiting"), undefined);
  for (let n = 0; n < 20; n++) assert.equal(push(0, "partial"), undefined);
  assert.ok(push(0, "command"));
});
test("10,000 rapid updates coalesce, preserve seek and leave the last change audible", () => {
  const a = demo(),
    b = reuseLanes(a, command(a, "mute drums"));
  assert.equal(changes(b, a).length, 0);
  const c = reuseLanes(b, command(b, "add a house beat"));
  assert.equal(changes(c, b).length, 1);
  const mail = [],
    queue = schedule((x) => mail.push(x));
  queue.submit(a, true, 0);
  for (let i = 0; i < 10000; i++)
    queue.submit(
      { ...c, bpm: 80 + (i % 90) },
      i % 2 === 1,
      i === 420 ? 42 : undefined,
    );
  assert.equal(mail.length, 1);
  queue.acknowledge();
  queue.acknowledge();
  assert.equal(mail.length, 2);
  assert.equal(mail[1].seek, 42);
  assert.equal(mail[1].p.bpm, 80 + (9999 % 90));
  assert.equal(mail[1].play, true);
  assert.equal(mail[1].patches.length, 1);
  const data = grid(a);
  for (const { offset, values } of mail[1].patches) data.set(values, offset);
  assert.deepEqual(data, grid(c));
});
test("live worklet stress with 10,000 rendered blocks, independent lane changes, seeks, pauses and delayed meter reads", () => {
  let Processor;
  const wasm = new WebAssembly.Module(readFileSync("src/core.wasm"));
  let frames = 0,
    meters = 0;
  const port = {
    postMessage(data) {
      if (data !== true) meters++;
      else queue.acknowledge();
    },
  };
  const queue = schedule((data) => port.onmessage({ data }));
  vm.runInNewContext(readFileSync("src/worklet.js", "utf8"), {
    registerProcessor: (name, cls) => {
      if (name === "music") Processor = cls;
    },
    AudioWorkletProcessor: class {
      port = port;
    },
    sampleRate: 48000,
  });
  const node = new Processor({ processorOptions: { mod: wasm } });
  const block = new Float32Array(128);
  const outputs = [[block]];
  const a = demo(),
    b = reuseLanes(a, command(a, "house beat"));
  const times = new Float64Array(10000);
  for (let i = 0; i < times.length; i++) {
    if (i % 5 === 0)
      queue.submit(
        { ...(i % 10 ? a : b), bpm: 80 + (i % 90) },
        i % 105 !== 0,
        i % 50 === 0 ? 0 : undefined,
      );
    if (i % 36 === 0) port.onmessage({ data: false });
    const t = performance.now();
    node.process([], outputs);
    times[i] = performance.now() - t;
    assert.ok(block.every(Number.isFinite));
    if (block.some((v) => v !== 0)) frames++;
  }
  assert.ok(frames > 8800);
  assert.ok(meters <= Math.ceil(10000 / 36));
  times.sort();
  console.log("WASM callback, 128 samples in ms", {
    p50: times[5000],
    p95: times[9500],
    p99: times[9900],
    overBudget: times.filter((t) => t >= 128 / 48).length,
  });
});
