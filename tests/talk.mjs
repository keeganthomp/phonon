import { effectIds } from "../src/score/effects.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { applyPatch } from "../src/score/patch.ts";
import { measure } from "../src/listen/listen.ts";
import { PhraseGate } from "../src/listen/phrase.ts";
import { demo, worklet } from "./fixture.js";
import { emptyScore } from "../src/score/score.ts";
import { changes, grid, reuseLanes, schedule } from "../src/audio/schedule.ts";

const drumPattern = JSON.stringify({
  tracks: {
    3: Array.from({ length: 64 }, (_, i) => [i * 2, i % 2 ? 3 : 1, 1]),
  },
});

test("gate preserves isolated hits, allows a breath, ignores clicks and caps memory", () => {
  const gate = new PhraseGate(48000, true);
  const chunk = (r) => gate.push(new Float32Array(960).fill(r), r, 96);
  for (let n = 0; n < 500; n++) assert.equal(chunk(0.0001), undefined);
  chunk(0.1);
  for (let n = 0; n < 60; n++) assert.equal(chunk(0), undefined);
  for (let n = 0; n < 40; n++) chunk(0.1);
  for (let n = 0; n < 30; n++) assert.equal(chunk(0), undefined);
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

function room(rate, automatic = true) {
  const gate = new PhraseGate(rate, automatic);
  let seed = 1220,
    frame = 0;
  const push = (noise, voice) => {
    const block = new Float32Array(rate / 50);
    let power = 0;
    for (let i = 0; i < block.length; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      block[i] =
        noise * Math.sqrt(3) * (seed / 2147483648 - 1) +
        (voice ? voice((2 * Math.PI * frame++) / rate) : 0);
      power += block[i] * block[i];
    }
    return gate.push(block, Math.sqrt(power / block.length), 120, 40);
  };
  return { gate, push };
}

test("Talk finishes over steady hiss at startup or after a gain change", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    for (const floor of [0, 0.006, 0.012]) {
      const hiss = floor || 0.012;
      const { gate, push } = room(rate);
      for (let i = 0; i < 28; i++) {
        assert.equal(push(floor), undefined);
        assert.ok(!gate.active);
      }
      const hum = (t) => 0.06 * Math.sin(267 * t);
      for (let i = 0; i < 40; i++) assert.equal(push(floor, hum), undefined);
      assert.ok(gate.active);
      for (let i = 0; i < 30; i++) assert.equal(push(hiss), undefined);
      const clip = push(hiss);
      // Keep the pre-roll and 90 ms of decay. No extra calibration delay.
      assert.equal(clip.length, Math.round(1.01 * rate));
      const { hits, tones } = measure(clip, rate, 40);
      assert.deepEqual(
        hits.map(([ms]) => ms),
        [120],
      );
      assert.deepEqual(
        tones.map(([, note]) => note),
        [60],
      );
      for (let i = 0; i < 60; i++) assert.equal(push(hiss), undefined);
      assert.ok(!gate.active);
    }
  }
});

test("Talk keeps quiet held notes, whistles and short noisy hits", () => {
  for (const voice of [
    (t) => 0.018 * Math.sin(220 * t),
    (t) => 0.018 * Math.sin(2100 * t),
    // A bright, sustained vowel can have steeper edges than room hiss.
    (t) =>
      0.009 *
      (Math.sin(340 * t) + Math.sin(1020 * t) + 1.5 * Math.sin(2380 * t)),
    undefined,
  ]) {
    const { gate, push } = room(48000);
    const blocks = voice ? 40 : 4;
    for (let i = 0; i < blocks; i++) push(voice ? 0 : 0.012, voice);
    for (let i = 0; i < 30; i++) assert.equal(push(0), undefined);
    assert.equal(push(0).length, blocks * 960 + 4320);
    assert.ok(!gate.active);
  }
  const manual = room(48000, false);
  for (let i = 0; i < 50; i++) manual.push(0.012);
  assert.equal(manual.gate.finish().length, 48000);
  assert.equal(manual.gate.lastTailMs, 0);
});

