import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderLoop } from "../src/audio/render.ts";
import { emptyScore, dry } from "../src/score/score.ts";
import {
  takeInstructions,
  sectionCue as cueFor,
} from "../src/model/instructions.ts";
import { isolate, partLanes } from "../src/score/part.ts";
import { interpretReply } from "../src/model/performance.ts";
import { validTake } from "../src/model/take.ts";
import { responseSchema } from "../server/schema.ts";

const sectionCue = (...args) => cueFor(...args).text;

const take = {
  target: "Auto",
  durationMs: 2420,
  shape: true,
  hits: [],
  tones: [
    [50, 54, 0.9, 74],
    [135, 55, 0.84, 182],
    [362, 55, 0.74, 141],
    [540, 56, 0.51, 60],
    [645, 58, 0.93, 510],
    [1290, 60, 0.91, 278],
    [1870, 55, 0.89, 455],
  ],
};
const hook = [
  [0, 55, 3, 0.92],
  [2, 55, 1.45, 0.76],
  [4, 58, 3.8, 0.87],
  [8, 60, 1.55, 0.91],
  [10.25, 58, 1.3, 0.78],
  [12, 55, 5, 0.95],
];
const answer = {
  bpm: 100,
  bars: 1,
  lead: 4,
  synth: 1,
  tracks: {
    4: hook,
    2: [
      [0, 31, 6, 0.9],
      [8, 36, 6, 0.45],
    ],
  },
};
const play = (music, base = emptyScore(), target = "Auto") =>
  interpretReply(base, { ...take, target }, JSON.stringify(music));

test("a shaped take can merge a scoop and supply a missed answer while keeping the hook up front", () => {
  assert.ok(validTake(take));
  assert.ok(!validTake({ ...take, shape: 1 }));
  const before = emptyScore();
  const { score, lanes, partBars } = play(answer, before);
  assert.deepEqual(before, emptyScore());
  assert.deepEqual(lanes, [4, 2]);
  assert.equal(partBars, 1);
  assert.equal(score.bpm, 100);
  assert.equal(score.bars, 1);
  assert.equal(score.synth, 1);
  assert.deepEqual(
    score.tracks[4],
    hook.map(([at, n, len, v], i) => [
      at,
      n,
      [2, 1.45, 3.8, 1.55, 1.3, 4][i],
      v,
    ]),
  );
  assert.deepEqual(
    score.tracks[2].map((n) => n[3]),
    [0.38, 0.19],
  );
  assert.ok(
    score.effects.every((e) => JSON.stringify(e) === JSON.stringify(dry())),
  );
});

test("the rendered hook stays audible above sustained chords, bass and one-shot drums", async () => {
  const wasm = new WebAssembly.Module(readFileSync("src/audio/core.wasm"));
  async function energy(score, lane) {
    let sum = 0;
    const tracks = score.tracks.map((notes, i) => (i === lane ? notes : []));
    await renderLoop(wasm, { ...score, tracks }, 48000, (block) => {
      for (const sample of block) sum += sample * sample;
    });
    return sum;
  }
  const melody = [
    [0, 60, 3, 0.2],
    [4, 64, 3, 0.17],
    [8, 67, 3, 0.2],
    [12, 64, 3, 0.16],
  ];
  for (const [lane, notes] of [
    [1, [48, 52, 55].map((pitch) => [0, pitch, 16, 0.6])],
    [
      2,
      [
        [0, 36, 7, 0.6],
        [8, 36, 7, 0.5],
      ],
    ],
    [3, Array.from({ length: 8 }, (_, i) => [2 * i, 1 + (i % 2), 0.1, 0.6])],
  ]) {
    const { score } = play({ ...answer, tracks: { 4: melody, [lane]: notes } });
    assert.deepEqual(score.tracks[4], melody);
    const ratio = (await energy(score, lane)) / (await energy(score, 4));
    assert.ok(
      ratio > 0.03 && ratio < 0.75,
      `lane ${lane} energy ratio ${ratio}`,
    );
  }
});

