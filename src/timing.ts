import { phraseBars } from "./score.ts";

// Weight the onset grid and the gaps between attacks. The latter help
// distinguish a steady beat from a sequence of coincidental subdivisions.
function pulse(times: number[]) {
  if (times.length < 4) return;
  function miss(value: number) {
    const step = Math.round(value);
    return Math.min(1, Math.abs(value - step) + (step % 2) * 0.32);
  }
  let bpm = 0,
    best = Infinity;
  for (let candidate = 65; candidate <= 170; candidate++) {
    const unit = 15000 / candidate;
    let cost = 0.07 * times.length * Math.abs(Math.log2(candidate / 110));
    let previous = 0;
    for (let i = 1; i < times.length; i++) {
      const at = times[i] / unit;
      cost += 0.7 * miss(at) + 0.3 * miss(at - previous);
      if (Math.round(at) === Math.round(previous)) cost += 0.4;
      previous = at;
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
  const fit = Math.round((15000 * cross) / energy);
  if (
    fit >= 65 &&
    fit <= 170 &&
    times.every((t) => slot(t, fit) === slot(t, bpm))
  )
    bpm = fit;
  return { bpm, loose: false };
}

// Ignore a lone quiet blip separated from a much stronger phrase when
// fitting its clock. The model still hears the whole recording and gets
// every measurement, including quiet pickups and fast grace notes.
function pitchedAnchors(tones: number[][]) {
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
  bpm: number,
  loose: boolean,
  fixed: boolean,
) {
  const unit = 15000 / bpm;
  const raw = times.map((t) => t / unit);
  const slots = raw.map(Math.round);
  // A clear eighth-note pattern can absorb a rushed or late attack.
  // Otherwise leave off-grid notes in place, especially over a fixed beat.
  const steady = !fixed && !loose && slots.every((t) => t % 2 === 0);
  return raw.map((at, i) => {
    const slot = slots[i];
    const collision = slot === slots[i - 1] || slot === slots[i + 1];
    if (
      !collision &&
      !loose &&
      (steady || Math.abs(at - slot) <= Math.min(0.25, 35 / unit))
    )
      return slot;
    return Math.round(at * 100) / 100;
  });
}

export function timingReference(
  tones: number[][],
  hits: number[][],
  tempo?: number,
  possibleEntrance?: number,
) {
  const anchors = pitchedAnchors(tones);
  const sustained = anchors.reduce((sum, t) => sum + t[3], 0);
  const pitched =
    !hits.length ||
    (anchors.length >= 2 &&
      (anchors.length >= hits.length || sustained >= 100 * hits.length));
  const events = pitched ? anchors : hits;
  if (!events.length || (events.length < 2 && !tempo)) return;
  const times = events.map(([t]) => t - events[0][0]);
  const clock = tempo ? { bpm: tempo, loose: false } : pulse(times);
  const melody = pitched
    ? `If melodic, preserve the performed register and the entire MIDI contour [${anchors.map((t) => t[1])}]. Check short outliers against the audio. Consonants also make hits. Sing or hum → one pitched lead.`
    : "";
  if (!clock) return melody || undefined;
  const { bpm, loose } = clock;

  const steps = (ms: number) => (ms * bpm) / 15000;
  const grid = gridPositions(times, bpm, loose, tempo !== undefined);
  const last = grid.at(-1)!;
  if (last >= 128) return melody || undefined;
  const bars = phraseBars(last, pitched ? steps(anchors.at(-1)![3]) : 0);
  const feel = grid.some((t) => !Number.isInteger(t))
    ? "Keep the fractional steps for swing, triplets and uneven phrasing. Preserve elapsed time."
    : "Keep swing and triplets.";
  const timing = tempo
    ? "Use this tempo."
    : `For these positions return "bpm":${bpm}. If the recording suggests another beat, multiply ALL positions and lengths by your BPM / ${bpm}. Keep the original spacing across breaths.`;
  const reference = `${tempo ? "Project" : "Possible"} pulse ${bpm} BPM, ${bars} bar${bars === 1 ? "" : "s"}. Sixteenth positions [${grid}] from ${events[0][0]} ms. Last attack +${times.at(-1)} ms. ${feel} ${timing}`;
  if (pitched) {
    const lengths = anchors.map((t) => Math.round(steps(t[3]) * 10) / 10);
    const guide = `${melody} ${reference} Measured lengths [${lengths}].${loose ? " Loose timing. Infer the rhythm from the recording and keep the full span." : ""}`;
    // A spoken direction can precede the hook. Offer a second origin on
    // the same clock only across a clear pause. A breath is not a command.
    if (possibleEntrance === undefined) return guide;
    const start = anchors.findIndex(([ms]) => ms >= possibleEntrance);
    if (start < 2 || anchors.length - start < 4) return guide;
    const prev = anchors[start - 1];
    if (
      possibleEntrance - prev[0] - prev[3] < 400 ||
      possibleEntrance - anchors[0][0] >
        anchors.at(-1)![0] + anchors.at(-1)![3] - possibleEntrance
    )
      return guide;
    const pitches = anchors.slice(start).map((t) => t[1]);
    const positions = grid
      .slice(start)
      .map((step) => Math.round((step - grid[start]) * 100) / 100);
    return [
      "Listen to the opening first. Are there spoken instructions before " +
        possibleEntrance +
        " ms? Decide by ear.",
      `Music throughout, including sung lyrics: ${guide}`,
      `Spoken request then music: apply the requested sound to ONLY the following ${pitches.length} notes. MIDI [${pitches}], positions [${positions}], lengths [${lengths.slice(start)}] in sixteenths at ${bpm} BPM. Do not play the spoken words.`,
    ].join("\n");
  }
  const brightness = hits.map((h) => Math.round(h[1] * 100));
  // Expose clearly separated timbres without assigning drum sounds locally.
  const bands: number[][] = [];
  let previous = -Infinity;
  for (const i of brightness
    .map((_, i) => i)
    .sort((a, b) => brightness[a] - brightness[b])) {
    if (brightness[i] - previous >= 10) bands.push([]);
    bands.at(-1)!.push(grid[i]);
    previous = brightness[i];
  }
  const groups =
    bands.length === 3
      ? " Three distinct timbres. Keep them distinct. " +
        bands
          .map(
            (group, i) =>
              ["Lowest", "Middle", "Highest"][i] +
              " brightness at steps [" +
              group.sort((a, b) => a - b) +
              "].",
          )
          .join(" ")
      : "";
  return `${hits.length} attacks, ${tones.length} measurable tones. ${reference} Attack brightness ×100 in order [${brightness}].${groups} If beatboxing, match timbre and brightness across the phrase. Low, weighty → kick 1. Mid, noisy → snare 2. High, thin → hat 3. Brief tones beneath thumps can be kicks.`;
}
