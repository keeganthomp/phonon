import assert from "node:assert/strict";
import test from "node:test";
import { demo } from "./fixture.js";
import { emptyScore, dry } from "../src/score.ts";
import {
  interpretReply,
  validTake,
  isolate,
  sectionCue,
} from "../src/performance.ts";
import { PhraseGate } from "../src/phrase.ts";
import { perform } from "../src/models.ts";

const times = [0, 90, 200, 305, 400, 500];
const take = {
  target: "Auto",
  durationMs: 920,
  hits: times.map((ms, i) => [ms + 120, 1, i % 2 ? 0.6 : 1]),
  tones: [
    [120, 55, 1, 180],
    [320, 57, 0.8, 220],
  ],
};
test("labels correct measured hits without quantizing accents or the spaces between them", () => {
  const before = demo();
  const labels = [1, 3, 2, 3, 1, 2];
  const { score, lanes } = interpretReply(
    before,
    take,
    JSON.stringify({ drums: labels }),
  );
  assert.deepEqual(lanes, [3]);
  for (let lane = 0; lane < 3; lane++)
    assert.equal(score.tracks[lane], before.tracks[lane]);
  assert.deepEqual(
    score.tracks[3],
    times.map((ms, i) => [
      (ms * before.bpm) / 15000,
      labels[i],
      1,
      take.hits[i][2],
    ]),
  );
  const mixed = interpretReply(
    before,
    take,
    '{"drums":[1,0,0,0,0,3],"keys":[0,59]}',
  );
  assert.deepEqual(mixed.score.tracks[0], [
    [(200 * before.bpm) / 15000, 59, (220 * before.bpm) / 15000, 0.8],
  ]);
  assert.deepEqual(
    mixed.score.tracks[3].map((n) => n[1]),
    [1, 3],
  );
});
test("Auto handles spoken edits and transport without requiring a wake word", () => {
  const before = demo();
  assert.deepEqual(interpretReply(before, take, '{"transport":"undo"}'), {
    transport: "undo",
  });
  const next = interpretReply(
    before,
    take,
    '{"edit":{"levels":{"3":0},"bpm":104}}',
  );
  assert.equal(next.score.bpm, 104);
  assert.equal(next.score.levels[3], 0);
  assert.equal(next.score.tracks, before.tracks);
  assert.deepEqual(next.lanes, []);
});
test("invalid, ambiguous and off-target model replies keep the score intact", () => {
  const before = demo();
  const expected = structuredClone(before);
  for (const raw of [
    "{}",
    '{"transport":"stop"}',
    '{"edit":{"bpm":99}}',
    '{"keys":[58,61]}',
    '{"drums":[1]}',
    '{"drums":[1,3,8,2,3,1]}',
    '{"drums":[0,0,0,0,0,0]}',
    '{"__proto__":{}}',
  ])
    assert.throws(() =>
      interpretReply(before, { ...take, target: "Beatbox" }, raw),
    );
  assert.deepEqual(before, expected);
  assert.ok(validTake(take));
  for (const bad of [
    { target: ["Auto"] },
    { durationMs: 52001 },
    { audio: "not allowed" },
    {
      hits: [
        [1, 1, 1],
        [1, 2, 1],
      ],
    },
    { tones: [[0, 55, 1, 0]] },
  ])
    assert.ok(!validTake({ ...take, ...bad }));
});
test("a breath mid-sentence stays in one model request", () => {
  const gate = new PhraseGate(48000, true);
  const push = (r) => gate.push(new Float32Array(960).fill(r), r, 120);
  for (let i = 0; i < 45; i++) push(0.1);
  for (let i = 0; i < 26; i++) assert.equal(push(0), undefined);
  for (let i = 0; i < 10; i++) push(0.1);
  for (let i = 0; i < 30; i++) assert.equal(push(0), undefined);
  assert.ok(push(0));
});
test("sound always requires a model which accepts the waveform", () => {
  const custom = { url: "http://localhost:1234/v1", model: "text", key: "" };
  assert.throws(
    () => perform(demo(), take, custom, "forbidden"),
    /audio model/,
  );
  assert.equal(
    validTake({
      ...take,
      hits: [
        [40, 0.03, 0.8],
        [225, 1.32, 1],
      ],
    }),
    true,
  );
  assert.equal(validTake({ ...take, transcript: "unused" }), false);
});
test("model infers the first tempo, pitch and grid while overdubs preserve the session tempo", () => {
  const phrase = {
    ...take,
    tones: [
      [50, 61, 1, 120],
      [310, 63, 0.6, 200],
      [537, 64, 0.8, 145],
    ],
  };
  const raw = JSON.stringify({
    keys: [60, 62, 64],
    timing: { bpm: 120, grid: 8 },
  });
  const first = interpretReply(emptyScore(), phrase, raw).score;
  assert.equal(first.bpm, 120);
  assert.deepEqual(
    first.tracks[0].map((n) => [n[0], n[1], n[3]]),
    [
      [0, 60, 1],
      [2, 62, 0.6],
      [4, 64, 0.8],
    ],
  );
  const song = demo();
  song.effects[0].delay = 0.4;
  song.effects[1].reverb = 0.15;
  const overdub = interpretReply(song, phrase, raw).score;
  assert.equal(overdub.bpm, 96);
  assert.deepEqual(overdub.tracks[0], first.tracks[0]);
  assert.deepEqual(overdub.effects[0], dry());
  assert.equal(overdub.effects[1].reverb, 0.15);
  assert.equal(song.effects[0].delay, 0.4);
});
test("swing, triplets, partial correction and fast doubles follow the model plan", () => {
  const notes = (starts, timing) =>
    interpretReply(
      emptyScore(),
      { ...take, hits: starts.map((t) => [t, 0.25, 1]) },
      JSON.stringify({
        drums: starts.map(() => 1),
        timing: { bpm: 120, grid: 16, ...timing },
      }),
    ).score.tracks[3].map((n) => n[0]);
  assert.deepEqual(notes([0, 145, 240], { swing: 0.625 }), [0, 1.25, 2]);
  assert.deepEqual(notes([0, 166, 331], { grid: 12 }), [0, 4 / 3, 8 / 3]);
  assert.deepEqual(notes([0, 974, 1026], { grid: 24 }), [0, 7.792, 8.208]);
  assert.deepEqual(notes([0, 150], { strength: 0.5, offset: 2 }), [2, 3.1]);
  for (const strength of [0, 0.5, 0.8, 0.99, 1]) {
    const [first, second, last] = notes([0, 60, 245], { grid: 8, strength });
    assert.deepEqual([first, second], [0, 0.48]);
    assert.ok(Math.abs(last - (1.96 + 0.04 * strength)) < 1e-9);
  }
  for (const timing of [
    { bpm: 221 },
    { grid: 17 },
    { strength: -1 },
    { swing: 1.2 },
    { offset: 128 },
    { wet: 1 },
  ])
    assert.throws(() => notes([0, 120], timing));
});

