import type { Note, Score } from "./score.ts";

type Context = { score?: Score; correction?: string; previous?: Score };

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
export function modelText(input: Context | string) {
  if (typeof input === "string") return input;
  const original = JSON.stringify(input);
  const { score } = input;
  if (!score?.bars || score.bars === 1 || input.correction || input.previous)
    return original;

  const loops: Record<
    number,
    { repeatEverySteps: number; totalNotes: number }
  > = {};
  const tracks = score.tracks.map((notes, lane) => {
    for (let copies = score.bars; copies >= 2; copies--) {
      if (score.bars % copies || notes.length % copies) continue;
      const count = notes.length / copies;
      // A lane's repeat metadata itself costs about five short notes.
      if (notes.length - count < 6) break;
      const repeatEverySteps = (score.bars / copies) * 16;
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
