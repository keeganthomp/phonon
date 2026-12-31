import {
  audioCapable,
  deviceModel,
  expired,
  flashLite,
  modelName,
  type Limit,
  type Vendor,
} from "./catalog.ts";
import { hear } from "./ear.ts";
import { modelText, type EditInput, type TakeInput } from "./context.ts";
import {
  applyPatch,
  instructions,
  parseReply,
  transportCommands,
  protocolVersion,
} from "../score/patch.ts";
import type { Score } from "../score/score.ts";
import type { Phrase } from "./take.ts";

export const services = {
  openai: { label: "OpenAI", keys: "https://platform.openai.com/api-keys" },
  gemini: { label: "Gemini", keys: "https://aistudio.google.com/apikey" },
} as const satisfies Record<Vendor, object>;
export type { Vendor };
// The ticket holds the key, encrypted by the server. Consented means Talk has
// said who receives each phrase.
export type Cloud = {
  vendor: Vendor;
  ticket: string;
  models: string[];
  expires: number;
  consented?: boolean;
};
export type Custom = { url: string; model: string; key: string };
export type Provider = Custom | (Cloud & { model: string });
// Hears takes when no audio model is connected. Nothing leaves the browser.
export const device = { model: deviceModel } as const;
export type Listener = Provider | typeof device;
export const onDevice = (c: Listener): c is typeof device => c === device;

const limits: Record<Limit, string> = {
  daily: "Daily limit",
  allocation: "No quota",
  quota: "Quota limit",
  rate: "Rate limited",
  busy: "Busy",
  unavailable: "Unavailable",
};
export class ModelLimit extends Error {
  reason: Limit;
  constructor(message: string, reason: Limit) {
    super(message);
    this.reason = reason;
  }
}

export class ConnectionExpired extends Error {
  vendor: Vendor;
  constructor(message: string, vendor: Vendor) {
    super(message);
    this.vendor = vendor;
  }
}

// A discovery result belongs to just one connection. Remember the last
// availability error without retaining tickets, recordings or prompt text.
const failures = new WeakMap<string[], Map<string, Limit>>();
export function lastLimit(c: Cloud, id: string) {
  const reason = failures.get(c.models)?.get(id);
  return reason && limits[reason];
}
export function retryModel(p: Listener) {
  if (
    "vendor" in p &&
    p.vendor === "gemini" &&
    p.model !== flashLite &&
    p.models.includes(flashLite) &&
    !lastLimit(p, flashLite)
  )
    return { ...p, model: flashLite };
}
export function customEndpoint(value: string) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (loopback && url.protocol === "http:"))
  )
    throw Error("Use an HTTPS base URL or localhost.");
  return url.href.replace(/\/+$/, "");
}
export type RetryNotice = (message: string) => void;
type ModelOptions = {
  signal?: AbortSignal;
  onRetry?: RetryNotice;
  focus?: number;
};