test("one bar of mouth percussion loops immediately and fits a longer melody", () => {
  const phrase = {
    target: "Beatbox",
    durationMs: 2500,
    hits: Array.from({ length: 8 }, (_, i) => [
      125 + Math.round(312.5 * i),
      0.2,
      1,
    ]),
    tones: [],
  };
  const beat = JSON.stringify({
    timing: { bpm: 96, grid: 8, bars: 1 },
    drums: [1, 3, 2, 3, 1, 5, 4, 7],
  });
  const first = interpretReply(emptyScore(), phrase, beat).score;
  assert.equal(first.bars, 1);
  assert.equal((240 * first.bars) / first.bpm, 2.5);
  assert.deepEqual(
    first.tracks[3].map((n) => n[0]),
    [0, 2, 4, 6, 8, 10, 12, 14],
  );
  const melody = interpretReply(
    first,
    take,
    JSON.stringify({ timing: { bpm: 100, bars: 2, grid: 16 }, keys: [60, 64] }),
  ).score;
  assert.equal(melody.bpm, 96);
  assert.equal(melody.bars, 2);
  assert.equal(melody.tracks[3].length, 16);
  assert.deepEqual(
    melody.tracks[3].slice(8),
    first.tracks[3].map(([t, ...note]) => [t + 16, ...note]),
  );
  assert.equal(first.tracks[3].length, 8);
  const overdub = interpretReply(melody, phrase, beat).score;
  assert.equal(overdub.bars, 2);
  assert.deepEqual(overdub.tracks[3], melody.tracks[3]);
});

