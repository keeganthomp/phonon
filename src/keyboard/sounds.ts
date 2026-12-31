import {
  barSteps,
  byTime,
  drumLane,
  keyNames,
  names,
  steps,
  synthLane,
  synthNames,
  type Note,
  type Score,
} from "../score/score.ts";

type Patch = Partial<Pick<Score, "style" | "synth">>;
export type Sound = { lane: number; name: string; patch: Patch };

const rim = 7;
const beat = barSteps / 4;

// Every sound the engine can play, in track order.
export const sounds: Sound[] = names.flatMap((name, lane) => {
  if (lane === 0)
    return keyNames.map((name, style) => ({ lane, name, patch: { style } }));
  if (lane === synthLane)
    return synthNames.map((name, synth) => ({ lane, name, patch: { synth } }));
  return { lane, name, patch: {} };
});

export const withSound = (score: Score, { patch }: Sound): Score => ({
  ...score,
  ...patch,
});
export const soundOf = (score: Score, lane: number): Sound =>
  sounds.find((s) => s.lane === lane && matches(score, s))!;
export const matches = (score: Score, { patch }: Sound) =>
  (patch.style ?? score.style) === score.style &&
  (patch.synth ?? score.synth) === score.synth;

export const hasBeat = (score: Score) =>
  score.tracks[drumLane].length > 0 && score.levels[drumLane] > 0;

// A rim on every beat, louder on the bar. It lives only in what is heard,
// so it stays locked to the loop and never reaches the project.
export function withClick(score: Score): Score {
  const clicks = Array.from(
    { length: steps(score) / beat },
    (_, beat): Note => [beat * 4, rim, 1, beat % 4 ? 0.28 : 0.6],
  );
  const played = score.tracks[drumLane].filter(
    ([at, id]) => id !== rim || at % beat !== 0,
  );
  return {
    ...score,
    tracks: score.tracks.with(drumLane, [...played, ...clicks].sort(byTime)),
  };
}
