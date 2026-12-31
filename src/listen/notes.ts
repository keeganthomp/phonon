import type { Frames } from "./attacks.ts";
import { contour } from "./pitch.ts";
import { clamp, maxEvents } from "../score/score.ts";

// The middle pitch of the voiced frames in a range.
function middle(line: Float32Array, from: number, to: number) {
  const voiced = line.subarray(from, to).filter(Boolean).sort();
  return voiced[voiced.length >> 1];
}

// Pitch for every 10 ms frame, zero where unvoiced. A brief stretch one or two
// octaves, or a twelfth, from its longer neighbor means the detector locked
// onto the wrong period. Move it back instead of reading it as a leap.
function track(input: Float32Array, sr: number, frames: Frames) {
  const { active, envelope, hop, noisy } = frames;
  const pitch = contour(input, sr, noisy);
  const line = new Float32Array(envelope.length);
  const runs: Range[] = [];
  for (const i of active) {
    line[i] = pitch(i * hop);
    if (!line[i]) continue;
    const run = runs.at(-1);
    if (run && i - run[1] <= 3 && Math.abs(line[i] - line[run[1]]) < 5)
      run[1] = i;
    else runs.push([i, i]);
  }
  runs.forEach(([a, b], k) => {
    if (b - a >= 14) return;
    const center = middle(line, a, b + 1);
    let shift = 0,
      nearest = 1.5;
    for (const [run, edge] of [
      [runs[k - 1], 1],
      [runs[k + 1], 0],
    ] as const) {
      if (!run || run[1] - run[0] < b - a) continue;
      if (Math.max(a - run[1], run[0] - b) > 6) continue;
      for (const interval of [12, -12, 19, -19, 24, -24]) {
        const distance = Math.abs(center + interval - line[run[edge]]);
        if (distance >= nearest) continue;
        nearest = distance;
        shift = interval;
      }
    }
    if (shift) for (let i = a; i <= b; i++) if (line[i]) line[i] += shift;
  });
  return line;
}

// Costs for reading a pitch line as notes. A frame costs its distance from the
// held pitch, and each new note costs newNote less the evidence for a start.
const newNote = 9,
  attackCue = 9.5, // A clear restart outweighs a new note on its own.
  leapCue = 7,
  riseCue = 7,
  shortest = 5;

// Evidence that a syllable starts at each frame: the rise in level in dB,
// placed on its steepest frame, or a restart found by the attack scan.
function starts(level: Float32Array, { attacks }: Frames) {
  const at = (i: number) => level[clamp(i, 0, level.length - 1)];
  const rises = level.map((_, i) =>
    clamp(
      (at(i) + at(i + 1) + at(i + 2)) / 3 - (at(i - 1) + at(i - 2)) / 2,
      0,
      12,
    ),
  );
  const cues = rises.map((rise, i) => {
    for (let j = Math.max(0, i - 3); j <= i + 3; j++)
      if (rises[j] > rise || (j < i && rises[j] === rise)) return 0;
    return Math.min(rise, riseCue);
  });
  for (const { frame, restart } of attacks)
    if (restart) cues[frame] = attackCue;
  return cues;
}

// A run of frames that holds one pitch. Center keeps the fraction of a key.
export type Held = {
  start: number;
  end: number;
  pitch: number;
  center: number;
};
type Range = [from: number, to: number];

