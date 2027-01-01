import {
  barSteps,
  pitchedLanes,
  pitches,
  steps,
  type Score,
} from "../score/score.ts";

// Finds the chords a tune asks for. Every key is tried over the whole loop,
// and the winner is the progression that suits the notes and moves well.
export type Chord = {
  root: number;
  // Root, third, fifth and seventh, as pitch classes.
  tones: number[];
  minor: boolean;
};
export type Harmony = {
  // One chord for each half bar.
  chords: Chord[];
  key: string;
};

export const chordSteps = barSteps / 2;
const bassLane = 2;

type Degree = {
  // Semitones above the key.
  at: number;
  minor?: boolean;
  seventh: number;
  // Degrees this chord likes to move to.
  next: number[];
};
type Mode = {
  name: string;
  scale: number[];
  // How much each semitone of the key is felt to belong, from Krumhansl and
  // Kessler's listening tests.
  profile: number[];
  degrees: Degree[];
  // Four-bar turns everybody knows, as indexes into the degrees.
  turns: number[][];
};
const modes: Mode[] = [
  {
    name: "major",
    scale: [0, 2, 4, 5, 7, 9, 11],
    profile: [
      6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
    ],
    turns: [
      [0, 4, 5, 3],
      [0, 5, 3, 4],
      [0, 2, 3, 4],
      [0, 3, 5, 4],
      [0, 5, 1, 4],
      [5, 3, 0, 4],
      [3, 4, 5, 0],
    ],
    degrees: [
      { at: 0, seventh: 11, next: [5, 7, 9] },
      { at: 2, minor: true, seventh: 10, next: [7, 5] },
      { at: 4, minor: true, seventh: 10, next: [9, 5] },
      { at: 5, seventh: 11, next: [0, 7, 2] },
      { at: 7, seventh: 10, next: [0, 9] },
      { at: 9, minor: true, seventh: 10, next: [5, 2, 7] },
    ],
  },
  {
    name: "minor",
    scale: [0, 2, 3, 5, 7, 8, 10],
    profile: [
      6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
    ],
    turns: [
      [0, 5, 1, 6],
      [0, 6, 5, 6],
      [0, 2, 5, 6],
      [0, 5, 2, 4],
      [0, 1, 6, 5],
      [5, 6, 0, 0],
      [0, 3, 5, 2],
    ],
    degrees: [
      { at: 0, minor: true, seventh: 10, next: [8, 10, 5, 3] },
      { at: 3, seventh: 11, next: [10, 8] },
      { at: 5, minor: true, seventh: 10, next: [0, 10, 7] },
      { at: 7, minor: true, seventh: 10, next: [8, 5] },
      { at: 7, seventh: 10, next: [0] },
      { at: 8, seventh: 11, next: [10, 3, 5] },
      { at: 10, seventh: 10, next: [0, 8, 3] },
    ],
  },
];

const wrap = (pitch: number) => ((pitch % 12) + 12) % 12;

function build(key: number, { at, minor = false, seventh }: Degree): Chord {
  const root = wrap(key + at);
  const tones = [0, minor ? 3 : 4, 7, seventh].map((up) => wrap(root + up));
  return { root, tones, minor };
}

// How long each pitch class sounds in each half bar, from 0 to 1 in all.
// Notes on the beat say more about the chord than notes between them.
type Evidence = { tune: number[]; bass: number[] };
function listen(score: Score): Evidence[] {
  const end = steps(score);
  const halves = Array.from({ length: end / chordSteps }, () => ({
    tune: Array<number>(12).fill(0),
    bass: Array<number>(12).fill(0),
  }));
  for (const lane of pitchedLanes) {
    const part = lane === bassLane ? "bass" : "tune";
    for (const [at, pitch, length, velocity = 1] of score.tracks[lane]) {
      const weight = velocity * (Math.round(at) % 4 ? 0.7 : 1);
      const stop = Math.min(end, at + length);
      for (let i = Math.floor(at / chordSteps); i * chordSteps < stop; i++) {
        const from = Math.max(at, i * chordSteps);
        const to = Math.min(stop, (i + 1) * chordSteps);
        halves[i][part][wrap(pitch)] += ((to - from) * weight) / chordSteps;
      }
    }
  }
  for (const half of halves)
    for (const part of [half.tune, half.bass]) {
      const total = part.reduce((sum, x) => sum + x, 0);
      if (total > 1) part.forEach((x, i) => (part[i] = x / total));
    }
  return halves;
}

// How well a chord carries the notes sung over it. A note a semitone above a
// chord tone grinds against it, and one outside the key does worse.
function fit({ tune, bass }: Evidence, { tones }: Chord, scale: number[]) {
  const [root, third, fifth, seventh] = tones;
  const color = (pitch: number) => {
    if (pitch === root || pitch === third) return 1;
    if (pitch === fifth) return 0.8;
    if (!scale.includes(pitch)) return -1.2;
    if (pitch === seventh) return 0.35;
    return tones.slice(0, 3).includes(wrap(pitch - 1)) ? -0.9 : 0;
  };
  const floor = (pitch: number) =>
    pitch === root ? 1.4 : pitch === fifth ? 0.5 : pitch === third ? 0.4 : -0.4;
  return tune.reduce(
    (sum, x, pitch) =>
      sum + (x && x * color(pitch)) + bass[pitch] * floor(pitch),
    0,
  );
}

// What it costs to move between two chords. Holding one through a bar is free,
// so a chord changes inside a bar only when the tune insists.
function move(from: Degree, to: Degree, half: number) {
  const same = from === to;
  if (half % 2) return same ? 0 : -0.7;
  if (same) return -0.45;
  return from.next.includes(to.at) ? 0.1 : -0.35;
}

