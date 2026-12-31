import assert from "node:assert/strict";
import test from "node:test";
import { maxMidiBytes, readMidi, writeMidi } from "../src/score/midi.ts";
import { emptyScore } from "../src/score/score.ts";

// Hand-encoded SMF fixtures, independent of the writer. Defaults to 96 PPQ.
const hex = (bytes) => Buffer.from(bytes.replace(/\s/g, ""), "hex");
function file(tracks, format = tracks.length === 1 ? 0 : 1, division = 96) {
  const header = Buffer.from([
    0,
    format,
    0,
    tracks.length,
    division >> 8,
    division,
  ]);
  function chunk(id, bytes) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([Buffer.from(id), length, bytes]);
  }
  return Buffer.concat([
    chunk("MThd", header),
    ...tracks.map((track) => chunk("MTrk", hex(track))),
  ]);
}
const end = "00 ff2f00";
const note = "00 90 3c 7f 18 80 3c 00 ";

test("type 1 conductor, program, off before retrigger and trailing rests at 960 PPQ", () => {
  const score = { ...emptyScore(), bars: 1, bpm: 120 };
  score.tracks[0] = [
    [1, 60, 1, 64 / 127],
    [0, 60, 4],
  ];
  const before = structuredClone(score);
  const midi = writeMidi(score);
  assert.deepEqual(score, before);
  assert.deepEqual(
    Buffer.from(midi),
    file(
      [
        "00 ff5103 07a120 00 ff5804 04021808 9e00 ff2f00",
        "00 ff0304 4b657973 00 c000 00 903c7f 8170 803c00 00 903c40 8170 803c00 9a20 ff2f00",
      ],
      1,
      960,
    ),
  );
  assert.deepEqual(readMidi(midi).tracks[0], [
    [0, 60, 1, 1],
    [1, 60, 1, 64 / 127],
  ]);
});

test("all five lanes round-trip with chords, kit, accents and instrument variants", () => {
  for (const variant of [0, 1, 2]) {
    const score = {
      ...emptyScore(),
      bpm: [40, 132.5, 220][variant],
      style: variant,
      synth: variant,
    };
    score.tracks = [
      [
        [1 / 3, 64, 2, 45 / 127],
        [1 / 3, 60, 4, 1],
      ],
      [[0, 108, 128, 1]],
      [[3, 21, 0.1, 1 / 127]],
      Array.from({ length: 7 }, (_, i) => [i, i + 1, 1, (i + 1) / 127]),
      [[127.5, 73, 0.5, 1]],
    ];
    assert.deepEqual(readMidi(writeMidi(score)), score);
  }
});

test("rounds fractional timing independently, clips to loop end, keeps muted parts", () => {
  const score = { ...emptyScore(), bars: 2 };
  score.levels[0] = 0;
  score.effects[0].reverb = 0.6;
  score.tracks[0] = [
    [0.1234, 65, 1.2345, 0.0001],
    [31, 64, 8],
  ];
  const copy = readMidi(writeMidi(score));
  assert.deepEqual(copy.tracks[0], [
    [30 / 240, 65, 296 / 240, 1 / 127],
    [31, 64, 1, 1],
  ]);
  assert.deepEqual(copy.effects, emptyScore().effects);
  assert.deepEqual(copy.levels, emptyScore().levels);
});

test("type 0 handles running status, zero velocity offs, pedal retriggers and channel 10", () => {
  const score = readMidi(
    file([
      "00 c2 21 00 b2 40 7f 00 92 24 30 00 2b 40 18 24 00 00 2b 00 " +
        "18 92 24 7f 18 82 24 40 18 b2 40 00 00 99 23 70 01 23 00 " +
        end,
    ]),
  );
  assert.equal(score.bpm, 120);
  assert.equal(score.bars, 1);
  assert.deepEqual(score.tracks[2], [
    [0, 36, 2, 48 / 127],
    [0, 43, 4, 64 / 127],
    [2, 36, 2, 1],
  ]);
  assert.deepEqual(score.tracks[3], [[4, 1, 0.1, 112 / 127]]);
});

test("type 1 uses instrument names without programs and merges separate drum rows", () => {
  const title = (name) =>
    "00 ff03 " +
    Buffer.from([name.length, ...Buffer.from(name)]).toString("hex");
  const score = readMidi(
    file([
      "00 ff5103 0f4240 8600 ff2f00",
      title("Pads") + note + end,
      title("Pluck") + note + end,
      title("Bells") + note + end,
      title("Bass") + note + end,
      "18 99 26 7f 18 89 26 00 " + end,
      "00 99 24 7f 18 99 24 00 " + end,
    ]),
  );
  assert.equal(score.bars, 2);
  assert.equal(score.bpm, 60);
  assert.equal(score.synth, 1);
  assert.equal(score.style, 2);
  for (const lane of [0, 1, 2, 4])
    assert.deepEqual(score.tracks[lane], [[0, 60, 1, 1]]);
  assert.deepEqual(score.tracks[3], [
    [0, 1, 1, 1],
    [1, 2, 1, 1],
  ]);
});

test("unsupported music is reported without dropping notes or changing tempo", () => {
  const one = note + end;
  for (const [bytes, reason] of [
    [file([one], 2), /format 0 or 1/],
    [file([one], 0, 0xe728), /ticks per quarter/],
    [file([end]), /no notes/],
    [file(["00 ff5804 03021808 " + one]), /4\/4/],
    [
      file(["00 ff5103 0f4240 " + note + "00 ff5103 07a120 " + end]),
      /one tempo/,
    ],
    [file(["00 ff5103 1e8480 " + one]), /40 and 220/],
    [file(["9801 ff2f00"]), /eight bars/],
    [file(["00 c0 70 " + one]), /melodic/],
    [file([note + "00 c0 21 " + end]), /one MIDI program/],
    [file([one, one]), /Merge the Keys/],
    [file(["00 99 31 7f 18 99 31 00 " + end]), /Drum key 49/],
    [file(["00 90 3c 7f " + one]), /overlapping/],
    [file(["00 e0 01 40 " + one]), /pitch bends/],
    [file([note.repeat(129) + end], 0, 480), /128 MIDI notes/],
    [file(["00 b0 01 01 ".repeat(16384) + end]), /automation/],
    [file(Array(65).fill(one)), /only the MIDI parts/],
    [new Uint8Array(maxMidiBytes + 1), /1 MB/],
  ])
    assert.throws(() => readMidi(bytes), reason);
  const score = emptyScore();
  assert.throws(() => writeMidi(score), /Add notes/);
  score.tracks[0] = [
    [0, 60, 1],
    [0.0001, 60, 1],
  ];
  assert.throws(() => writeMidi(score), /one MIDI tick/);
});

test("malformed chunks, running status, VLQs and unpaired notes fail cleanly", () => {
  const valid = file([note + end]);
  for (let n = 0; n < valid.length; n++)
    assert.throws(() => readMidi(valid.subarray(0, n)), /malformed/);
  for (const track of [
    note,
    end + note,
    "00 3c 7f " + end,
    "00 90 3c 80 " + end,
    note + "00 ff0100 00 3c 7f " + end,
    "00 90 3c 7f " + end,
    "00 80 3c 00 " + end,
    "8080808000 ff2f00",
    "00 ff01 ffffff7f",
    "00 ff5102 1234 " + end,
  ])
    assert.throws(() => readMidi(file([track])), /malformed/);
});
