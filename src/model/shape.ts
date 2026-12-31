import { isIndex } from "../score/command.ts";
import type { Hit, Tone } from "../listen/listen.ts";
import { drumMap, parseReply } from "../score/patch.ts";
import {
  activeLanes,
  byTime,
  clamp,
  drumLane,
  emptyScore,
  hasMusic,
  minLength,
  names,
  occupiedBars,
  phraseBars,
  steps,
  synthLane,
  toMs,
  validate,
  type Note,
  type Score,
} from "../score/score.ts";
import { destinations, type Phrase } from "./take.ts";
import { pitchedAnchors } from "../listen/timing.ts";

export function shapeInstructions(
  target: number | undefined,
  backing: boolean,
) {
  return [
    "Listen as a musician learning a hook by ear. Return one compact JSON object or {} for noise. Follow spoken directions. Exclude speech, keep sung words, hum and scat. Mouth percussion → drum groove.",
    "Infer pulse from recurring accents and key from sustained tones, phrase endings and the loop. Keep the sung octave unless directed otherwise. Preserve contour, blue notes, chromatic runs, swing, syncopation, pickups and rests. Correct isolated pitch and timing slips. Join broken sustains, recover missed syllables and keep the entire phrase. Let connected notes ring for 75–95% of their slot.",
    "take.tones [ms,approximate MIDI,strength,durationMs] and take.hits [ms,brightness,strength] measure the SAME sound. take.cents is how far each tone sits from its MIDI number. A steady or slowly moving offset is the singer’s own tuning. Trust the audio over weak pitch spikes on consonants.",
    "For music write {lead,bpm,bars,tracks}. lead is the primary track number. Tracks: 0 keys, 1 pads, 2 bass, 3 drums, 4 synth. Only for track 4 set synth (0 lead, 1 pluck, 2 brass).",
    target === undefined
      ? "Honor requested sounds first. Otherwise match the gesture: low rhythmic riff → bass, lyrical melody → keys, clipped pitched syllables → pluck, soaring hook → lead, airy sustains → pads. Keep one voice across the hook."
      : "Only write track " + target + ". No other track.",
    "bpm 40–220, match score.bpm if set. bars 1–8, shortest complete loop. tracks maps track numbers to [start,pitch,length] in sixteenths (16 per bar). Start at zero or an intentional pickup. Use whole steps except for swing, triplets and deliberate feel. Integer MIDI 21–108 or drum IDs: " +
      drumMap +
      ". Length 0.1–128. Three values preserve recorded accents on a matching lead. Add velocity 0.01–1 as fourth value for overrides, new notes, changed rhythms and backing. No effects or duplicate unisons. Max 128 events per track after repeating.",
    target === undefined &&
      (backing
        ? "For a pitched hook only, optionally add one quiet part on another track in a different register. Try sparse bass under a melody or soft chords above a bass riff. Hold common tones, move other voices by small intervals. Leave space. No backing for requested solos or drums."
        : "Add just the performed part in time with the loop. Use each bar’s harmony to resolve uncertain pitches. Prefer a suitable empty track. Never copy existing tracks."),
  ]
    .filter(Boolean)
    .join("\n");
}