test("the model can replace a false detection and supply missing syllables, even with no pitch lock", () => {
  const timing = { bpm: 120, bars: 1, grid: 0 };
  const extra = [[0, 220, 62, 175, 0.5]];
  const raw = JSON.stringify({ timing, keys: [60, 0], extra });
  const out = interpretReply(emptyScore(), take, raw).score;
  assert.deepEqual(out.tracks[0], [
    [0, 60, 1.44, 1],
    [0.8, 62, 1.4, 0.5],
  ]);
  const noLock = { ...take, tones: [], target: "Hum" };
  const single = interpretReply(
    emptyScore(),
    noLock,
    JSON.stringify({ timing, extra }),
  ).score;
  assert.deepEqual(single.tracks[0], [[0, 62, 1.4, 0.5]]);
  for (const bad of [
    [3, 220, 2, 90, 1],
    [0, 1200, 56, 200, 1],
    [0, 100, 200, 50, 1],
    [0, 100, 63, -5, 1],
    [0, 200, 60, 125, 2],
  ])
    assert.throws(() =>
      interpretReply(
        emptyScore(),
        noLock,
        JSON.stringify({ timing, extra: [bad] }),
      ),
    );
});

test("Auto selects a dry synth without changing note timing, pads or the drum kit", () => {
  const p = demo();
  p.effects[4].reverb = 0.3;
  const synth = interpretReply(
    p,
    take,
    JSON.stringify({ synth: [58, 60], voice: 1 }),
  );
  const reference = interpretReply(p, take, JSON.stringify({ keys: [58, 60] }));
  assert.equal(synth.score.synth, 1);
  assert.deepEqual(synth.lanes, [4]);
  assert.deepEqual(synth.score.tracks[4], reference.score.tracks[0]);
  assert.deepEqual(synth.score.effects[4], dry());
  for (const i of [0, 1, 2, 3])
    assert.equal(synth.score.tracks[i], p.tracks[i]);
  const padded = interpretReply(
    p,
    { ...take, target: "Pads" },
    '{"pads":[58,60]}',
  );
  assert.deepEqual(padded.lanes, [1]);
  assert.throws(() =>
    interpretReply(p, { ...take, target: "Synth" }, '{"pads":[58,60]}'),
  );
  assert.throws(() => interpretReply(p, take, '{"synth":[58,60],"voice":3}'));
  assert.throws(() =>
    interpretReply(p, take, '{"keys":[58,60],"synth":[58,60]}'),
  );
  assert.throws(() => interpretReply(p, take, '{"keys":[58,60],"voice":1}'));
});
test("a late hit never snaps a one-bar take into an empty second bar", () => {
  const hits = [0, 500, 1000, 1500, 1970].map((t) => [t, 0.2, 1]);
  const { score } = interpretReply(
    emptyScore(),
    { ...take, hits, tones: [], durationMs: 2000 },
    JSON.stringify({
      timing: { bpm: 120, bars: 1, grid: 16 },
      drums: [1, 2, 1, 2, 3],
    }),
  );
  assert.equal(score.bars, 1);
  assert.equal(score.tracks[3].at(-1)[0], 15.76);
});

