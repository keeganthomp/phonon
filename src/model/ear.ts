import { drumSounds } from "../listen/drums.ts";
import type { Hit, Tone } from "../listen/listen.ts";
import { gridPositions, hundredths, pulse } from "../listen/pulse.ts";
import { connectNotes, performed } from "../listen/timing.ts";
import { readClip } from "../listen/wave.ts";
import {
  barSteps,
  clamp,
  drumLane,
  hasMusic,
  maxSteps,
  minLength,
  phraseBars,
  toSteps,
  type Score,
} from "../score/score.ts";
import { destinations, instruments, type Phrase } from "./take.ts";

// Turns a take into a loop on this device, from its measurements. The
// reply has the same shape as a model's, so it takes the same path to the
// score. It hears notes and hits, never words.
type Reply = Record<string, unknown>;

const bassLane = destinations.Bass;
// Where a melody lands when nobody chose: the first of these with room.
const melodyLanes = [destinations.Hum, destinations.Synth, destinations.Pads];
// A hum centered below C3 is a bass line. Basses play no higher than this.
const bassTop = 48;

const middle = (values: number[]) =>
  values.toSorted((a, b) => a - b)[values.length >> 1];

function melodyLane(pitches: number[], { tracks }: Score) {
  const free = (lane: number) => !tracks[lane].length;
  if (middle(pitches) < bassTop && free(bassLane)) return bassLane;
  // A full loop keeps its first tune. The newest line gives way.
  return melodyLanes.find(free) ?? destinations.Synth;
}

// Drop a tune sung in a comfortable range by whole octaves.
function toBass(pitches: number[]) {
  const over = Math.max(0, middle(pitches) - bassTop);
  return pitches.map((pitch) => pitch - 12 * Math.ceil(over / 12));
}

// Place the attacks on a beat. A clear swing or triplet feel survives. Other
// loose attacks move to the nearest free sixteenth, so the loop turns over
// in time.
function beat(events: (Hit | Tone)[], tail: number, tempo?: number) {
  const times = events.map(([ms]) => ms - events[0][0]);
  const clock = pulse(times, events, tail, tempo);
  if (!clock) return;
  const { bpm, swing, triplets } = clock;
  const grid = gridPositions(times, clock, tempo !== undefined);
  if (swing || triplets) return { bpm, grid };
  const slots = grid.map(Math.round);
  return {
    bpm,
    grid: grid.map((at, i) => {
      const slot = slots[i];
      const taken = slot === slots[i - 1] || slot === slots[i + 1];
      return taken || slot >= maxSteps ? at : slot;
    }),
  };
}

// Decide what was performed. A held note is a hum even though its start also
// reads as a hit. Mouth drums can hold a pitch too, but only a tune fills
// close to half of its phrase with it.
function read({ target, hits, tones }: Phrase) {
  if (target === "Beatbox") return performed([], hits);
  if (target !== "Auto") return performed(tones, []);
  if (hits.length <= 2 && tones.some((tone) => tone[3] >= 250))
    return performed(tones, []);
  const reading = performed(tones, hits);
  if (!reading.pitched || !hits.length) return reading;
  const sung = reading.anchors.reduce((sum, tone) => sum + tone[3], 0);
  const [first] = reading.events;
  const last = [...hits, ...tones].reduce(
    (end, [ms, , , duration = 0]) => Math.max(end, ms + duration),
    0,
  );
  return sung < 0.45 * (last - first[0]) ? performed([], hits) : reading;
}

// Name the drums of a beat. An attack that only ends the sound before it would
// add a drum nobody made and blur the beat, so it is left out.
function perceive(take: Phrase, audio: string) {
  const { events, pitched } = read(take);
  if (pitched || !events.length) return { events, sounds: [], pitched };
  const named = drumSounds(readClip(audio), events as Hit[]);
  return {
    events: events.filter((_, i) => named[i]),
    sounds: named.filter(Boolean),
    pitched,
  };
}

export function hear(score: Score, take: Phrase, audio: string): Reply {
  const { target, shape } = take;
  const { events, sounds, pitched } = perceive(take, audio);
  if (!events.length) return {};
  const sung = pitched ? (events as Tone[]) : [];
  const heard = sung.map((tone) => tone[1]);
  const lead =
    target !== "Auto"
      ? destinations[target]
      : pitched
        ? melodyLane(heard, score)
        : drumLane;
  const pitches = !pitched ? sounds : lead === bassLane ? toBass(heard) : heard;

  const tempo = hasMusic(score) ? score.bpm : undefined;
  const last = events.at(-1)!;
  const tail = last[3] ?? 0;
  // One to three notes carry no beat of their own.
  const { bpm, grid } =
    beat(events, tail, tempo) ?? beat(events, tail, score.bpm)!;
  const end = grid.at(-1)!;
  if (end >= maxSteps)
    throw Error("Take exceeds eight bars. Try a shorter phrase.");
  const bars = phraseBars(end, toSteps(tail, bpm));

  if (!shape) return closer(take, lead, pitches, events, { bpm, bars });
  const peak = Math.max(...events.map((event) => event[2]));
  const lengths = connectNotes(
    grid,
    sung.map((tone) =>
      clamp(toSteps(tone[3], bpm), minLength, bars * barSteps),
    ),
    bpm,
    0.9,
  );
  return {
    lead,
    bpm,
    bars,
    tracks: {
      [lead]: grid.map((at, i) => [
        at,
        pitches[i],
        hundredths(lengths[i] ?? 1),
        hundredths(clamp((0.9 * events[i][2]) / peak, 0.3, 1)),
      ]),
    },
  };
}

// Keep every attack exactly where it was performed.
function closer(
  take: Phrase,
  lead: number,
  pitches: number[],
  events: (Hit | Tone)[],
  timing: { bpm: number; bars: number },
): Reply {
  const [instrument] = Object.entries(instruments).find(
    ([, name]) => destinations[name] === lead,
  )!;
  const all: (Hit | Tone)[] = lead === drumLane ? take.hits : take.tones;
  // Blips that carry no beat stay out.
  const labels = all.map((event) => pitches[events.indexOf(event)] ?? 0);
  return { timing, [instrument]: labels };
}
