import {
  applyPatch,
  arrange,
  drumMap,
  editRules,
  parseReply,
  transportCommands,
} from "./patch.ts";
import {
  clamp,
  draft,
  dry,
  hasMusic,
  occupiedBars,
  synthNames,
  type Note,
  type Score,
} from "./score.ts";
import type { Measurements } from "./listen.ts";

export const destinations = {
  Hum: 0,
  Pads: 1,
  Bass: 2,
  Beatbox: 3,
  Synth: 4,
} as const;
export const instruments = {
  keys: "Hum",
  pads: "Pads",
  bass: "Bass",
  drums: "Beatbox",
  synth: "Synth",
} as const;
export const takes = Object.keys(destinations) as Take[];
export type Take = keyof typeof destinations;
export type Target = Take | "Auto";
export type Phrase = Measurements & { target: Target; durationMs: number };

export function audioCapable(vendor: string, model: string) {
  return vendor === "gemini"
    ? /^gemini-/.test(model)
    : vendor === "openai" &&
        /^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(model);
}

export function validTake(take: Phrase): boolean {
  if (
    !take ||
    typeof take.target !== "string" ||
    !Number.isFinite(take.durationMs) ||
    take.durationMs < 1 ||
    take.durationMs > 52000 ||
    (take.target !== "Auto" && !Object.hasOwn(destinations, take.target)) ||
    Object.keys(take).some(
      (k) => !["target", "durationMs", "hits", "tones"].includes(k),
    )
  )
    return false;
  const valid = (items: number[][], drums: boolean) =>
    Array.isArray(items) &&
    items.length <= 128 &&
    items.every(
      (row, i) =>
        Array.isArray(row) &&
        row.length === (drums ? 3 : 4) &&
        row.every(Number.isFinite) &&
        row[0] >= 0 &&
        row[0] < take.durationMs &&
        (!i || row[0] > items[i - 1][0]) &&
        row[2] > 0 &&
        row[2] <= 1 &&
        (drums
          ? row[1] >= 0 && row[1] <= 16
          : Number.isInteger(row[1]) &&
            row[1] >= 1 &&
            row[1] <= 127 &&
            row[3] > 0 &&
            row[3] <= take.durationMs + 50),
    );
  return valid(take.hits, true) && valid(take.tones, false);
}

export const subdivisions = [0, 4, 8, 12, 16, 24, 32];
export const spokenCommands = [...transportCommands, "stop listening"];

// Expose breaks between clusters of measurements. Only the selected model
// decides whether a break separates a spoken direction from the performance.
export function phraseStarts({ hits, tones, target }: Phrase) {
  const starts = [0];
  if (target !== "Auto") return starts;
  const events = hits.concat(tones).sort((a, b) => a[0] - b[0]);
  let end = events[0]?.[0] ?? 0;
  for (const [ms, , , duration] of events) {
    if (ms - end >= 260 && starts.length < 12) starts.push(ms);
    end = Math.max(end, ms + (duration ?? 150));
  }
  return starts;
}

// Put the measured sections beside the sound so a short spoken cue does
// not hide a longer tune. Nothing is classified or trimmed here.
export function sectionCue(take: Phrase) {
  const starts = phraseStarts(take);
  if (starts.length < 2) return;
  const summary = starts.map((ms, i) => {
    const events = take.tones.filter(
      (t) => t[0] >= ms && t[0] < (starts[i + 1] ?? Infinity),
    );
    const intervals = events.slice(1).map((t, j) => t[0] - events[j][0]);
    return (
      ms +
      "ms: " +
      events.length +
      " tones, intervals in ms [" +
      intervals.join(",") +
      "]"
    );
  });
  return (
    "Listen to each section through the END. " +
    summary.join(". ") +
    ". If spoken words introduce a rhythm or tune, use the words as the instrument direction. Select the music startMs and return timing and measured labels, including zeros for speech. Never use edit to transcribe a performance. If it is all music use startMs 0. Only speech without music may issue an edit or transport."
  );
}