test("backing follows the mixer with one gain, never lifting deliberately quiet notes", () => {
  const base = emptyScore();
  const support = () => play(answer, base).score.tracks[2];
  base.levels[4] = 0.3;
  const soft = support();
  base.levels[4] /= 2;
  assert.deepEqual(
    support(),
    soft.map(([t, p, d, v]) => [t, p, d, v / 2]),
  );
  assert.equal(soft[0][3], 2 * soft[1][3]);
  const quiet = [[0, 36, 4, 0.01]];
  assert.deepEqual(
    play({ ...answer, tracks: { 4: hook, 2: quiet } }, base).score.tracks[2],
    quiet,
  );
});

test("a correction keeps lead focus and adjusts only its requested note", () => {
  const base = emptyScore();
  const { score, lanes, partBars } = play(answer, base);
  const part = isolate(score, lanes, partBars);
  assert.deepEqual(partLanes(part), [4, 2]);
  const result = interpretReply(
    base,
    take,
    '{"adjust":{"lane":4,"notes":[3],"transpose":1}}',
    part,
  );
  assert.deepEqual(result.lanes, [4, 2]);
  assert.deepEqual(result.score.tracks[2], score.tracks[2]);
  assert.equal(result.score.tracks[4][2][1], 59);
  assert.equal(score.tracks[4][2][1], 58);
  assert.match(takeInstructions(take, true, base), /previous.lead/);
});

test("a shaped groove can layer kit hits and place fractional ghost notes without a melody", () => {
  const drums = [
    [0, 1, 1, 0.95],
    [0, 3, 1, 0.62],
    [2.55, 3, 1, 0.36],
    [4, 2, 1, 0.87],
  ];
  const beat = { bpm: 114, bars: 1, lead: 3, synth: 0, tracks: { 3: drums } };
  const { score } = play(beat, emptyScore(), "Beatbox");
  assert.deepEqual(score.tracks[3], drums);
  const extra = play({ ...beat, tracks: { 3: drums, 2: answer.tracks[2] } });
  assert.deepEqual(extra.lanes, [3]);
  assert.deepEqual(extra.score.tracks[2], []);
  assert.throws(() => play({ ...beat, tracks: { 3: [[0, 55, 1]] } }));
});

test("a single instrument over existing music follows the session and repeats without changing other tracks", () => {
  const base = emptyScore();
  base.tracks[3] = [[0, 1, 1, 0.9]];
  base.effects[3].delay = 0.3;
  base.effects[4].reverb = 0.2;
  const { score, lanes, partBars } = play(
    { ...answer, tracks: { 4: hook } },
    base,
    "Synth",
  );
  assert.equal(score.bpm, base.bpm);
  assert.equal(score.tracks[3], base.tracks[3]);
  assert.equal(score.effects[3].delay, 0.3);
  assert.deepEqual(score.effects[4], dry());
  assert.equal(score.tracks[4].length, 8 * hook.length);
  assert.equal(isolate(score, lanes, partBars).tracks[4].length, hook.length);
  assert.throws(() => play(answer, base));
  assert.match(takeInstructions(take, false, base), /just the performed part/);
});

test("pinned takes and malformed replies never install an unrelated layer or a fallback", () => {
  const base = emptyScore();
  assert.throws(() => play(answer, base, "Synth"));
  assert.throws(() => play({ ...answer, tracks: { 4: hook } }, base, "Pads"));
  for (const invalid of [
    {},
    { ...answer, lead: 3 },
    { ...answer, bars: 0 },
    { ...answer, tracks: { 4: [[17, 60, 1]] } },
    { ...answer, effects: { 4: { reverb: 0.5 } } },
    {
      ...answer,
      lead: undefined,
      tracks: { ...answer.tracks, 1: [[0, 64, 8]] },
    },
    { keys: [54, 55, 55, 56, 58, 60, 55] },
  ])
    assert.throws(() => play(invalid, base));
  assert.deepEqual(base, emptyScore());
});

