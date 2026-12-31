import test from "node:test";
import assert from "node:assert/strict";
import { measure } from "../src/listen/listen.ts";
import { sectionCue } from "../src/model/instructions.ts";
import { interpretReply } from "../src/model/performance.ts";
import { validTake } from "../src/model/take.ts";
import { emptyScore } from "../src/score/score.ts";

function wave(sr, seconds, sample) {
  return Float32Array.from({ length: Math.round(sr * seconds) }, (_, i) =>
    sample(i / sr),
  );
}
const rates = [8000, 16000, 44100, 48000, 96000];
const sine = (f, t) => Math.sin(2 * Math.PI * f * t);
function noise() {
  let seed = 1842;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
}

test("sustained fundamental frequencies survive different sample rates", () => {
  for (const sr of rates) {
    for (const [f, key] of [
      [82.41, 40],
      [110, 45],
      [220, 57],
      [523.25, 72],
    ]) {
      const { tones } = measure(
        wave(sr, 0.5, (t) => 0.6 * sine(f, t) + 0.15 * sine(2 * f, t)),
        sr,
        120,
      );
      assert.equal(tones.length, 1);
      assert.equal(tones[0][1], key);
      assert.ok(tones[0][0] <= 1);
      assert.ok(tones[0][3] >= 470 && tones[0][3] <= 500);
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
  const { tones } = measure(samples, 44100, 120);
  assert.deepEqual(
    tones.map((a) => a.slice(0, 2)),
    [
      [100, 57],
      [350, 57],
      [850, 64],
      [1100, 69],
    ],
  );
});
test("transient brightness tracks spectral changes across tempos", () => {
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
    const { hits } = measure(samples, sr, bpm);
    assert.equal(hits.length, 4);
    hits.forEach(([at, brightness], i) => {
      assert.ok(Math.abs(at - i * eighth * 1000) <= 1);
      assert.equal(brightness, Number(brightness.toFixed(3)));
    });
    assert.ok(hits[0][1] > 0 && hits[0][1] < 0.02);
    assert.ok(hits[2][1] > 0.3 && hits[2][1] < 0.4);
    assert.ok(hits[1][1] > 1.2 && hits[3][1] > 1.2);
  }
});
test("silence, invalid buffers and out-of-range rates yield empty measurements", () => {
  const empty = { hits: [], tones: [] };
  for (const samples of [
    new Float32Array(0),
    new Float32Array(16000),
    new Float32Array(16000).fill(NaN),
    new Float32Array(16000).fill(Infinity),
  ])
    assert.deepEqual(measure(samples, 16000, 98), empty);
  const signal = wave(16000, 0.5, (t) => sine(220, t));
  for (const [sr, bpm] of [
    [0, 120],
    [44100, NaN],
    [16000, 240],
  ])
    assert.deepEqual(measure(signal, sr, bpm), empty);
});
test("utterances are bounded by the eight-bar grid", () => {
  const { hits } = measure(
    wave(16000, 12, (t) => (t % 0.15 < 0.04 ? sine(110, t) : 0)),
    16000,
    200,
  );
  assert.equal(hits.length, 64);
  assert.equal(hits.at(-1)[0], 9450);
});
test("a full-loop hum still fits when the last analysis frame crosses bar eight", () => {
  const sr = 16000,
    bpm = 145;
  const samples = wave(sr, 1920 / bpm + 0.19, (t) => sine(220, t));
  const take = {
    target: "Hum",
    durationMs: Math.round((samples.length * 1000) / sr),
    ...measure(samples, sr, bpm),
  };
  assert.ok(validTake(take));
  const { score } = interpretReply(
    emptyScore(),
    take,
    JSON.stringify({ timing: { bpm, grid: 16 }, keys: [57] }),
  );
  assert.equal(score.tracks[0][0][2], 128);
});
test("chromatic runs retain semitones", () => {
  let phase = 0;
  const chromatic = wave(48000, 1, (t) =>
    Math.sin(
      (phase += (2 * Math.PI * 220 * 2 ** (Math.floor(t * 4) / 12)) / 48000),
    ),
  );
  const { tones } = measure(chromatic, 48000, 120);
  assert.deepEqual(
    tones.map((t) => t[1]),
    [57, 58, 59, 60],
  );
});
test("brief microphone gaps do not retrigger a sustained pitch, intentional rests do", () => {
  for (const ms of [0, 4, 10, 20, 25, 30, 90]) {
    const samples = wave(48000, 0.5, (t) =>
      t > 0.1875 && t < 0.1875 + ms / 1000 ? 0 : 0.4 * sine(220, t),
    );
    const { tones } = measure(samples, 48000, 96);
    assert.equal(tones.length, ms === 90 ? 2 : 1, ms + " ms gap");
    assert.ok(tones.every((tone) => tone[1] === 57));
  }
});
test("measure keeps dense beatbox timing, pre-roll and accents across sample rates", () => {
  const starts = [117, 207, 317, 422, 517, 617];
  for (const sr of rates) {
    const samples = new Float32Array(sr);
    starts.forEach((ms, k) => {
      const first = Math.round((ms * sr) / 1000);
      for (let i = 0; i < 0.03 * sr; i++) {
        const t = i / sr;
        samples[first + i] = sine(90, t) * (1 - t / 0.03) * (k % 2 ? 0.2 : 0.8);
      }
    });
    const { hits } = measure(samples, sr, 96);
    assert.equal(hits.length, starts.length);
    hits.forEach(([at, brightness, velocity], i) => {
      assert.ok(Math.abs(at - starts[i]) <= 1);
      assert.ok(brightness > 0 && brightness < 0.03);
      assert.ok(Math.abs(velocity - (i % 2 ? 0.5 : 1)) < 0.05);
    });
    assert.deepEqual(measure(samples, sr, 140).hits, hits);
  }
});
test("measured pitch spans include exact rests and compressed volume", () => {
  for (const sr of rates) {
    const samples = wave(sr, 1, (t) => {
      if (t >= 0.12 && t < 0.32) return 0.6 * sine(220, t);
      if (t >= 0.47 && t < 0.77) return 0.15 * sine(330, t);
      return 0;
    });
    const { tones } = measure(samples, sr, 96);
    assert.deepEqual(
      tones.map(([start, midi, , duration]) => [start, midi, duration]),
      [
        [120, 57, 200],
        [470, 64, 300],
      ],
    );
    assert.ok(tones[0][2] > 0.95 && tones[0][2] <= 1);
    assert.ok(Math.abs(tones[1][2] - 0.5) < 0.05);
  }
});
test("measure caps both candidate lists", () => {
  const sr = 8000;
  const samples = wave(sr, 30, (t) => (t % 0.2 < 0.12 ? sine(220, t) : 0));
  const { hits, tones } = measure(samples, sr, 40);
  assert.equal(hits.length, 128);
  assert.equal(tones.length, 128);
});

test("connected consonants keep their repeated pitch and individual accents", () => {
  const accents = [1, 0.5, 0.75, 0.34];
  for (const sr of rates) {
    const n = noise();
    const phrase = wave(sr, 1, (t) => {
      const offset = t - 0.111;
      const index = Math.floor(offset / 0.21);
      const u = offset % 0.21;
      if (!accents[index]) return n() * 0.002;
      const vowel = sine(220, t) + 0.14 * sine(440, t);
      const sound =
        u < 0.012
          ? 0.37 * n()
          : 0.48 * vowel * Math.min(1, (u - 0.012) / 0.008);
      return n() * 0.002 + accents[index] * sound;
    });
    const result = measure(phrase, sr, 120);
    assert.ok(validTake({ target: "Hum", durationMs: 1000, ...result }));
    assert.equal(result.tones.length, accents.length);
    result.tones.forEach(([at, pitch, strength, length], i) => {
      assert.ok(Math.abs(at - 111 - 210 * i) <= 2);
      assert.equal(pitch, 57);
      assert.ok(Math.abs(strength - Math.sqrt(accents[i])) < 0.06);
      assert.ok(Math.abs(length - 210) < 5);
    });
  }
});

test("a quiet consonant over a fading low tone has its own time and strength", () => {
  const starts = [133, 209, 302, 419, 521, 647];
  const gains = [0.75, 0.11, 0.028, 0.55, 0.026, 0.029];
  for (const sr of rates) {
    const n = noise();
    const phrase = wave(sr, 0.8, (t) => {
      let x = n() * 0.001;
      for (let i = 0; i < starts.length; i++) {
        const u = t - starts[i] / 1000;
        if (u < 0 || u > 0.24) continue;
        x +=
          gains[i] *
          (i % 3 === 0
            ? sine(96, u) * Math.exp(-15 * u)
            : n() * Math.exp(-44 * u));
      }
      return x;
    });
    const result = measure(phrase, sr, 120);
    assert.ok(validTake({ target: "Beatbox", durationMs: 800, ...result }));
    assert.equal(result.hits.length, starts.length);
    result.hits.forEach(([at, brightness, strength], i) => {
      assert.ok(Math.abs(at - starts[i]) <= 2);
      if (i % 3 !== 0) assert.ok(brightness > result.hits[0][1] * 2);
      assert.ok(Math.abs(strength - Math.sqrt(gains[i] / gains[0])) < 0.08);
    });
  }
});

test("envelope dips distinguish connected vowels from sustained vibrato", () => {
  for (const sr of rates) {
    const n = noise();
    let phase = 0;
    const voice = wave(sr, 1.2, (t) => {
      phase += (2 * Math.PI * 220 * 2 ** ((0.4 * sine(5.5, t)) / 12)) / sr;
      return (
        0.3 *
          (1 + 0.1 * sine(6, t)) *
          (Math.sin(phase) + 0.16 * Math.sin(2 * phase)) +
        0.002 * n()
      );
    });
    const steady = measure(voice, sr, 120);
    assert.equal(steady.tones.length, 1);
    assert.equal(steady.hits.length, 1);
    const vowels = wave(sr, 1.2, (t) => {
      const u = (t - 0.1) % 0.26;
      if (u < 0 || t > 1.14) return 0.002 * n();
      const swell = 0.15 + 0.85 * Math.min(u / 0.03, 1, (0.26 - u) / 0.034);
      return 0.31 * swell * (sine(220, t) + 0.15 * sine(440, t)) + 0.002 * n();
    });
    const { tones } = measure(vowels, sr, 120);
    assert.equal(tones.length, 4);
    tones.forEach(([at, pitch], i) => {
      assert.ok(Math.abs(at - 100 - 260 * i) <= 11);
      assert.equal(pitch, 57);
    });
  }
});

test("an abrupt cutoff is not another hit at arbitrary microphone frame offsets", () => {
  const sr = 48000;
  const samples = new Float32Array(sr / 5);
  for (let offset = 0; offset < sr / 100; offset += 8) {
    samples.fill(0);
    for (let i = 0; i < 2500; i++)
      samples[offset + i] = 0.46 * sine(152, i / sr);
    const { hits } = measure(samples, sr, 96);
    assert.equal(hits.length, 1, "offset " + offset);
  }
});

test("a soft final hi-hat after a rest stays in the attack list", () => {
  for (const rate of rates) {
    const hiss = noise();
    const clip = wave(rate, 0.89, (t) => {
      if (t >= 0.8) return 0.03 * hiss();
      return t >= 0.2 && t < 0.6 ? 0.12 * sine(220, t) : 0;
    });
    const { hits } = measure(clip, rate, 120);
    assert.deepEqual(
      hits.map(([ms]) => ms),
      [200, 800],
    );
  }
});

test("repeated mouth percussion stays grouped when hits straddle analysis frames", () => {
  for (const sr of rates) {
    const n = noise();
    let last = 0;
    const samples = wave(sr, 2, (t) => {
      if (t < 0.1) return 0;
      const i = Math.floor((t - 0.1) / 0.251);
      const u = t - 0.1 - i * 0.251;
      if (u >= 0.13) return 0;
      const x = n(),
        edge = x - last;
      last = x;
      if (i % 2) return edge * 0.4 * Math.exp(-u / 0.024);
      if (i % 4) return (0.55 * x + 0.3 * sine(170, u)) * Math.exp(-u / 0.05);
      return (
        0.7 * sine(95, u) * Math.exp(-u / 0.069) +
        0.18 * edge * Math.exp(-u / 0.006)
      );
    });
    const { text: cue } = sectionCue({
      ...measure(samples, sr, 120),
      target: "Beatbox",
      durationMs: 2000,
      shape: true,
    });
    assert.match(cue, /attack order \[low,high,mid,high,low,high,mid,high\]/);
  }
});