// Find the cheapest series of held pitches through each voiced phrase.
export function pitched(
  input: Float32Array,
  sr: number,
  frames: Frames,
): Held[] {
  const { envelope, gate } = frames;
  const line = track(input, sr, frames);
  const level = envelope.map((x) => 20 * Math.log10(Math.max(x, gate / 2)));
  const cues = starts(level, frames);
  const tones: Held[] = [];

  // A step between two level pitches. A glide or a wobble scores near zero.
  function leap(i: number) {
    const a = line[i - 4],
      b = line[i - 2],
      c = line[i + 1],
      d = line[i + 3];
    if (!a || !b || !c || !d) return 0;
    return Math.abs(c - b) - Math.abs(b - a) - Math.abs(d - c);
  }
  // A soft consonant bends the pitch, so quiet frames next to a loud vowel
  // count for less.
  function trust(i: number) {
    let loudest = level[i];
    for (let j = Math.max(0, i - 15); j <= i + 15 && j < level.length; j++)
      loudest = Math.max(loudest, level[j]);
    return clamp(1.1 - (loudest - level[i]) / 30, 0.1, 1);
  }

  function decode(from: number, to: number) {
    const voiced = line.subarray(from, to).filter(Boolean);
    const low = Math.min(...voiced);
    const states = Math.round((Math.max(...voiced) - low) * 4) + 1;
    const costs = new Float64Array(states);
    // The state before each frame, or its complement where a note starts.
    const back = new Int16Array((to - from) * states);
    let cue = 0,
      heard = 0;
    for (let i = from; i < to; i++) {
      const row = (i - from) * states;
      cue = Math.max(cue, cues[i]);
      if (!line[i]) {
        for (let s = 0; s < states; s++) back[row + s] = s;
        continue;
      }
      let best = 0;
      for (let s = 1; s < states; s++) if (costs[s] < costs[best]) best = s;
      const weight = trust(i);
      const step = heard && !line[i - 1] ? Math.abs(line[i] - heard) : leap(i);
      const evidence = weight * leapCue * clamp(2 * step - 1, 0, 1);
      const start = heard
        ? costs[best] + newNote - Math.max(cue, evidence)
        : Infinity;
      for (let s = 0; s < states; s++) {
        const distance = Math.abs(line[i] - low - s / 4);
        back[row + s] = start < costs[s] ? ~best : s;
        costs[s] =
          Math.min(costs[s], start) +
          weight * Math.min(2, distance, distance * distance);
      }
      cue = 0;
      heard = line[i];
    }
    let state = costs.indexOf(Math.min(...costs)),
      end = to;
    const notes: Range[] = [];
    for (let i = to - 1; i > from; i--) {
      state = back[(i - from) * states + state];
      if (state >= 0) continue;
      state = ~state;
      notes.unshift([i, end]);
      end = i;
    }
    notes.unshift([from, end]);
    return notes;
  }

  // An attack beside a pitch change can split off a sliver of the same note.
  function join(notes: Range[]) {
    for (let k = 0; k < notes.length; k++) {
      const [a, b] = notes[k];
      if (b - a >= shortest) continue;
      const matches = (note?: Range) =>
        note && Math.abs(middle(line, ...note) - middle(line, a, b)) < 0.5;
      if (matches(notes[k + 1])) notes[k + 1][0] = a;
      else if (matches(notes[k - 1])) notes[k - 1][1] = b;
      else continue;
      notes.splice(k--, 1);
    }
    return notes;
  }

  function read(from: number, to: number) {
    // The first note of a take keeps its scoop. Count it from the attack.
    let first = !tones.length;
    for (const [a, b] of join(decode(from, to))) {
      const voiced = line.subarray(a, b).filter(Boolean);
      const size = voiced.length;
      if (size < shortest) continue;
      // Give the entrance of a phrase 30 ms to settle.
      const pitches = (a === from && size >= 12 ? voiced.subarray(3) : voiced)
        .slice()
        .sort();
      const quarter = pitches.length >> 2;
      const inner = pitches.subarray(quarter, pitches.length - quarter);
      // A brief sweep without a stable center is not a separate tone.
      if (inner[inner.length - 1] - inner[0] > 2) continue;
      // Average a short note, which can hold less than one vibrato cycle.
      const center =
        pitches.length < 25
          ? inner.reduce((sum, x) => sum + x) / inner.length
          : pitches[pitches.length >> 1];
      let last = b - 1;
      while (!line[last]) last--;
      tones.push({
        start: first && a - from <= 12 ? from : a,
        end: last,
        pitch: Math.round(center),
        center,
      });
      first = false;
    }
  }

  // Bridge brief losses of pitch lock. A longer gap ends the phrase.
  let from = -1,
    last = -1;
  for (let i = 0; i <= line.length && tones.length < maxEvents; i++) {
    if (from >= 0 && (i === line.length || i - last > 5)) {
      if (last - from >= 3) read(from, last + 1);
      from = -1;
    }
    if (!line[i]) continue;
    if (from < 0) from = i;
    last = i;
  }
  return tones.slice(0, maxEvents);
}
