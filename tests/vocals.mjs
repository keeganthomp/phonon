import test from "node:test";
import assert from "node:assert/strict";
import { measure } from "../src/listen/listen.ts";

const rates = [16000, 44100, 48000];
const tau = 2 * Math.PI;

// Continuous phase, changing vowel strength and a little breath noise.
// Each transition slides for the first part of the new note.
function sing(
  sr,
  pitches,
  {
    duration = 0.37,
    slide = 0,
    depth = 0.5,
    accents,
    attack = 0.03,
    floor = 0.1,
  } = {},
) {
  let phase = 0,
    seed = 15820;
  const samples = new Float32Array(
    Math.round(sr * (duration * pitches.length + 0.2)),
  );
  for (let i = 0; i < samples.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    samples[i] = 0.002 * (seed / 2147483648 - 1);
    const t = (i - Math.round(sr * 0.1)) / sr;
    const k = Math.floor(t / duration);
    if (pitches[k] === undefined) continue;
    const u = t - k * duration;
    const glide =
      k && u < slide ? (pitches[k - 1] - pitches[k]) * (1 - u / slide) : 0;
    const midi = pitches[k] + glide + depth * Math.sin(tau * 5.4 * t);
    phase += (tau * 440 * 2 ** ((midi - 69) / 12)) / sr;
    const gain = accents
      ? accents[k] *
        (floor + (1 - floor) * Math.min(1, u / attack, (duration - u) / 0.03))
      : 1;
    const vowel =
      Math.sin(phase) +
      0.42 * Math.sin(2 * phase) +
      0.2 * Math.sin(3 * phase) +
      0.09 * Math.sin(4 * phase);
    samples[i] += 0.32 * gain * (1 + 0.12 * Math.sin(tau * 6 * t)) * vowel;
  }
  return measure(samples, sr, 120).tones;
}

test("wide vibrato holds a single pitch and keeps deliberate semitone changes", () => {
  for (const sr of rates) {
    const held = sing(sr, [57], { duration: 1.2, depth: 0.7 });
    assert.deepEqual(
      held.map((t) => t[1]),
      [57],
    );
    assert.ok(held[0][3] >= 1190);
    const notes = [57, 58, 59, 60];
    const run = sing(sr, notes, { depth: 0.55, duration: 0.29 });
    assert.deepEqual(
      run.map((t) => t[1]),
      notes,
    );
    run.forEach(([at], i) => assert.ok(Math.abs(at - 100 - i * 290) <= 30));
  }
});

test("a connected semitone survives a flat entry without losing fast runs", () => {
  for (const sr of rates) {
    const held = sing(sr, [50.8, 50], {
      duration: 0.44,
      slide: 0.09,
      depth: 0.08,
    });
    assert.deepEqual(
      held.map((n) => n[1]),
      [51, 50],
    );
    assert.ok(Math.abs(held[1][0] - 585) <= 25);
    const run = [56, 57, 58, 59];
    const fast = sing(sr, run, { duration: 0.09, depth: 0.02 });
    assert.deepEqual(
      fast.map((n) => n[1]),
      run,
    );
    const steps = [57, 59, 61, 59, 57];
    const trill = sing(sr, steps, { duration: 0.06, depth: 0.05 });
    assert.deepEqual(
      trill.map((n) => n[1]),
      steps,
    );
  }
});

test("legato slides retain the two endpoints without adding passing pitches", () => {
  for (const sr of rates) {
    const notes = [57, 60, 65, 62];
    const run = sing(sr, notes, { slide: 0.08, depth: 0.5 });
    assert.deepEqual(
      run.map((t) => t[1]),
      notes,
    );
    run.forEach(([at], i) =>
      assert.ok(Math.abs(at - 100 - i * 370 - (i ? 40 : 0)) <= 30),
    );
  }
});

test("soft repeated vowels survive louder syllables in a continuous take", () => {
  const accents = [1, 0.2, 0.85, 0.15];
  for (const sr of rates) {
    for (const options of [
      {},
      { attack: 0.05, floor: 0 },
      { attack: 0.05, floor: 0.25 },
    ]) {
      const run = sing(sr, [57, 57, 57, 57], {
        accents,
        depth: 0.3,
        duration: 0.5,
        ...options,
      });
      assert.equal(run.length, 4);
      run.forEach(([at, note, strength], i) => {
        assert.equal(note, 57);
        assert.ok(Math.abs(at - 100 - i * 500) <= 15);
        assert.ok(Math.abs(strength - Math.sqrt(accents[i])) < 0.1);
      });
    }
  }
});

