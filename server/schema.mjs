import { periods, transportCommands } from "../src/patch.ts";
import {
  spokenCommands,
  subdivisions,
  destinations,
} from "../src/performance.ts";
import { names, kit } from "../src/score.ts";

const object = (properties, ...required) => ({
  type: "object",
  properties,
  additionalProperties: false,
  ...(required.length && { required }),
});
const range = (minimum, maximum, type = "number") => ({
  type,
  minimum,
  maximum,
});
const choice = (values) => ({ type: "integer", enum: values });
const bars = range(1, 8, "integer");
const drumIds = kit.map((_, i) => i + 1);
const tempo = range(40, 220);
const amount = range(0, 1);
const midi = range(21, 108, "integer");

// Bound each note, not the outer array. Enumerating 128 copies of a nested
// tuple in the decoding grammar can exceed the provider's complexity limit.
function lane(pitch) {
  return {
    type: "array",
    items: {
      type: "array",
      prefixItems: [range(0, 127.999), pitch, range(0.1, 128), range(0.001, 1)],
      minItems: 3,
      maxItems: 4,
    },
  };
}
const edit = object({
  bars,
  bpm: tempo,
  style: choice([0, 1, 2]),
  levels: object({ ...names.map(() => range(0, 1.5)) }),
  tracks: object({
    0: lane(midi),
    1: lane(midi),
    2: lane(midi),
    3: lane(choice(drumIds)),
  }),
  repeat: choice(periods),
});
const timing = object(
  {
    bpm: tempo,
    grid: choice(subdivisions),
    bars,
    swing: range(0.5, 0.75),
    strength: amount,
    offset: range(0, 15.999),
  },
  "bpm",
  "grid",
  "bars",
);
const sound = object({ delay: amount, reverb: amount, filter: amount });

function changes(score) {
  const lanes = {};
  score?.tracks.forEach((track, i) => {
    if (track.length) lanes[i] = sound;
  });
  return Object.keys(lanes).length
    ? [edit, object({ effects: object(lanes) }, "effects")]
    : [edit];
}

function transport(commands) {
  return object({ transport: { type: "string", enum: commands } }, "transport");
}

// Every label refers to a measured event, including rests (label zero).
// A targeted recording cannot issue commands or touch another track.
export function responseSchema({ score, take }) {
  if (!take)
    return { anyOf: [...changes(score), transport(transportCommands)] };
  const { target, hits, tones } = take;
  const auto = target === "Auto";
  const labels = (count, items) => ({
    type: "array",
    items,
    minItems: count,
    maxItems: count,
  });
  const music = { timing };
  if (hits.length && (auto || target === "Beatbox"))
    music.drums = labels(hits.length, choice([0, ...drumIds]));
  const notes = labels(tones.length, { anyOf: [choice([0]), midi] });
  if (tones.length && (auto || target === "Hum")) music.keys = notes;
  if (tones.length && (auto || target === "Bass")) music.bass = notes;
  // Helium can supply a missing attack even if pitch tracking found no tone.
  music.extra = {
    type: "array",
    items: {
      type: "array",
      prefixItems: [
        choice(auto ? Object.values(destinations) : [destinations[target]]),
        range(0, take.durationMs - 1, "integer"),
        auto
          ? { anyOf: [choice(drumIds), midi] }
          : target === "Beatbox"
            ? choice(drumIds)
            : midi,
        range(1, take.durationMs, "integer"),
        range(0.01, 1),
      ],
      minItems: 5,
      maxItems: 5,
    },
  };
  const anyOf = [object(music, "timing"), object({})];
  if (auto)
    anyOf.push(
      object({ edit: { anyOf: changes(score) } }, "edit"),
      transport(spokenCommands),
    );
  return { anyOf };
}
