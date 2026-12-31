import { phraseBars } from "./score.ts";

type Clock = {
  bpm: number;
  loose?: boolean;
  swing?: number;
  triplets?: number[];
};

// Try a few missing syllables before deciding that a fast straight
// eighth-note pulse fits better. A rest must not shift later accents.
function tripletPulse(times: number[], events: number[][]): Clock | undefined {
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
  const min = Math.max(40, Math.ceil((last - slotBias) * unit));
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
function pulse(
  times: number[],
  events: number[][],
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
  const ceiling = Math.max(40, Math.min(170, Math.floor((128 * 15000) / span)));
  const floor = Math.max(40, Math.min(65, Math.floor(ceiling / 2)));
  if (grouped && grouped.bpm >= 40 && grouped.bpm <= 340) {
    if (grouped.bpm <= ceiling) return grouped;
    let rate = grouped.bpm;
    while (Math.round(rate) > ceiling) rate /= 2;
    if (Math.round(rate) >= floor)
      return { bpm: Math.round(rate), loose: true };
  }
  const repeat = repeatSpan(times);
  candidates: for (let candidate = floor; candidate <= ceiling; candidate++) {
    const unit = 15000 / candidate;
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
  const slot = (ms: number, rate: number) => Math.round((ms * rate) / 15000);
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

// Ignore a lone quiet blip separated from a much stronger phrase when
// fitting its clock. The model still hears the whole recording and gets
// every measurement, including quiet pickups and fast grace notes.
export function pitchedAnchors(tones: number[][]) {
  const anchors = tones.filter(
    ([, , strength, length]) => length >= 100 || strength > 0.4,
  );
  if (anchors.length >= 5) {
    const [[start, , strength, length], [next, , level]] = anchors;
    if (
      strength < 0.3 &&
      level >= 2 * strength &&
      length < 200 &&
      next - start - length >= 260
    )
      anchors.shift();
  }
  return anchors;
}

function gridPositions(
  times: number[],
  { bpm, loose, swing, triplets }: Clock,
  fixed: boolean,
) {
  if (triplets)
    return triplets.map((slot) => Math.round((slot * 400) / 3) / 100);
  const unit = 15000 / bpm;
  if (swing)
    return times.map((t) => {
      const slot = swingSlot((t * bpm) / 60000);
      const step = 4 * (Math.floor(slot / 2) + (slot % 2 ? swing : 0));
      const at = Math.abs(step * unit - t) > 80 ? t / unit : step;
      return Math.round(at * 100) / 100;
    });
  const raw = times.map((t) => t / unit);
  const slots = raw.map(Math.round);
  // A clear eighth-note pattern can absorb a rushed or late attack.
  // Otherwise leave off-grid notes in place, especially over a fixed beat.
  const steady = !fixed && !loose && slots.every((t) => t % 2 === 0);
  return raw.map((at, i) => {
    const slot = slots[i];
    // A final pickup just inside bar eight must not round into bar nine.
    if (slot === 128 && at < 128)
      return Math.min(127.99, Math.round(at * 100) / 100);
    const collision = slot === slots[i - 1] || slot === slots[i + 1];
    if (
      !collision &&
      !loose &&
      Math.abs(at - slot) <= (steady ? 80 / unit : Math.min(0.25, 35 / unit))
    )
      return slot;
    return Math.round(at * 100) / 100;
  });
}

// A repeated mouth kick can leave a pitch in every decay. When short,
// nearly identical tones are much weaker than the attacks, use the
// attacks for the clock. Leave both interpretations open to the model.
function percussiveTails(tones: number[][], hits: number[][]) {
  if (hits.length < 4 || tones.length < 2) return false;
  const pitches = tones.map((t) => t[1]);
  if (Math.max(...pitches) - Math.min(...pitches) > 3) return false;
  const strength = (events: number[][]) =>
    events.reduce((sum, event) => sum + event[2], 0) / events.length;
  return strength(hits) > 1.5 * strength(tones);
}

export type Guide = {
  bpm: number;
  bars: number;
  grid: number[];
  lengths?: number[];
  bands?: number[];
};
export type Cue = { text?: string; guide?: Guide };

export function timingReference(
  tones: number[][],
  hits: number[][],
  tempo?: number,
  possibleEntrance?: number,
): Cue {
  const anchors = pitchedAnchors(tones);
  const sustained = anchors.reduce((sum, t) => sum + t[3], 0);
  const tails =
    sustained < 220 * anchors.length && percussiveTails(anchors, hits);
  const pitched =
    !hits.length ||
    (!tails &&
      anchors.length >= 2 &&
      (anchors.length >= hits.length || sustained >= 100 * hits.length));
  const events = pitched ? anchors : hits;
  if (!events.length || (events.length < 2 && !tempo)) return {};
  const times = events.map(([t]) => t - events[0][0]);
  const tail = pitched ? anchors.at(-1)![3] : 0;
  const clock = pulse(times, events, tail, tempo);
  const melody = pitched
    ? `If melodic, preserve the performed register and the entire MIDI contour [${anchors.map((t) => t[1])}]. Check short outliers against the audio. In a repeated hook compare each pass and correct isolated pitch slips by ear. Consonants also make hits. Sing or hum → one pitched lead.`
    : "";
  if (!clock) return { text: melody || undefined };
  const { bpm, loose } = clock;

  const steps = (ms: number) => (ms * bpm) / 15000;
  const grid = gridPositions(times, clock, tempo !== undefined);
  const last = grid.at(-1)!;
  if (last >= 128) return { text: melody || undefined };
  const bars = phraseBars(last, steps(tail));
  const feel = grid.some((t) => !Number.isInteger(t))
    ? "Keep the fractional steps for swing, triplets and uneven phrasing. Preserve elapsed time."
    : "Keep swing and triplets.";
  const timing = tempo
    ? "Use this tempo."
    : `For these positions return "bpm":${bpm}. If the recording suggests another beat, multiply ALL positions and lengths by your BPM / ${bpm}. Keep the original spacing across breaths.`;
  const reference = `${tempo ? "Project" : "Possible"} pulse ${bpm} BPM, ${bars} bar${bars === 1 ? "" : "s"}. Sixteenth positions [${grid}] from ${events[0][0]} ms. Last attack +${times.at(-1)} ms. ${feel} ${timing}`;
  // A model can explicitly adopt this exact timeline. Don't offer it for
  // sparse evidence or after rounding two different attacks to the same step.
  const guide: Guide | undefined =
    grid.length >= 4 && grid.every((at, i) => !i || at > grid[i - 1])
      ? { bpm, bars, grid }
      : undefined;
  if (pitched) {
    const lengths = anchors.map((t) =>
      Math.max(0.1, Math.min(128, Math.round(steps(t[3]) * 10) / 10)),
    );
    if (guide) guide.lengths = lengths;
    const text = `${melody} ${reference} Measured lengths [${lengths}].${loose ? " Loose timing. Infer the rhythm from the recording and keep the full span." : ""}`;
    // A spoken direction can precede the hook. Offer a second origin on
    // the same clock only across a clear pause. A breath is not a command.
    if (possibleEntrance === undefined) return { text, guide };
    const start = anchors.findIndex(([ms]) => ms >= possibleEntrance);
    if (start < 2 || anchors.length - start < 4) return { text, guide };
    const prev = anchors[start - 1];
    if (
      possibleEntrance - prev[0] - prev[3] < 400 ||
      possibleEntrance - anchors[0][0] >
        anchors.at(-1)![0] + anchors.at(-1)![3] - possibleEntrance
    )
      return { text, guide };
    const pitches = anchors.slice(start).map((t) => t[1]);
    const positions = grid
      .slice(start)
      .map((step) => Math.round((step - grid[start]) * 100) / 100);
    return {
      text: [
        "Listen to the opening first. Are there spoken instructions before " +
          possibleEntrance +
          " ms? Decide by ear.",
        `Music throughout, including sung lyrics: ${text}`,
        `Spoken request then music: apply the requested sound to ONLY the following ${pitches.length} notes. MIDI [${pitches}], positions [${positions}], lengths [${lengths.slice(start)}] in sixteenths at ${bpm} BPM. Do not play the spoken words.`,
      ].join("\n"),
    };
  }
  const brightness = hits.map((h) => Math.round(h[1] * 100));
  // Expose clearly separated timbres without assigning drum sounds locally.
  const bands: number[] = [];
  let band = -1;
  // Brightness spans a wider range at higher device sample rates.
  const gap = Math.max(5, Math.round(Math.max(...brightness) / 10));
  let previous = -Infinity;
  for (const i of brightness
    .map((_, i) => i)
    .sort((a, b) => brightness[a] - brightness[b])) {
    if (brightness[i] - previous >= gap) band++;
    bands[i] = band;
    previous = brightness[i];
  }
  if (guide && band === 2) guide.bands = bands;
  const groups =
    band === 2
      ? ` Three distinct timbres in attack order [${bands.map((i) => ["low", "mid", "high"][i])}]. For mouth drums, match each low thump to kick 1, mid pop to snare 2 and high tick to closed hat 3 unless the audio clearly indicates another sound. Keep repeats consistent.`
      : " If beatboxing, match timbre and brightness across the phrase. Low, weighty → kick 1. Mid, noisy → snare 2. High, thin → hat 3.";
  const ambiguity = tails
    ? " Short, weaker pitches follow these attacks. Listen for repeated sung notes versus resonant percussion."
    : "";
  return {
    guide,
    text: `${hits.length} attacks, ${tones.length} measurable tones.${ambiguity} ${reference} Attack brightness ×100 in order [${brightness}].${groups} Brief tones beneath thumps can be kicks.`,
  };
}
