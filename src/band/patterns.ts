import { byTime, type Note } from "../score/score.ts";

// One bar of a part: a row for each sound, a step for each character. Capitals
// carry the accent.
const accents: Record<string, number> = { X: 0.95, x: 0.7, o: 0.4 };
export const hits = (row: string) =>
  Array.from(row).flatMap((mark, step) =>
    mark in accents ? [{ step, accent: accents[mark] }] : [],
  );
export const drums = (rows: Record<number, string>) =>
  Object.entries(rows)
    .flatMap(([id, row]) =>
      hits(row).map(({ step, accent }): Note => [step, Number(id), 1, accent]),
    )
    .sort(byTime);

// The low end, as [step, length, semitones above the root, accent]. The seventh
// semitone is the fifth of every chord the band plays.
type Bar = [step: number, length: number, up: number, accent: number][];
export type Feel = {
  drums: Record<number, string>;
  // The last four steps of the loop, leading back to the top.
  turn: Record<number, string>;
  bass: Bar;
  // Where the keys strike the chord, and where the synth may sparkle.
  keys: string;
  synth: string;
};

const drive: Feel = {
  drums: {
    1: "X...X...X...X...",
    3: "x.o.x.o.x.o.x.oo",
    4: "....X.......X...",
    5: "..x...x...x...x.",
  },
  turn: { 1: "X...", 2: "oxxX", 5: "..x." },
  bass: [
    [0, 1.6, 0, 0.95],
    [2, 1.4, 0, 0.7],
    [6, 1.6, 12, 0.75],
    [8, 1.6, 0, 0.9],
    [10, 1.4, 0, 0.7],
    [13, 0.9, 7, 0.65],
    [14, 1.6, 12, 0.75],
  ],
  keys: "..X..x....X..x..",
  synth: "x.oxo.xox.oxo.xo",
};
const pocket: Feel = {
  drums: {
    1: "X......x..X.....",
    2: "....X.......X...",
    3: "x.o.x.oox.o.x.o.",
    5: "..............x.",
  },
  turn: { 1: "x...", 2: "X.ox", 6: "..xX" },
  bass: [
    [0, 5.5, 0, 0.95],
    [7, 0.9, 0, 0.7],
    [8, 1.6, 12, 0.7],
    [10, 3.4, 0, 0.88],
    [14, 1.6, 7, 0.68],
  ],
  keys: "X.....x...X.....",
  synth: "x.oxo.x.oxo.x.ox",
};
const half: Feel = {
  drums: {
    1: "X.....x....x....",
    2: "........X.......",
    3: "x.x.x.xxx.x.xoxo",
    7: "...o......o.....",
  },
  turn: { 1: "..x.", 2: "xoxX", 3: "x.x." },
  bass: [
    [0, 5.6, 0, 0.95],
    [6, 4.4, 0, 0.8],
    [11, 2.6, 12, 0.72],
    [14, 1.6, 7, 0.68],
  ],
  keys: "X.......x.....x.",
  synth: "x.o.x.oxo.x.o.xo",
};

// Feels that suit a tempo, best first. The next take moves down the list.
export function feels(bpm: number) {
  if (bpm >= 136) return [half, drive, pocket];
  return bpm >= 104 ? [drive, pocket, half] : [pocket, half, drive];
}
