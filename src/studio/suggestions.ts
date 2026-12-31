import {
  drumLane,
  hasMusic,
  maxBars,
  synthLane,
  type Score,
} from "../score/score.ts";

const openers = ["Start a house beat", "Write a bassline", "Add a synth lead"];
const parts = ["Add keys", "Add pads", "Add bass", "Add drums", "Add a synth"];
// The order a loop usually fills up in.
const nextUp = [drumLane, 2, synthLane, 0, 1];

// Three prompts that fit what the loop has and lacks.
export function suggest({ tracks, synth, bars }: Score) {
  if (!hasMusic({ tracks })) return openers;
  const has = (lane: number) => tracks[lane].length > 0;
  const ideas = nextUp.filter((lane) => !has(lane)).map((lane) => parts[lane]);
  if (has(synthLane))
    ideas.unshift(synth === 1 ? "Use a synth lead" : "Make synth plucky");
  else if (has(0)) ideas.unshift("Keys to synth");
  ideas.push(
    has(drumLane) ? "Vary the beat" : "Add swing",
    bars < maxBars ? "Double the loop" : "Change the groove",
    "Soften the keys",
  );
  return ideas.slice(0, 3);
}
