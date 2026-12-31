import assert from "node:assert/strict";
import test from "node:test";
import { measure } from "../src/listen/listen.ts";
import { drumSounds } from "../src/listen/drums.ts";
import { spectrum } from "../src/listen/spectrum.ts";
import { audioClip } from "../src/listen/wave.ts";
import { hear } from "../src/model/ear.ts";
import { reference, swungHum } from "../src/model/model-check.ts";
import { device, perform } from "../src/model/models.ts";
import { interpretReply } from "../src/model/performance.ts";
import { emptyScore } from "../src/score/score.ts";

const rate = 16000;
const clip = audioClip(new Float32Array(4 * rate), rate);
const phrase = (change) => ({
  target: "Auto",
  shape: true,
  durationMs: 4000,
  hits: [],
  tones: [],
  ...change,
});
async function loop(take, score = emptyScore()) {
  const raw = await perform(score, take, device, clip);
  return interpretReply(score, take, raw);
}
const starts = ({ score, lanes }) => score.tracks[lanes[0]].map(([at]) => at);
const ids = ({ score, lanes }) => score.tracks[lanes[0]].map((n) => n[1]);

test("a swung hum becomes a one-bar loop without a model or a network", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("used the network"));
  const measured = measure(swungHum(16000), 16000, 40);
  for (const shape of [true, false]) {
    const heard = await loop(phrase({ ...measured, shape, durationMs: 2000 }));
    assert.deepEqual(heard.lanes, [0]);
    assert.equal(heard.score.bpm, 120);
    assert.equal(heard.score.bars, 1);
    const expected = reference(4).tracks[4];
    assert.deepEqual(
      ids(heard),
      expected.map((n) => n[1]),
    );
    starts(heard).forEach((at, i) =>
      assert.ok(Math.abs(at - expected[i][0]) < 0.25),
    );
  }
});

test("loose attacks land on the beat unless two would share a step", async () => {
  const at = [0, 540, 960, 1500, 2060, 2440, 3010, 3480];
  const heard = await loop(
    phrase({ tones: at.map((ms, i) => [ms, 60 + (i % 3), 0.8, 300]) }),
  );
  assert.ok(starts(heard).every(Number.isInteger));
  const crowded = await loop(
    phrase({ hits: [0, 500, 530, 1000, 1500].map((ms) => [ms, 0.05, 1]) }),
    { ...emptyScore(), tracks: reference(0).tracks, bpm: 60, bars: 1 },
  );
  assert.equal(crowded.score.tracks[3].length, 5);
});

test("each new hum finds a free track, and a low one plays bass", async () => {
  const tune = (root) =>
    phrase({
      tones: [0, 500, 1000, 1500].map((ms, i) => [ms, root + i, 0.8, 400]),
    });
  const first = await loop(tune(60));
  assert.deepEqual(first.lanes, [0]);
  const second = await loop(tune(60), first.score);
  assert.deepEqual(second.lanes, [4]);
  assert.equal(second.score.tracks[0], first.score.tracks[0]);
  assert.deepEqual((await loop(tune(40), second.score)).lanes, [2]);
  const pinned = await loop({ ...tune(62), target: "Bass" });
  assert.deepEqual(ids(pinned), [38, 39, 40, 41]);
});

test("one held note is a hum, and silence is an error", async () => {
  const held = await loop(
    phrase({ hits: [[0, 0.05, 1]], tones: [[0, 57, 0.8, 1200]] }),
  );
  assert.deepEqual(held.lanes, [0]);
  assert.deepEqual(hear(emptyScore(), phrase(), clip), {});
  await assert.rejects(loop(phrase()), /No clear idea/);
});

// A thump that drops in pitch, a short noisy burst and a longer, thinner hiss.
function beatbox(sounds) {
  let seed = 1;
  const noise = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 31 - 1;
  const samples = new Float32Array(sounds.length * 0.25 * rate + rate);
  sounds.forEach((sound, k) => {
    const from = Math.round((0.1 + 0.25 * k) * rate);
    let phase = 0,
      low = 0,
      last = 0,
      older = 0;
    for (let i = 0; i < 0.12 * rate; i++) {
      const fade = Math.exp((-i / rate) * (sound === 3 ? 15 : 35));
      const hiss = noise();
      phase += (2 * Math.PI * (80 + 150 * Math.exp((-i / rate) * 60))) / rate;
      low += 0.6 * (hiss - last - low);
      const color = [Math.sin(phase), low, 0.3 * (hiss - 2 * last + older)][
        sound - 1
      ];
      older = last;
      last = hiss;
      samples[from + i] = 0.4 * fade * color;
    }
  });
  return samples;
}

test("a mouth beat lands on Drums with its kicks in place", async () => {
  const sounds = [1, 3, 2, 3, 1, 3, 2, 3];
  const samples = beatbox(sounds);
  const take = phrase({ ...measure(samples, rate, 40), durationMs: 3000 });
  const raw = await perform(
    emptyScore(),
    take,
    device,
    audioClip(samples, rate),
  );
  const heard = interpretReply(emptyScore(), take, raw);
  assert.deepEqual(heard.lanes, [3]);
  // Real voices decide how well snares and hats separate: docs/benchmark.md.
  assert.deepEqual(
    ids(heard).map((id) => id === 1),
    sounds.map((id) => id === 1),
  );
  assert.deepEqual(starts(heard), [0, 2, 4, 6, 8, 10, 12, 14]);
});

test("the tail of a mouth drum doesn't become a drum of its own", async () => {
  const samples = beatbox([1, 3, 2, 3, 1, 3, 2, 3]);
  const { hits, tones } = measure(samples, rate, 40);
  assert.equal(hits.length, 8);
  // A vowel fading behind the first two sounds.
  const extra = [0, 2].map((i) => [hits[i][0] + 65, 0.05, 0.1]);
  const take = phrase({
    hits: [...hits, ...extra].sort((a, b) => a[0] - b[0]),
    tones,
    target: "Beatbox",
    durationMs: 3000,
  });
  for (const shape of [true, false]) {
    const raw = await perform(
      emptyScore(),
      { ...take, shape },
      device,
      audioClip(samples, rate),
    );
    const heard = interpretReply(emptyScore(), { ...take, shape }, raw);
    assert.equal(starts(heard).length, 8);
  }
});

test("a lone attack always gets a drum", () => {
  const silence = new Float32Array(rate);
  assert.notEqual(drumSounds(silence, [[500, 0.1, 1]])[0], 0);
  assert.deepEqual(drumSounds(silence, []), []);
});

test("a tone lands in the band around its pitch", () => {
  const bandsAt = spectrum(512, 16, rate);
  const loudest = [100, 1000, 6000].map((hz) => {
    const tone = Float32Array.from({ length: 512 }, (_, i) =>
      Math.sin((2 * Math.PI * hz * i) / rate),
    );
    const bands = bandsAt(tone, 0);
    return bands.indexOf(Math.max(...bands));
  });
  assert.deepEqual(loudest, [0, 5, 14]);
});
