import { applyAdjust, adjustRules, adjustSchema } from "./adjust.ts";
import { applyEffects, effectsRules, effectsSchema } from "./effects.ts";
import { applyRegion, regionRules, regionSchema } from "./region.ts";
import {
  applyTransform,
  transformRules,
  transformSchema,
} from "./transform.ts";
import { invalid, isMap } from "./command.ts";
import type { Score } from "./score.ts";

// A tool is a pure score operation. Both prompt and microphone edits use
// the same contract, even when a provider cannot enforce a JSON schema.
type Tool = {
  apply(score: Score, command: unknown): Score;
  rules: string;
  schema(score: Score, active: number[], batch?: boolean): object;
};
export const editTools = {
  adjust: { apply: applyAdjust, rules: adjustRules, schema: adjustSchema },
  region: { apply: applyRegion, rules: regionRules, schema: regionSchema },
  transform: {
    apply: applyTransform,
    rules: transformRules,
    schema: transformSchema,
  },
  effects: { apply: applyEffects, rules: effectsRules, schema: effectsSchema },
} satisfies Record<string, Tool>;

export const editLimit = 6;
export const toolRules = `${Object.values(editTools)
  .map((t) => t.rules)
  .join("\n")}
For multiple changes to existing music, use {"edits":[{"region":{"op":"trim","from":0,"to":16}},{"transform":{"op":"humanize","lane":0}}]}. Up to ${editLimit} single tools (${Object.keys(editTools).join(", ")}), in order. Each sees the preceding result. Do not rewrite the notes to perform a tool edit.`;
export const isTool = (key: string): key is keyof typeof editTools =>
  Object.hasOwn(editTools, key);
export function runTool(score: Score, command: unknown): Score {
  if (!isMap(command)) invalid();
  const keys = Object.keys(command);
  const id = keys[0];
  if (keys.length !== 1 || !isTool(id)) invalid();
  return editTools[id].apply(score, command[id]);
}
