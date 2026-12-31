import { clamp } from "../score/score.ts";
import weights from "./drum-weights.json" with { type: "json" };
import type { Hit } from "./listen.ts";
import { spectrum } from "./spectrum.ts";
import { waveRate } from "./wave.ts";

// Names mouth drums from their color: the level of 16 bands at six moments,
// in ms from the attack.
const moments = [-24, 0, 16, 40, 80, 130];
const size = 512;
const bandsAt = spectrum(size, 16, waveRate);

const average = (values: number[]) =>
  values.reduce((sum, x) => sum + x, 0) / values.length;

// Where a hit sits in the rhythm. A second attack right behind a stronger one
// is usually the tail of the same sound.
function place(hits: Hit[], i: number) {
  const [ms, , strength] = hits[i];
  const beside = (hit?: Hit) => {
    const gap = hit ? Math.abs(ms - hit[0]) : Infinity;
    return [
      Math.min(gap, 600) / 300,
      gap < 90 ? 1 : 0,
      hit && gap < 200 ? strength - hit[2] : 0,
    ];
  };
  return [strength, ...beside(hits[i - 1]), ...beside(hits[i + 1])];
}

// Each hit on its own, then how it differs from the rest of the take. People
// make a "kick" in many ways, but it stays the darkest sound they use.
export function colors(samples: Float32Array, hits: Hit[]) {
  const powers = hits.map(([ms]) =>
    moments.flatMap((moment) =>
      bandsAt(
        samples,
        Math.round(((ms + moment) * waveRate) / 1000) - size / 2,
      ),
    ),
  );
  // Anything 70 dB below the loudest band counts as silence.
  const loudest = powers.reduce((top, all) => Math.max(top, ...all), 1e-9);
  const own = powers.map((all) => {
    const levels = all.map((power) => Math.log10(power / loudest + 1e-7));
    const mean = average(levels);
    return levels.map((level) => level - mean);
  });
  const usual = own[0]?.map((_, i) => average(own.map((x) => x[i])));
  // Bounded, so one extreme band can't decide a sound on its own.
  return own.map((x, i) => [
    ...x,
    ...x.map((level, j) => clamp(level - usual[j], -1.5, 1.5)),
    ...place(hits, i),
  ]);
}

// A kit sound for each hit: 1 kick, 2 snare, 3 closed hat, or 0 for an attack
// that belongs to the hit beside it. The strongest hit always gets a sound.
// The weights come from scripts/beatbox.ts. See docs/benchmark.md.
export function drumSounds(samples: Float32Array, hits: Hit[], rows = weights) {
  const strongest = Math.max(...hits.map((hit) => hit[2]));
  return colors(samples, hits).map((color, i) => {
    const scores = rows.map((row) =>
      row.reduce((sum, weight, j) => sum + weight * (color[j] ?? 1), 0),
    );
    if (hits[i][2] === strongest) scores[0] = -Infinity;
    return scores.indexOf(Math.max(...scores));
  });
}