test("voice commands remain separate from music and cannot fire on a failed take with feedback", () => {
  const base = emptyScore();
  assert.deepEqual(play({ transport: "play" }), { transport: "play" });
  assert.equal(play({ edit: { bpm: 112 } }).score.bpm, 112);
  const correction = "use pluck";
  const choices = responseSchema({ score: base, take, correction }).anyOf;
  assert.ok(
    choices.every(
      (s) =>
        !s.properties.edit && !s.properties.transport && !s.properties.adjust,
    ),
  );
  assert.throws(() =>
    interpretReply(base, take, '{"transport":"play"}', undefined, true),
  );
  assert.throws(() =>
    interpretReply(base, take, '{"edit":{"bpm":150}}', undefined, true),
  );
  assert.equal(base.bpm, 96);
});

test("a mistaken lead number cannot discard a valid solo, and unused bars never add silence", () => {
  const result = play({
    bpm: 100,
    bars: 2,
    lead: 0,
    tracks: {
      3: [
        [0, 1, 1],
        [4, 2, 1],
        [14, 3, 1],
      ],
    },
  });
  assert.deepEqual(result.lanes, [3]);
  assert.equal(result.score.bars, 1);
  assert.equal(
    play({ bpm: 120, bars: 2, lead: 1, tracks: { 1: [[0, 64, 24]] } }).score
      .bars,
    2,
  );
  assert.throws(() =>
    play(
      { bpm: 100, bars: 2, lead: 0, tracks: { 3: [[0, 1, 1]] } },
      emptyScore(),
      "Hum",
    ),
  );
});

test("the model gets comparable rhythm and pitch measurements for uneven syllables", () => {
  const pitches = [55, 55, 58, 60, 58, 55];
  const tones = [120, 475, 700, 1365, 1600, 1950].map((ms, i) => [
    ms,
    pitches[i],
    0.9,
    199,
  ]);
  const cue = sectionCue({ ...take, tones });
  assert.match(cue, /55,55,58,60,58,55/);
  assert.match(cue, /99 BPM/);
  assert.match(cue, /0,2,4,8,10,12/);
  assert.match(sectionCue({ ...take, tones }, 114), /Project pulse 114/);
  const hits = [0.1, 0.55, 0.34, 0.55, 0.1, 0.55, 0.34, 0.55].map((b, i) => [
    300 * i,
    b,
    0.8,
  ]);
  assert.match(
    sectionCue({ ...take, tones: [], hits }),
    /attack order \[low,high,mid,high,low,high,mid,high\]/,
  );
  assert.match(
    sectionCue({ ...take, tones: [], hits }),
    /brightness ×100 in order .10,55,34,55,10,55,34,55/,
  );
});

test("breaths share one timeline and consonants cannot drown out sustained pitch", () => {
  const melody = [52, 54, 55, 57, 57, 55, 54, 52];
  const times = [100, 400, 700, 1000, 2500, 2800, 3100, 3400];
  const tones = times.map((at, i) => [at, melody[i], 0.8, 250]);
  tones.splice(3, 0, [951, 82, 0.2, 40]);
  const hits = times.flatMap((t) => [
    [t, 0.07, 0.82],
    [t + 80, 0.5, 0.26],
  ]);
  const phrase = { ...take, tones, hits, durationMs: 3800 };
  assert.ok(validTake(phrase));
  const cue = sectionCue(phrase);
  assert.equal(cue.match(/pulse/g)?.length, 1);
  assert.match(cue, /pulse 100 BPM, 2 bars/);
  assert.match(cue, /0,2,4,6,16,18,20,22/);
  assert.match(cue, /52,54,55,57,57,55,54,52/);
  assert.doesNotMatch(cue, /brightness|82/);
  assert.deepEqual(phrase.tones[3], [951, 82, 0.2, 40]);
  const fixed = sectionCue(phrase, 112);
  assert.match(fixed, /Project pulse 112/);
  assert.equal(fixed.match(/pulse/g)?.length, 1);
});

