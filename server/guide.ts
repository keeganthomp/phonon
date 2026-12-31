import type { TakeInput } from "../src/model/context.ts";
import { isMap, within } from "../src/score/command.ts";
import { harmonyCue } from "../src/listen/harmony.ts";
import { sectionCue } from "../src/model/instructions.ts";
import { destinations } from "../src/model/take.ts";
import {
  drumLane,
  hasMusic,
  pitchedLanes,
  toSteps,
} from "../src/score/score.ts";
import type { Guide as Timeline } from "../src/listen/timing.ts";

// The measured timeline, and what a model may do with it.
export type Guide = Timeline & {
  leads: number[];
  backing: boolean;
  count: number;
};

// Derive the prompt, allowed response and expansion from the same timeline.
// Neither provider needs to copy timing data back across the network.
export function recordingContext(input: TakeInput) {
  const { score, take, correction } = input;
  const playing = hasMusic(score);
  const { text, guide } = sectionCue(take, playing ? score.bpm : undefined);
  // Empty project defaults would bias the first take toward 96 BPM and eight bars.
  const { style, synth, levels, tracks } = score;
  const context = playing
    ? input
    : { ...input, score: { style, synth, levels, tracks } };
  if (!guide || correction) return { context, cue: text };

  const { target } = take;
  const leads =
    target !== "Auto"
      ? [destinations[target]]
      : guide.lengths
        ? pitchedLanes
        : [drumLane];
  const backing = !!guide.lengths && target === "Auto" && !playing;
  const count = guide.bands ? 3 : guide.grid.length;
  const labels = guide.lengths ? "corrected MIDI pitches" : "drum IDs";
  const harmony = guide.lengths
    ? harmonyCue(take.tones, playing ? score : undefined)
    : "";
  const rule = guide.bands
    ? 'For three repeating mouth sounds, assign one drum ID per timbre in [low,mid,high] order. Return {"lead":3,"guide":[1,2,3]} for kick, snare, closed hat. Change IDs to match the audio. This uses the exact rhythm and accents above. Use full tracks for a different rhythm or other sounds.'
    : `If this rhythm fits by ear, prefer {lead,guide} without tracks. Set guide to exactly ${count} ${labels} in order to adopt this timing and accents. For a different part, timing or count use {lead,bpm,bars,tracks}.`;
  const articulation = guide.lengths
    ? " If consonants cut a connected melody short, add gate:0.9 for a minimum fraction (0.25–1) of each adjacent slot. Omit for detached notes or rests."
    : "";
  const extra = backing
    ? " With guide, write optional backing as backing:{lane,notes} on one different track."
    : "";
  return {
    context,
    cue: [text, harmony, rule + articulation + extra]
      .filter(Boolean)
      .join("\n"),
    guide: { ...guide, leads, backing, count },
  };
}

// Only a complete, explicit set of model choices may adopt the guide.
// All scores still go through the same validation, accent and mix logic.
export function expandGuide(
  reply: Record<string, unknown>,
  guide: Guide | undefined,
): Record<string, unknown> | undefined {
  if (!Object.hasOwn(reply, "guide")) return reply;
  const { guide: labels, lead, backing, gate, ...rest } = reply;
  if (
    !guide ||
    !Array.isArray(labels) ||
    labels.length !== guide.count ||
    !labels.every(Number.isInteger) ||
    typeof lead !== "number" ||
    !guide.leads.includes(lead) ||
    (gate !== undefined && (!guide.lengths || !within(gate, 0.25, 1))) ||
    Object.keys(rest).some((key) => key !== "synth")
  )
    return;
  const tracks: Record<number, unknown> = {};
  if (backing !== undefined) {
    if (
      !guide.backing ||
      !isMap(backing) ||
      typeof backing.lane !== "number" ||
      !Number.isInteger(backing.lane) ||
      backing.lane === lead ||
      !Array.isArray(backing.notes) ||
      Object.keys(backing).length !== 2
    )
      return;
    tracks[backing.lane] = backing.notes;
  }
  const { grid, lengths, bpm } = guide;
  // Only bridge short gaps between adjacent syllables. Preserve held notes,
  // the end of the phrase and rests longer than a quarter second.
  tracks[lead] = grid.map((at, i) => {
    let length = lengths?.[i] ?? 1;
    if (gate !== undefined && i + 1 < grid.length) {
      const slot = grid[i + 1] - at;
      if (slot - length <= toSteps(250, bpm))
        length = Math.max(length, slot * gate);
    }
    return [at, labels[guide.bands?.[i] ?? i], length];
  });
  return { ...rest, bpm: guide.bpm, bars: guide.bars, lead, tracks };
}
