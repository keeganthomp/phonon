import {
  chatAudioModel,
  flashLite,
  helium,
  type Vendor,
} from "../src/model/catalog.ts";
import { modelText, type ModelInput } from "../src/model/context.ts";
import { parseReply } from "../src/score/patch.ts";
import { fail } from "./failure.ts";
import { gemini } from "./gemini.ts";
import { expandGuide, recordingContext } from "./guide.ts";
import { openai } from "./openai.ts";
import type { Provider } from "./request.ts";

// Never accept an endpoint from a caller. Credentials belong to one provider.
const providers: Record<Vendor, Provider> = { openai, gemini };

function select(vendor: Vendor, key: string) {
  if (!Object.hasOwn(providers, vendor))
    fail(400, "Choose OpenAI or Google Gemini.");
  if (typeof key !== "string" || !/^[!-~]{1,1024}$/.test(key))
    fail(401, "Enter a valid API key.");
  return providers[vendor];
}

const writesText = (provider: Provider, id: unknown): id is string =>
  typeof id === "string" &&
  /^[a-z0-9.-]{1,100}$/.test(id) &&
  provider.accepts(id);

// Prefer small, stable general-purpose aliases over dated snapshots.
function order(id: string) {
  const variant = /-\d{4}-\d\d-\d\d|preview|-exp/.test(id) ? 4 : 0;
  if (id === flashLite || id === chatAudioModel) return -3;
  if (id === helium) return -2;
  if (id === "gemini-3.1-flash-lite") return -1;
  if (/luna|nano|flash-lite|hydrogen|helium/.test(id)) return variant;
  if (/mini|flash|neon|terra/.test(id)) return variant + 1;
  return variant + 2;
}

export async function listModels(vendor: Vendor, key: string) {
  const provider = select(vendor, key);
  const ids = await provider.list(key);
  if (!ids) fail(502, "Invalid model list. Try again.");
  const models = [...new Set(ids.filter((id) => writesText(provider, id)))];
  if (!models.length)
    fail(403, "No compatible text models found for this key.");
  const { compare } = new Intl.Collator("en", { numeric: true });
  return models.sort((a, b) => order(a) - order(b) || compare(b, a));
}

export async function complete(
  vendor: Vendor,
  key: string,
  model: string,
  instructions: string,
  input: ModelInput,
  audio?: string,
) {
  const provider = select(vendor, key);
  if (!writesText(provider, model)) fail(400, "Choose a supported text model.");
  const { context, cue, guide } =
    "take" in input ? recordingContext(input) : { context: input };
  const raw = await provider.generate({
    key,
    model,
    instructions,
    input,
    text: modelText(context),
    cue,
    audio,
    guide,
  });
  let reply;
  try {
    reply = parseReply(raw);
  } catch {
    fail(502, "No complete score edit returned. Try a simpler request.");
  }
  const result = expandGuide(reply, guide);
  if (!result)
    fail(
      502,
      "The model lost the rhythm. Retry the take or try a shorter phrase.",
    );
  return JSON.stringify(result);
}