test("a spoken direction and a six-note hum share one take without singing the words", () => {
  const pitch = [54, 55, 54, 52, 52, 53, 53, 52, 52, 55, 55, 58, 60, 58, 55];
  const starts = [
    247, 560, 707, 760, 850, 920, 992, 1200, 1393, 2025, 2332, 2621, 3230, 3516,
    3831,
  ];
  const duration = [
    313, 50, 53, 90, 40, 70, 208, 40, 187, 215, 238, 499, 220, 244, 509,
  ];
  const mixed = {
    target: "Auto",
    durationMs: 4525,
    hits: [],
    tones: pitch.map((n, i) => [starts[i], n, 0.83, duration[i]]),
  };
  const raw = {
    startMs: 2025,
    timing: { bpm: 96, grid: 16, bars: 1, strength: 0.5 },
    synth: [0, 0, 0, 55, 55, 58, 0, 0, 60, 58, 55, 0, 0, 0, 0],
    voice: 2,
  };
  const play = (patch = {}) =>
    interpretReply(emptyScore(), mixed, JSON.stringify({ ...raw, ...patch }))
      .score;
  const result = play();
  assert.deepEqual(
    result.tracks[4].map((n) => n[1]),
    pitch.slice(9),
  );
  assert.equal(result.tracks[4][0][0], 0);
  assert.equal(result.synth, 2);
  assert.deepEqual(play({ synth: pitch.slice(9) }), result);
  assert.throws(() => play({ startMs: 1111 }));
  assert.throws(() => play({ synth: pitch.slice(10) }));
  assert.equal(play({ startMs: 0, synth: pitch }).tracks[4].length, 15);
});

test("snapped singing preserves connected releases, rests and deliberate chords", () => {
  const melody = {
    ...take,
    hits: [],
    durationMs: 1500,
    tones: [
      [100, 60, 1, 298],
      [398, 62, 0.9, 170],
      [568, 64, 0.8, 310],
      [1100, 67, 0.7, 300],
    ],
  };
  const play = (timing, extra) =>
    interpretReply(
      emptyScore(),
      melody,
      JSON.stringify({
        keys: [60, 62, 64, 67],
        timing: { bpm: 120, bars: 1, grid: 8, ...timing },
        extra,
      }),
    ).score.tracks[0];
  for (const strength of [0.2, 0.5, 1]) {
    const notes = play({ strength });
    for (let i = 0; i < 2; i++)
      assert.ok(Math.abs(notes[i][0] + notes[i][2] - notes[i + 1][0]) < 1e-9);
    assert.equal(notes[2][2], 2.48);
    assert.equal(notes[3][2], 2.4);
  }
  assert.deepEqual(
    play({ grid: 0 }).map((n) => n[2]),
    [2.384, 1.36, 2.48, 2.4],
  );
  assert.equal(play({}, [[0, 398, 65, 230, 0.8]])[0][2], 2.384);
});

test("a closer take keeps a breath when snapping would turn it into a chord", () => {
  const play = (length, strength) => {
    const phrase = {
      ...take,
      durationMs: 1400,
      hits: [],
      tones: [
        [0, 60, 0.7, length],
        [625, 62, 0.7, 400],
      ],
    };
    const timing = { bpm: 120, grid: 8, strength };
    return interpretReply(
      emptyScore(),
      phrase,
      JSON.stringify({ keys: [60, 62], timing }),
    ).score.tracks[0];
  };
  for (const strength of [0.5, 0.99, 1]) {
    const [first, next] = play(580, strength);
    assert.ok(first[2] < next[0]);
    assert.ok(Math.abs(first[2] / next[0] - 580 / 625) < 1e-9);
  }
  assert.equal(play(580, 0)[0][2], 580 / 125);
  assert.equal(play(400, 1)[0][2], 400 / 125);
  assert.equal(play(750, 1)[0][2], 750 / 125);
});

test("Talk admits quiet humming after a quiet lead-in without opening on room noise", () => {
  for (const rate of [16000, 44100, 48000]) {
    const gate = new PhraseGate(rate, true);
    const send = (rms) =>
      gate.push(new Float32Array(rate / 50).fill(rms), rms, 120);
    for (let i = 0; i < 50; i++) send(0.0006);
    assert.ok(!gate.active);
    for (let i = 0; i < 40; i++) send(0.00425);
    assert.ok(gate.active);
    assert.ok(gate.finish().length >= 0.8 * rate);
    const room = new PhraseGate(rate, true);
    for (let i = 0; i < 120; i++)
      room.push(new Float32Array(rate / 50), 0.005 + (i % 5) * 0.0002, 96);
    assert.ok(!room.active);
  }
});