export function takeInstructions(take: Phrase) {
  const { target, hits, tones } = take;
  const auto = target === "Auto";
  const starts = phraseStarts(take);
  return [
    "Listen to the audio. Return one compact JSON object. Return {} for noise or an unclear idea. Hits and tones are two measurements of the same audio. A sung syllable can produce a hit and a tone. Label it once. Separate parts only when you hear distinct sounds. Omit unused parts. When a correction is provided, reinterpret this same performance following that feedback. For music return a timing object (bpm, bars, grid and optional swing, strength, offset) alongside the performed parts as top-level arrays. No accompaniment or effects.",
    starts.length > 1 &&
      `There are breaks before these events (ms): ${starts.slice(1).join(", ")}. For a performance select startMs FIRST. Use 0 for music throughout, including rests. For spoken directions followed by music choose the first musical section after speech from that list. Keep full-length label arrays with zeros before startMs. Count bars and infer beat intervals only from the music.`,
    (auto || target === "Beatbox") &&
      `Beatboxing: drums must contain exactly ${hits.length} integers, one per hit [startMs, brightness, strength]. ${drumMap}, 0 ignore. Prefer kick for b/p/boom, snare for pf/k/ka, hats for ts/t/ch. Use the others only when clearly performed. No MIDI drums. Pitched kicks are not bass.`,
    auto &&
      "Choose the instrument from sound, articulation, musical role and any spoken direction. Speech introducing a performance describes its sound. Ignore the speech events and transcribe the performance. Use keys for natural sung or piano melodies, bass for a deliberate low bass line, pads for sustained airy textures, synth for electronic leads, plucks or brass. Respect the user's requested instrument first. A melody is one part, even if it crosses registers. Avoid replacing an unrelated part.",
    (auto || target === "Synth") &&
      "For a performed synth part, use synth for pitches and voice for the sound (0 lead, 1 pluck, 2 brass). Only set voice with a synth performance.",
    target !== "Beatbox" &&
      `Humming or scat${auto ? "" : " into " + (target === "Hum" ? "keys" : target.toLowerCase()) + " only"}. Return exactly ${tones.length} integers per part, one per tone [startMs, approximate MIDI, strength, durationMs]. 0 ignore or MIDI 21–108. Infer key and contour from the voice and score. Correct tuning and octave slips. Keep deliberate chromatic notes and repeated syllables.`,
    "Measurements can miss quiet attacks, merge syllables or count noise. Listen through FIRST. Use 0 to suppress errors. Only to supply missing sounds or replace a zeroed measurement, include extra rows [lane,startMs,pitch,durationMs,velocity]. Lane 0 keys, 1 pads, 2 bass, 3 drums, 4 synth. Use absolute times in the clip and velocity 0.01–1. Honor the target. Preserve pickups, rests, slides between notes, fast doubles and accents. Do not add a fill.",
    "Infer pulse and subdivision from repeated intervals and accents. If every track is empty, ignore the default score tempo and bar count. A beat lasting T ms gives 60000/T BPM. Check how the performed onsets fit this pulse before snapping. timing.bpm is performed tempo 40–220. Set timing.bars to the length of THIS phrase in 4/4 (1 to 8 bars). A single measure loops in one bar. Exclude the pause at the end. Prefer the shortest complete loop and do not double the downbeat at a loop boundary. Later takes fit the project. grid is subdivisions per 4/4 bar: 4/8/16/32 straight, 12/24 triplets, 0 free. swing 0.5 straight to 0.75 heavy, strength 0–1 timing correction. Preserve groove. The first selected event starts at step zero. Use offset 0–15 sixteenths only for an intentional pickup, never for mic pre-roll.",
    auto &&
      `Only for speech WITHOUT a musical performance, for spoken controls return {"transport":"play"} using ${spokenCommands.join(", ")}. For a spoken edit wrap the change in "edit", e.g. {"edit":{"bpm":108}}. Never combine actions. Rules inside edit only:\n${editRules}`,
  ]
    .filter(Boolean)
    .join("\n");
}