// One deadline and one serialized payload, including after a capacity error.
// Never replay an ambiguous failure such as a dropped connection.
async function modelRequest(
  path: "models" | "edit" | "take",
  body: { vendor: Vendor } & Record<string, unknown>,
  signal?: AbortSignal,
  onRetry?: RetryNotice,
) {
  const limit = deadline(signal);
  const payload = JSON.stringify(body);
  const timeout = () =>
    Error("The model took too long. Retry or choose another model.");
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("/api/" + path, {
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Phonon": protocolVersion,
      },
      body: payload,
      signal: limit,
    }).catch(() => {
      signal?.throwIfAborted();
      if (limit.aborted) throw timeout();
      throw Error("Couldn’t reach Phonon. Check your connection.");
    });
    if (!response.headers.get("Content-Type")?.includes("application/json"))
      throw Error("Open the private studio to use cloud models.");
    const result = await response.json().catch(() => {
      throw Error("Incomplete response from Phonon. Try again.");
    });
    if (response.ok) return result;
    if (result.reason === expired)
      throw new ConnectionExpired(result.error, body.vendor);
    const delay = result.retryAfterMs;
    const failure = (message: string) =>
      Object.hasOwn(limits, result.reason)
        ? new ModelLimit(message, result.reason)
        : Error(message);
    if (Number.isFinite(delay) && delay > 3000) {
      const reason =
        response.status === 429 ? "Gemini rate limit" : "Gemini unavailable";
      throw failure(reason + " · Retry in " + Math.ceil(delay / 1000) + " s.");
    }
    if (
      attempt >= 2 ||
      ![503, 429].includes(response.status) ||
      !Number.isFinite(delay) ||
      delay < 0
    )
      throw failure(result.error || "Model request failed.");
    const ms = Math.max(delay, 1000 * 2 ** attempt) + Math.random() * 180;
    onRetry?.(
      (response.status === 429
        ? "Gemini rate limit"
        : result.reason === "busy"
          ? "Gemini busy"
          : "Gemini unavailable") +
        " · Retry " +
        (attempt + 1) +
        " of 2",
    );
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(signal?.aborted ? signal.reason : timeout());
      };
      const timer = setTimeout(() => {
        limit.removeEventListener("abort", cancel);
        resolve();
      }, ms);
      if (limit.aborted) cancel();
      else limit.addEventListener("abort", cancel, { once: true });
    });
  }
}
export async function connect(
  vendor: Vendor,
  key: string,
  signal: AbortSignal,
  onRetry?: RetryNotice,
): Promise<Cloud> {
  const { models, ticket, expires } = await modelRequest(
    "models",
    { vendor, key: key.trim() },
    signal,
    onRetry,
  );
  if (
    !Array.isArray(models) ||
    !models.length ||
    !models.every((x) => typeof x === "string") ||
    typeof ticket !== "string" ||
    !ticket ||
    !Number.isFinite(expires)
  )
    throw Error("No models found. Check your key.");
  return { vendor, models, ticket, expires };
}

export function receivesAudio(c: Listener) {
  return onDevice(c) || ("vendor" in c && audioCapable(c.vendor, c.model));
}
export function providerName(c: Provider) {
  return "vendor" in c ? services[c.vendor].label : new URL(c.url).host;
}
function deadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
async function generate(
  c: Provider,
  input: EditInput | (TakeInput & { audio: string }),
  signal?: AbortSignal,
  onRetry?: RetryNotice,
): Promise<string> {
  if ("vendor" in c) {
    try {
      const { raw } = await modelRequest(
        "take" in input ? "take" : "edit",
        { ...input, vendor: c.vendor, model: c.model, ticket: c.ticket },
        signal,
        onRetry,
      );
      failures.get(c.models)?.delete(c.model);
      return raw;
    } catch (error) {
      if (error instanceof ModelLimit) {
        const history = failures.get(c.models) ?? new Map<string, Limit>();
        history.set(c.model, error.reason);
        failures.set(c.models, history);
        const name = modelName(c.model);
        error.message = error.message.startsWith("Gemini ")
          ? name + error.message.slice(6)
          : name + " · " + error.message;
      }
      throw error;
    }
  }
  if ("take" in input) throw Error("Choose an audio model.");
  const res = await fetch(customEndpoint(c.url) + "/chat/completions", {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    headers: {
      "Content-Type": "application/json",
      ...(c.key ? { Authorization: "Bearer " + c.key } : {}),
    },
    body: JSON.stringify({
      model: c.model,
      messages: [
        { role: "system", content: instructions(input.score) },
        { role: "user", content: modelText(input) },
      ],
    }),
    signal: deadline(signal),
  });
  if (!res.ok) throw Error("Model returned HTTP " + res.status);
  const data = await res.json();
  return data.choices?.[0]?.message?.content;
}

export async function agent(
  score: Score,
  request: string,
  c: Provider,
  { signal, focus, onRetry }: ModelOptions = {},
) {
  const reply = parseReply(
    await generate(c, { score, request, focus }, signal, onRetry),
  );
  if (
    Object.keys(reply).length === 1 &&
    typeof reply.transport === "string" &&
    transportCommands.includes(reply.transport)
  )
    return { transport: reply.transport };
  return applyPatch(score, reply);
}

export function perform(
  score: Score,
  take: Phrase,
  c: Listener,
  audio: string,
  {
    signal,
    correction,
    previous,
    onRetry,
    focus,
  }: ModelOptions & { correction?: string; previous?: Score } = {},
): Promise<string> {
  if (!receivesAudio(c) || !audio) throw Error("Choose an audio model.");
  if (onDevice(c))
    return Promise.resolve(JSON.stringify(hear(score, take, audio)));
  return generate(
    c,
    { score, take, audio, correction, previous, focus },
    signal,
    onRetry,
  );
}