test("Talk waits through consonants and spoken pauses before a soft bass ending", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    const { gate, push } = room(rate);
    function play(frames, noise, voice) {
      for (let i = 0; i < frames; i++)
        assert.equal(push(noise, voice), undefined);
    }
    const bass = (t) => 0.0045 * Math.sin(82 * t);
    play(55, 0, bass);
    play(25, 0);
    const clip = push(0);
    assert.equal(gate.lastTailMs, 520);
    assert.equal(clip.length, Math.round(1.19 * rate));

    // Speech-like vowels with a burst of frication. Even a sustained
    // ending should respect an earlier long pause.
    play(31, 0, (t) => 0.09 * Math.sin(155 * t));
    play(4, 0.05);
    play(15, 0, (t) => 0.08 * Math.sin(185 * t));
    play(28, 0);
    play(55, 0, bass);
    play(31, 0);
    assert.equal(push(0).length, Math.round(2.75 * rate));
    assert.equal(gate.lastTailMs, 640);
  }
});

test("Talk keeps a breath after sustained singing in the same phrase", () => {
  const vowel = (t) => 0.08 * Math.sin(220 * t);
  for (const [held, rest, noise] of [
    [64, 25, 0], // 500 ms mid-line breath
    [33, 27, 0], // 540 ms after a shorter syllable
    [64, 28, 0.00275], // Still above the room floor
  ]) {
    const { gate, push } = room(48000);
    for (let i = 0; i < 40; i++) push(0, vowel);
    for (let i = 0; i < 4; i++) push(0);
    for (let i = 0; i < held; i++) push(0, vowel);
    for (let i = 0; i < rest; i++) assert.equal(push(noise), undefined);
    for (let i = 0; i < 10; i++) push(0, vowel);
    assert.equal(gate.finish().length, (54 + held + rest) * 960);
  }
});

test("a sustained vowel keeps room for a skipped beat at 100 BPM", () => {
  const { gate, push } = room(48000);
  const vowel = (t) => 0.08 * Math.sin(220 * t);
  for (const [held, rest] of [
    [24, 6],
    [24, 6],
    [24, 6],
    [30, 30],
  ]) {
    for (let i = 0; i < held; i++) assert.equal(push(0, vowel), undefined);
    for (let i = 0; i < rest; i++) assert.equal(push(0), undefined);
  }
  for (let i = 0; i < 10; i++) push(0, vowel);
  assert.equal(gate.finish().length, 160 * 960);
});

test("cadence respects earlier rests, including a late hit after a shorter pattern", () => {
  for (const sr of [44100, 48000, 96000]) {
    const gate = new PhraseGate(sr, true);
    const push = (r) => gate.push(new Float32Array(sr / 50).fill(r), r, 75);
    for (const gap of [35, 25, 2, 38]) {
      for (let i = 0; i < 4; i++) assert.equal(push(0.15), undefined);
      for (let i = 0; i < gap; i++) assert.equal(push(0), undefined);
    }
    assert.ok(push(0));
  }
});
test("a first take allows eight slow bars without lengthening the pause between phrases", () => {
  const sr = 8000;
  const gate = new PhraseGate(sr, true);
  const block = new Float32Array(sr / 50).fill(0.1);
  const quiet = new Float32Array(block.length);
  for (let i = 0; i < 2400; i++)
    assert.equal(gate.push(block, 0.1, 96, 40), undefined);
  let clip;
  for (let i = 0; i < 11 && !clip; i++) clip = gate.push(block, 0.1, 96, 40);
  assert.ok(clip.length >= 48 * sr && clip.length <= 48.21 * sr);
  for (let i = 0; i < 4; i++) gate.push(block, 0.1, 96, 40);
  for (let i = 0; i < 31; i++)
    assert.equal(gate.push(quiet, 0, 96, 40), undefined);
  assert.ok(gate.push(quiet, 0, 96, 40));
});

test("manual takes keep long pauses until stopped", () => {
  const gate = new PhraseGate(48000, false);
  const chunk = (r) => gate.push(new Float32Array(960).fill(r), r, 96);
  for (let i = 0; i < 10; i++) chunk(0.2);
  for (let i = 0; i < 100; i++) assert.equal(chunk(0), undefined);
  for (let i = 0; i < 5; i++) chunk(0.2);
  assert.equal(gate.finish().length, 115 * 960);
  assert.equal(gate.active, false);
});

