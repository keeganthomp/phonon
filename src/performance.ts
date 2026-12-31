import { adjustRules } from "./adjust.ts";
import { chatAudioModel, astra } from "./catalog.ts";
import { grids, quantizeNotes } from "./transform.ts";
import { shapeInstructions, shapedPart } from "./shape.ts";
import { pitchedAnchors, timingReference, type Cue } from "./timing.ts";
import {
  applyPatch,
  arrange,
  drumMap,
  editRules,
  patternRules,
  parseReply,
  transportCommands,
} from "./patch.ts";
import {
  clamp,
  draft,
  dry,
  emptyScore,
  hasMusic,
  occupiedBars,
  synthNames,
  type Note,
  type Score,
} from "./score.ts";
import type { Measurements } from "./listen.ts";
import { tunedTones } from "./tuning.ts";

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
export type Phrase = Measurements & {
  target: Target;
  durationMs: number;
  shape?: boolean;
};

export function audioCapable(vendor: string, model: string) {
  return vendor === "gemini"
    ? /^gemini-/.test(model)
    : vendor === "openai" &&
        (model === chatAudioModel ||
          model.replace(/-\d{4}-\d\d-\d\d$/, "") === astra);
}

export function validTake(take: Phrase): boolean {
  if (
    !take ||
    typeof take.target !== "string" ||
    (take.shape !== undefined && typeof take.shape !== "boolean") ||
    !Number.isFinite(take.durationMs) ||
    take.durationMs < 1 ||
    take.durationMs > 52000 ||
    (take.target !== "Auto" && !Object.hasOwn(destinations, take.target)) ||
    Object.keys(take).some(
      (k) =>
        !["target", "durationMs", "hits", "tones", "cents", "shape"].includes(
          k,
        ),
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
  return (
    valid(take.hits, true) &&
    valid(take.tones, false) &&
    (take.cents === undefined ||
      (Array.isArray(take.cents) &&
        take.cents.length === take.tones.length &&
        take.cents.every((c) => Number.isInteger(c) && Math.abs(c) <= 50)))
  );
}

export const subdivisions = [0, ...grids];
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

// Give the model arithmetic for repeated spacing, never a chosen tempo.
// Whole multiples allow rests. Reject irregular gaps rather than forcing a grid.
function spacing(events: number[][]) {
  if (events.length < 4) return;
  const gaps = events.slice(1).map(([ms], i) => ms - events[i][0]);
  const unit = gaps.toSorted((a, b) => a - b)[Math.floor(gaps.length / 4)];
  if (unit < 70) return;
  let units = 0;
  for (const gap of gaps) {
    const n = Math.round(gap / unit);
    if (n < 1 || n > 8 || Math.abs(gap - n * unit) > unit * 0.16) return;
    units += n;
  }
  const ms = (events.at(-1)![0] - events[0][0]) / units;
  const equivalents = [4, 8, 16].flatMap((grid) => {
    const bpm = Math.round(240000 / (grid * ms));
    return bpm >= 40 && bpm <= 220 ? [bpm + " BPM at grid " + grid] : [];
  });
  if (equivalents.length)
    return Math.round(ms) + "ms = " + equivalents.join(" or ");
}

// A drifting singer and a chromatic line can measure the same. Offer the second
// reading beside the nearest keys and let the model decide by ear.
function driftCue(take: Phrase) {
  const tuned = tunedTones(take);
  if (tuned === take.tones) return "";
  const pitches = (tones: number[][]) => pitchedAnchors(tones).map((t) => t[1]);
  const [nearest, corrected] = [pitches(take.tones), pitches(tuned)];
  if (nearest.every((pitch, i) => pitch === corrected[i])) return "";
  return ` If the singer drifted off pitch, the intended notes may be [${corrected}]. Choose the reading that fits one key and repeats the hook consistently.`;
}

export function sectionCue(take: Phrase, bpm?: number): Cue {
  const starts = phraseStarts(take);
  if (take.shape) {
    // A breath can split a melody into sections. Keep the same time origin
    // and tempo across all of them, including the rests.
    const reference = timingReference(
      take.target === "Beatbox" ? [] : take.tones,
      take.target === "Auto" || take.target === "Beatbox" ? take.hits : [],
      bpm,
      starts.length === 2 ? starts[1] : undefined,
    );
    const drift = driftCue(take);
    if (drift && reference.text?.includes("MIDI contour"))
      reference.text += drift;
    if (starts.length === 1) return reference;
    return {
      text: [
        reference.text,
        `Breaks before [${starts.slice(1)}] ms. Keep the rests. If a spoken direction introduces music, use the requested sound and return {lead,bpm,bars,tracks} for the music only. Exclude ALL speech notes, move the musical entrance to step 0 and omit edit and transport.`,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  const lines: string[] = [];
  function describe(from: number, to: number) {
    const within = ([ms]: number[]) => ms >= from && ms < to;
    const tones = take.tones.filter(within);
    const hits = take.hits.filter(within);
    const tune = take.target !== "Beatbox" && spacing(tones);
    const rhythm =
      (take.target === "Beatbox" || take.target === "Auto") && spacing(hits);
    const facts = [
      tune && "tones " + tune,
      rhythm && rhythm !== tune && "hits " + rhythm,
    ].filter(Boolean);
    if (facts.length || to !== Infinity || from)
      lines.push(
        from +
          "ms: " +
          tones.length +
          " tones, " +
          hits.length +
          " hits" +
          (facts.length ? ". Repeated spacing: " + facts.join(". ") : ""),
      );
  }
  if (starts.length > 1) {
    describe(0, Infinity);
    if (lines.length) lines[0] = "Whole clip " + lines[0];
    starts.forEach((ms, i) => describe(ms, starts[i + 1] ?? Infinity));
    lines.push(
      "Listen through the END. If words introduce music, follow the direction, choose the music startMs and label speech with zeros.",
    );
  } else describe(0, Infinity);
  if (lines.length)
    return {
      text:
        lines.join("\n") +
        "\nUse the audio and accents to choose the pulse. The same spacing can have different subdivisions.",
    };
  return {};
}

export function takeInstructions(
  take: Phrase,
  correcting = false,
  score?: Score,
  hasPrevious = correcting,
) {
  const { target } = take;
  const auto = target === "Auto";
  const music = take.shape
    ? shapeInstructions(
        target === "Auto" ? undefined : destinations[target],
        !score || !hasMusic(score),
      )
    : closeInstructions(take);
  return [
    music,
    correcting &&
      "Follow the written correction. Return music only. Do not issue edits or transport.",
    hasPrevious &&
      `The user is correcting previous, their last interpretation. Use previous.lead for unnamed notes or "that" unless the user specifies a track. Each previous track contains [start,pitch,length,velocity] in sixteenths. For a local correction on the same part, return a top-level adjust only, applied to previous. ${adjustRules} For another instrument or a new interpretation, rework the recording with the requested changes. Respect the current target and preserve everything else.`,
    auto &&
      !correcting &&
      `Speech alone: return {"transport":"play"} using ${spokenCommands.join(", ")}. For a spoken edit wrap the change in "edit", e.g. {"edit":{"bpm":108}}. Keep speech edits separate from transport and recorded music. Rules inside edit only:\n${score && !hasMusic(score) ? patternRules : editRules}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function closeInstructions(take: Phrase) {
  const { target, hits, tones } = take;
  const auto = target === "Auto";
  const starts = phraseStarts(take);
  return [
    "Listen to the whole clip. Return one compact JSON object, {} if unclear. For music return timing and top-level part arrays. No accompaniment, fills or effects. Hits and tones measure the SAME sound. Label each sound once. Omit unused parts.",
    starts.length > 1 &&
      `Select startMs FIRST. Use 0 for music throughout (including rests). For speech introducing music, choose the musical section start from [${starts.slice(1).join(",")}]. Label speech with zeros and infer timing from music only.`,
    (auto || target === "Beatbox") &&
      `drums: exactly ${hits.length} integers for hits [ms,brightness,strength]. 0 ignore, ${drumMap}. Prefer kick for b/p/boom, snare for pf/k/ka, hats for ts/t/ch. Pitched kicks are drums. Keep consistent labels on repeats.`,
    auto &&
      "Follow any spoken instrument direction first. Otherwise infer from articulation and role: keys for sung melodies, bass for deliberate low lines, pads for airy sustains, synth for electronic leads, plucks or brass. Keep a melody on one track across registers. Preserve unrelated parts.",
    (auto || target === "Synth") &&
      "Only with synth pitches set voice (0 lead, 1 pluck, 2 brass).",
    target !== "Beatbox" &&
      `Pitched parts${auto ? "" : " (" + (target === "Hum" ? "keys" : target.toLowerCase()) + " only)"}: exactly ${tones.length} integers each for tones [ms,approximate MIDI,strength,durationMs]. 0 ignore or MIDI 21–108. Infer key and contour from audio and score. Correct drifting pitch and octave slips. Keep chromatic steps and repeated syllables. Vibrato is one note.`,
    "Preserve rests, doubles and accents. Zero false detections. For missed sounds or to replace zeroed events only, supply extra rows [lane,absoluteMs,pitch,durationMs,velocity 0.01–1]. Lanes 0 keys, 1 pads, 2 bass, 3 drums, 4 synth. Respect take.target.",
    "timing: infer bpm 40–220 from performed pulse (60000/beatMs), accents and onset fit. bars 1–8 = shortest complete 4/4 loop for THIS phrase. Exclude trailing silence or a repeated downbeat. First take sets tempo. Overdubs fit the project. grid per bar: 4/8/16/32 straight, 12/24 triplets, 0 free. Optional swing 0.5–0.75, strength 0–1 for snapping. Preserve groove. First event starts at zero. Use offset 0–15 sixteenths only for a pickup, never mic pre-roll.",
  ]
    .filter(Boolean)
    .join("\n");
}

type Outcome =
  | { score: Score; lanes: number[]; partBars?: number; shift?: number }
  | { transport: string };

// The session may have tiled a single performed bar across a longer arrangement.
// Use only the performed part for comparison and feedback.
// Shift is how far the phrase was turned to match the playhead, in steps.
export type Part = Score & { lead?: number; shift?: number };
export function partLanes({ tracks, lead }: Part) {
  const lanes = tracks.flatMap((notes, i) =>
    notes.length && i !== lead ? [i] : [],
  );
  if (lead !== undefined && tracks[lead]?.length) lanes.unshift(lead);
  return lanes;
}
export function isolate(
  score: Score,
  lanes: number[],
  bars: number,
  shift = 0,
): Part {
  return {
    ...score,
    lead: lanes[0],
    ...(shift && { shift }),
    bars,
    tracks: score.tracks.map((notes, i) =>
      lanes.includes(i) ? notes.filter(([at]) => at < bars * 16) : [],
    ),
  };
}

// Turn a loop around its own length. A phrase that crosses the bar line wraps
// to the downbeat, where it sounded against the playing loop.
function turn(score: Score, lanes: number[], by: number): Score {
  const end = score.bars * 16;
  const tracks = score.tracks.slice();
  for (const lane of lanes)
    tracks[lane] = tracks[lane]
      .map(([at, ...rest]): Note => {
        const step = Math.round((((at + by) % end) + end) * 1000) / 1000;
        return [step % end, ...rest];
      })
      .sort((a, b) => a[0] - b[0]);
  return { ...score, tracks };
}

// Show the model a phrase in the order it was performed. Keep the shift so a
// correction can return to the same entrance.
export function phraseOrder(part: Part): Part {
  if (!part.shift) return part;
  return { ...part, ...turn(part, partLanes(part), -part.shift) };
}

// Compare the lead with each possible entrance to skip a spoken direction,
// then use the attack's place in the loop. Whole steps absorb device latency
// and keep the swing and phrasing inside the performance.
function entranceShift(take: Phrase, part: Score, lead: number, clock: number) {
  const notes = part.tracks[lead].map(([at]) => at).sort((a, b) => a - b);
  const events =
    lead !== destinations.Beatbox && take.tones.length ? take.tones : take.hits;
  const step = 15000 / part.bpm;
  let first: number | undefined,
    best = Infinity;
  for (const from of phraseStarts(take)) {
    const times = events.filter(([ms]) => ms >= from).map(([ms]) => ms);
    if (!times.length) continue;
    const near = (ms: number, list: number[]) =>
      Math.min(200, ...list.map((t) => Math.abs(t - ms)));
    const heard = notes.map((at) => times[0] + (at - notes[0]) * step);
    // Count notes without an attack and attacks without a note.
    const miss =
      heard.reduce((sum, ms) => sum + near(ms, times), 0) / heard.length +
      times.reduce((sum, ms) => sum + near(ms, heard), 0) / times.length;
    if (miss < best) {
      best = miss;
      first = times[0];
    }
  }
  if (first === undefined) return 0;
  return Math.round(clock + first / step - notes[0]);
}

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
  const place = (notes: Note[], origin: number, pitched: boolean) => {
    for (const note of notes) note[0] = steps(note[0] - origin) + offset;
    if (grid && strength)
      quantizeNotes(
        notes,
        { grid, swing, strength },
        (bars ?? 8) * 16,
        pitched ? steps(20) : 0,
      );
    if (notes.some(([at]) => at >= 128))
      throw Error("Take exceeds eight bars. Try a shorter phrase.");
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
  previous?: Part,
  correcting = !!previous,
  playhead?: number,
): Outcome {
  const reply = parseReply(raw);
  if (previous && Object.hasOwn(reply, "adjust")) {
    const adjusted = applyPatch(previous, reply);
    const lanes = partLanes({ ...adjusted, lead: previous.lead });
    return installPart(score, take, adjusted, lanes, true, previous.shift);
  }
  if (
    !correcting &&
    take.target === "Auto" &&
    Object.keys(reply).length === 1
  ) {
    if (Object.hasOwn(reply, "edit"))
      return { score: applyPatch(score, reply.edit), lanes: [] };
    if (
      typeof reply.transport === "string" &&
      spokenCommands.includes(reply.transport)
    )
      return { transport: reply.transport };
  }
  if (!Object.keys(reply).length)
    throw Error("No clear idea detected. Try humming a short phrase.");
  // Only another audible part gives the performer something to play along to.
  const locked = (part: Score, lanes: number[]) =>
    playhead !== undefined &&
    part.bpm === score.bpm &&
    score.tracks.some(
      (notes, i) => notes.length && score.levels[i] && !lanes.includes(i),
    )
      ? entranceShift(take, part, lanes[0], playhead)
      : 0;
  if (take.shape) {
    const target =
      take.target === "Auto" ? undefined : destinations[take.target];
    const part = shapedPart(reply, target, score, take);
    return installPart(
      score,
      take,
      part.score,
      part.lanes,
      true,
      locked(part.score, part.lanes),
    );
  }
  const selected = reply.startMs === undefined ? 0 : reply.startMs;
  if (
    typeof selected !== "number" ||
    (selected !== 0 && !phraseStarts(take).includes(selected))
  )
    throw Error("The model missed the start of the phrase. Try again.");
  const from = selected;
  const plan = placement(reply.timing, score.bpm);
  const result = emptyScore();
  result.bpm = plan.bpm;
  result.synth = score.synth;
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
    if (!result.tracks[lane].length) lanes.push(lane);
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
    plan.place(notes, start, lane !== 3);
    bars = Math.max(bars, occupiedBars(notes, !plan.bars));
  }
  result.bars = bars;
  return installPart(
    score,
    take,
    result,
    lanes,
    !!plan.bars,
    locked(result, lanes),
  );
}

// Both a new performance and its later corrections enter the same arrangement.
function installPart(
  score: Score,
  take: Phrase,
  part: Score,
  lanes: number[],
  repeat = true,
  shift = 0,
) {
  shift %= part.bars * 16;
  if (shift) part = turn(part, lanes, shift);
  const result = draft(score);
  if (!hasMusic(score)) result.bpm = part.bpm;
  for (const lane of lanes) {
    if (take.target !== "Auto" && destinations[take.target] !== lane)
      throw Error("The model chose another track. Take unchanged.");
    result.tracks[lane] = part.tracks[lane];
    if (!result.levels[lane]) result.levels[lane] = 0.9;
    result.effects[lane] = dry();
    if (lane === destinations.Synth) result.synth = part.synth;
  }
  const { bars } = part;
  const layered = score.tracks.some((t, i) => t.length && !lanes.includes(i));
  result.bars = layered ? Math.max(score.bars, bars) : bars;
  return {
    score: arrange(score, result, repeat ? bars * 16 : undefined),
    lanes,
    partBars: bars,
    ...(shift && { shift }),
  };
}
