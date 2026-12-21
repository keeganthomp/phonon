import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createRoot, createSignal } from "solid-js/dist/solid.js";
import { emptyScore } from "../src/score.ts";
import { applyPatch } from "../src/patch.ts";
import { flashLite } from "../src/catalog.ts";
import { reuseLanes } from "../src/schedule.ts";

// Use the browser's reactive runtime with an injectable microphone.
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === "solid-js") return next("solid-js/dist/solid.js", context);
    if (id === "./capture" || id === "./palette")
      return next(id + ".ts", context);
    const source =
      id === "./audio"
        ? `export let push;
           export function openMic(auto, packet) {
             push = packet;
             return {sr: 16000, close() { push = undefined; }};
           }
           export function update() {}
           export function init() {}
           export function micLevel() { return 0; }`
        : id === "./art"
          ? "export function sculpture() { return () => {}; }"
          : id === "./transcribe.worker?worker&inline"
            ? `export default class {
              postMessage({samples, mode}) {
                this.onmessage({data: {
                  audio: String(samples[0]),
                  take: {target: mode, durationMs: 900, hits: [], tones: []}
                }});
              }
              terminate() {}
            }`
            : undefined;
    if (source)
      return {
        shortCircuit: true,
        url: "data:text/javascript," + encodeURIComponent(source),
      };
    return next(id, context);
  },
});
const { createCapture } = await import("../src/capture.ts");
const { createStudio } = await import("../src/studio.ts");
const mic = await import("./audio");
hooks.deregister();
globalThis.window = globalThis.document = new EventTarget();

const melody = {
  bars: 1,
  bpm: 120,
  tracks: {
    0: [
      [0, 60, 3, 0.8],
      [4, 64, 3, 0.8],
    ],
  },
};

function studio(t, initial = emptyScore()) {
  const provider = { model: flashLite, vendor: "gemini", models: [] };
  const [score, set] = createSignal(initial);
  const undo = [],
    calls = [];
  let reply,
    recording = 0;
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    calls.push(JSON.parse(body));
    return Response.json({ raw: JSON.stringify(reply) });
  });
  const capture = createRoot((dispose) => {
    t.after(dispose);
    return createCapture({
      provider: () => provider,
      score,
      focus: () => undefined,
      message() {},
      async transport(action) {
        if (action === "undo") set(undo.pop());
      },
      commit(next) {
        undo.push(score());
        set(reuseLanes(score(), next));
      },
    });
  });
  return {
    capture,
    calls,
    score,
    edit(patch) {
      capture.edit(() => set(reuseLanes(score(), applyPatch(score(), patch))));
    },
    hear(result, target = "Auto") {
      reply = result;
      return capture.music(Float32Array.of(++recording), 16000, target);
    },
    correct(result, shape, feedback = "raise the last note") {
      reply = result;
      return capture.retry(feedback, capture.review().take.target, shape);
    },
  };
}

test("spoken playback keeps the performance until undo changes the score", async (t) => {
  const { hear, capture, score, calls } = studio(t);
  await hear(melody);
  const first = capture.review();
  for (const transport of [
    "pause",
    "play",
    "rewind",
    "stop",
    "stop listening",
  ]) {
    await hear({ transport });
    assert.equal(capture.review(), first);
  }
  await hear({ transport: "undo" });
  assert.equal(capture.review(), undefined);
  assert.deepEqual(score(), emptyScore());
  assert.equal(calls.length, 7);
});

test("a spoken lead move preserves the hum, the backing and both retry bases", async (t) => {
  const base = emptyScore();
  base.bars = 2;
  base.tracks[0] = [[0, 45, 8]];
  base.tracks[3] = [
    [0, 1, 1],
    [16, 1, 1],
  ];
  const { hear, capture, score, calls, correct } = studio(t, base);
  await hear(melody, "Hum");
  await hear({ edit: { move: [0, 4], synth: 1 } });
  const pluck = capture.review();
  assert.equal(pluck.audio, "1");
  assert.equal(pluck.result.lead, 4);
  assert.equal(pluck.take.target, "Synth");
  assert.deepEqual(pluck.result.tracks[4], melody.tracks[0]);
  assert.equal(pluck.result.synth, 1);
  capture.usePrevious();
  assert.equal(capture.review().base, base);
  capture.usePrevious();
  assert.equal(calls.length, 2);
  await hear({ edit: { synth: 2 } });
  await correct({ adjust: { lane: 4, notes: [2], transpose: 1 } });
  assert.equal(calls.at(-1).audio, "1");
  assert.equal(calls.at(-1).previous.synth, 2);
  assert.deepEqual(score().tracks[0], []);
  assert.deepEqual(
    score().tracks[4].map((n) => n[1]),
    [60, 65, 60, 65],
  );
  assert.deepEqual(score().tracks[3], base.tracks[3]);
  await hear({ edit: { tracks: { 3: [[4, 2, 1]] } } });
  assert.equal(capture.review(), undefined);
  capture.usePrevious();
  assert.deepEqual(score().tracks[3], [[4, 2, 1]]);
});

