import { arrange } from "../score/patch.ts";
import {
  activeLanes,
  barSteps,
  byTime,
  draft,
  drumLane,
  dry,
  emptyScore,
  hasMusic,
  maxEvents,
  names,
  steps,
  synthLane,
  type Note,
  type Score,
} from "../score/score.ts";
import { chordSteps, harmonize, type Chord, type Harmony } from "./harmony.ts";
import { drums, feels, hits, type Feel } from "./patterns.ts";

// Writes the rest of the band around whatever the loop has: chords that fit
// the tune, a bass, a beat and a sparkle on top. Parts already there are
// never touched, and the same loop always gets the same band.
export type Band = {
  score: Score;
  // The tracks that joined.
  lanes: number[];
  key: string;
};
const bassLane = 2;
const pluck = 1;

// A short loop needs room for chords to move under it.
function roomier(score: Score): Score {
  const { bars } = score;
  const next = draft(score);
  next.bars = bars < 3 ? 4 : bars;
  const passes = next.bars / bars;
  if (score.tracks.some((notes) => notes.length * passes > maxEvents))
    return score;
  return arrange(score, next);
}

// How far offbeats lean in the music so far, from 0 (straight) to 1 step.
function lean({ tracks }: Score) {
  const offbeats = tracks.flat().map(([at]) => (at % 4) - 2);
  const late = offbeats
    .filter((by) => by > 0.1 && by < 0.9)
    .sort((a, b) => a - b);
  const straight = offbeats.filter((by) => Math.abs(by) < 0.1).length;
  return late.length > 2 && late.length > straight ? late[late.length >> 1] : 0;
}

// Delay a step the way the offbeats are, with the sixteenths between shared out.
function swung(at: number, by: number) {
  const beat = Math.floor(at / 4) * 4,
    step = at - beat;
  const shift = step <= 2 ? (step * by) / 2 : ((4 - step) * by) / 2;
  return Math.round((at + shift) * 1000) / 1000;
}

// Spread a chord around middle C, with its inner voice dropped an octave for
// air. Choose the spread that moves the least from the one before.
function voice(tones: number[], center: number, previous?: number[]) {
  const spreads = tones.flatMap((bottom) =>
    [-12, 0].map((octave) => {
      const low = center - 6 + octave + ((bottom - center + 6 + 120) % 12);
      const close = tones
        .map((tone) => low + ((tone - bottom + 12) % 12))
        .sort((a, b) => a - b);
      close[close.length - 2] -= 12;
      return close.sort((a, b) => a - b);
    }),
  );
  const mean = (notes: number[]) =>
    notes.reduce((sum, pitch) => sum + pitch, 0) / notes.length;
  const cost = (notes: number[]) => {
    const travel = previous
      ? notes.reduce(
          (sum, pitch) =>
            sum + Math.min(...previous.map((p) => Math.abs(p - pitch))),
          0,
        )
      : 0;
    return travel + Math.abs(mean(notes) - center);
  };
  return spreads.sort((a, b) => cost(a) - cost(b))[0];
}

// Leave out the seventh where it would rub against a note of the tune.
function clear(chord: Chord, at: number, tune: Note[]) {
  const seventh = chord.tones[3];
  const rubs = tune.some(([from, pitch, length]) => {
    const apart = (((pitch - seventh) % 12) + 12) % 12;
    return (
      (apart === 1 || apart === 11) &&
      from < at + chordSteps &&
      from + length > at
    );
  });
  return rubs ? chord.tones.slice(0, 3) : chord.tones;
}

type Plan = {
  score: Score;
  feel: Feel;
  harmony: Harmony;
  // The notes the band has to leave room for.
  tune: Note[];
  swing: number;
};
const chordAt = ({ harmony }: Plan, at: number) =>
  harmony.chords[Math.floor(at / chordSteps)];
const bars = ({ score }: Plan) =>
  Array.from({ length: score.bars }, (_, i) => i * barSteps);

// Runs of the same chord, with their voicings.
function voicings(plan: Plan, center: number) {
  const { chords } = plan.harmony;
  const held: { at: number; length: number; pitches: number[] }[] = [];
  chords.forEach((chord, i) => {
    const at = i * chordSteps;
    if (i % 2 && chord === chords[i - 1]) {
      held.at(-1)!.length += chordSteps;
      return;
    }
    const pitches = voice(
      clear(chord, at, plan.tune),
      center,
      held.at(-1)?.pitches,
    );
    held.push({ at, length: chordSteps, pitches });
  });
  return held;
}

const pads = (plan: Plan) =>
  voicings(plan, 62).flatMap(({ at, length, pitches }) =>
    pitches.map((pitch, i): Note => [at, pitch, length - 0.3, 0.48 - 0.02 * i]),
  );