test("10,000 rapid updates coalesce, preserve seek and leave the last change audible", () => {
  const a = demo(),
    b = reuseLanes(a, applyPatch(a, '{"levels":{"3":0}}'));
  assert.equal(changes(b, a).length, 0);
  const c = reuseLanes(b, applyPatch(b, drumPattern));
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

test("a delayed meter or end notice cannot undo a newer play or seek", () => {
  const score = demo();
  const queue = schedule(() => {});
  queue.submit(score, true, 127.99, false);
  queue.acknowledge();
  // An ordinary patch leaves the transport intact. Before its ack reaches
  // the UI, the user restarts just as the old one-shot ends.
  queue.submit({ ...score, bpm: 123 }, true, undefined, false);
  assert.ok(queue.current());
  queue.submit(score, true, 0, false);
  assert.ok(!queue.current());
  queue.acknowledge();
  assert.ok(!queue.current());
  queue.acknowledge();
  assert.ok(queue.current());

  queue.submit(score, false, undefined, false);
  queue.submit(score, true, undefined, false);
  queue.acknowledge();
  assert.ok(!queue.current());
  queue.acknowledge();
  assert.ok(queue.current());
});

test("meters follow audio time and recover immediately after a delayed ack", () => {
  const score = demo();
  for (const rate of [8000, 44100, 48000, 96000, 192000]) {
    let packets = 0;
    const { node, port, queue } = worklet(() => packets++, undefined, rate);
    const outputs = [[new Float32Array(128)]];
    queue.submit(score, true, 0);
    node.process([], outputs);
    assert.equal(packets, 1);
    for (let i = 1; i < rate / 128; i++) {
      port.onmessage({ data: false });
      node.process([], outputs);
    }
    assert.ok(Math.abs(packets - 60) <= 1);
    const before = packets;
    queue.submit(score, true, 4);
    for (let i = 0; i < 32; i++) node.process([], outputs);
    assert.equal(packets, before);
    port.onmessage({ data: false });
    node.process([], outputs);
    assert.equal(packets, before + 1);
  }
});

test("a live timbre change sends no notes and updates the sound and meter for Synth", () => {
  // The note starts after the edit but before the second meter packet.
  const initial = applyPatch(emptyScore(), {
    tracks: { 4: [[0.0625, 57, 4]] },
  });
  const changed = reuseLanes(initial, applyPatch(initial, { synth: 2 }));
  function render(start, edit) {
    let meter, update;
    const { node, port, queue } = worklet(
      (data) => (meter = Array.from(data)),
      (data) => (update = data),
    );
    const block = new Float32Array(128);
    queue.submit(start, true, 0);
    node.process([], [[block]]);
    if (edit) {
      queue.submit(edit, true);
      assert.equal(update.p.synth, 2);
      assert.deepEqual(update.patches, []);
      assert.ok(!("tracks" in update.p));
    }
    port.onmessage({ data: false });
    for (let i = 0; i < 6; i++) node.process([], [[block]]);
    assert.equal(meter.length, 6);
    assert.ok(meter[0] > 0 && meter[5] > 0);
    assert.deepEqual(meter.slice(1, 5), [0, 0, 0, 0]);
    return block;
  }
  const live = render(initial, changed);
  assert.deepEqual(live, render(changed));
  assert.notDeepEqual(live, render(initial));
});

test("worklet stays within its p99 render budget during live edits and at full polyphony", () => {
  let meters = 0;
  const { node, port, queue, sampleRate } = worklet(() => meters++);
  const block = new Float32Array(128);
  const inputs = [];
  const outputs = [[block]];
  const budget = (1000 * block.length) / sampleRate;
  const times = new Float64Array(10000);
  function measure(scenario, edit) {
    // Per-call CPU counters can be coarser than one block. Include the
    // entire harness in the CPU average and report all wall-clock misses.
    const cpuUsage = process.threadCpuUsage ?? process.cpuUsage;
    const start = cpuUsage();
    let audible = 0;
    for (let i = 0; i < times.length; i++) {
      edit?.(i);
      if (i % 36 === 0) port.onmessage({ data: false });
      block.fill(0);
      const t = performance.now();
      node.process(inputs, outputs);
      times[i] = performance.now() - t;
      assert.ok(block.every(Number.isFinite));
      if (block.some((v) => v !== 0)) audible++;
    }
    const { user, system } = cpuUsage(start);
    times.sort();
    const p99 = times[9900];
    console.log(scenario, "ms per 128 samples", {
      budget,
      meanCpuWithHarness: (user + system) / 1000 / times.length,
      p50: times[5000],
      p95: times[9500],
      p99,
      max: times.at(-1),
      overBudget: times.filter((t) => t >= budget).length,
    });
    assert.ok(p99 < budget, `${scenario} p99 ${p99} ms exceeds ${budget} ms`);
    return audible;
  }
  const a = demo(),
    b = reuseLanes(a, applyPatch(a, drumPattern));
  const audible = measure("Live edits", (i) => {
    if (i % 5 === 0)
      queue.submit(
        { ...(i % 10 ? a : b), bpm: 80 + (i % 90) },
        i % 105 !== 0,
        i % 50 === 0 ? 0 : undefined,
      );
  });
  assert.ok(audible > 8800);
  assert.ok(meters > 0 && meters <= Math.ceil(times.length / 36));

  const chord = () =>
    Array.from({ length: 16 }, (_, i) => [0, 36 + i, 128, 0.1]);
  queue.submit(
    {
      ...a,
      tracks: [chord(), chord(), chord(), [], chord()],
      effects: a.effects.map(() =>
        Object.fromEntries(effectIds.map((id) => [id, 0.5])),
      ),
    },
    true,
    0,
  );
  assert.equal(measure("64 voices with all effects"), times.length);
});

test("Talk shortens the wait for steady pairs and keeps space for skipped hits", () => {
  for (const sr of [16000, 44100, 48000]) {
    const gate = new PhraseGate(sr, true);
    const block = new Float32Array(sr / 50);
    const push = (rms) => gate.push(block, rms, 96);
    function tail(intervals) {
      for (const interval of [0, ...intervals]) {
        for (let ms = 80; ms < interval; ms += 20)
          assert.equal(push(0), undefined);
        for (let j = 0; j < 4; j++) assert.equal(push(0.2), undefined);
      }
      for (let i = 1; i <= 45; i++) if (push(0)) return i * 20;
      assert.fail("No phrase");
    }
    assert.equal(tail([240, 240, 240]), 540);
    assert.equal(tail([620, 620, 620]), 620);
    assert.equal(tail([240, 160, 240, 160, 240]), 460);
    assert.equal(tail([160, 240, 160, 240, 160]), 460);
    assert.equal(tail([240, 160, 240, 160, 240, 160, 240]), 380);
    assert.equal(tail([120, 120, 120, 120, 120]), 300);
    assert.equal(tail(Array(7).fill(200)), 380);
    assert.equal(tail(Array(7).fill(240)), 460);
    assert.equal(tail([200, 220, 220, 180, 200, 220, 200]), 480);
    assert.equal(gate.lastTailMs, 480);
    // A deliberate rest or an irregular rhythm keeps the longer pause.
    assert.equal(tail([200, 220, 220, 180, 200, 220, 200, 440, 200]), 620);
    assert.equal(tail([240, 160, 240, 160, 240, 440]), 620);
    assert.equal(tail([240, 240, 240, 240, 240, 480, 240]), 620);
    assert.equal(tail([200, 220, 280, 200, 240, 200, 240]), 620);
  }
});

test("Talk keeps a very soft entrance and fading last note across a breath", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    const { push } = room(rate);
    for (let i = 0; i < 25; i++) push(0);
    for (let i = 0; i < 15; i++) push(0, (t) => 0.0046 * Math.sin(220 * t));
    for (let i = 0; i < 12; i++) push(0);
    for (let i = 0; i < 15; i++) push(0, (t) => 0.0022 * Math.sin(330 * t));
    let clip;
    for (let i = 0; i < 40 && !clip; i++) clip = push(0);
    assert.equal(clip.length, Math.round(1.05 * rate));
    const { tones } = measure(clip, rate, 40);
    assert.deepEqual(
      tones.map((t) => t[1]),
      [57, 64],
    );
    assert.ok(tones[1][3] >= 280);
  }
});

