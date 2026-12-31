import type { Hit, Tone } from "./listen.ts";
import { gridPositions, hundredths, pulse } from "./pulse.ts";
import {
  clamp,
  maxSteps,
  minLength,
  phraseBars,
  toSteps,
} from "../score/score.ts";

// Ignore a lone quiet blip separated from a much stronger phrase when
// fitting its clock. The model still hears the whole recording and gets
// every measurement, including quiet pickups and fast grace notes.
export function pitchedAnchors(tones: Tone[]) {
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

// A repeated mouth kick can leave a pitch in every decay. When short,
// nearly identical tones are much weaker than the attacks, use the
// attacks for the clock. Leave both interpretations open to the model.
function percussiveTails(tones: Tone[], hits: Hit[]) {
  if (hits.length < 4 || tones.length < 2) return false;
  const pitches = tones.map((t) => t[1]);
  if (Math.max(...pitches) - Math.min(...pitches) > 3) return false;
  const strength = (events: (Hit | Tone)[]) =>
    events.reduce((sum, event) => sum + event[2], 0) / events.length;
  return strength(hits) > 1.5 * strength(tones);
}

export type Guide = {
  bpm: number;
  bars: number;
  grid: number[];
  lengths?: number[];
  bands?: number[];
};
export type Cue = { text?: string; guide?: Guide };

// A spoken direction can precede the hook. Offer a second origin on the same
// clock only across a clear pause. A breath is not a command.
function entrance(anchors: Tone[], at: number) {
  const index = anchors.findIndex(([ms]) => ms >= at);
  if (index < 2 || anchors.length - index < 4) return;
  const end = ([ms, , , duration]: Tone) => ms + duration;
  const pause = at - anchors[index - 1][0] - anchors[index - 1][3];
  if (pause < 400 || at - anchors[0][0] > end(anchors.at(-1)!) - at) return;
  return index;
}

// Expose clearly separated timbres without assigning drum sounds locally.
// Three groups are numbered from low to high, in attack order.
function timbreBands(brightness: number[]) {
  // Brightness spans a wider range at higher device sample rates.
  const gap = Math.max(5, Math.round(Math.max(...brightness) / 10));
  const bands: number[] = [];
  let band = -1,
    previous = -Infinity;
  for (const i of brightness
    .map((_, i) => i)
    .sort((a, b) => brightness[a] - brightness[b])) {
    if (brightness[i] - previous >= gap) band++;
    bands[i] = band;
    previous = brightness[i];
  }
  if (band === 2) return bands;
}

// Decide whether a phrase was sung or beaten, and which events carry its clock.
export function performed(tones: Tone[], hits: Hit[]) {
  const anchors = pitchedAnchors(tones);
  const sustained = anchors.reduce((sum, t) => sum + t[3], 0);
  const tails =
    sustained < 220 * anchors.length && percussiveTails(anchors, hits);
  const pitched =
    !hits.length ||
    (!tails &&
      anchors.length >= 2 &&
      (anchors.length >= hits.length || sustained >= 100 * hits.length));
  const events: (Hit | Tone)[] = pitched ? anchors : hits;
  return { anchors, events, pitched, tails };
}

// If consonants cut a connected melody short, hold each note for a share of its
// slot. Only bridge short gaps between adjacent syllables. Preserve held notes,
// the end of the phrase and rests longer than a quarter second.
export function connectNotes(
  grid: number[],
  lengths: number[],
  bpm: number,
  gate: number,
) {
  return lengths.map((length, i) => {
    if (i + 1 >= grid.length) return length;
    const slot = grid[i + 1] - grid[i];
    return slot - length <= toSteps(250, bpm)
      ? Math.max(length, slot * gate)
      : length;
  });
}

export function timingReference(
  tones: Tone[],
  hits: Hit[],
  tempo?: number,
  possibleEntrance?: number,
): Cue {
  const { anchors, events, pitched, tails } = performed(tones, hits);
  if (!events.length || (events.length < 2 && !tempo)) return {};
  const times = events.map(([t]) => t - events[0][0]);
  const tail = pitched ? anchors.at(-1)![3] : 0;
  const clock = pulse(times, events, tail, tempo);
  const melody = pitched
    ? `If melodic, preserve the performed register and the entire MIDI contour [${anchors.map((t) => t[1])}]. Check short outliers against the audio. In a repeated hook compare each pass and correct isolated pitch slips by ear. Consonants also make hits. Sing or hum → one pitched lead.`
    : undefined;
  if (!clock) return { text: melody };
  const { bpm, loose } = clock;

  const grid = gridPositions(times, clock, tempo !== undefined);
  const last = grid.at(-1)!;
  if (last >= maxSteps) return { text: melody };
  const bars = phraseBars(last, toSteps(tail, bpm));
  const feel = grid.some((t) => !Number.isInteger(t))
    ? "Keep the fractional steps for swing, triplets and uneven phrasing. Preserve elapsed time."
    : "Keep swing and triplets.";
  const timing = tempo
    ? "Use this tempo."
    : `For these positions return "bpm":${bpm}. If the recording suggests another beat, multiply ALL positions and lengths by your BPM / ${bpm}. Keep the original spacing across breaths.`;
  const reference = `${tempo ? "Project" : "Possible"} pulse ${bpm} BPM, ${bars} bar${bars === 1 ? "" : "s"}. Sixteenth positions [${grid}] from ${events[0][0]} ms. Last attack +${times.at(-1)} ms. ${feel} ${timing}`;
  // A model can explicitly adopt this exact timeline. Don't offer it for
  // sparse evidence or after rounding two different attacks to the same step.
  const guide: Guide | undefined =
    grid.length >= 4 && grid.every((at, i) => !i || at > grid[i - 1])
      ? { bpm, bars, grid }
      : undefined;

  if (!pitched) {
    const brightness = hits.map((h) => Math.round(h[1] * 100));
    const bands = timbreBands(brightness);
    const groups = bands
      ? ` Three distinct timbres in attack order [${bands.map((i) => ["low", "mid", "high"][i])}]. For mouth drums, match each low thump to kick 1, mid pop to snare 2 and high tick to closed hat 3 unless the audio clearly indicates another sound. Keep repeats consistent.`
      : " If beatboxing, match timbre and brightness across the phrase. Low, weighty → kick 1. Mid, noisy → snare 2. High, thin → hat 3.";
    const ambiguity = tails
      ? " Short, weaker pitches follow these attacks. Listen for repeated sung notes versus resonant percussion."
      : "";
    return {
      guide: guide && { ...guide, ...(bands && { bands }) },
      text: `${hits.length} attacks, ${tones.length} measurable tones.${ambiguity} ${reference} Attack brightness ×100 in order [${brightness}].${groups} Brief tones beneath thumps can be kicks.`,
    };
  }

  const lengths = anchors.map((t) =>
    clamp(Math.round(toSteps(t[3], bpm) * 10) / 10, minLength, maxSteps),
  );
  const text = `${melody} ${reference} Measured lengths [${lengths}].${loose ? " Loose timing. Infer the rhythm from the recording and keep the full span." : ""}`;
  const start =
    possibleEntrance === undefined
      ? undefined
      : entrance(anchors, possibleEntrance);
  if (start === undefined)
    return { text, guide: guide && { ...guide, lengths } };
  const pitches = anchors.slice(start).map((t) => t[1]);
  const positions = grid.slice(start).map((at) => hundredths(at - grid[start]));
  return {
    text: [
      `Listen to the opening first. Are there spoken instructions before ${possibleEntrance} ms? Decide by ear.`,
      `Music throughout, including sung lyrics: ${text}`,
      `Spoken request then music: apply the requested sound to ONLY the following ${pitches.length} notes. MIDI [${pitches}], positions [${positions}], lengths [${lengths.slice(start)}] in sixteenths at ${bpm} BPM. Do not play the spoken words.`,
    ].join("\n"),
  };
}