type Outcome = { score: Score; lanes: number[] } | { transport: string };

// The model specifies the pulse, subdivision, feel and pitch. The renderer
// applies the plan to measured onsets with no independent tempo or key guess.
function placement(value: unknown, sessionBpm: number) {
  const plan = value === undefined ? {} : parseReply(value);
  const {
    bpm = sessionBpm,
    bars,
    grid = 0,
    swing = 0.5,
    strength = 1,
    offset = 0,
  } = plan;
  if (
    Object.keys(plan).some(
      (k) =>
        !["bars", "bpm", "grid", "swing", "strength", "offset"].includes(k),
    ) ||
    (bars !== undefined &&
      (typeof bars !== "number" ||
        !Number.isInteger(bars) ||
        bars < 1 ||
        bars > 8)) ||
    typeof bpm !== "number" ||
    !Number.isFinite(bpm) ||
    bpm < 40 ||
    bpm > 220 ||
    typeof grid !== "number" ||
    !subdivisions.includes(grid) ||
    typeof swing !== "number" ||
    !(swing >= 0.5 && swing <= 0.75) ||
    typeof strength !== "number" ||
    !(strength >= 0 && strength <= 1) ||
    typeof offset !== "number" ||
    !(offset >= 0 && offset < 16)
  )
    throw Error("The model missed the beat. Try a shorter phrase.");
  const steps = (ms: number) => (ms * bpm) / 15000;
  const place = (notes: Note[], origin: number) => {
    const original = notes.map((n) => steps(n[0] - origin) + offset);
    const positions = original.map((t) => {
      if (!grid || !strength) return t;
      const pair = 32 / grid;
      const base = Math.floor(t / pair) * pair;
      const nearest = [base, base + swing * pair, base + pair].reduce((a, b) =>
        Math.abs(b - t) < Math.abs(a - t) ? b : a,
      );
      // A late hit must not round into a new, otherwise empty bar.
      const end = (bars ?? 8) * 16;
      if (nearest >= 128 || (t < end && nearest >= end)) return t;
      return strength === 1 ? nearest : t + (nearest - t) * strength;
    });
    for (let i = 0; i < notes.length; i++) {
      // Do not collapse fast doubles, flams or fills onto the same sample.
      const t = positions[i];
      notes[i][0] =
        t === positions[i - 1] || t === positions[i + 1] ? original[i] : t;
      if (notes[i][0] >= 128)
        throw Error("Take exceeds eight bars. Try a shorter phrase.");
    }
  };
  return { bpm, bars, steps, place };
}

// Some models pad a spoken lead-in at the wrong end of the label list.
// Only realign if every selected event has exactly one label, in order.
function alignLabels(labels: unknown, events: number[][], from: number) {
  if (Array.isArray(labels)) {
    if (!from && labels.length === events.length) return labels;
    if (from) {
      const start = events.findIndex(([ms]) => ms >= from);
      const skip = start < 0 ? events.length : start;
      if (
        labels.length === events.length &&
        labels.slice(0, skip).every((x) => x === 0)
      )
        return labels;
      const notes =
        labels.length === events.length
          ? labels.filter((x) => x !== 0)
          : labels;
      if (notes.length === events.length - skip)
        return [...Array(skip).fill(0), ...notes];
    }
  }
  throw Error("Model lost the timing. Try a shorter phrase.");
}

