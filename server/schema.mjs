import { periods, transportCommands } from "../src/patch.ts";
import {
  spokenCommands,
  subdivisions,
  destinations,
  instruments,
  phraseStarts,
} from "../src/performance.ts";
import { names, kit, pitchedLanes, synthNames } from "../src/score.ts";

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
const synth = choice(synthNames.map((_, i) => i));
const controls = {
  bars,
  bpm: tempo,
  levels: object({ ...names.map(() => range(0, 1.5)) }),
};
const style = choice([0, 1, 2]);
const edit = object(
  {
    ...controls,
    style,
    synth,
    tracks: object({
      ...Object.fromEntries(pitchedLanes.map((i) => [i, lane(midi)])),
      3: lane(choice(drumIds)),
    }),
    repeat: choice(periods),
  },
  "tracks",
);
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
  const options = [
    edit,
    object({
      ...controls,
      ...(lanes[0] && { style }),
      ...(lanes[4] && { synth }),
    }),
  ];
  if (Object.keys(lanes).length)
    options.push(object({ effects: object(lanes) }, "effects"));
  const from = pitchedLanes.filter((i) => lanes[i]);
  const to = pitchedLanes.filter((i) => !lanes[i]);
  // Only expose moves that cannot overwrite a part. Keep them separate
  // from arrangement edits so changing an instrument cannot change notes.
  if (from.length && to.length)
    options.push(
      object(
        {
          move: {
            type: "array",
            prefixItems: [choice(from), choice(to)],
            minItems: 2,
            maxItems: 2,
          },
          ...(to.includes(4) && { synth }),
          ...(to.includes(0) && { style }),
        },
        "move",
      ),
    );
  return options;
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
  // Gemini expands bounded arrays into one grammar per position. For long
  // takes, describe the count and let interpretReply enforce it as usual.
  const labels = (count, items) => ({
    type: "array",
    items,
    ...(count <= 32
      ? { minItems: count, maxItems: count }
      : { description: `Exactly ${count} labels in measurement order.` }),
  });
  const starts = phraseStarts(take);
  const music =
    starts.length > 1
      ? {
          startMs: {
            ...choice(starts),
            description:
              "0 for music only. For speech followed by music, choose the first start after the spoken instruction.",
          },
          timing,
        }
      : { timing };
  for (const [name, mode] of Object.entries(instruments)) {
    if (!auto && mode !== target) continue;
    const drums = mode === "Beatbox";
    const count = drums ? hits.length : tones.length;
    if (count)
      music[name] = labels(
        count,
        drums ? choice([0, ...drumIds]) : { anyOf: [choice([0]), midi] },
      );
  }
  if (auto || target === "Synth") music.voice = synth;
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
  const anyOf = [
    object(music, "timing", ...(starts.length > 1 ? ["startMs"] : [])),
    object({}),
  ];
  if (auto)
    anyOf.push(
      object({ edit: { anyOf: changes(score) } }, "edit"),
      transport(spokenCommands),
    );
  return { anyOf };
}
