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
const drum = choice(drumIds);
const anyPitch = { anyOf: [drum, midi] };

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
      3: lane(drum),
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

function adjustment(score, active) {
  const pitched = active.some((i) => i !== 3);
  const pitch = !active.includes(3) ? midi : pitched ? anyPitch : drum;
  const last = Math.max(...score.tracks.map((t) => t.length));
  const adjust = object(
    {
      lane: choice(active),
      notes: {
        type: "array",
        items: range(1, last, "integer"),
        minItems: 1,
      },
      match: pitch,
      pitch,
      shift: range(-128, 128),
      gain: range(0.01, 4),
      ...(pitched && {
        transpose: range(-87, 87, "integer"),
        stretch: range(0.01, 128),
      }),
    },
    "lane",
  );
  return object({ adjust }, "adjust");
}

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
  const from = pitchedLanes.filter((i) => lanes[i]);
  const active = Object.keys(lanes).map(Number);
  if (active.length) {
    options.push(
      object({ effects: object(lanes) }, "effects"),
      adjustment(score, active),
    );
  }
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

// A musical sketch can have a different note count from the measured events.
function loopSchema(target) {
  const choices =
    target === "Auto" ? Object.values(destinations) : [destinations[target]];
  return object(
    {
      bpm: tempo,
      bars,
      lead: choice(choices),
      ...(choices.includes(4) && { synth }),
      tracks: object(
        Object.fromEntries(
          choices.map((i) => [i, lane(i === 3 ? drum : midi)]),
        ),
      ),
    },
    "bpm",
    "bars",
    "lead",
    "tracks",
  );
}

// Gemini expands bounded arrays into one grammar per position. For long
// takes, describe the count and check it when applying the reply.
function labels(count, items) {
  return {
    type: "array",
    items,
    ...(count <= 32
      ? { minItems: count, maxItems: count }
      : { description: `Exactly ${count} labels in measurement order.` }),
  };
}

function guideSchema({ leads, lengths, backing, count }) {
  return object(
    {
      lead: choice(leads),
      ...(leads.includes(4) && { synth }),
      guide: labels(count, lengths ? midi : drum),
      ...(backing && {
        backing: object(
          {
            lane: choice(Object.values(destinations)),
            notes: lane(anyPitch),
          },
          "lane",
          "notes",
        ),
      }),
    },
    "lead",
    "guide",
  );
}

function closeSchema(take) {
  const { target, hits, tones } = take;
  const auto = target === "Auto";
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
        auto ? anyPitch : target === "Beatbox" ? drum : midi,
        range(1, take.durationMs, "integer"),
        range(0.01, 1),
      ],
      minItems: 5,
      maxItems: 5,
    },
  };
  return object(music, "timing", ...(starts.length > 1 ? ["startMs"] : []));
}

export function responseSchema(input, guide) {
  const { score, take, previous, correction } = input;
  if (!take)
    return { anyOf: [...changes(score), transport(transportCommands)] };
  const { target } = take;
  const auto = target === "Auto";
  const anyOf = [
    take.shape ? loopSchema(target) : closeSchema(take),
    object({}),
  ];
  if (guide) anyOf.unshift(guideSchema(guide));
  if (previous) {
    const lanes = previous.tracks.flatMap((t, i) => (t.length ? [i] : []));
    if (
      lanes.length &&
      (auto || (lanes.length === 1 && lanes[0] === destinations[target]))
    )
      anyOf.push(adjustment(previous, lanes));
  } else if (auto && !correction)
    anyOf.push(
      object({ edit: { anyOf: changes(score) } }, "edit"),
      transport(spokenCommands),
    );
  return { anyOf };
}