export function interpretReply(
  score: Score,
  take: Phrase,
  raw: string,
): Outcome {
  const reply = parseReply(raw);
  if (take.target === "Auto" && Object.keys(reply).length === 1) {
    if (Object.hasOwn(reply, "edit"))
      return { score: applyPatch(score, reply.edit), lanes: [] };
    if (
      typeof reply.transport === "string" &&
      spokenCommands.includes(reply.transport)
    )
      return { transport: reply.transport };
  }
  const selected = reply.startMs === undefined ? 0 : reply.startMs;
  if (
    typeof selected !== "number" ||
    (selected !== 0 && !phraseStarts(take).includes(selected))
  )
    throw Error("The model missed the start of the phrase. Try again.");
  const from = selected;
  const plan = placement(reply.timing, score.bpm);
  const result = draft(score);
  if (!hasMusic(score)) result.bpm = plan.bpm;
  const lanes: number[] = [];
  let start = Infinity;
  function add(
    lane: number,
    ms: number,
    id: number,
    duration: number,
    velocity: number,
  ) {
    if (ms < from) return;
    if (take.target !== "Auto" && destinations[take.target] !== lane)
      throw Error("The model chose another track. Take unchanged.");
    if (result.tracks[lane] === score.tracks[lane]) {
      lanes.push(lane);
      result.tracks[lane] = [];
      result.effects[lane] = dry();
      if (!result.levels[lane]) result.levels[lane] = 0.9;
    }
    start = Math.min(start, ms);
    result.tracks[lane].push([
      ms,
      id,
      lane === 3 ? 1 : clamp(plan.steps(duration), 0.1, 128),
      velocity,
    ]);
  }
  const assigned = new Uint8Array(take.tones.length);
  for (const [key, labels] of Object.entries(reply)) {
    if (
      key === "timing" ||
      key === "extra" ||
      key === "startMs" ||
      key === "voice"
    )
      continue;
    if (!Object.hasOwn(instruments, key))
      throw Error("Unexpected instrument. Take unchanged.");
    const lane = destinations[instruments[key as keyof typeof instruments]];
    const timing = lane === 3 ? take.hits : take.tones;
    const part = alignLabels(labels, timing, from);
    for (let i = 0; i < part.length; i++) {
      if (part[i] === 0) continue;
      if (lane !== 3) {
        if (assigned[i])
          throw Error(
            "Two tracks claimed the same note. Choose one instrument and retry.",
          );
        assigned[i] = 1;
      }
      const [ms, , velocity, duration] = timing[i];
      add(lane, ms, part[i], duration, velocity);
    }
  }
  if (reply.extra !== undefined) {
    if (!Array.isArray(reply.extra) || reply.extra.length > 128)
      throw Error("The model returned too many notes.");
    for (const row of reply.extra) {
      if (
        !Array.isArray(row) ||
        row.length !== 5 ||
        !row.every(Number.isFinite) ||
        !Object.values(destinations).includes(row[0]) ||
        row[1] < 0 ||
        row[1] >= take.durationMs ||
        row[3] <= 0 ||
        row[3] > take.durationMs ||
        row[4] <= 0 ||
        row[4] > 1
      )
        throw Error("Couldn’t place that sound. Try again.");
      add(row[0], row[1], row[2], row[3], row[4]);
    }
  }
  if (reply.voice !== undefined) {
    if (
      !lanes.includes(destinations.Synth) ||
      typeof reply.voice !== "number" ||
      !Number.isInteger(reply.voice) ||
      !synthNames[reply.voice]
    )
      throw Error("The model picked an unknown synth sound. Try again.");
    result.synth = reply.voice;
  }
  if (!lanes.length) throw Error("No clear idea detected. Try a target track.");
  // Keep every attack. The model sets the bar count, with the occupied
  // timeline as a lower bound, even for a loose pickup crossing a bar line.
  let bars = plan.bars ?? 1;
  for (const lane of lanes) {
    const notes = result.tracks[lane];
    notes.sort((a, b) => a[0] - b[0]);
    plan.place(notes, start);
    bars = Math.max(bars, occupiedBars(notes, !plan.bars));
  }
  const layered = score.tracks.some((t, i) => t.length && !lanes.includes(i));
  result.bars = layered ? Math.max(score.bars, bars) : bars;
  return {
    score: arrange(score, result, plan.bars ? bars * 16 : undefined),
    lanes,
  };
}