// Three-value rows ask for the performer's touch. Only map a complete
// line of matching attacks. A new rhythm or a chord has no unique mapping.
function applyAccents(notes: Note[], source: (Hit | Tone)[], bpm: number) {
  if (notes.length < 2 || source.length !== notes.length) return;
  let peak = 0;
  for (let i = 0; i < notes.length; i++) {
    const elapsed = toMs(notes[i][0] - notes[0][0], bpm);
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
    lane === synthLane && score.synth === 1 ? 0.45 : lane === 0 ? 1 : Infinity;
  let peak = 0;
  let energy = 0;
  for (const note of score.tracks[lane]) {
    const velocity = note[3]!;
    peak = Math.max(peak, velocity);
    // The kit ignores note length. Budget a typical 300 ms hit in steps.
    const length =
      lane === drumLane
        ? 0.3 * stepsPerSecond
        : Math.min(note[2], decay * stepsPerSecond);
    energy += length * velocity ** 2;
  }
  return { peak, energy };
}

const loopFields = ["bpm", "bars", "lead", "tracks", "synth"];

// The model writes musical time directly. The engine bounds the score and
// balances the supporting part without guessing pitches or generating music.
export function shapedPart(
  reply: Record<string, unknown>,
  take: Phrase,
  session: Score,
) {
  const target = take.target === "Auto" ? undefined : destinations[take.target];
  const { bpm, bars, synth } = reply;
  const tracks = parseReply(reply.tracks);
  const fail = () =>
    Error("Couldn’t build that loop. Try a closer version in Review.");
  if (
    Object.keys(reply).some((key) => !loopFields.includes(key)) ||
    bars === undefined
  )
    throw fail();
  const part = emptyScore();
  for (const [key, events] of Object.entries(tracks)) {
    const i = Number(key);
    if (
      key !== String(i) ||
      !isIndex(i, names.length) ||
      !Array.isArray(events)
    )
      throw fail();
    part.tracks[i] = events;
  }
  const lanes = activeLanes(part);
  // The sole populated lane is unambiguous even if the model echoed an
  // incorrect lead index. Multiple parts always require an explicit lead.
  const lead = lanes.length === 1 ? lanes[0] : reply.lead;
  if (
    typeof lead !== "number" ||
    !lanes.includes(lead) ||
    (target !== undefined && lead !== target)
  )
    throw fail();
  if (lanes.length > 1) {
    if (target !== undefined || hasMusic(session)) throw fail();
    // Keep the model's explicit lead when it adds too many parts. There
    // is no reliable way to choose between competing accompaniments.
    if (lead === drumLane || lanes.length > 2) {
      for (const i of lanes) if (i !== lead) part.tracks[i] = [];
      lanes.splice(0, lanes.length, lead);
    } else if (lanes[0] !== lead) lanes.reverse();
  }
  const score = validate({
    ...part,
    bpm,
    bars,
    synth: part.tracks[synthLane].length ? (synth ?? 0) : 0,
  });
  let leadBars = 1,
    occupied = 1;
  for (const i of lanes) {
    const events = score.tracks[i].sort(byTime);
    if (i === lead && events.some((n) => n.length === 3))
      applyAccents(
        events,
        i === drumLane ? take.hits : pitchedAnchors(take.tones),
        score.bpm,
      );
    for (let j = 0; j < events.length; j++) {
      const n = events[j];
      n[3] ??= 0.82;
      if (i !== lead || i === drumLane) continue;
      const next = events[j + 1];
      // A chord or pad voice can ring beyond the last attack. Count the
      // sounding duration after monophonic retriggers cut earlier notes.
      if (i !== 1 && next && next[0] > n[0] && events[j - 1]?.[0] !== n[0])
        n[2] = clamp(next[0] - n[0], minLength, n[2]);
      leadBars = Math.max(leadBars, phraseBars(n[0], n[2]));
    }
    occupied = Math.max(occupied, occupiedBars(events, i !== drumLane));
  }
  // Drop surplus silent bars but honor the full release of the lead.
  score.bars = Math.max(leadBars, Math.min(score.bars, occupied));
  for (const i of lanes) {
    if (i === drumLane) continue;
    for (const n of score.tracks[i])
      n[2] = clamp(steps(score) - n[0], minLength, n[2]);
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
      (backing === drumLane ? 0.55 : 0.38) / support.peak,
      (0.5 * mix * hook.peak) / support.peak,
      0.4 * mix * Math.sqrt(hook.energy / support.energy),
    );
    for (const n of score.tracks[backing]) n[3] = n[3]! * gain;
  }
  return { score, lanes };
}
