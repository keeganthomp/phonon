import assert from "node:assert/strict";
import test from "node:test";
import { measure } from "../src/listen.ts";
import { PhraseGate } from "../src/phrase.ts";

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
