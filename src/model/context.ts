import type { Part } from "../score/part.ts";
import { barSteps, type Note, type Score } from "../score/score.ts";
import type { Phrase } from "./take.ts";

// What a request carries, for a typed edit or for a recording.
export type EditInput = { score: Score; request: string; focus?: number };
export type Previous = Omit<Part, "levels" | "effects" | "finish" | "shift">;
export type TakeInput = {
  score: Score;
  take: Phrase;
  correction?: string;
  previous?: Previous;
  focus?: number;
};
export type ModelInput = EditInput | TakeInput;

type Context = {
  score: Partial<Score> & Pick<Score, "tracks">;
  correction?: string;
  previous?: Previous;
};

// Compare in stored order. Sorting here could change which chord voice an
// indexed edit addresses. Even one different accent breaks the pattern.
function repeats(notes: Note[], count: number, period: number) {
  return notes.every(([step, pitch, length, velocity], i) => {
    if (i < count) return step < period;
    const first = notes[i % count];
    return (
      step === first[0] + Math.floor(i / count) * period &&
      pitch === first[1] &&
      length === first[2] &&
      velocity === first[3]
    );
  });
}

// Only shorten the model's view. The editor and its tools always operate on
// the full score, and feedback compares both takes in the same format.
export function modelText(input: Context) {
  const original = JSON.stringify(input);
  const { score } = input;
  const { bars } = score;
  if (!bars || bars === 1 || input.correction || input.previous)
    return original;

  const loops: Record<
    number,
    { repeatEverySteps: number; totalNotes: number }
  > = {};
  const tracks = score.tracks.map((notes, lane) => {
    for (let copies = bars; copies >= 2; copies--) {
      if (bars % copies || notes.length % copies) continue;
      const count = notes.length / copies;
      // A lane's repeat metadata itself costs about five short notes.
      if (notes.length - count < 6) break;
      const repeatEverySteps = (bars / copies) * barSteps;
      if (!repeats(notes, count, repeatEverySteps)) continue;
      loops[lane] = { repeatEverySteps, totalNotes: notes.length };
      return notes.slice(0, count);
    }
    return notes;
  });
  if (!Object.keys(loops).length) return original;
  const loopGuide =
    "Tracks listed in loops show one cycle. Repeat through all bars. Index notes per track in 1-based time order across all cycles, ties as listed.";
  const compact = JSON.stringify({
    ...input,
    score: { ...score, tracks, loops, loopGuide },
  });
  return compact.length < original.length ? compact : original;
}
