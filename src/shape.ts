import type { Measurements } from "./listen.ts";
import { pitchedAnchors } from "./timing.ts";
import { drumMap, parseReply } from "./patch.ts";
import {
  emptyScore,
  hasMusic,
  names,
  occupiedBars,
  phraseBars,
  validate,
  type Score,
  type Note,
} from "./score.ts";

export function shapeInstructions(
  target: number | undefined,
  backing: boolean,
) {
  return [
    "Listen as a musician learning a hook by ear. Return one compact JSON object or {} for noise. Follow spoken directions, excluding their words from the music. Hum, singing, scatting → playable melody. Mouth percussion → drum groove.",
    "Play a confident version of the intended phrase. Keep the contour, distinctive intervals, repeats, accents, syncopation and rests. Infer pulse and key from repeated patterns. Preserve intentional blue notes and pickups. Fix scoops, pitch drift and rushed or late attacks. Join broken sustains, recover missed syllables and complete an unfinished ending. Keep the hook recognizable. Give sung notes room to ring (75–95% of the intended slot).",
    "take.tones [ms,approximate MIDI,strength,durationMs] and take.hits [ms,brightness,strength] measure the SAME sound. Use the audio to resolve uncertainty. Sung words are music. Ignore brief weak pitch spikes on consonants. Keep every phrase through the end.",
    "For music write {lead,bpm,bars,tracks}. lead is the primary track number. Tracks: 0 keys, 1 pads, 2 bass, 3 drums, 4 synth. Only for track 4 also set synth (0 lead, 1 pluck, 2 brass). Honor requested sounds. Match the gesture and keep the sung octave unless a different register is requested.",
    "bpm 40–220, match score.bpm if set. bars 1–8, shortest complete loop with no empty bars. tracks maps track numbers to [start,pitch,length] in sixteenths (16 per bar). Start at zero or an intentional pickup. Use whole steps except for swing, triplets and deliberate feel. Integer MIDI 21–108 or drum IDs: " +
      drumMap +
      ". Length 0.1–128. For a lead matching the performed attacks one for one, use three values to play the recorded accents. Add a fourth value (velocity 0.01–1) for overrides, changed rhythms, added notes and backing. No effects or duplicate unisons. Up to 128 events per track after repeating.",
    target !== undefined
      ? "Only write track " + target + ". No other track."
      : backing
        ? "Start with the performed hook. For a pitched hook, add one quiet, sparse supporting part on a different track when it helps the hook feel complete: e.g. a low bass answering a melody, or two soft pad chords outlining its harmony. Keep common tones between chords and move the other voices by small intervals. Give it breathing room in a different register. For a requested solo or a drum groove keep only the performed track."
        : "Add just the performed part, in harmony and time with the session. Prefer an empty suitable track when layering. Do not copy any existing tracks into the reply.",
  ].join("\n");
}

// Three-value rows ask for the performer's touch. Only map a complete
// line of matching attacks. A new rhythm or a chord has no unique mapping.
function applyAccents(notes: Note[], source: number[][], bpm: number) {
  if (notes.length < 2 || source.length !== notes.length) return;
  let peak = 0;
  for (let i = 0; i < notes.length; i++) {
    const elapsed = ((notes[i][0] - notes[0][0]) * 15000) / bpm;
    const delta = elapsed - (source[i][0] - source[0][0]);
    if (notes[i][0] === notes[i - 1]?.[0] || Math.abs(delta) > 100) return;
    peak = Math.max(peak, source[i][2]);
  }
  // One gain preserves relative strength. Explicit model velocities win.
  for (let i = 0; i < notes.length; i++)
    notes[i][3] ??= (0.9 * source[i][2]) / peak;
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
  take: Measurements,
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
    if (target !== undefined || hasMusic(session)) return fail();
    // Keep the model's explicit lead when it adds too many parts. There
    // is no reliable way to choose between competing accompaniments.
    if (lead === 3 || lanes.length > 2) {
      for (const i of lanes) if (i !== lead) part.tracks[i] = [];
      lanes.splice(0, lanes.length, lead);
    } else if (lanes[0] !== lead) lanes.reverse();
  }
  const score = validate({
    ...part,
    bpm,
    bars,
    synth: part.tracks[4].length ? (synth ?? 0) : 0,
  });
  let leadBars = 1,
    occupied = 1;
  for (const i of lanes) {
    const events = score.tracks[i].sort((a, b) => a[0] - b[0]);
    if (i === lead && events.some((n) => n.length === 3))
      applyAccents(
        events,
        i === 3 ? take.hits : pitchedAnchors(take.tones),
        score.bpm,
      );
    for (let j = 0; j < events.length; j++) {
      const n = events[j];
      n[3] ??= 0.82;
      if (i !== lead || i === 3) continue;
      const next = events[j + 1];
      // A chord or pad voice can ring beyond the last attack. Count the
      // sounding duration after monophonic retriggers cut earlier notes.
      if (i !== 1 && next && next[0] > n[0] && events[j - 1]?.[0] !== n[0])
        n[2] = Math.max(0.1, Math.min(n[2], next[0] - n[0]));
      leadBars = Math.max(leadBars, phraseBars(n[0], n[2]));
    }
    occupied = Math.max(occupied, occupiedBars(events, i !== 3));
  }
  // Drop surplus silent bars but honor the full release of the lead.
  score.bars = Math.max(leadBars, Math.min(score.bars, occupied));
  for (const i of lanes) {
    if (i === 3) continue;
    for (const n of score.tracks[i])
      n[2] = Math.max(0.1, Math.min(n[2], score.bars * 16 - n[0]));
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