test("a vowel attack near a pitch change counts once while rapid repeats stay distinct", () => {
  for (const sr of rates) {
    for (const change of [0.45, 0.54]) {
      let phase = 0;
      const samples = Float32Array.from({ length: sr }, (_, i) => {
        const t = i / sr;
        const swell = Math.min(1, Math.abs(t - 0.5) / 0.04);
        phase += (tau * (t < change ? 220 : 330)) / sr;
        return 0.4 * (0.1 + 0.9 * swell) * Math.sin(phase);
      });
      const { tones, hits } = measure(samples, sr, 120);
      assert.deepEqual(
        tones.map((n) => n[1]),
        [57, 64],
      );
      assert.ok(Math.abs(tones[1][0] - change * 1000) <= 20);
      assert.equal(hits.length, 2);
      assert.ok(Math.abs(hits[1][0] - 500) <= 10);
    }
    const repeats = sing(sr, [57, 57, 57, 57, 57], {
      accents: [1, 0.75, 0.94, 0.81, 0.83],
      duration: 0.07,
      depth: 0.05,
      attack: 0.025,
      floor: 0.02,
    });
    assert.equal(repeats.length, 5);
    repeats.forEach(([at], i) => assert.ok(Math.abs(at - 100 - i * 70) <= 12));
  }
});

test("a fading downward bend at the end of a hum stays one note", () => {
  for (const sr of rates) {
    let phase = 0;
    const samples = Float32Array.from({ length: sr * 0.7 }, (_, i) => {
      const t = i / sr - 0.1;
      if (t < 0 || t >= 0.5) return 0;
      const release = Math.min(1, (0.5 - t) / 0.06);
      phase += (tau * 220 * 2 ** ((4 * (release - 1)) / 12)) / sr;
      return 0.32 * Math.sin(phase) * release;
    });
    const { tones } = measure(samples, sr, 120);
    assert.deepEqual(
      tones.map((t) => t[1]),
      [57],
    );
    assert.ok(tones[0][3] >= 480);
  }
});

test("a flat entry into a held syllable preserves the attack and measures the settled pitch", () => {
  for (const sr of rates) {
    const samples = new Float32Array(sr * 0.5);
    let phase = 0;
    for (let i = 0; i < sr * 0.215; i++) {
      const t = i / sr;
      const midi =
        54.66 - 0.95 * Math.exp(-24 * t) + 0.38 * Math.sin(tau * 5.3 * t);
      phase += (tau * 440 * 2 ** ((midi - 69) / 12)) / sr;
      samples[Math.round(sr * 0.1) + i] =
        0.3 * Math.sin(phase) * Math.min(1, t / 0.02, (0.215 - t) / 0.03);
    }
    const { tones } = measure(samples, sr, 100);
    assert.equal(tones.length, 1);
    assert.equal(tones[0][1], 55);
    assert.ok(Math.abs(tones[0][0] - 100) < 15);
  }
});

test("a stronger fifth harmonic cannot push a sustained vowel down an octave", () => {
  for (const sr of rates) {
    // The period is halfway between two samples on the analysis clock.
    const hz = sr / Math.floor(sr / 8000) / 22.5;
    const samples = Float32Array.from({ length: sr }, (_, i) => {
      const t = i / sr;
      const mix = Math.max(0, Math.min(1, (t - 0.2) * 10, (0.8 - t) * 10));
      const phase = tau * hz * t;
      return 0.35 * Math.sin(phase) + 0.5 * mix * Math.sin(5 * phase);
    });
    const { tones } = measure(samples, sr, 120);
    assert.deepEqual(
      tones.map((t) => t[1]),
      [Math.round(69 + 12 * Math.log2(hz / 440))],
    );
  }
});

test("a prominent second harmonic keeps the fundamental until a real octave jump", () => {
  for (const sr of rates) {
    for (const residual of [0.1, 0]) {
      const samples = Float32Array.from({ length: sr }, (_, i) => {
        const t = i / sr;
        const mix = Math.max(0, Math.min(1, (t - 0.2) * 10, (0.8 - t) * 10));
        const phase = tau * 220 * t;
        const fundamental = 1 - (1 - residual) * mix;
        return (
          0.4 * (fundamental * Math.sin(phase) + mix * Math.sin(2 * phase))
        );
      });
      const { tones } = measure(samples, sr, 120);
      assert.deepEqual(
        tones.map((n) => n[1]),
        residual ? [57] : [57, 69, 57],
      );
    }
  }
});