test("the timing guide preserves fast notes, octave jumps and a pitched kick in its own context", () => {
  const tones = [
    [200, 48, 0.6, 35],
    [250, 60, 0.65, 40],
    [500, 72, 0.25, 250],
    [800, 62, 0.7, 300],
  ];
  const cue = sectionCue({ ...take, tones }, 100);
  assert.match(cue, /48,60,72,62/);
  assert.match(cue, /0,0\.33,2,4/);
  const hits = Array.from({ length: 8 }, (_, i) => [
    i * 300,
    i % 2 ? 0.58 : 0.12,
    0.76,
  ]);
  const rhythm = sectionCue({
    ...take,
    hits,
    tones: [
      [50, 37, 0.51, 140],
      [1250, 38, 0.54, 135],
    ],
  });
  assert.match(rhythm, /8 attacks, 2 measurable tones/);
  assert.match(rhythm, /0,2,4,6,8,10,12,14/);
});

test("the last suggested attack fits its bar after rounding up to a downbeat", () => {
  const tones = [100, 850, 1550, 2495].map((at) => [at, 54, 0.77, 200]);
  const cue = sectionCue({ ...take, tones }, 100);
  assert.match(cue, /100 BPM, 2 bars/);
  assert.match(cue, /0,5,9\.67,16/);
});

test("loose timing retains elapsed time between attacks without forcing a grid", () => {
  const times = [
    0, 641, 1110, 1180, 1540, 1840, 2240, 2480, 2700, 2810, 3330, 3590, 4390,
    4530, 4790,
  ];
  const tones = times.map((t) => [t, 55, 0.8, 70]);
  const cue = sectionCue({ ...take, durationMs: 5000, tones });
  assert.match(cue, /Loose timing/);
  assert.match(cue, /Last attack \+4790 ms/);
  const bpm = Number(cue.match(/pulse (\d+)/)[1]);
  const grid = cue
    .match(/positions \[([\d.,]+)\]/)[1]
    .split(",")
    .map(Number);
  assert.equal(grid.length, times.length);
  grid.forEach((step, i) =>
    assert.ok(Math.abs((step * 15000) / bpm - times[i]) < 12),
  );
});

test("a possible spoken lead-in offers the model the musical entrance without dropping pickups", () => {
  const tones = [0, 200, 800, 1100, 1400, 1700].map((at, i) => [
    at,
    50 + i,
    0.7,
    180,
  ]);
  const cue = sectionCue({ ...take, tones });
  assert.match(cue, /50,51,52,53,54,55/);
  assert.match(cue, /spoken instructions before 800 ms.+52,53,54,55/s);
  const fixed = sectionCue({ ...take, tones }, 100);
  assert.match(fixed, /52,53,54,55.+positions \[0,2,4,6\]/);
  tones[1][3] = 310;
  assert.doesNotMatch(
    sectionCue({ ...take, tones }),
    /spoken instructions before/,
  );
  assert.doesNotMatch(
    sectionCue({ ...take, tones, target: "Synth" }),
    /instructions/,
  );
});

test("an explicit lead survives competing backing parts only on an empty Auto take", () => {
  const reply = {
    ...answer,
    tracks: {
      ...answer.tracks,
      3: [
        [0, 1, 1],
        [4, 2, 1],
      ],
    },
  };
  const result = play(reply);
  assert.deepEqual(result.lanes, [4]);
  assert.deepEqual(result.score.tracks[4], play(answer).score.tracks[4]);
  assert.deepEqual(result.score.tracks.slice(0, 4), [[], [], [], []]);
  assert.throws(() => play(reply, emptyScore(), "Synth"));
  const session = emptyScore();
  session.tracks[0] = [[0, 64, 4]];
  assert.throws(() => play(reply, session));
  assert.throws(() =>
    play({ ...reply, tracks: { ...reply.tracks, 4: [[0, 111, 1]] } }),
  );
});

