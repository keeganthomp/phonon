import { drumMap, parseReply } from "./patch.ts";
import {
  emptyScore,
  hasMusic,
  names,
  occupiedBars,
  validate,
  type Score,
} from "./score.ts";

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

// Every raw measurement still travels with the audio. Weak, fleeting
// pitch locks on consonants should not define the melody or its clock.
export function timingReference(
  tones: number[][],
  hits: number[][],
  tempo?: number,
  possibleEntrance?: number,
) {
  const anchors = tones.filter(
    ([, , strength, length]) => length >= 100 || strength > 0.4,
  );
  const sustained = anchors.reduce((sum, t) => sum + t[3], 0);
  const pitched =
    !hits.length ||
    (anchors.length >= 2 &&
      (anchors.length >= hits.length || sustained >= 100 * hits.length));
  const events = pitched ? anchors : hits;
  if (events.length < 2) return;
  const times = events.map(([t]) => t - events[0][0]);
  const clock = tempo ? { bpm: tempo, loose: false } : pulse(times);
  const melody = pitched
    ? `If melodic, preserve the performed register and the entire MIDI contour [${anchors.map((t) => t[1])}]. Check short outliers against the audio. Consonants also make hits. Sing or hum → one pitched lead.`
    : "";
  if (!clock) return melody || undefined;
  const { bpm, loose } = clock;

  const steps = (ms: number) => (ms * bpm) / 15000;
  const grid = times.map((t, i) => {
    const at = steps(t);
    // Never suggest turning two adjacent attacks into a single onset.
    return loose ||
      [times[i - 1], times[i + 1]].some(
        (x) => x !== undefined && Math.round(steps(x)) === Math.round(at),
      )
      ? Math.round(at * 10) / 10
      : Math.round(at);
  });
  if (grid.at(-1)! >= 128) return melody || undefined;
  const bars = 1 + Math.floor(grid.at(-1)! / 16);
  const timing = tempo
    ? "Use this tempo."
    : "If you choose another tempo, rescale positions and lengths to preserve elapsed time.";
  const reference = `${tempo ? "Project" : "Possible"} pulse ${bpm} BPM, ${bars} bar${bars === 1 ? "" : "s"}. Sixteenth positions [${grid}] from ${events[0][0]} ms. Last attack +${times.at(-1)} ms. Keep swing and triplets. ${timing}`;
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
      .map((step) => Math.round((step - grid[start]) * 10) / 10);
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
  let last = -Infinity;
  for (const i of brightness
    .map((_, i) => i)
    .sort((a, b) => brightness[a] - brightness[b])) {
    if (brightness[i] - last >= 10) bands.push([]);
    bands.at(-1)!.push(grid[i]);
    last = brightness[i];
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

export function shapeInstructions(
  target: number | undefined,
  backing: boolean,
) {
  return [
    "Listen as a musician learning a hook by ear. Return one compact JSON object or {} for noise. Follow spoken directions, excluding their words from the music. Hum, singing, scatting → playable melody. Mouth percussion → drum groove.",
    "Play a confident version of the intended phrase. Keep the contour, distinctive intervals, repeats, accents, syncopation and rests. Infer key and pulse by ear in context. Fix scoops, pitch drift and rushed or late attacks. Join broken sustains, recover missed syllables and complete an unfinished ending. Keep the hook recognizable. Give sung notes room to ring (75–95% of the intended slot).",
    "take.tones [ms,approximate MIDI,strength,durationMs] and take.hits [ms,brightness,strength] measure the SAME sound. Use the audio to resolve uncertainty. Sung words are music. Ignore brief weak pitch spikes on consonants. Keep every phrase through the end.",
    "For music write {lead,bpm,bars,tracks}. lead is the primary track number. Tracks: 0 keys, 1 pads, 2 bass, 3 drums, 4 synth. Only for track 4 also set synth (0 lead, 1 pluck, 2 brass). Honor requested sounds. Match the gesture and keep the sung octave unless a different register is requested.",
    "bpm 40–220, match score.bpm if set. bars 1–8, shortest complete loop with no empty bars. tracks maps track numbers to [start,pitch,length,velocity] rows in sixteenth steps (16 per bar). Start at zero or an intentional pickup. Use whole steps except for swing, triplets and deliberate feel. Integer MIDI 21–108 or drum IDs: " +
      drumMap +
      ". Length 0.1–128, velocity 0.01–1. Lead accents around 0.85. No effects or duplicate unisons. Up to 128 events per track after repeating to the session length.",
    target !== undefined
      ? "Only write track " + target + ". No other track."
      : backing
        ? "Start with the performed hook. For a pitched hook, add one quiet, sparse supporting part on a different track when it helps the hook feel complete: e.g. a low bass answering a melody, or two soft pad chords outlining its harmony. Give it breathing room in a different register. For a requested solo or a drum groove keep only the performed track."
        : "Add just the performed part, in harmony and time with the session. Prefer an empty suitable track when layering. Do not copy any existing tracks into the reply.",
  ].join("\n");
}

// Estimate phrase energy from squared velocity and held time. Stacked
// voices add up, and one short accent shouldn't set the entire mix.
function dynamics(score: Score, lane: number) {
  const stepsPerSecond = score.bpm / 15;
  // Holding a pluck or struck key longer doesn't sustain its attack.
  const decay =
    lane === 4 && score.synth === 1 ? 0.45 : lane === 0 ? 1 : Infinity;
  let peak = 0;
  let energy = 0;
  for (const note of score.tracks[lane]) {
    const velocity = note[3]!;
    peak = Math.max(peak, velocity);
    // The kit ignores note length. Budget a typical 300 ms hit in steps.
    const length =
      lane === 3
        ? 0.3 * stepsPerSecond
        : Math.min(note[2], decay * stepsPerSecond);
    energy += length * velocity ** 2;
  }
  return { peak, energy };
}

// The model writes musical time directly. The engine bounds the score and
// balances the supporting part without guessing pitches or generating music.
export function shapedPart(
  reply: Record<string, unknown>,
  target: number | undefined,
  session: Score,
) {
  const { bpm, bars, synth } = reply;
  const tracks = parseReply(reply.tracks);
  const fail = (): never => {
    throw Error("Couldn’t build that loop. Try a closer version in Review.");
  };
  if (
    Object.keys(reply).some(
      (k) => !["bpm", "bars", "lead", "tracks", "synth"].includes(k),
    ) ||
    bars === undefined
  )
    return fail();
  const part = emptyScore();
  const lanes: number[] = [];
  for (const [key, events] of Object.entries(tracks)) {
    const i = Number(key);
    if (
      !Number.isInteger(i) ||
      key !== String(i) ||
      !names[i] ||
      !Array.isArray(events)
    )
      return fail();
    if (!events.length) continue;
    part.tracks[i] = events;
    lanes.push(i);
  }
  // The sole populated lane is unambiguous even if the model echoed an
  // incorrect lead index. Multiple parts always require an explicit lead.
  const lead = lanes.length === 1 ? lanes[0] : reply.lead;
  if (
    typeof lead !== "number" ||
    !lanes.includes(lead) ||
    (target !== undefined && lead !== target)
  )
    return fail();
  if (lanes.length > 1) {
    if (target !== undefined || hasMusic(session) || lanes.length > 2)
      return fail();
    if (lanes[0] !== lead) lanes.reverse();
    // An unsolicited accompaniment cannot turn a beatbox take into a song.
    if (lead === 3) part.tracks[lanes.pop()!] = [];
  }
  const score = validate({
    ...part,
    bpm,
    bars,
    synth: part.tracks[4].length ? (synth ?? 0) : 0,
  });
  // Some replies count beats as bars. Never play a whole empty bar
  // between repetitions. Keep a sustained note that crosses the barline.
  score.bars = Math.min(
    score.bars,
    Math.max(...lanes.map((i) => occupiedBars(score.tracks[i], i !== 3))),
  );
  for (const i of lanes) {
    const events = score.tracks[i].sort((a, b) => a[0] - b[0]);
    for (let j = 0; j < events.length; j++) {
      const n = events[j];
      n[3] ??= 0.82;
      if (i === 3) continue;
      const next = events[j + 1];
      let until = score.bars * 16;
      if (
        i === lead &&
        i !== 1 &&
        next &&
        next[0] > n[0] &&
        events[j - 1]?.[0] !== n[0]
      )
        until = next[0];
      n[2] = Math.max(0.1, Math.min(n[2], until - n[0]));
    }
  }
  const backing = lanes[1];
  if (backing !== undefined) {
    const hook = dynamics(score, lead);
    const support = dynamics(score, backing);
    const level = (i: number) => session.levels[i] || 0.9;
    const mix = level(lead) / level(backing);
    // Keep the backing below the hook in both peak and average level.
    // One gain for the whole part preserves accents and never boosts it.
    const gain = Math.min(
      1,
      (backing === 3 ? 0.55 : 0.38) / support.peak,
      (0.5 * mix * hook.peak) / support.peak,
      0.4 * mix * Math.sqrt(hook.energy / support.energy),
    );
    for (const n of score.tracks[backing]) n[3] = n[3]! * gain;
  }
  return { score, lanes };
}