test("an opening scoop starts the phrase before the pitch settles", () => {
  for (const sr of rates) {
    let phase = 0;
    const samples = Float32Array.from({ length: sr * 0.6 }, (_, i) => {
      const t = i / sr - 0.1;
      if (t < 0) return 0;
      const midi = 61 - 7 * Math.max(0, 1 - t / 0.1);
      phase += (tau * 440 * 2 ** ((midi - 69) / 12)) / sr;
      return (
        0.28 *
        (Math.sin(phase) + 0.4 * Math.sin(2 * phase)) *
        Math.min(1, t / 0.015)
      );
    });
    const { tones } = measure(samples, sr, 120);
    assert.equal(tones.length, 1);
    assert.equal(tones[0][1], 61);
    assert.ok(Math.abs(tones[0][0] - 100) <= 12);
  }
});

test("vibrato on short connected notes does not move the melody by a semitone", () => {
  const notes = [57, 59, 61, 59, 62];
  for (const sr of rates) {
    for (const options of [
      { duration: 0.14, depth: 0.7 },
      { duration: 0.17, depth: 0.9, slide: 0.04 },
    ]) {
      const run = sing(sr, notes, options);
      assert.deepEqual(
        run.map((t) => t[1]),
        notes,
      );
    }
  }
});

test("an abrupt return in a connected run keeps the two closing notes", () => {
  const notes = [57, 59, 57, 62, 60];
  for (const sr of rates) {
    const run = sing(sr, notes, { duration: 0.14, depth: 0.7 });
    assert.deepEqual(
      run.map((t) => t[1]),
      notes,
    );
  }
});

test("identical scooped entrances after a breath agree within a take", () => {
  for (const sr of rates) {
    let phase = 0;
    const note = Float32Array.from({ length: sr * 0.4 }, (_, i) => {
      const t = i / sr - 0.1;
      if (t < 0 || t >= 0.216) return 0;
      const vibrato = 0.38 * Math.sin(tau * 5.3 * t) * Math.min(1, 14 * t);
      const drift =
        -0.28 - 0.97 * Math.exp(-24 * t) + vibrato - 0.115 * (t / 0.216) ** 3;
      phase += (tau * 196 * 2 ** (drift / 12)) / sr;
      return (
        0.3 * Math.sin(phase) * Math.min(1, t / 0.022, (0.216 - t) / 0.046)
      );
    });
    const samples = new Float32Array(2 * note.length);
    samples.set(note);
    samples.set(note, note.length);
    assert.deepEqual(
      measure(samples, sr, 40).tones.map((t) => t[1]),
      [55, 55],
    );
  }
});

test("a soft consonant that bends the pitch starts the next syllable without adding a note", () => {
  for (const sr of rates) {
    let phase = 0;
    // Close into a hummed consonant over 120 ms, then open quickly at 0.5 s.
    const samples = Float32Array.from({ length: sr }, (_, i) => {
      const t = i / sr - 0.5;
      const dip = Math.max(0, 1 - Math.abs(t) / (t < 0 ? 0.12 : 0.03));
      phase += (tau * 220 * 2 ** ((-2 * dip) / 12)) / sr;
      return (
        0.4 * 10 ** (-0.7 * dip) * (Math.sin(phase) + 0.4 * Math.sin(2 * phase))
      );
    });
    const { tones } = measure(samples, sr, 120);
    assert.deepEqual(
      tones.map((t) => t[1]),
      [57, 57],
    );
    assert.ok(Math.abs(tones[1][0] - 510) <= 20);
  }
});

test("a rough patch in a held vowel does not drop the note by an octave", () => {
  for (const sr of rates) {
    // Every other cycle weakens for 80 ms, which doubles the true period.
    const samples = Float32Array.from({ length: sr }, (_, i) => {
      const t = i / sr;
      const cycle = Math.floor(220 * t);
      const rough = t > 0.5 && t < 0.58 && cycle % 2 ? 0.35 : 1;
      const phase = tau * 220 * t;
      return 0.4 * rough * (Math.sin(phase) + 0.4 * Math.sin(2 * phase));
    });
    const { tones } = measure(samples, sr, 120);
    assert.deepEqual(
      tones.map((t) => t[1]),
      [57],
    );
  }
});
