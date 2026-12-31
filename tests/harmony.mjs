import assert from "node:assert/strict";
import test from "node:test";
import { expandGuide, recordingContext } from "../server/guide.ts";
import { harmonyCue } from "../src/listen/harmony.ts";
import { emptyScore, validate } from "../src/score/score.ts";

const take = {
  target: "Auto",
  shape: true,
  durationMs: 1600,
  hits: [],
  tones: [
    [0, 86, 0.1, 32],
    [100, 57, 0.7, 200],
    [400, 60, 1, 240],
    [700, 64, 0.6, 200],
    [1000, 69, 0.7, 260],
  ],
};

test("tonal evidence combines octaves and ignores weak spikes, leaving note choices to the model", () => {
  const input = { take, score: emptyScore() };
  const before = structuredClone(input);
  const { cue, guide } = recordingContext(input);
  assert.match(cue, /Take \(A3–A4\): A C E\./);
  assert.doesNotMatch(cue, /Loop by bar|Loop:|major|minor/);
  assert.deepEqual(input, before);
  const notes = [57, 61, 64, 68];
  const result = expandGuide({ lead: 4, synth: 1, guide: notes }, guide);
  assert.deepEqual(
    result.tracks[4].map((row) => row[1]),
    notes,
  );
  assert.deepEqual(Object.keys(result.tracks), ["4"]);
  assert.equal(result.synth, 1);
});

test("audible harmony follows bar lines, dynamics and rests, excluding drums and muted tracks", () => {
  const score = emptyScore();
  score.bars = 4;
  score.tracks[0] = [
    [0, 64, 16, 0.25],
    [48, 66, 128],
  ];
  score.tracks[1] = [[0, 61, 64]];
  score.levels[1] = 0;
  score.tracks[2] = [[8, 36, 16]];
  score.tracks[3] = [[32, 1, 1]];
  score.tracks[4] = [[16, 55, 16]];
  const { cue } = recordingContext({ take, score: validate(score) });
  assert.match(cue, /Loop by bar: C E \| G C \| – \| F♯\./);
});

test("repeated harmony is compact and silence adds no key hints", () => {
  const score = emptyScore();
  score.tracks[1] = [
    [0, 69, 128],
    [0, 60, 128],
  ];
  assert.match(harmonyCue(take.tones, score), /Loop: A C\.$/);
  assert.equal(harmonyCue([]), "");
  assert.equal(harmonyCue([take.tones[0]], score), "");
  const dense = Array.from({ length: 128 }, (_, i) => [
    i,
    50 + (i % 12),
    1,
    120,
  ]);
  score.tracks[1] = dense.map(([i, pitch]) => [i, pitch, 1]);
  assert.ok(harmonyCue(dense, validate(score)).length < 200);
  assert.match(harmonyCue(dense.slice(0, 12)), /mixed\.$/);
});

test("drums, corrections and recordings without a pitched guide skip harmony cues", () => {
  const hits = take.tones.map(([at]) => [at, 0.4, 1]);
  for (const input of [
    { take: { ...take, target: "Beatbox", hits } },
    { take, correction: "Make it darker" },
    { take: { ...take, tones: take.tones.slice(0, 3) } },
    { take: { ...take, shape: false } },
  ])
    assert.doesNotMatch(
      recordingContext({ score: emptyScore(), ...input }).cue ?? "",
      /Prominent pitches/,
    );
});
