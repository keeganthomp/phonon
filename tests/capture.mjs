import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createRoot, createSignal } from "solid-js/dist/solid.js";
import { emptyScore } from "../src/score/score.ts";
import { applyPatch } from "../src/score/patch.ts";
import { flashLite } from "../src/model/catalog.ts";
import { device } from "../src/model/models.ts";
import { reuseLanes } from "../src/audio/schedule.ts";

// Use the browser's reactive runtime with an injectable microphone.
const hooks = registerHooks({
  resolve(id, context, next) {
    const file = id.split("/").at(-1);
    if (id === "solid-js") return next("solid-js/dist/solid.js", context);
    const source =
      file === "audio.ts"
        ? `export let push;
           export function openMic(auto, packet) {
             push = packet;
             return {sr: 16000, close() { push = undefined; }};
           }
           export let onset;
           export function update(p, play, seek, loop, onSound) { onset = play && seek === 0 ? onSound : undefined; }
           export async function init() {}
           export function audition() {}
           export const live = { sound() {}, strike() {}, lift() {} };
           export function outputDelay() { return 0; }
           export function micLevel() { return 0; }`
        : file === "art.ts"
          ? "export function sculpture() { return () => {}; }"
          : file === "trail.ts" || file === "lights.ts"
            ? `export function ${file === "trail.ts" ? "createTrail" : "createLights"}() { return { draw() {}, dispose() {} }; }`
            : file === "transcribe.worker.ts?worker&inline"
              ? `export let readCount=0, latest, tones=[];
            export function hear(next) { tones=next; }
            let wait;
            export function holdNext(promise) { wait=promise; }
            export default class {
              constructor(){ latest=this; }
              async postMessage({samples, mode}) {
                readCount++;
                const pause=wait;
                wait=undefined;
                if (pause) await pause;
                this.onmessage?.({data: {
                  audio: String(samples[0]),
                  take: {target: mode, durationMs: 900, hits: [], tones}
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
const { createCapture } = await import("../src/studio/capture.ts");
const { createStudio } = await import("../src/studio/studio.ts");
const mic = await import("audio.ts");
const worker = await import("transcribe.worker.ts?worker&inline");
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
  let provider = { model: flashLite, vendor: "gemini", models: [] };
  const [score, set] = createSignal(initial);
  const undo = [],
    calls = [];
  let reply,
    playhead,
    recording = 0;
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    calls.push(JSON.parse(body));
    return Response.json({ raw: JSON.stringify(await reply) });
  });
  const capture = createRoot((dispose) => {
    t.after(dispose);
    return createCapture({
      playhead: () => playhead,
      provider: () => provider,
      score,
      focus: () => undefined,
      async prepare() {},
      message() {},
      error() {},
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
    playFrom(step, run = 1) {
      playhead = { step, run };
    },
    respond(result) {
      reply = result;
    },
    changeProvider() {
      provider = { ...provider };
    },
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

function browserStudio(t) {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  window.setTimeout = () => 0;
  return createRoot((dispose) => {
    t.after(dispose);
    const app = createStudio();
    app.refs.music = { clientWidth: 640 };
    for (const lane of app.score().tracks)
      app.display.lanes.push({ animate() {}, getAnimations: () => [] });
    return app;
  });
}

test("spoken undo lands before the next instrument even when recording overlaps", async (t) => {
  const s = browserStudio(t);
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
  sing();
  c.sendPhrase();
  await new Promise(setImmediate);
  assert.ok(c.working());
  assert.equal(calls[0].take.target, "Auto");
  c.setTarget("Hum");
  sing();
  s.travel(true);
  assert.ok(s.score().tracks[3].length);
  first.resolve(Response.json({ raw: '{"transport":"undo"}' }));
  await new Promise(setImmediate);
  assert.ok(c.active());
  assert.deepEqual(s.score(), emptyScore());
  c.finish();
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].take.target, "Hum");
  assert.deepEqual(calls[1].score, emptyScore());
  assert.deepEqual(s.score().tracks[0], melody.tracks[0]);
  assert.equal(mic.push, undefined);
});

const tick = () => new Promise(setImmediate);
function sing(blocks = 10) {
  for (let i = 0; i < blocks; i++)
    mic.push(new Float32Array(320).fill(0.2), 0.2);
}

test("a correction and a retry keep the place where an overdub came in", async (t) => {
  worker.hear([
    [0, 60, 0.8, 300],
    [500, 64, 0.8, 300],
  ]);
  t.after(() => worker.hear([]));
  const base = emptyScore();
  base.bars = 1;
  base.bpm = 120;
  base.tracks[3] = [[0, 1, 1]];
  const { capture, score, respond, correct, playFrom, calls } = studio(t, base);
  const placed = () => score().tracks[0].map(([at, pitch]) => [at, pitch]);
  playFrom(8);
  respond(melody);
  await capture.begin("Talk");
  sing();
  capture.finish();
  await tick();
  await tick();
  assert.deepEqual(placed(), [
    [8, 60],
    [12, 64],
  ]);
  await correct({ adjust: { lane: 0, notes: [1], transpose: 2 } });
  assert.equal(calls.at(-1).previous.tracks[0][0][0], 0);
  assert.deepEqual(placed(), [
    [8, 62],
    [12, 64],
  ]);
  await correct(melody, undefined, "");
  assert.deepEqual(placed(), [
    [8, 60],
    [12, 64],
  ]);
});

test("a playback jump during a phrase drops its loop position", async (t) => {
  worker.hear([[0, 60, 0.8, 300]]);
  t.after(() => worker.hear([]));
  const base = emptyScore();
  base.bpm = 120;
  base.tracks[3] = [[0, 1, 1]];
  const { capture, score, respond, playFrom } = studio(t, base);
  playFrom(8);
  respond(melody);
  await capture.begin("Talk");
  sing();
  playFrom(3, 2);
  capture.finish();
  await tick();
  await tick();
  assert.equal(score().tracks[0][0][0], 0);
});

async function overlap(t, blocks, hold) {
  const app = studio(t);
  const c = app.capture;
  const first = Promise.withResolvers();
  app.respond(first.promise);
  await c.begin("Talk");
  sing();
  c.sendPhrase();
  await tick();
  const count = worker.readCount;
  worker.holdNext(hold);
  c.setTarget("Synth");
  sing(blocks);
  c.finish();
  await tick();
  assert.ok(c.queued());
  assert.equal(mic.push, undefined);
  assert.equal(app.calls.length, 1);
  return { ...app, first, reads: () => worker.readCount - count };
}

test("Talk measures a finished follow-up during inference, then sends against the committed score", async (t) => {
  const { first, calls, score, capture, respond, reads } = await overlap(t, 40);
  assert.equal(reads(), 1);
  respond({ bars: 1, bpm: 120, lead: 4, tracks: { 4: [[0, 69, 3]] } });
  first.resolve(melody);
  await tick();
  assert.equal(reads(), 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].take.target, "Synth");
  assert.deepEqual(calls[1].score.tracks[0], melody.tracks[0]);
  assert.deepEqual(score().tracks[4], [[0, 69, 3, 0.82]]);
  assert.ok(!capture.queued() && !capture.working());
});

test("a long queued phrase waits for the previous tempo before measurement", async (t) => {
  const { first, calls, respond, reads } = await overlap(t, 450);
  assert.equal(reads(), 0);
  respond({ bars: 1, bpm: 120, lead: 4, tracks: { 4: [[0, 69, 3]] } });
  first.resolve(melody);
  await tick();
  assert.equal(reads(), 1);
  assert.equal(calls[1].score.bpm, 120);
});

for (const reason of ["cancel", "provider change", "failed take"])
  test("unsent audio is dropped on " + reason + " after Stop", async (t) => {
    const { first, calls, score, capture, changeProvider } = await overlap(t);
    if (reason === "cancel") capture.cancel();
    if (reason === "provider change") changeProvider();
    first.resolve(reason === "failed take" ? {} : melody);
    await tick();
    assert.equal(calls.length, 1);
    assert.deepEqual(score(), emptyScore());
    assert.ok(!capture.queued() && !capture.working());
    if (reason === "failed take") assert.ok(capture.review()?.skipped);
  });

test("aborting during queued analysis keeps a new Talk session isolated", async (t) => {
  const hold = Promise.withResolvers();
  const { capture, first, calls, respond, score } = await overlap(
    t,
    20,
    hold.promise,
  );
  first.resolve(melody);
  await tick();
  assert.equal(calls.length, 1);
  assert.ok(capture.working());
  capture.cancel();
  await capture.begin("Talk");
  hold.resolve();
  await tick();
  assert.ok(capture.automatic() && !capture.working());
  assert.equal(calls.length, 1);
  respond({ transport: "pause" });
  sing();
  capture.finish();
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].take.target, "Auto");
  assert.deepEqual(score().tracks[0], melody.tracks[0]);
});

test("a failed idle analyzer gets replaced before the first phrase", async (t) => {
  const { capture, respond, calls } = studio(t);
  respond(melody);
  await capture.begin("Talk");
  const idle = worker.latest;
  idle.onerror();
  sing();
  capture.finish();
  await tick();
  assert.notEqual(worker.latest, idle);
  assert.equal(calls.length, 1);
  assert.ok(!capture.working());
});

test("the example plays without a provider and keeps the empty project intact", async (t) => {
  const app = browserStudio(t);
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected network");
  });
  app.rename("My song");
  app.write("add some drums");
  const before = app.score();
  await app.playExample();
  assert.ok(app.inExample() && app.playing());
  assert.ok(app.score().tracks.every((notes) => notes.length));
  assert.equal(app.score().bars, 4);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(app.prompt(), "");
  app.write("shorten the bass");
  app.travel(true);
  assert.equal(app.score(), before);
  assert.equal(app.title(), "My song");
  assert.equal(app.prompt(), "add some drums");
  assert.ok(!app.inExample() && !app.playing());
  app.travel(false);
  assert.equal(app.prompt(), "shorten the bass");
  assert.ok(app.inExample());
  await app.playExample();
  assert.equal(app.history.undo().length, 1);
});

test("cancel discards a late model edit and restores the prompt, then accepts a new edit", async (t) => {
  const app = browserStudio(t);
  app.selectModel({ model: flashLite, vendor: "gemini", models: [] });
  const late = Promise.withResolvers();
  let signal;
  t.mock.method(globalThis, "fetch", (_, options) => {
    signal = options.signal;
    return late.promise.then(() =>
      Response.json({ raw: JSON.stringify(melody) }),
    );
  });
  const before = app.score();
  app.write("a quiet melody");
  const pending = app.send();
  app.pendingEdit().abort();
  assert.ok(signal.aborted);
  late.resolve();
  await pending;
  assert.equal(app.prompt(), "a quiet melody");
  assert.equal(app.score(), before);
  assert.equal(app.history.undo().length, 0);
  assert.ok(!app.locked());
  assert.equal(app.toast(), "Edit canceled");
  await app.send();
  assert.deepEqual(app.score().tracks[0], melody.tracks[0]);
  assert.ok(!app.pendingEdit());
  assert.equal(app.prompt(), "");
});

test("an audio import interrupted during decode never reaches the provider", async (t) => {
  const app = browserStudio(t);
  app.selectModel({ model: flashLite, vendor: "gemini", models: [] });
  app.refs.file = {
    click() {},
    files: [{ arrayBuffer: async () => new ArrayBuffer(16) }],
  };
  app.pick("Auto");
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw Error("unexpected network");
  });
  const decoding = Promise.withResolvers();
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return decoding.promise;
    }
  };
  t.after(() => {
    delete globalThis.OfflineAudioContext;
  });
  const loading = app.load();
  await tick();
  document.dispatchEvent(new Event("visibilitychange"));
  decoding.resolve({
    sampleRate: 16000,
    getChannelData: () => new Float32Array(16000),
  });
  await loading;
  assert.equal(fetch.mock.callCount(), 0);
  assert.match(app.toast(), /Import canceled/);
  assert.ok(!app.locked());
});

test("comparison sends one identical take and starting score per explicit model without committing", async (t) => {
  const { capture, score, calls, hear, respond } = studio(t);
  await hear(melody);
  const current = score(),
    clip = capture.review();
  assert.equal(clip.directModel, flashLite);
  const signal = new AbortController().signal;
  const check = (model) =>
    capture.compare({ vendor: "openai", model, models: [] }, signal, () => {});
  respond({ ...melody, tracks: { 4: [[0, 64, 4]] } });
  for (const model of ["gpt-6.3-astra", "gpt-audio-1.5"]) {
    const result = await check(model);
    const sent = calls.at(-1);
    assert.equal(sent.vendor, "openai");
    assert.equal(sent.model, model);
    for (const key of ["take", "audio", "score", "focus"])
      assert.deepEqual(sent[key], calls[0][key]);
    assert.equal(result.lead, 4);
    assert.equal(result.score.tracks[4][0][1], 64);
    assert.equal(score(), current);
    assert.equal(capture.review(), clip);
  }
  respond({ transport: "undo" });
  await assert.rejects(check("gpt-6.3-astra"), /command/);
  assert.equal(score(), current);
  capture.discard();
  await assert.rejects(check("gpt-audio-1.5"), /no longer/);
  assert.equal(calls.length, 4);
});

test("comparison aborts without keeping a late model result", async (t) => {
  const { capture, hear, respond, score } = studio(t);
  await hear(melody);
  const current = score();
  const job = Promise.withResolvers();
  respond(job.promise);
  const cancel = new AbortController();
  const run = capture.compare(
    capture.review().provider,
    cancel.signal,
    () => {},
  );
  cancel.abort();
  job.resolve(melody);
  await assert.rejects(run, { name: "AbortError" });
  assert.equal(score(), current);
});

test("Talk reports measured silence through first output and skips backing, imports and retries", async (t) => {
  const s = browserStudio(t);
  s.selectModel({ model: flashLite, vendor: "gemini", models: [] });
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ raw: JSON.stringify(melody) }),
  );
  const c = s.capture;
  await c.begin("Talk");
  sing(12);
  for (let i = 0; i < 32; i++) mic.push(new Float32Array(320), 0);
  await tick();
  const clip = c.review();
  assert.ok(clip.timing);
  assert.equal(clip.timing.reading(), undefined);
  assert.equal(typeof mic.onset, "function");
  mic.onset(performance.now() + 20);
  const timing = clip.timing.reading();
  assert.equal(timing.tail, 640);
  assert.equal(timing.request, clip.elapsed);
  assert.ok(timing.preparation >= 0 && timing.output >= 20);
  assert.ok(
    Math.abs(
      timing.total -
        timing.tail -
        timing.request -
        timing.preparation -
        timing.output,
    ) < 0.01,
  );
  c.finish();
  await c.retry("", "Auto");
  assert.equal(c.review().timing, undefined);
  await c.music(Float32Array.of(1), 16000, "Auto");
  assert.equal(c.review().timing, undefined);
  s.loadSession(
    applyPatch(emptyScore(), { tracks: { 3: [[0, 1, 1]] } }),
    "Beat",
  );
  await c.begin("Talk");
  sing();
  c.finish();
  await tick();
  assert.equal(c.review().timing, undefined);
  assert.equal(mic.onset, undefined);
});

test("model check is accessible for a text-only connection without enabling mic capture", (t) => {
  const s = browserStudio(t);
  const chosen = { vendor: "openai", model: "text-only", models: [] };
  s.selectModel(chosen);
  s.requestAudio("Check model");
  assert.equal(s.popup(), "Check model");
  assert.equal(s.listener(), device);
});

test("using a comparison preserves backing, avoids repeat requests and keeps edits on the selected provider", async (t) => {
  const backing = applyPatch(emptyScore(), { tracks: { 3: [[0, 1, 1]] } });
  const { capture, hear, respond, score, calls } = studio(t, backing);
  await hear(melody);
  const original = score();
  const active = capture.review().provider;
  const alternate = { vendor: "openai", model: "gpt-audio-1.5", models: [] };
  respond({ ...melody, tracks: { 4: [[0, 65, 4]] } });
  const probe = () =>
    capture.compare(alternate, new AbortController().signal, () => {});
  const a = await probe(),
    b = await probe();
  assert.equal(a.score.tracks[3].length, 0);
  assert.equal(a.use(), true);
  assert.equal(score().tracks[4][0][1], 65);
  assert.deepEqual(score().tracks[3], backing.tracks[3]);
  assert.equal(score().tracks[0].length, 0);
  assert.equal(capture.review().provider, active);
  assert.equal(capture.review().directModel, alternate.model);
  assert.equal(capture.review().result, a.score);
  assert.equal(b.use(), false);
  capture.usePrevious();
  assert.deepEqual(score(), original);
  assert.equal(capture.review().directModel, active.model);
  assert.equal(calls.length, 3);
  await capture.retry("", "Auto");
  assert.equal(calls.at(-1).model, active.model);
});

test("a drag previews live and leaves one undo step", (t) => {
  const { score, history, loadSession, travel, gestures } = browserStudio(t);
  loadSession(applyPatch(emptyScore(), melody), "Hand edits");
  const before = score();
  const depth = history.undo().length;
  for (const level of [0.5, 0.4, 0.3]) gestures.fade(0, level);
  assert.equal(score().levels[0], 0.3);
  assert.equal(history.undo().length, depth);
  // Undo waits for the hand to let go.
  travel(true);
  assert.equal(score().levels[0], 0.3);
  gestures.commit();
  assert.equal(history.undo().length, depth + 1);
  travel(true);
  assert.equal(score(), before);

  gestures.tempo(150);
  gestures.revert();
  assert.equal(score(), before);
  assert.equal(history.undo().length, depth);
  assert.equal(history.redo().length, 1);
});

test("a run of nudges is one undo step and undo starts a new run", (t) => {
  const { score, history, loadSession, travel, gestures } = browserStudio(t);
  loadSession(applyPatch(emptyScore(), melody), "Nudges");
  const depth = history.undo().length;
  const nudge = () => {
    gestures.tempo(score().bpm + 1);
    gestures.commit({ nudge: true });
  };
  nudge();
  nudge();
  assert.equal(score().bpm, 122);
  assert.equal(history.undo().length, depth + 1);
  travel(true);
  assert.equal(score().bpm, 120);
  nudge();
  assert.equal(history.undo().length, depth + 1);
});

test("unmuting restores the fader", (t) => {
  const { score, loadSession, gestures } = browserStudio(t);
  loadSession(applyPatch(emptyScore(), melody), "Mute");
  gestures.fade(0, 0.42);
  gestures.commit();
  gestures.mute(0);
  assert.equal(score().levels[0], 0);
  gestures.mute(0);
  assert.equal(score().levels[0], 0.42);
});

test("the first Talk opens the mic and loops a hum with no model or request", async (t) => {
  const s = browserStudio(t);
  t.mock.method(globalThis, "fetch", () => assert.fail("used the network"));
  t.after(() => worker.hear([]));
  worker.hear([0, 500, 1000, 1500].map((ms, i) => [ms, 60 + i, 0.8, 400]));
  s.talk();
  assert.equal(s.popup(), "");
  await tick();
  assert.ok(s.capture.automatic());
  sing();
  s.capture.finish();
  await tick();
  assert.equal(s.score().tracks[0].length, 4);
  const clip = s.capture.review();
  assert.equal(clip.provider, device);
  // Connecting later keeps the take, and says who listens before the next one.
  s.selectModel({ model: flashLite, vendor: "gemini", models: [flashLite] });
  assert.equal(s.capture.review().audio, clip.audio);
  s.talk();
  assert.equal(s.popup(), "Talk");
});

test("an expired connection keeps the take and asks to reconnect once", async (t) => {
  const s = browserStudio(t);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: "Connection expired.", reason: "expired" },
      { status: 401 },
    ),
  );
  const link = { vendor: "gemini", models: [flashLite], ticket: "old" };
  const connect = () => {
    s.models.save(link);
    s.selectModel({ ...link, model: flashLite });
  };
  connect();
  await s.capture.music(Float32Array.of(1), 16000, "Auto");
  assert.equal(s.provider(), undefined);
  assert.equal(s.models.cloud("gemini"), undefined);
  assert.equal(s.capture.review().provider, device);
  connect();
  await s.send("Add drums");
  assert.equal(s.popup(), "Model");
  assert.equal(s.pendingPrompt(), "Add drums");
});
