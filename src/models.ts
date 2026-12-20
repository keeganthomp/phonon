import { createSignal } from "solid-js";
import {
  applyPatch,
  instructions,
  parseReply,
  transportCommands,
  protocolVersion,
} from "./patch.ts";
import { audioCapable, type Phrase } from "./performance.ts";
import type { Score } from "./score.ts";

export const services = {
  openai: { label: "OpenAI", keys: "https://platform.openai.com/api-keys" },
  gemini: { label: "Gemini", keys: "https://aistudio.google.com/apikey" },
} as const;
export type Vendor = keyof typeof services;
export type Cloud = { vendor: Vendor; ticket: string; models: string[] };
export type Custom = { url: string; model: string; key: string };
export type Provider = Custom | (Cloud & { model: string });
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
async function modelRequest(
  path: "models" | "edit" | "take",
  body: object,
  signal?: AbortSignal,
) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Phonon": protocolVersion,
    },
    body: JSON.stringify(body),
    signal: deadline(signal),
  }).catch(() => {
    throw Error("Model service unreachable. Check your connection.");
  });
  if (!response.headers.get("Content-Type")?.includes("application/json"))
    throw Error("Open the private studio to use cloud models.");
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Model request failed.");
  return result;
}
export async function connect(
  vendor: Vendor,
  key: string,
  signal: AbortSignal,
): Promise<Cloud> {
  const { models, ticket } = await modelRequest(
    "models",
    { vendor, key: key.trim() },
    signal,
  );
  if (
    !Array.isArray(models) ||
    !models.length ||
    !models.every((x) => typeof x === "string") ||
    typeof ticket !== "string" ||
    !ticket
  )
    throw Error("No models found. Check your key.");
  return { vendor, models, ticket };
}

export function receivesAudio(c: Provider) {
  return "vendor" in c && audioCapable(c.vendor, c.model);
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
  input:
    | { score: Score; request: string }
    | { score: Score; take: Phrase; audio: string; correction?: string },
  signal?: AbortSignal,
): Promise<string> {
  if ("vendor" in c) {
    const { raw } = await modelRequest(
      "take" in input ? "take" : "edit",
      { ...input, vendor: c.vendor, model: c.model, ticket: c.ticket },
      signal,
    );
    return raw;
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
        { role: "system", content: instructions },
        { role: "user", content: JSON.stringify(input) },
      ],
    }),
    signal: deadline(signal),
  });
  if (!res.ok) throw Error("Model returned HTTP " + res.status);
  const data = await res.json();
  return data.choices?.[0]?.message?.content;
}

export async function agent(score: Score, request: string, c: Provider) {
  const reply = parseReply(await generate(c, { score, request }));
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
  c: Provider,
  audio: string,
  signal?: AbortSignal,
  correction?: string,
) {
  if (!receivesAudio(c) || !audio) throw Error("Choose an audio model.");
  return generate(c, { score, take, audio, correction }, signal);
}

export function createModels() {
  const [active, choose] = createSignal<Provider>();
  const [links, setLinks] = createSignal<Cloud[]>([]);
  const [custom, setCustom] = createSignal<Custom[]>([]);
  const cloud = (vendor: Vendor | "custom") =>
    links().find((x) => x.vendor === vendor);
  return {
    active,
    choose,
    custom,
    cloud,
    save(c: Cloud) {
      setLinks((prev) => [...prev.filter((p) => p.vendor !== c.vendor), c]);
    },
    add(c: Custom) {
      setCustom((prev) => [
        c,
        ...prev.filter((x) => x.url !== c.url || x.model !== c.model),
      ]);
    },
    remove(c: Cloud | Custom) {
      if ("vendor" in c) {
        setLinks((prev) => prev.filter((x) => x !== c));
        const p = active();
        if (p && "vendor" in p && p.vendor === c.vendor) choose(undefined);
      } else {
        setCustom((prev) => prev.filter((x) => x !== c));
        if (active() === c) choose(undefined);
      }
    },
  };
}
