import type { Hit, Tone } from "./listen.ts";
import { maxSteps, minBpm, toMs, toSteps } from "../score/score.ts";

// Loose timing keeps every attack where it was performed. Swing is the place
// of the offbeat within a beat. Triplets give each attack its triplet slot.
export type Clock = {
  bpm: number;
  loose?: boolean;
  swing?: number;
  triplets?: number[];
};

export const hundredths = (x: number) => Math.round(x * 100) / 100;

// Try a few missing syllables before deciding that a fast straight
// eighth-note pulse fits better. A rest must not shift later accents.
function tripletPulse(
  times: number[],
  events: (Hit | Tone)[],
): Clock | undefined {
  const n = times.length;
  if (n < 10) return;
  const span = times[n - 1];
  if (span <= 0) return;
  const slots = new Array<number>(n);
  const skips = Math.floor(n / 5);
  candidates: for (let last = n - 1; last < n + skips; last++) {
    const contiguous = last === n - 1;
    let accentedGroups = contiguous && n % 3 === 0;
    let beats = 0,
      minDown = Infinity,
      maxOff = 0;
    let sum = 0,
      steps = 0,
      cross = 0,
      squares = 0;
    for (let i = 0; i < n; i++) {
      const slot = contiguous ? i : Math.round((times[i] * last) / span);
      if (i && slot <= slots[i - 1]) continue candidates;
      slots[i] = slot;
      // A complete run can grow louder from beat to beat. With gaps
      // require distinct accent levels across the whole phrase.
      const strength = events[i][2];
      if (slot % 3 === 0) {
        beats++;
        minDown = Math.min(minDown, strength);
      } else {
        maxOff = Math.max(maxOff, strength);
        if (accentedGroups && events[i - (i % 3)][2] < 1.15 * strength)
          accentedGroups = false;
      }
      if (!accentedGroups && minDown < 1.1 * maxOff) continue candidates;
      sum += times[i];
      steps += slot;
      cross += times[i] * slot;
      squares += slot * slot;
    }
    if (beats < 3 || minDown <= 0) continue;
    // Fit across all attacks so a rushed first or delayed last syllable
    // doesn't bias the whole count.
    const interval = (n * cross - sum * steps) / (n * squares - steps * steps);
    const origin = (sum - interval * steps) / n;
    if (
      times.some((t, i) => Math.abs((t - origin) / interval - slots[i]) > 0.28)
    )
      continue;
    return { bpm: Math.round(20000 / interval), triplets: slots };
  }
}

// The delayed offbeat can fall three quarters of the way into a beat.
// Leave room for that delay when identifying alternating eighth slots.
const slotBias = 0.32;
const swingSlot = (beats: number) => Math.floor(2 * beats + slotBias);

// Missing a syllable must not flip the feel of every following attack.
// Fit separate phases for beats and offbeats and require three complete
// pairs. Search only tempos that fit the attacks and a few skipped slots.
function pairedPulse(times: number[]) {
  if (times.length < 6) return;
  const last = times.length - 1;
  const skips = Math.floor(times.length / 6);
  const unit = 30000 / times[last];
  const min = Math.max(minBpm, Math.ceil((last - slotBias) * unit));
  const max = Math.min(340, Math.floor((last + skips + 1 - slotBias) * unit));
  let best = Infinity,
    bpm = 0,
    swing = 0;
  rates: for (let rate = min; rate <= max; rate++) {
    let down = 0,
      off = 0,
      squares = 0,
      count = 0,
      pairs = 0,
      previous = -1;
    for (const t of times) {
      const beats = (t * rate) / 60000;
      const slot = swingSlot(beats);
      if (slot <= previous) continue rates;
      const phase = beats - Math.floor(slot / 2);
      if (slot % 2) {
        if (previous === slot - 1) pairs++;
        off += phase;
        count++;
      } else down += phase;
      previous = slot;
      squares += phase * phase;
    }
    if (pairs < 3) continue;
    // Sum of squared deviations about each phase mean, in one pass.
    const a = down / (times.length - count),
      b = off / count;
    const residual = squares - down * a - off * b;
    if (residual < best) {
      best = residual;
      bpm = rate;
      swing = b - a;
    }
  }
  // Don't confuse ordinary timing jitter with a consistent delay.
  const tolerance = Math.min(0.04, (swing - 0.5) / 1.5);
  if (swing >= 0.54 && swing <= 0.76 && best <= times.length * tolerance ** 2)
    return { bpm, swing };
}

// Corresponding attacks can establish the period even when different
// syllables rush or drag. Require at least five attacks per pass to
// avoid treating two halves of a simple eighth-note bar as a loop.
function repeatSpan(times: number[]) {
  for (const passes of [4, 2]) {
    const width = times.length / passes;
    if (width < 5 || !Number.isInteger(width)) continue;
    const gaps = times.slice(width).map((t, i) => t - times[i]);
    const span = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    if (gaps.every((gap) => Math.abs(gap - span) <= 85)) return span;
  }
}

