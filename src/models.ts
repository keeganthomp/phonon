import { createSignal } from "solid-js";
import { applyPatch, instructions } from "./patch.ts";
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
  path: "models" | "edit",
  body: object,
  signal?: AbortSignal,
) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Phonon": "1" },
    body: JSON.stringify(body),
    signal: signal ?? AbortSignal.timeout(30000),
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

export async function agent(p: Score, q: string, c: Provider) {
  const input = { score: p, request: q };
  if ("vendor" in c) {
    const { raw } = await modelRequest("edit", {
      ...input,
      vendor: c.vendor,
      model: c.model,
      ticket: c.ticket,
    });
    return applyPatch(p, raw);
  }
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
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw Error("Model returned HTTP " + res.status);
  const data = await res.json();
  return applyPatch(p, data.choices?.[0]?.message?.content);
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