test("timing evidence after a spoken direction gives the model the actual pulse choices", () => {
  const notes = [2025, 2332, 2621, 3230, 3516, 3831];
  const mixed = {
    ...take,
    durationMs: 4525,
    hits: [],
    tones: [
      [200, 52, 1, 340],
      [710, 53, 0.8, 780],
      ...notes.map((at, i) => [at, 55, 1, i === 2 ? 493 : 230]),
    ],
  };
  const { text: cue } = sectionCue(mixed);
  assert.match(cue, /2025ms: 6 tones.*100 BPM at grid 8/);
  assert.match(cue, /50 BPM at grid 16/);
  assert.equal(
    sectionCue({
      ...take,
      target: "Beatbox",
      hits: [
        [0, 1, 1],
        [123, 1, 1],
        [382, 1, 1],
        [540, 1, 1],
      ],
    }).text,
    undefined,
  );
  const raw = JSON.stringify({
    startMs: 2025,
    timing: { bpm: 102, bars: 1, grid: 8 },
    keys: [0, 0, 55, 55, 58, 60, 58, 55],
  });
  assert.equal(interpretReply(emptyScore(), mixed, raw).score.bpm, 102);
});

test("an isolated bar is corrected once and tiled into the session without touching other parts", () => {
  const base = demo();
  const original = interpretReply(
    base,
    take,
    JSON.stringify({
      timing: { bpm: 96, bars: 1, grid: 0 },
      synth: [59, 62],
      voice: 1,
    }),
  );
  const previous = isolate(original.score, original.lanes, original.partBars);
  assert.equal(previous.bars, 1);
  assert.equal(previous.tracks.flat().length, 2);
  assert.equal(previous.synth, 1);
  const raw = '{"adjust":{"lane":4,"notes":[2],"stretch":1.5}}';
  const fixed = interpretReply(base, take, raw, previous);
  assert.deepEqual(fixed.lanes, [4]);
  assert.equal(fixed.score.tracks[4].length, 2 * base.bars);
  assert.equal(fixed.score.synth, 1);
  for (let i = 0; i < 4; i++)
    assert.equal(fixed.score.tracks[i], base.tracks[i]);
  for (let i = 0; i < base.bars; i++) {
    const [a, b] = fixed.score.tracks[4].slice(i * 2);
    assert.deepEqual(a, original.score.tracks[4][2 * i]);
    assert.equal(b[2], previous.tracks[4][1][2] * 1.5);
    assert.equal(b[3], previous.tracks[4][1][3]);
  }
  assert.throws(() =>
    interpretReply(base, { ...take, target: "Beatbox" }, raw, previous),
  );
  assert.throws(() =>
    interpretReply(base, take, '{"edit":{"bpm":110}}', previous),
  );
  assert.throws(() => interpretReply(base, take, raw));
  assert.deepEqual(base, demo());
});

test("fast steady Talk phrases finish sooner and tolerate a missing hit", () => {
  for (const sr of [16000, 44100, 48000]) {
    const gate = new PhraseGate(sr, true);
    const block = new Float32Array(sr / 50);
    const push = (loud) => gate.push(block, loud ? 0.12 : 0, 120);
    function rhythm(intervals) {
      for (const length of intervals)
        for (let i = 0; i < length; i++) assert.equal(push(i < 4), undefined);
      for (let i = 0; i < 4; i++) assert.equal(push(true), undefined);
      let tail = 1;
      while (!push(false)) assert.ok(++tail < 50);
      return tail * 20;
    }
    assert.equal(rhythm([10, 10, 10, 10, 10, 10, 10]), 400);
    assert.equal(rhythm([12, 12, 12, 12, 12, 12, 12]), 460);
    assert.equal(rhythm([12, 12, 12, 12, 12, 24, 12]), 620);
    assert.equal(rhythm([10, 11, 14, 10, 12, 10, 12]), 620);
  }
});