// A loop that starts on its home chord feels settled from the first bar.
const settled = 0.6;

type Path = { score: number; path: number[] };
const better = (a: Path, b: Path) => (b.score > a.score ? b : a);

// The best free path through the degrees. The last chord leads to the first.
function wander(fits: number[][], degrees: Degree[]): Path {
  let best: Path = { score: -Infinity, path: [] };
  degrees.forEach((first, start) => {
    let paths = degrees.map((_, i): Path => ({
      score: i === start ? fits[0][i] + (first.at ? 0 : settled) : -Infinity,
      path: [i],
    }));
    for (let half = 1; half < fits.length; half++)
      paths = degrees.map((to, i) => {
        const options = paths.map(
          ({ score }, j) => score + move(degrees[j], to, half),
        );
        const from = options.indexOf(Math.max(...options));
        return {
          score: options[from] + fits[half][i],
          path: [...paths[from].path, i],
        };
      });
    paths.forEach(({ score, path }, i) => {
      best = better(best, { score: score + move(degrees[i], first, 0), path });
    });
  });
  return best;
}

// A turn everybody knows wins over a free path that fits about as well.
const familiar = 0.6;
function known(fits: number[][], { turns, degrees }: Mode): Path {
  return turns
    .map((turn): Path => {
      const path = fits.map((_, half) => turn[(half >> 1) % turn.length]);
      const score = fits.reduce((sum, row, half) => sum + row[path[half]], 0);
      return {
        score:
          score +
          (familiar * fits.length) / 2 +
          (degrees[turn[0]].at ? 0 : settled),
        path,
      };
    })
    .reduce(better);
}

// The best loop of chords in one key.
function progression(
  halves: Evidence[],
  key: number,
  mode: Mode,
  avoid?: Chord[],
) {
  const { scale, degrees } = mode;
  const notes = scale.map((up) => wrap(key + up));
  const chords = degrees.map((degree) => build(key, degree));
  const fits = halves.map((half, i) =>
    chords.map(
      (chord) =>
        2 * fit(half, chord, notes) -
        (avoid?.[i].root === chord.root ? 0.5 : 0),
    ),
  );
  const free = wander(fits, degrees);
  const { score, path } =
    halves.length % 8 ? free : better(free, known(fits, mode));
  return { score, chords: path.map((i) => chords[i]) };
}

// How closely the notes of the whole loop match a key, from -1 to 1.
function belongs(halves: Evidence[], key: number, { profile }: Mode) {
  const heard = profile.map((_, up) =>
    halves.reduce((sum, { tune, bass }) => {
      const pitch = wrap(key + up);
      return sum + tune[pitch] + bass[pitch];
    }, 0),
  );
  const center = (list: number[]) => {
    const mean = list.reduce((sum, x) => sum + x, 0) / list.length;
    return list.map((x) => x - mean);
  };
  const a = center(heard),
    b = center(profile);
  const dot = (x: number[], y: number[]) =>
    x.reduce((sum, value, i) => sum + value * y[i], 0);
  return dot(a, b) / (Math.sqrt(dot(a, a) * dot(b, b)) || 1);
}

// Name a root the way it is usually written: E♭, but C♯ minor.
const flats: Record<number, string> = { 1: "D♭", 3: "E♭", 8: "A♭", 10: "B♭" };
const sharpMinors = [1, 8];
const spell = (root: number, minor: boolean) =>
  (minor && sharpMinors.includes(root) ? undefined : flats[root]) ??
  pitches[root];

// Without a tune, any key will do. This one sits well on every instrument.
const home = 9;

// Pass the chords of an earlier answer to hear the tune in another light.
export function harmonize(score: Score, avoid?: Chord[]): Harmony {
  const halves = listen(score);
  let best = { score: -Infinity, chords: [] as Chord[] },
    name = "";
  for (let key = 0; key < 12; key++)
    for (const mode of modes) {
      const found = progression(halves, key, mode, avoid);
      found.score += 2.5 * belongs(halves, key, mode);
      if (key === home && mode.name === "minor") found.score += 0.01;
      if (found.score <= best.score) continue;
      best = found;
      name = spell(key, mode.name === "minor") + " " + mode.name;
    }
  return { chords: best.chords, key: name };
}

const qualities = [
  { name: "", tones: [0, 4, 7] },
  { name: "m", tones: [0, 3, 7] },
  { name: "maj7", tones: [0, 4, 7, 11] },
  { name: "7", tones: [0, 4, 7, 10] },
  { name: "m7", tones: [0, 3, 7, 10] },
];

// Name the chord held through a half bar, when one part plays a plain one.
function nameChord({ tracks, levels }: Score, from: number) {
  for (const lane of pitchedLanes) {
    if (!levels[lane]) continue;
    const held = tracks[lane].filter(
      ([at, , length]) =>
        at < from + 1 && at + length > from + 1 && length >= chordSteps / 2,
    );
    const tones = new Set(held.map(([, pitch]) => wrap(pitch)));
    if (tones.size < 3) continue;
    for (const root of tones)
      for (const { name, tones: shape } of qualities)
        if (
          shape.length === tones.size &&
          shape.every((up) => tones.has(wrap(root + up)))
        )
          return spell(root, shape[1] === 3) + name;
  }
}

// Where the chords change, and what they are called.
export function chordNames(score: Score) {
  const names: { at: number; name: string }[] = [];
  for (let at = 0; at < steps(score); at += chordSteps) {
    const name = nameChord(score, at);
    if (name && name !== names.at(-1)?.name) names.push({ at, name });
  }
  return names;
}
