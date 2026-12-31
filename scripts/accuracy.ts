// Repeatable local check with known answers. No recordings, keys or network.
import { interpretReply } from "../src/model/performance.ts";
import { measure, type Tone } from "../src/listen/listen.ts";
import { emptyScore, toMs, toSteps } from "../src/score/score.ts";
import type { Phrase } from "../src/model/take.ts";
import { timingReference } from "../src/listen/timing.ts";
import { tunedTones } from "../src/listen/tuning.ts";

const rate = 16000;

type Random = ReturnType<typeof random>;
type Sung = { ms: number; pitch: number; cents: number };

function random(seed: number) {
  const uniform = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const normal = () =>
    Math.sqrt(-2 * Math.log(uniform() + 1e-12)) *
    Math.cos(2 * Math.PI * uniform());
  return { uniform, normal };
}

// A plain voice: a few harmonics, delayed vibrato and soft syllable edges.
// Cents gives each note's offset from its key.
function sing(notes: Sung[], { normal }: Random) {
  const last = notes.at(-1)!;
  const samples = new Float32Array(((last.ms + 600) * rate) / 1000);
  for (const { ms, pitch, cents } of notes) {
    const from = Math.round((ms * rate) / 1000);
    const count = 0.27 * rate;
    let phase = 0;
    for (let i = 0; i < count; i++) {
      const t = i / rate;
      const vibrato =
        0.3 * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, 4 * t);
      const midi = pitch + cents / 100 + vibrato;
      phase += (2 * Math.PI * 440 * 2 ** ((midi - 69) / 12)) / rate;
      const edge = Math.min(1, t / 0.025, (count - i) / rate / 0.04);
      samples[from + i] =
        0.15 *
        edge *
        (Math.sin(phase) +
          0.5 * Math.sin(2 * phase) +
          0.2 * Math.sin(3 * phase));
    }
  }
  for (let i = 0; i < samples.length; i++) samples[i] += 0.001 * normal();
  return samples;
}

// Scores the drift-corrected reading, offered beside the nearest keys.
function pitchScore(offset: (place: number, rng: Random) => number) {
  const rng = random(11);
  let right = 0,
    total = 0;
  for (let take = 0; take < 40; take++) {
    const notes = Array.from({ length: 12 }, (_, i) => ({
      ms: 200 + 320 * i,
      pitch: 50 + Math.floor(rng.uniform() * 13),
      cents: offset(i / 11, rng),
    }));
    const tones = tunedTones(measure(sing(notes, rng), rate, 96));
    for (const { ms, pitch } of notes)
      if (tones.some((t) => t[1] === pitch && Math.abs(t[0] - ms) <= 50))
        right++;
    total += notes.length;
  }
  return right / total;
}

// Quarter notes with ±15 ms of human timing. A half or double tempo keeps the
// rhythm intact. Any other ratio puts the notes on the wrong grid.
function tempoScore() {
  const { normal } = random(3);
  const score = { exact: 0, octave: 0, dotted: 0, total: 0 };
  for (let bpm = 66; bpm <= 168; bpm += 2)
    for (let take = 0; take < 3; take++) {
      const tones = Array.from({ length: 8 }, (_, i): Tone => [
        Math.round(200 + (i * 60000) / bpm + 15 * normal()),
        60,
        0.8,
        400,
      ]);
      const ratio = timingReference(tones, []).guide!.bpm / bpm;
      const near = (x: number) => Math.abs(ratio / x - 1) < 0.05;
      score.total++;
      if (near(1)) score.exact++;
      else if (near(0.5) || near(2)) score.octave++;
      else score.dotted++;
    }
  return score;
}

// Enter on every beat of a two-bar loop. The reply starts at step zero, as a
// model does when it only hears the phrase.
function entranceScore() {
  const { normal } = random(5);
  const base = emptyScore();
  base.bpm = 100;
  base.bars = 2;
  base.tracks[3] = [[0, 1, 1]];
  const beat = toMs(4, base.bpm);
  const score = { locked: 0, total: 0 };
  for (let step = 0; step < 32; step += 4) {
    const tones = [0, 1, 2, 3].map((i): Tone => [
      Math.round(120 + i * beat + 12 * normal()),
      60 + i,
      0.8,
      400,
    ]);
    const take: Phrase = {
      target: "Auto",
      shape: true,
      durationMs: 3000,
      hits: [],
      tones,
    };
    const raw = JSON.stringify({
      lead: 0,
      bpm: base.bpm,
      bars: 1,
      tracks: { 0: [0, 4, 8, 12].map((at, i) => [at, 60 + i, 3, 0.8]) },
    });
    const clock = step - toSteps(120, base.bpm);
    const result = interpretReply(base, take, raw, undefined, false, clock);
    if (!("score" in result)) throw Error("Expected notes.");
    const [at] = result.score.tracks[0].find((n) => n[1] === 60)!;
    score.total++;
    if (at % 16 === step % 16) score.locked++;
  }
  return score;
}

export function evaluate() {
  return {
    tempo: tempoScore(),
    pitch: {
      steady: pitchScore(() => 0),
      offset: pitchScore((_, { normal }) => 30 + 15 * normal()),
      wobble: pitchScore((_, { normal }) => 25 * normal()),
      drift: pitchScore((t) => -100 * t),
    },
    entrance: entranceScore(),
  };
}

if (import.meta.main) console.log(JSON.stringify(evaluate(), null, 2));
