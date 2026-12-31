import { adjustRules } from "../score/adjust.ts";
import type { Hit, Tone } from "../listen/listen.ts";
import { drumMap, editRules, patternRules } from "../score/patch.ts";
import { hasMusic, maxBpm, minBpm, type Score } from "../score/score.ts";
import { shapeInstructions } from "./shape.ts";
import {
  destinations,
  phraseStarts,
  spokenCommands,
  type Phrase,
} from "./take.ts";
import { pitchedAnchors, timingReference, type Cue } from "../listen/timing.ts";
import { tunedTones } from "../listen/tuning.ts";

// Give the model arithmetic for repeated spacing, never a chosen tempo.
// Whole multiples allow rests. Reject irregular gaps rather than forcing a grid.
function spacing(events: (Hit | Tone)[]) {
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
    return bpm >= minBpm && bpm <= maxBpm ? [bpm + " BPM at grid " + grid] : [];
  });
  if (equivalents.length)
    return Math.round(ms) + "ms = " + equivalents.join(" or ");
}

// A drifting singer and a chromatic line can measure the same. Offer the second
// reading beside the nearest keys and let the model decide by ear.
function driftCue(take: Phrase) {
  const tuned = tunedTones(take);
  if (tuned === take.tones) return "";
  const pitches = (tones: Tone[]) => pitchedAnchors(tones).map((t) => t[1]);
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
    const within = ([ms]: Hit | Tone) => ms >= from && ms < to;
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
