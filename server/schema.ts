import { anyPitch, drum, midi } from "../src/score/adjust.ts";
import type { ModelInput } from "../src/model/context.ts";
import { rackSchema } from "../src/score/effects.ts";
import { finishes } from "../src/score/finish.ts";
import { object, range, choice } from "../src/score/schema.ts";
import { editTools, editLimit } from "../src/score/tools.ts";
import { periods, transportCommands } from "../src/score/patch.ts";
import {
  spokenCommands,
  subdivisions,
  destinations,
  instruments,
  phraseStarts,
  type Phrase,
  type Target,
} from "../src/model/take.ts";
import {
  activeLanes,
  drumLane,
  maxBars,
  maxBpm,
  maxSteps,
  minBpm,
  minLength,
  names,
  pitchedLanes,
  synthLane,
  synthNames,
  type Score,
} from "../src/score/score.ts";
import type { Guide } from "./guide.ts";

const bars = range(1, maxBars, "integer");
const tempo = range(minBpm, maxBpm);
const amount = range(0, 1);

// Bound each note, not the outer array. Enumerating 128 copies of a nested
// tuple in the decoding grammar can exceed the provider's complexity limit.
function lane(pitch: object) {
  return {
    type: "array",
    items: {
      type: "array",
      prefixItems: [
        range(0, maxSteps - 0.001),
        pitch,
        range(minLength, maxSteps),
        range(0.001, 1),
      ],
      minItems: 3,
      maxItems: 4,
    },
  };
}
const synth = choice(synthNames.map((_, i) => i));
const controls = {
  bars,
  bpm: tempo,
  finish: choice(finishes.map((_, i) => i)),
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
      [drumLane]: lane(drum),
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
function changes(score: Score) {
  const active = activeLanes(score);
  const options: object[] = [
    edit,
    object({
      ...controls,
      ...(active.includes(0) && { style }),
      ...(active.includes(synthLane) && { synth }),
    }),
  ];
  const from = pitchedLanes.filter((i) => active.includes(i));
  if (active.length) {
    // Declare the rack once instead of expanding twelve knobs on each
    // track for both single and multi-step replies. Earlier steps in a
    // batch can grow the loop and change the valid note indices.
    const actions = (batch: boolean) =>
      Object.entries(editTools).map(([id, tool]) =>
        object({ [id]: tool.schema(score, active, batch) }, id),
      );
    options.push(
      ...actions(false),
      object(
        {
          edits: {
            type: "array",
            items: { anyOf: actions(true) },
            description: `Apply up to ${editLimit} edits in order.`,
          },
        },
        "edits",
      ),
    );
  }
  const to = pitchedLanes.filter((i) => !active.includes(i));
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
          ...(to.includes(synthLane) && { synth }),
          ...(to.includes(0) && { style }),
        },
        "move",
      ),
    );
  return options;
}

function transport(commands: string[]) {
  return object({ transport: { type: "string", enum: commands } }, "transport");
}

const lanesFor = (target: Target): number[] =>
  target === "Auto" ? Object.values(destinations) : [destinations[target]];

// A musical sketch can have a different note count from the measured events.
function loopSchema(target: Target) {
  const choices = lanesFor(target);
  return object(
    {
      bpm: tempo,
      bars,
      lead: choice(choices),
      ...(choices.includes(synthLane) && { synth }),
      tracks: object(
        Object.fromEntries(
          choices.map((i) => [i, lane(i === drumLane ? drum : midi)]),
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
function labels(count: number, items: object) {
  return {
    type: "array",
    items,
    ...(count <= 32
      ? { minItems: count, maxItems: count }
      : { description: `Exactly ${count} labels in measurement order.` }),
  };
}

function guideSchema({ leads, lengths, backing, count }: Guide) {
  return object(
    {
      lead: choice(leads),
      ...(leads.includes(synthLane) && { synth }),
      guide: labels(count, lengths ? midi : drum),
      ...(lengths && { gate: range(0.25, 1) }),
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

function closeSchema(take: Phrase) {
  const { target, hits, tones } = take;
  const auto = target === "Auto";
  const starts = phraseStarts(take);
  const music: Record<string, object> =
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
        drums ? choice([0, ...drum.enum]) : { anyOf: [choice([0]), midi] },
      );
  }
  if (auto || target === "Synth") music.voice = synth;
  // Helium can supply a missing attack even if pitch tracking found no tone.
  music.extra = {
    type: "array",
    items: {
      type: "array",
      prefixItems: [
        choice(lanesFor(target)),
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

export function responseSchema(input: ModelInput, guide?: Guide) {
  const { score } = input;
  const rack = activeLanes(score).length ? { $defs: { rack: rackSchema } } : {};
  if (!("take" in input))
    return {
      ...rack,
      anyOf: [...changes(score), transport(transportCommands)],
    };
  const { take, previous, correction } = input;
  const { target } = take;
  const auto = target === "Auto";
  const canEdit = auto && !previous && !correction;
  const anyOf: object[] = [
    take.shape ? loopSchema(target) : closeSchema(take),
    object({}),
  ];
  if (guide) anyOf.unshift(guideSchema(guide));
  if (previous) {
    const lanes = activeLanes(previous);
    if (
      lanes.length &&
      (auto || (lanes.length === 1 && lanes[0] === destinations[target]))
    )
      anyOf.push(
        object({ adjust: editTools.adjust.schema(previous, lanes) }, "adjust"),
      );
  } else if (canEdit)
    anyOf.push(
      object({ edit: { anyOf: changes(score) } }, "edit"),
      transport(spokenCommands),
    );
  return { ...(canEdit && rack), anyOf };
}