test("triplets stay even over a fixed project tempo for both vocals and percussion", () => {
  for (const bpm of [72, 100, 120, 160]) {
    const times = Array.from({ length: 7 }, (_, i) =>
      Math.round((i * 20000) / bpm),
    );
    const tones = times.map((ms, i) => [ms, 55 + i, 0.8, 100]);
    const hits = times.map((ms) => [ms, 0.3, 0.8]);
    for (const phrase of [
      { ...take, tones },
      { ...take, tones: [], hits },
    ]) {
      const cue = sectionCue(phrase, bpm);
      const slots = cue
        .match(/positions \[([\d.,]+)\]/)[1]
        .split(",")
        .map(Number);
      assert.equal(slots.length, times.length);
      slots.forEach((s, i) =>
        assert.ok(Math.abs((s * 15000) / bpm - times[i]) < 2),
      );
    }
  }
});

test("the final sustain crosses the bar line in the timing guide and rendered audio", () => {
  const tones = [0, 500, 1000, 1500].map((at, i) => [
    at,
    55 + i,
    0.8,
    i === 3 ? 1300 : 375,
  ]);
  assert.match(
    sectionCue({ ...take, tones, durationMs: 3000 }, 120),
    /120 BPM, 2 bars/,
  );
  const events = tones.map(([at, pitch, v, d]) => [
    at / 125,
    pitch,
    d / 125,
    v,
  ]);
  const { score } = play({
    bpm: 120,
    bars: 1,
    lead: 4,
    synth: 0,
    tracks: { 4: events },
  });
  assert.equal(score.bars, 2);
  assert.equal(score.tracks[4].at(-1)[2], 10.4);
  let peak = 0;
  renderLoop(
    new WebAssembly.Module(readFileSync("src/audio/core.wasm")),
    score,
    48000,
    (block, offset) => {
      if (offset > 2.3 * 48000 && offset < 2.6 * 48000)
        for (const x of block) peak = Math.max(peak, Math.abs(x));
    },
  );
  assert.ok(peak > 0.02);
  tones[3][3] = 540;
  assert.match(sectionCue({ ...take, tones }, 120), /120 BPM, 1 bar/);
  assert.equal(
    play({ bpm: 120, bars: 1, lead: 3, tracks: { 3: [[15, 1, 8]] } }).score
      .bars,
    1,
  );
});

test("a faint isolated pre-roll sound does not shift a melody or remove a connected pickup", () => {
  const tones = [
    [100, 71, 0.22, 130],
    ...[600, 900, 1200, 1500].map((ms, i) => [ms, 55 + i, 0.7, 260]),
  ];
  const cue = sectionCue({ ...take, tones });
  assert.match(cue, /positions \[0,2,4,6\] from 600 ms/);
  assert.equal(tones.length, 5);
  tones[0][0] = 400;
  assert.match(sectionCue({ ...take, tones }), /71,55,56,57,58/);
});

test("a long first take keeps the whole timing guide within eight bars", () => {
  for (const [count, gap, bpm, bars] of [
    [40, 500, 60, 5],
    [32, 1500, 40, 8],
  ]) {
    const tones = Array.from({ length: count }, (_, i) => [
      i * gap,
      60 + (i % 4),
      0.8,
      gap - 50,
    ]);
    const phrase = { ...take, durationMs: count * gap, tones };
    const cue = sectionCue(phrase);
    assert.match(cue, new RegExp("pulse " + bpm + " BPM, " + bars + " bars"));
    const slots = cue
      .match(/positions \[([\d.,]+)\]/)[1]
      .split(",")
      .map(Number);
    assert.deepEqual(
      slots.map((s) => (s * 15000) / bpm),
      tones.map(([ms]) => ms),
    );
  }
});

