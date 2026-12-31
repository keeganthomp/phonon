import {
  barSteps,
  drumLane,
  hasMusic,
  maxBars,
  synthLane,
  type Note,
  type Score,
} from "../score/score.ts";

// A prompt to tap. One with an edit also works without a model.
export type Idea = { text: string; edit?: Record<string, unknown> };

// One bar of drums: a row for each sound, a step for each character. Capitals
// carry the accent.
function pattern(rows: Record<number, string>) {
  const accents: Record<string, number> = { X: 0.95, x: 0.7, o: 0.4 };
  const notes = Object.entries(rows).flatMap(([id, row]) =>
    Array.from(row).flatMap((mark, step): Note[] =>
      mark in accents ? [[step, Number(id), 1, accents[mark]]] : [],
    ),
  );
  return { tracks: { [drumLane]: notes }, repeat: barSteps };
}
const house = pattern({
  1: "X...X...X...X...",
  3: "x.o.x.o.x.o.x.oo",
  4: "....X.......X...",
  5: "..x...x...x...x.",
});
const hipHop = pattern({
  1: "X......xo.X.....",
  2: "....X.......X..o",
  3: "x.x.x.x.x.x.x.xo",
});
const halfTime = pattern({
  1: "X.....x....x....",
  4: "........X.......",
  3: "x.x.x.xxx.x.xoxo",
  7: "...o......o.....",
});
const beats: Idea[] = [
  { text: "Start a house beat", edit: { ...house, bpm: 122, bars: 2 } },
  { text: "Start a hip-hop beat", edit: { ...hipHop, bpm: 88, bars: 2 } },
  { text: "Start a half-time beat", edit: { ...halfTime, bpm: 140, bars: 2 } },
];

const openers: Idea[] = [
  beats[0],
  { text: "Write a bassline" },
  { text: "Add a synth lead" },
];
const parts: Idea[] = [
  { text: "Add keys" },
  { text: "Add pads" },
  { text: "Add bass" },
  { text: "Add drums", edit: house },
  { text: "Add a synth" },
];
const soften = { transform: { lane: 0, op: "velocity", gain: 0.8 } };
// The order a loop usually fills up in.
const nextUp = [drumLane, 2, synthLane, 0, 1];

// Three prompts that fit what the loop has and lacks. Without a model, only
// offer the ones this device can do.
export function suggest(
  { tracks, synth, bars }: Score,
  connected: boolean,
): Idea[] {
  if (!hasMusic({ tracks })) return connected ? openers : beats;
  const has = (lane: number) => tracks[lane].length > 0;
  const ideas = nextUp.filter((lane) => !has(lane)).map((lane) => parts[lane]);
  if (has(synthLane))
    ideas.unshift(
      synth === 1
        ? { text: "Use a synth lead", edit: { synth: 0 } }
        : { text: "Make synth plucky", edit: { synth: 1 } },
    );
  else if (has(0))
    ideas.unshift({ text: "Keys to synth", edit: { move: [0, synthLane] } });
  ideas.push(
    has(drumLane) ? { text: "Vary the beat" } : { text: "Add swing" },
    bars < maxBars
      ? {
          text: "Double the loop",
          edit: { bars: Math.min(maxBars, 2 * bars) },
        }
      : { text: "Change the groove" },
    { text: "Soften the keys", edit: has(0) ? soften : undefined },
  );
  return ideas.filter((idea) => connected || idea.edit).slice(0, 3);
}