function keys(plan: Plan) {
  const chords = voicings(plan, 66);
  const strikes = bars(plan).flatMap((bar) =>
    hits(plan.feel.keys).map(({ step, accent }) => ({
      at: bar + step,
      accent,
    })),
  );
  return strikes.flatMap(({ at, accent }, i) => {
    const { pitches } = chords.findLast((chord) => chord.at <= at)!;
    const next = strikes[i + 1]?.at ?? steps(plan.score);
    const length = Math.min(next - at - 0.2, 3.5);
    return pitches.map((pitch): Note => [at, pitch, length, 0.66 * accent]);
  });
}

// Stay around the low E, where small speakers still hear the line move.
function bass(plan: Plan) {
  const low = 33;
  return bars(plan).flatMap((bar) =>
    plan.feel.bass.map(([step, length, up, accent]): Note => {
      const { root } = chordAt(plan, bar + step);
      return [bar + step, low + ((root - low + 120) % 12) + up, length, accent];
    }),
  );
}

function beat({ score, feel }: Plan) {
  const bar = drums(feel.drums);
  const end = steps(score),
    turn = barSteps - 4;
  return Array.from({ length: score.bars }, (_, i) =>
    bar
      .filter(([at]) => i < score.bars - 1 || at < turn)
      .map(([at, ...rest]): Note => [at + i * barSteps, ...rest]),
  )
    .flat()
    .concat(
      drums(feel.turn).map(([at, ...rest]): Note => [end - 4 + at, ...rest]),
    );
}

// Climb through the chord in the gaps of the tune, never on top of it.
function sparkle(plan: Plan) {
  const top = 72;
  let rung = 0;
  return bars(plan).flatMap((bar) =>
    hits(plan.feel.synth).flatMap(({ step, accent }): Note[] => {
      const at = bar + step;
      if (plan.tune.some(([from]) => Math.abs(from - at) < 0.8)) return [];
      const tones = clear(
        chordAt(plan, at),
        Math.floor(at / chordSteps) * chordSteps,
        plan.tune,
      );
      const ladder = tones
        .map((tone) => top + ((tone - top + 120) % 12))
        .sort((a, b) => a - b);
      const pitch = ladder[rung++ % ladder.length];
      return [[at, pitch, 0.9, 0.75 * accent]];
    }),
  );
}

// A long loop can ask for more notes than a track holds. Let the quietest go.
function thinned(notes: Note[]): Note[] {
  if (notes.length <= maxEvents) return notes;
  const quietest = Math.min(...notes.map(([, , , accent = 1]) => accent));
  return thinned(notes.filter(([, , , accent = 1]) => accent > quietest));
}

const writers = [keys, pads, bass, beat, sparkle];

// Tracks the band can fill.
export const openLanes = ({ tracks }: Score) =>
  names.flatMap((_, i) => (tracks[i].length ? [] : [i]));
// The most empty tracks in a row, top to bottom.
export const longestGap = (score: Score) =>
  openLanes(score)
    .reduce<number[][]>((runs, lane) => {
      const run = runs.at(-1);
      if (run?.at(-1) === lane - 1) run.push(lane);
      else runs.push([lane]);
      return runs;
    }, [])
    .reduce(
      (longest, run) => (run.length > longest.length ? run : longest),
      [],
    );
export const needsBand = (score: Score) =>
  hasMusic(score) && longestGap(score).length > 1;

// Each take after the first changes the feel, and every other one the chords.
export function joinBand(base: Score, take = 0): Band {
  const lanes = openLanes(base);
  const score = draft(roomier(base));
  const first = harmonize(score);
  const choices = feels(score.bpm);
  const swing = lean(score);
  const plan: Plan = {
    score,
    feel: choices[take % choices.length],
    harmony: take % 2 ? harmonize(score, first.chords) : first,
    tune: activeLanes(score)
      .filter((lane) => lane !== drumLane && lane !== bassLane)
      .flatMap((lane) => score.tracks[lane]),
    swing,
  };
  const { levels } = emptyScore();
  for (const lane of lanes) {
    score.tracks[lane] = thinned(writers[lane](plan))
      .map(([at, ...rest]): Note => [swung(at, swing), ...rest])
      .sort(byTime);
    score.effects[lane] = dry();
    score.levels[lane] ||= levels[lane];
  }
  if (lanes.includes(synthLane)) score.synth = pluck;
  return { score: arrange(base, score), lanes, key: plan.harmony.key };
}

// What a drummer plays to bring everyone in: up to two beats before the drop.
export function countIn(from: number, to: number): Note[] {
  const fill = drums({ 2: "....o.xx", 3: "x.o.....", 6: "....x.oX" });
  return fill
    .map(([at, ...rest]): Note => [to - 8 + at, ...rest])
    .filter(([at]) => at >= from);
}