test("the guide leaves space for a long release and a final hit just inside bar eight", () => {
  const tones = Array.from({ length: 32 }, (_, i) => [
    i * 500,
    60,
    0.8,
    i === 31 ? 3000 : 400,
  ]);
  const phrase = { ...take, durationMs: 18600, tones };
  assert.match(sectionCue(phrase), /pulse 60 BPM, 5 bars/);
  const hits = tones.map(([ms]) => [ms, 0.3, 0.8]);
  hits.push([16000, 0.3, 0.8]);
  const drums = { ...phrase, hits, tones: [] };
  assert.match(sectionCue(drums), /pulse 60 BPM, 5 bars/);
  hits.at(-1)[0] = 15995;
  assert.match(
    sectionCue(drums, 120),
    /Project pulse 120 BPM, 8 bars.*127\.96\]/,
  );
});

test("swung mouth percussion keeps a single bar and its original offbeats", () => {
  for (const delay of [30, 60, 100, 120]) {
    const hits = Array.from({ length: 8 }, (_, i) => [
      120 + i * 300 + (i % 2 ? delay : 0),
      [0.1, 0.55, 0.34, 0.55][i % 4],
      i % 2 ? 0.65 : 0.9,
    ]);
    const phrase = { ...take, target: "Beatbox", hits, durationMs: 2550 };
    for (const bpm of [undefined, 100, 105]) {
      const cue = sectionCue(phrase, bpm);
      const rate = bpm ?? 100;
      assert.ok(cue.includes("pulse " + rate + " BPM, 1 bar."));
      const slots = JSON.parse(cue.match(/positions (\[[\d.,]+\])/)[1]);
      hits.forEach(([at], i) =>
        assert.ok(Math.abs((slots[i] * 15000) / rate - (at - 120)) < 1),
      );
    }
  }
});

test("a slow pulse keeps deliberate syncopation between regular notes", () => {
  const tones = Array.from({ length: 32 }, (_, i) => [
    i * 1500 + (i === 29 ? 150 : 0),
    60,
    0.8,
    1200,
  ]);
  assert.match(
    sectionCue({ ...take, tones, durationMs: 48000 }),
    /112,116\.4,120,124\]/,
  );
});

test("even triplets with accents on each beat avoid a longer straight loop", () => {
  const hits = Array.from({ length: 12 }, (_, i) => [
    110 + i * 200,
    i % 3 ? 0.55 : 0.12,
    i % 3 ? 0.62 : 0.87,
  ]);
  const phrase = { ...take, target: "Beatbox", durationMs: 2510, hits };
  assert.match(
    sectionCue(phrase),
    /100 BPM, 1 bar.+0,1\.33,2\.67,4,5\.33,6\.67,8,/,
  );
  assert.match(sectionCue(phrase, 150), /Project pulse 150 BPM, 2 bars/);
  hits[3][2] = 0.61;
  assert.match(sectionCue(phrase), /pulse 150 BPM, 2 bars/);
});

test("a model can play sung and beatboxed accents with three-value lead notes", () => {
  for (const lane of [0, 3]) {
    const source = [0.5, 0.8, 1, 0.4].map((strength, i) => [
      i * 300 + 120,
      ...(lane === 3 ? [0.5, strength] : [60, strength, 220]),
    ]);
    const phrase = {
      ...take,
      hits: lane === 3 ? source : [],
      tones: lane === 3 ? [] : source,
    };
    const notes = [0, 2.15, 4, 6].map((at, i) => [
      at,
      lane === 3 ? 2 : 62,
      1,
      ...(i === 1 ? [0.33] : []),
    ]);
    const raw = JSON.stringify({
      bpm: 100,
      bars: 1,
      lead: lane,
      tracks: { [lane]: notes.toReversed() },
    });
    const score = interpretReply(emptyScore(), phrase, raw).score;
    const track = score.tracks[lane];
    assert.deepEqual(
      track.map((n) => n.slice(0, 3)),
      notes.map((n) => n.slice(0, 3)),
    );
    assert.deepEqual(
      track.map((n) => Math.round(100 * n[3])),
      [45, 33, 90, 36],
    );
  }
});

