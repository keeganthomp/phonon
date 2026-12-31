import type { Measurements, Tone } from "./listen.ts";

// A singer without accompaniment can settle between keys or slide away from
// where they started. Fit one straight tuning line through the take, so a
// gradual drift doesn't turn a repeated pitch into two different notes.
// Spread is the usual error of a sung note. The other two keep the line close
// to concert pitch unless the whole take supports a move. All in cents.
const spread = 25,
  opening = 20,
  drift = 80;
// Ordinary wobble also fits a sloped line slightly better. Require clear
// evidence before overruling the nearest key.
const evidence = 12;
const toKey = (cents: number) => cents - 100 * Math.round(cents / 100);

export function tunedTones({ tones, cents }: Measurements): Tone[] {
  // Too few notes cannot separate a drifting singer from a wrong note.
  if (cents?.length !== tones.length || tones.length < 5) return tones;
  const start = tones[0][0];
  const span = tones.at(-1)![0] - start;
  const place = tones.map(([ms]) => (ms - start) / span);
  function cost(from: number, by: number) {
    let sum = (from / opening) ** 2 + (by / drift) ** 2;
    for (let i = 0; i < place.length; i++)
      sum += (toKey(cents![i] - from - by * place[i]) / spread) ** 2;
    return sum;
  }
  let best = cost(0, 0) - evidence,
    origin = 0,
    slope = 0;
  for (let by = -150; by <= 150; by += 10)
    for (let from = -50; from <= 50; from += 5) {
      const value = cost(from, by);
      if (value >= best) continue;
      best = value;
      origin = from;
      slope = by;
    }
  if (!origin && !slope) return tones;
  return tones.map(([ms, pitch, ...rest], i): Tone => [
    ms,
    pitch + Math.round((cents[i] - origin - slope * place[i]) / 100),
    ...rest,
  ]);
}