test("typed sound changes keep the original recording without reverting other edits", async (t) => {
  const { hear, capture, edit, calls } = studio(t);
  await hear(melody);
  edit({ move: [0, 4], synth: 1 });
  assert.equal(capture.review().audio, "1");
  assert.equal(capture.review().result.synth, 1);
  assert.equal(capture.review().previous.result.lead, 0);
  edit({ synth: 2 });
  assert.equal(capture.review().previous.result.synth, 1);
  assert.equal(calls.length, 1);
  edit({ levels: { 4: 0.2 } });
  assert.equal(capture.review(), undefined);
});

test("a failed mode switch keeps both results and the next correction uses the latest", async (t) => {
  const { hear, capture, calls, correct, score } = studio(t);
  const raise = { adjust: { lane: 0, notes: [2], transpose: 1 } };
  await hear(melody);
  await correct(raise);
  await correct(raise);
  const last = capture.review();
  await correct({}, false);
  const failed = capture.review();
  assert.ok(failed.failure);
  assert.equal(failed.result, last.result);
  assert.equal(failed.previous, last.previous);
  assert.equal(failed.take.shape, true);
  assert.equal(calls.at(-1).take.shape, false);
  assert.equal(calls.at(-1).previous, undefined);
  await correct(raise);
  assert.deepEqual(calls.at(-1).previous, last.result);
  assert.equal(score().tracks[0][1][1], 67);
  assert.equal(calls.length, 5);
  await hear(melody);
  assert.equal(capture.review().previous, undefined);
  assert.equal(capture.review().audio, "2");
});

test("retrying a performance cannot issue an unrelated command", async (t) => {
  const { hear, capture, correct, score } = studio(t);
  await hear(melody);
  const initial = score();
  for (const command of [{ transport: "undo" }, { edit: { bpm: 42 } }]) {
    await correct(command, undefined, "");
    assert.ok(capture.review().failure);
    assert.equal(score(), initial);
  }
});

test("spoken undo lands before the next instrument even when recording overlaps", async (t) => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  window.setTimeout = () => 0;
  const s = createRoot((dispose) => {
    t.after(dispose);
    const app = createStudio();
    app.refs.music = { clientWidth: 640 };
    for (const lane of app.p().tracks)
      app.lanes.push({ animate() {}, getAnimations: () => [] });
    return app;
  });
  const first = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    calls.push(JSON.parse(body));
    if (calls.length === 1) return first.promise;
    return Response.json({ raw: JSON.stringify(melody) });
  });
  s.selectModel({ model: flashLite, vendor: "gemini", models: [] });
  s.loadSession(
    applyPatch(emptyScore(), { tracks: { 3: [[0, 1, 1]] } }),
    "Beat",
  );
  const c = s.capture;
  await c.begin("Talk");
  const sing = () => {
    for (let i = 0; i < 10; i++) mic.push(new Float32Array(320).fill(0.2), 0.2);
  };
  sing();
  c.sendPhrase();
  await new Promise(setImmediate);
  assert.ok(c.working());
  assert.equal(calls[0].take.target, "Auto");
  c.setTarget("Hum");
  sing();
  s.travel(true);
  assert.ok(s.p().tracks[3].length);
  first.resolve(Response.json({ raw: '{"transport":"undo"}' }));
  await new Promise(setImmediate);
  assert.ok(c.active());
  assert.deepEqual(s.p(), emptyScore());
  c.finish();
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].take.target, "Hum");
  assert.deepEqual(calls[1].score, emptyScore());
  assert.deepEqual(s.p().tracks[0], melody.tracks[0]);
  assert.equal(mic.push, undefined);
});
