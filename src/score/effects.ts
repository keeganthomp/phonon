import { isMap } from "./command.ts";
import { object, range } from "./schema.ts";
import type { Score } from "./score.ts";

// The first three slots predate per-track inserts. Keep this order in sync
// with the Rust lane ABI. Old projects omit every optional, bypassed effect.
// Suggested percentages are for prompts only. Every new take starts dry.
export const processors = {
  delay: { label: "Delay", suggested: 20 },
  reverb: { label: "Reverb", suggested: 22 },
  filter: { label: "Low-pass", suggested: 35 },
  highpass: { label: "High-pass", suggested: 15 },
  bass: { label: "Bass boost", suggested: 25 },
  air: { label: "Air boost", suggested: 25 },
  drive: { label: "Drive", suggested: 40 },
  compressor: { label: "Compression", suggested: 35 },
  chorus: { label: "Chorus", suggested: 30 },
  flanger: { label: "Flanger", suggested: 25 },
  tremolo: { label: "Tremolo", suggested: 20 },
  crush: { label: "Bitcrusher", suggested: 70 },
};
type Effect = keyof typeof processors;
export type Rack = Partial<Record<Effect, number>> & {
  delay: number;
  reverb: number;
  filter: number;
};
export const effectIds = Object.keys(processors) as Effect[];
export const dry = (): Rack => ({ delay: 0, reverb: 0, filter: 0 });

export function validRack(rack: unknown): rack is Rack {
  return (
    isMap(rack) &&
    Object.hasOwn(rack, "delay") &&
    Object.hasOwn(rack, "reverb") &&
    Object.hasOwn(rack, "filter") &&
    Object.entries(rack).every(
      ([key, value]) =>
        Object.hasOwn(processors, key) &&
        typeof value === "number" &&
        value >= 0 &&
        value <= 1,
    )
  );
}

const settings = effectIds.map((id) => {
  const { label, suggested } = processors[id];
  const name = id === label.toLowerCase() ? id : id + " (" + label + ")";
  return name + " " + suggested / 100;
});
export const effectsRules = `Only add effects when explicitly requested on existing parts. {"effects":{"0":{"reverb":0.18,"chorus":0.1}}}. Amounts 0 (bypass) to 1. Only send changed amounts. Suggested settings: ${settings.join(", ")}. Clear all on one track with {"effects":{"0":{"reset":true}}}.`;

export const rackSchema = object({
  ...Object.fromEntries(effectIds.map((id) => [id, range(0, 1)])),
  reset: { type: "boolean" },
});
export function effectsSchema(_score: Score, active: number[]) {
  return object(
    Object.fromEntries(active.map((i) => [i, { $ref: "#/$defs/rack" }])),
  );
}

export function applyEffects(score: Score, change: unknown): Score {
  if (!isMap(change) || !Object.keys(change).length)
    throw Error("Name a track and effect. No changes applied.");
  const effects = score.effects.slice();
  for (const [key, knobs] of Object.entries(change)) {
    const i = Number(key);
    if (
      String(i) !== key ||
      !score.tracks[i]?.length ||
      !isMap(knobs) ||
      !Object.keys(knobs).length
    )
      throw Error("Choose an effect on a recorded track. No changes applied.");
    const { reset, ...values } = knobs;
    const rack = { ...(reset ? dry() : effects[i]), ...values };
    if ((reset !== undefined && typeof reset !== "boolean") || !validRack(rack))
      throw Error(
        "Check the effect and its amount (0–100%). No changes applied.",
      );
    effects[i] = rack;
  }
  return { ...score, effects };
}