test("a changed rhythm, chord or partial melody never borrows unrelated accents", () => {
  const phrase = {
    ...take,
    tones: [
      [100, 60, 0.9, 120],
      [400, 62, 0.4, 120],
      [700, 61, 0.8, 120],
    ],
  };
  for (const times of [
    [0, 2, 7],
    [0, 0, 4],
    [0, 2],
  ]) {
    const tracks = {
      0: times.map((at, i) => [at, 60 + i, 1]),
      2: [[0, 36, 2, 0.1]],
    };
    const { score } = interpretReply(
      emptyScore(),
      phrase,
      JSON.stringify({ lead: 0, bpm: 100, bars: 1, tracks }),
    );
    assert.ok(score.tracks[0].every((n) => n[3] === 0.82));
    assert.deepEqual(score.tracks[2], tracks[2]);
  }
});

test("Auto uses the attack clock for brief kick tails and preserves an accented sung line", () => {
  const hits = Array.from({ length: 8 }, (_, i) => [
    120 + 300 * i + (i % 2) * 60,
    0.2,
    0.98,
  ]);
  const tones = hits.map(([ms]) => [ms + 70, 38, 0.43, 150]);
  const phrase = { ...take, hits, tones, durationMs: 2600 };
  const cue = sectionCue(phrase);
  assert.match(cue, /8 attacks, 8 measurable tones/);
  assert.match(cue, /100 BPM, 1 bar.+0,2.4,4,6.4,8,10.4,12,14.4.+from 120 ms/);
  assert.match(sectionCue({ ...phrase, target: "Hum" }), /MIDI contour/);
  for (const vocal of [
    tones.map(([ms, p]) => [ms, p, 0.8, 150]),
    tones.map(([ms, p], i) => [ms, p + i, 0.43, 150]),
    tones.map(([ms, p]) => [ms, p, 0.43, 225]),
  ])
    assert.match(sectionCue({ ...phrase, tones: vocal }), /MIDI contour/);
});

test("a repeated syncopated melody keeps the performed bar despite small changes", () => {
  for (const bars of [2, 4]) {
    const tones = [],
      grid = [];
    for (let bar = 0; bar < bars; bar++) {
      const starts =
        bar % 2
          ? [128, 479, 706, 1353, 1604, 1940]
          : [120, 475, 700, 1365, 1600, 1950];
      const notes = [bar % 2 ? 54 : 55, 55, 58, 60, 58, 55];
      starts.forEach((at, i) => {
        tones.push([2400 * bar + at, notes[i], 0.85, i % 3 === 2 ? 450 : 200]);
        grid.push(16 * bar + [0, 2, 4, 8, 10, 12][i]);
      });
    }
    const phrase = { ...take, tones, durationMs: 2400 * bars };
    const { guide } = cueFor(phrase);
    assert.equal(guide.bpm, 100);
    assert.equal(guide.bars, bars);
    assert.deepEqual(guide.grid, grid);
    assert.equal(cueFor(phrase, 112).guide.bpm, 112);
  }
});

test("a lower chord voice can outlast the final attack without a phantom monophonic bar", () => {
  const notes = [
    [0, 48, 20],
    [0, 55, 4],
    [12, 64, 3],
  ];
  const phrase = (notes) =>
    play({ lead: 0, bpm: 100, bars: 1, tracks: { 0: notes } }).score;
  const score = phrase(notes);
  assert.equal(score.bars, 2);
  assert.equal(score.tracks[0][0][2], 20);
  assert.equal(phrase([notes[1], notes[0], notes[2]]).bars, 2);
  const mono = phrase([notes[0], notes[2]]);
  assert.equal(mono.bars, 1);
  assert.equal(mono.tracks[0][0][2], 12);
});