test("steady mains hum and low hiss neither trigger Talk nor keep it open", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    for (const hz of [50, 60, 0]) {
      const { gate, push } = room(rate);
      const input = (sing) =>
        push(
          hz ? 0 : 0.0025,
          (t) =>
            0.014 * Math.sin(hz * t) + (sing ? 0.07 * Math.sin(220 * t) : 0),
        );
      for (let i = 0; i < 40; i++) push(0);
      for (let i = 0; i < 40; i++) {
        assert.equal(input(false), undefined);
        assert.ok(!gate.active);
      }
      for (let i = 0; i < 40; i++) assert.equal(input(true), undefined);
      assert.ok(gate.active);
      let clips = 0;
      for (let i = 0; i < 60; i++) if (input(false)) clips++;
      assert.equal(clips, 1);
      assert.ok(!gate.active);
    }
  }
});

test("Talk accounts for the last note's duration without splitting a skipped beat", () => {
  for (const sr of [16000, 44100, 48000, 96000]) {
    const gate = new PhraseGate(sr, true);
    const sound = new Float32Array(sr / 50).fill(0.25);
    const silence = new Float32Array(sound.length);
    const push = (loud) =>
      gate.push(loud ? sound : silence, loud ? 0.25 : 0, 96, 40);
    function play(count, loud) {
      for (let i = 0; i < count; i++) assert.equal(push(loud), undefined);
    }

    // 300 ms pulse, short attacks and a held final note.
    for (let i = 0; i < 7; i++) {
      play(4, true);
      play(11, false);
    }
    play(15, true);
    play(17, false);
    const clip = push(false);
    assert.equal(clip.length, Math.round(2.49 * sr));
    assert.equal(clip[Math.round(2.4 * sr) - 1], 0.25);

    // 320 ms pulse, sustained notes and a clipped syllable. The next
    // attack comes after a missing pulse, with 20 ms of lateness.
    for (let i = 0; i < 6; i++) {
      play(13, true);
      play(3, false);
    }
    play(3, true);
    play(30, false);
    play(8, true);
    play(33, false);
    assert.ok(push(false));
  }
});

