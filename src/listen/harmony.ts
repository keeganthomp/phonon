import type { Tone } from "./listen.ts";
import {
  barSteps,
  noteName,
  pitchedLanes,
  pitches,
  steps,
  type Score,
} from "../score/score.ts";
import { pitchedAnchors } from "./timing.ts";

// Combine octaves for harmonic evidence. Only the model chooses a key.
type Weights = Map<number, number>;
function add(weights: Weights, pitch: number, weight: number) {
  const key = pitch % 12;
  weights.set(key, (weights.get(key) ?? 0) + weight);
}

function prominent(weights: Weights, limit: number) {
  const ranked = [...weights].sort((a, b) => b[1] - a[1]);
  // A tied chromatic run should never imply an arbitrary seven-note scale.
  const cutoff = ranked[limit]?.[1] ?? 0;
  if (ranked[0]?.[1] === cutoff) return "mixed";
  return ranked
    .filter(([, weight]) => weight > cutoff)
    .map(([i]) => pitches[i])
    .join(" ");
}

function loopHarmony(score: Score) {
  const bars: Weights[] = Array.from({ length: score.bars }, () => new Map());
  for (const lane of pitchedLanes) {
    const level = score.levels[lane];
    if (!level) continue;
    for (const [at, pitch, duration, velocity = 1] of score.tracks[lane]) {
      const end = Math.min(at + duration, steps(score));
      // Split held notes across bar lines. Preserve empty bars for alignment.
      for (let i = Math.floor(at / barSteps); i * barSteps < end; i++) {
        const held =
          Math.min(end, (i + 1) * barSteps) - Math.max(at, i * barSteps);
        add(bars[i], pitch, held * velocity * level);
      }
    }
  }
  const labels = bars.map((bar) => prominent(bar, 4));
  if (!labels.some(Boolean)) return "";
  if (labels.every((label) => label === labels[0]))
    return " Loop: " + labels[0] + ".";
  return (
    " Loop by bar: " + labels.map((label) => label || "–").join(" | ") + "."
  );
}

export function harmonyCue(tones: Tone[], score?: Score) {
  const voice: Weights = new Map();
  const anchors = pitchedAnchors(tones);
  if (!anchors.length) return "";
  let low = anchors[0][1],
    high = low;
  for (const [, pitch, strength, duration] of anchors) {
    add(voice, pitch, strength * duration);
    low = Math.min(low, pitch);
    high = Math.max(high, pitch);
  }
  const range =
    noteName(0, low) + (low === high ? "" : "–" + noteName(0, high));
  return (
    `Prominent pitches, strongest first. Take (${range}): ${prominent(voice, 7)}.` +
    (score ? loopHarmony(score) : "")
  );
}
