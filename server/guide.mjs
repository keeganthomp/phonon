import { destinations, sectionCue } from "../src/performance.ts";
import { hasMusic, pitchedLanes } from "../src/score.ts";

// Derive the prompt, allowed response and expansion from the same timeline.
// Neither provider needs to copy timing data back across the network.
export function recordingContext(input) {
  const { score, take, correction } = input;
  const playing = score && hasMusic(score);
  const { text, guide } = sectionCue(take, playing ? score.bpm : undefined);
  // Empty project defaults would bias the first take toward 96 BPM and eight bars.
  const context = { ...input };
  if (score && !playing) {
    const { style, synth, levels, tracks } = score;
    context.score = { style, synth, levels, tracks };
  }
  if (!guide || correction) return { context, cue: text };

  const auto = take.target === "Auto";
  const leads = !auto
    ? [destinations[take.target]]
    : guide.lengths
      ? pitchedLanes
      : [3];
  const backing = !!guide.lengths && auto && !playing;
  const count = guide.bands ? 3 : guide.grid.length;
  const labels = guide.lengths ? "corrected MIDI pitches" : "drum IDs";
  const rule = guide.bands
    ? 'For three repeating mouth sounds, assign one drum ID per timbre in [low,mid,high] order. Return {"lead":3,"guide":[1,2,3]} for kick, snare, closed hat. Change IDs to match the audio. This uses the exact rhythm and accents above. Use full tracks for a different rhythm or other sounds.'
    : `If this rhythm fits by ear, prefer {lead,guide}. Set guide to exactly ${count} ${labels} in order to use these positions, lengths, accents and tempo. Set synth for track 4. Never repeat the lead. For changed timing or count use {lead,bpm,bars,tracks}.`;
  const extra = backing
    ? " With guide, write optional backing as backing:{lane,notes} on one different track."
    : "";
  return {
    context,
    cue: text + "\n" + rule + extra,
    guide: { ...guide, leads, backing, count },
  };
}

// Only a complete, explicit set of model choices may adopt the guide.
// All scores still go through the same validation, accent and mix logic.
export function expandGuide(reply, guide) {
  if (!Object.hasOwn(reply, "guide")) return reply;
  const { guide: labels, lead, backing, ...rest } = reply;
  if (
    !guide ||
    !Array.isArray(labels) ||
    labels.length !== guide.count ||
    !labels.every(Number.isInteger) ||
    !guide.leads.includes(lead) ||
    Object.keys(rest).some((key) => key !== "synth")
  )
    return;
  const tracks = {};
  if (backing !== undefined) {
    if (
      !guide.backing ||
      !backing ||
      !Number.isInteger(backing.lane) ||
      backing.lane === lead ||
      !Array.isArray(backing.notes) ||
      Object.keys(backing).length !== 2
    )
      return;
    tracks[backing.lane] = backing.notes;
  }
  tracks[lead] = guide.grid.map((at, i) => [
    at,
    labels[guide.bands?.[i] ?? i],
    guide.lengths?.[i] ?? 1,
  ]);
  return { ...rest, bpm: guide.bpm, bars: guide.bars, lead, tracks };
}