// Weight the onset grid and the gaps between attacks. The latter help
// distinguish a steady beat from a sequence of coincidental subdivisions.
export function pulse(
  times: number[],
  events: (Hit | Tone)[],
  tail: number,
  tempo?: number,
): Clock | undefined {
  const grouped = tripletPulse(times, events) ?? pairedPulse(times);
  if (tempo) return { bpm: tempo, loose: !!grouped };
  if (times.length < 4) return;
  function miss(value: number) {
    const step = Math.round(value);
    return Math.min(1, Math.abs(value - step) + (step % 2) * 0.32);
  }
  let bpm = 0,
    best = Infinity;
  // Keep every attack inside the loop and allow the last note to ring.
  // For long takes, search down to half the fastest pulse that fits.
  const span = times.at(-1)! + Math.max(1, tail);
  const ceiling = Math.max(
    minBpm,
    Math.min(170, Math.floor(toMs(maxSteps, 1) / span)),
  );
  const floor = Math.max(minBpm, Math.min(65, Math.floor(ceiling / 2)));
  if (grouped && grouped.bpm >= minBpm && grouped.bpm <= 340) {
    if (grouped.bpm <= ceiling) return grouped;
    let rate = grouped.bpm;
    while (Math.round(rate) > ceiling) rate /= 2;
    if (Math.round(rate) >= floor)
      return { bpm: Math.round(rate), loose: true };
  }
  const repeat = repeatSpan(times);
  candidates: for (let candidate = floor; candidate <= ceiling; candidate++) {
    const unit = toMs(1, candidate);
    let cost = 0.07 * times.length * Math.abs(Math.log2(candidate / 110));
    let previous = 0,
      dotted = true;
    for (let i = 1; i < times.length; i++) {
      const at = times[i] / unit;
      dotted &&= Math.round(at) % 3 === 0;
      cost += 0.7 * miss(at) + 0.3 * miss(at - previous);
      if (Math.round(at) === Math.round(previous)) cost += 0.4;
      // All remaining terms are penalties. Stop evaluating a losing pulse.
      if (cost >= best) continue candidates;
      previous = at;
    }
    // If every attack falls on a multiple of three steps, a plain beat at
    // another tempo explains the same spacing without a dotted grid.
    if (dotted) cost += 0.1 * times.length;
    if (repeat) {
      // Prefer whole-bar repeats without overruling a clear onset grid.
      const bars = repeat / (16 * unit);
      cost +=
        times.length * Math.min(0.14, 0.4 * Math.abs(bars - Math.round(bars)));
    }
    if (cost < best) {
      best = cost;
      bpm = candidate;
    }
  }
  // A loose phrase still needs a clock, but rounding it onto this grid
  // would suggest an unwarranted rhythm. Retain fractional positions.
  if (best > 0.31 * times.length) return { bpm, loose: true };
  // Once the grid is clear, fit its rate to all attacks together. Keep
  // the original candidate if fitting would move a note to another slot.
  let cross = 0,
    energy = 0;
  const slot = (ms: number, rate: number) => Math.round(toSteps(ms, rate));
  for (const t of times) {
    cross += t * slot(t, bpm);
    energy += t * t;
  }
  const bars = repeat ? (repeat * bpm) / 240000 : 0;
  const fit =
    repeat && Math.abs(bars - Math.round(bars)) < 0.06
      ? Math.round((240000 * Math.round(bars)) / repeat)
      : Math.round((15000 * cross) / energy);
  if (
    fit >= floor &&
    fit <= ceiling &&
    times.every((t) => slot(t, fit) === slot(t, bpm))
  )
    bpm = fit;
  return { bpm, loose: false };
}

// The step of each attack on the clock, in sixteenths from the first one.
export function gridPositions(
  times: number[],
  { bpm, loose, swing, triplets }: Clock,
  fixed: boolean,
) {
  if (triplets)
    return triplets.map((slot) => Math.round((slot * 400) / 3) / 100);
  const unit = toMs(1, bpm);
  if (swing)
    return times.map((t) => {
      const slot = swingSlot((t * bpm) / 60000);
      const step = 4 * (Math.floor(slot / 2) + (slot % 2 ? swing : 0));
      const at = Math.abs(step * unit - t) > 80 ? t / unit : step;
      return hundredths(at);
    });
  const raw = times.map((t) => t / unit);
  const slots = raw.map(Math.round);
  // A clear eighth-note pattern can absorb a rushed or late attack.
  // Otherwise leave off-grid notes in place, especially over a fixed beat.
  const steady = !fixed && !loose && slots.every((t) => t % 2 === 0);
  return raw.map((at, i) => {
    const slot = slots[i];
    // A final pickup just inside bar eight must not round into bar nine.
    if (slot === maxSteps && at < maxSteps)
      return Math.min(maxSteps - 0.01, hundredths(at));
    const collision = slot === slots[i - 1] || slot === slots[i + 1];
    if (
      !collision &&
      !loose &&
      Math.abs(at - slot) <= (steady ? 80 / unit : Math.min(0.25, 35 / unit))
    )
      return slot;
    return hundredths(at);
  });
}
