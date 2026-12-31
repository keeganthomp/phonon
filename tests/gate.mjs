import assert from "node:assert/strict";
import test from "node:test";
import { measure } from "../src/listen/listen.ts";
import { swungHum } from "../src/model/model-check.ts";
import { PhraseGate } from "../src/listen/phrase.ts";

test("quiet bass entrances survive startup while 50/60 Hz hum and hiss stay out", () => {
  for (const rate of [8000, 16000, 44100, 48000, 96000]) {
    for (const hz of [50, 60, 0, 82, 220]) {
      const gate = new PhraseGate(rate, true);
      let seed = 7;
      let active = false;
      for (let j = 0; j < 24; j++) {
        const block = Float32Array.from({ length: rate / 50 }, (_, i) => {
          seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
          const phase = (2 * Math.PI * hz * ((j * rate) / 50 + i)) / rate;
          return hz
            ? 0.00375 * Math.sin(phase)
            : 0.0047 * (seed / 2147483648 - 1);
        });
        const rms = Math.sqrt(
          block.reduce((sum, x) => sum + x * x, 0) / block.length,
        );
        assert.equal(gate.push(block, rms, 120), undefined);
        active ||= gate.active;
      }
      const quiet = new Float32Array(rate / 50);
      let clip;
      for (let i = 0; i < 48 && !clip; i++) clip = gate.push(quiet, 0, 120);
      assert.equal(active, hz >= 82, rate + " Hz input at " + hz + " Hz");
      assert.equal(clip?.length, hz >= 82 ? (rate * 57) / 100 : undefined);
      if (clip)
        assert.deepEqual(
          measure(clip, rate, 40).tones.map((n) => n[1]),
          [hz === 82 ? 40 : 57],
        );
    }
  }
});

test("Talk releases a connected hum after 520 ms without trimming its final note", () => {
  for (const sr of [8000, 16000, 44100, 48000, 96000]) {
    const gate = new PhraseGate(sr, true);
    const source = swungHum(sr);
    const quiet = new Float32Array(sr / 50);
    for (let i = 0; i < source.length; i += quiet.length) {
      const block = source.subarray(i, i + quiet.length);
      const rms = Math.sqrt(
        block.reduce((sum, x) => sum + x * x, 0) / block.length,
      );
      assert.equal(gate.push(block, rms, 120), undefined);
    }
    for (let i = 0; i < 25; i++)
      assert.equal(gate.push(quiet, 0, 120), undefined);
    const clip = gate.push(quiet, 0, 120);
    assert.equal(gate.lastTailMs, 520);
    assert.equal(clip.length, source.length + Math.round(0.09 * sr));
    assert.deepEqual(clip.subarray(0, source.length), source);
    assert.equal(gate.active, false);
    gate.push(quiet, 0, 120);
    assert.equal(gate.lastTailMs, 520);
    gate.finish();
    assert.equal(gate.lastTailMs, 0);
  }
});
