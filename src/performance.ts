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
  type Note,
  type Score,
} from "./score.ts";
import type { Measurements } from "./listen.ts";

export const destinations = { Hum: 0, Bass: 2, Beatbox: 3 } as const;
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

export function takeInstructions(take: Phrase) {
  const { target, hits, tones } = take;
  const auto = target === "Auto";
  return [
    "Listen to the audio. Return one compact JSON object. Return {} for noise or an unclear idea. Treat hits and tones as measurements of the SAME sound. Trust your ear. When a correction is provided, reinterpret this same performance following that feedback. For performed music include timing and only the performed parts, dry. No accompaniment or effects. Use zero for spurious measurements.",
    (auto || target === "Beatbox") &&
      `Beatboxing: drums must contain exactly ${hits.length} integers, one per hit [startMs, brightness, strength]. ${drumMap}, 0 ignore. Prefer kick for b/p/boom, snare for pf/k/ka, hats for ts/t/ch. Use the others only when clearly performed. No MIDI drums. Pitched kicks are not bass.`,
    target !== "Beatbox" &&
      `Humming or scat: use ${auto ? "keys for melody or bass for a low bass line" : target === "Hum" ? "keys only" : "bass only"}. Return exactly ${tones.length} integers per part, one per tone [startMs, approximate MIDI, strength, durationMs]. 0 ignore or MIDI 21–108. Infer key and contour from the voice and score. Correct tuning and octave slips. Keep deliberate chromatic notes and repeated syllables.`,
    "Measurements can miss quiet attacks, merge syllables or count noise. Listen through FIRST. Use 0 to suppress errors. Only to supply missing sounds or replace a zeroed measurement, include extra rows [lane,startMs,pitch,durationMs,velocity]. Lane 0 keys, 2 bass, 3 drums. Use absolute times in the clip and velocity 0.01–1. Honor the target. Preserve pickups, rests, slides between notes, fast doubles and accents. Do not add a fill.",
    'Infer pulse and subdivision from intervals, accents and the score. timing.bpm is performed tempo 40–220. Set timing.bars to the length of THIS phrase in 4/4 (1 to 8 bars). A single measure loops in one bar. Exclude the pause at the end. Prefer the shortest complete loop and do not double the downbeat at a loop boundary. The first take sets tempo. Later takes fit the project. grid is subdivisions per 4/4 bar: 4/8/16/32 straight, 12/24 triplets, 0 free. swing 0.5 straight to 0.75 heavy, strength 0–1 timing correction. Preserve groove. Optional offset 0–15 sixteenths for pickups. Example timing: {"bars":1,"bpm":112,"grid":16,"swing":0.5,"strength":0.92}.',
    auto &&
      `For spoken controls return {"transport":"play"} using ${spokenCommands.join(", ")}. For a spoken edit wrap the change in "edit", e.g. {"edit":{"bpm":108}}. Never combine actions. Rules inside edit only:\n${editRules}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const instruments = { drums: "Beatbox", keys: "Hum", bass: "Bass" } as const;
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
      if (nearest >= 128) return t;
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
  for (const [key, labels] of Object.entries(reply)) {
    if (key === "timing" || key === "extra") continue;
    if (!Object.hasOwn(instruments, key))
      throw Error("Unexpected instrument. Take unchanged.");
    const lane = destinations[instruments[key as keyof typeof instruments]];
    const timing = lane === 3 ? take.hits : take.tones;
    if (!Array.isArray(labels) || labels.length !== timing.length)
      throw Error("Model lost the timing. Try a shorter phrase.");
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] === 0) continue;
      const [ms, , velocity, duration] = timing[i];
      add(lane, ms, labels[i], duration, velocity);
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
        ![0, 2, 3].includes(row[0]) ||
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