test("keep the clock for held moves, future edits and removals, replay past-only changes", async () => {
  const { auditionEdit } = await import("../src/audio/schedule.ts");
  const p = demo();
  p.tracks[0] = [
    [0, 69, 8],
    [12, 66, 3],
  ];
  const pluck = applyPatch(p, { move: [0, 4], synth: 1 });
  assert.equal(auditionEdit(p, pluck, true, 2), false);
  assert.equal(auditionEdit(p, pluck, true, 10), false);
  const pitch = applyPatch(p, {
    adjust: { lane: 0, notes: [1], transpose: 2 },
  });
  assert.equal(auditionEdit(p, pitch, true, 2), false);
  assert.ok(auditionEdit(p, pitch, true, 10));
  const removed = applyPatch(p, { tracks: { 0: [[0, 69, 8]] } });
  assert.equal(auditionEdit(p, removed, true, 10), false);
  const lead = applyPatch(pluck, { synth: 0 });
  assert.ok(auditionEdit(pluck, lead, false, 0));
  assert.ok(auditionEdit(pluck, lead, true, 14));
  assert.equal(auditionEdit(pluck, lead, true, 10), false);
  assert.equal(
    auditionEdit(lead, applyPatch(lead, { levels: { 4: 0.6 } }), false, 0),
    false,
  );
});

test("a quiet held pitch stays intact above steady hiss", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    const { push } = room(rate);
    const hum = (t) => 0.045 * Math.sin(267 * t);
    for (let i = 0; i < 5; i++) push(0.018);
    for (let i = 0; i < 40; i++) push(0.018, hum);
    for (let i = 0; i < 30; i++) assert.equal(push(0.018), undefined);
    const { hits, tones } = measure(push(0.018), rate, 40);
    assert.equal(hits.length, 1);
    assert.deepEqual(
      tones.map(([, note]) => note),
      [60],
    );
    assert.ok(tones[0][3] >= 760);
  }
});

test("a soft first note opens Talk without waiting for room calibration", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    const { gate, push } = room(rate);
    for (let i = 0; i < 40; i++) push(0, (t) => 0.008 * Math.sin(220 * t));
    assert.ok(gate.active);
    for (let i = 0; i < 30; i++) assert.equal(push(0), undefined);
    assert.equal(push(0).length, Math.round(0.89 * rate));
    for (const frequency of [50, 60]) {
      const mains = room(rate);
      for (let i = 0; i < 40; i++) {
        mains.push(0, (t) => 0.008 * Math.sin(frequency * t));
        assert.ok(!mains.gate.active);
      }
    }
  }
});
