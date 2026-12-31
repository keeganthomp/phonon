import { audioCapable, expired, type Vendor } from "../src/model/catalog.ts";
import { isMap } from "../src/score/command.ts";
import type { EditInput, Previous, TakeInput } from "../src/model/context.ts";
import { takeInstructions } from "../src/model/instructions.ts";
import { instructions, protocolVersion } from "../src/score/patch.ts";
import { validate, type Score } from "../src/score/score.ts";
import { validTake } from "../src/model/take.ts";
import { validAudio } from "../src/listen/wave.ts";
import { ApiError, fail } from "./failure.ts";
import { complete, listModels } from "./providers.ts";

const utf8 = new TextEncoder();
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const encode = (data: ArrayLike<number>) =>
  btoa(String.fromCharCode(...Array.from(data)));
const reply = (value: object, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
export type Env = { PHONON_SESSION_SECRET?: string };

// The most bytes each route accepts.
const limits: Record<string, number> = {
  "/api/models": 2048,
  "/api/edit": 64 * 1024,
  "/api/take": 2_400_000,
};

// No per-user server state. Only the authenticated visitor on this site can
// reuse the encrypted, provider-specific session handle, until it expires.
const sessionMs = 8 * 3600000;
async function session(secret: string, user: string, vendor: Vendor) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const params = (iv: Uint8Array<ArrayBuffer>) => ({
    name: "AES-GCM",
    iv,
    additionalData: utf8.encode(JSON.stringify([user, vendor])),
  });
  return {
    async seal(apiKey: string, expires: number) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = utf8.encode(JSON.stringify([expires, apiKey]));
      const sealed = await crypto.subtle.encrypt(params(iv), key, plain);
      return encode(iv) + "." + encode(new Uint8Array(sealed));
    },
    async open(ticket: string): Promise<string | undefined> {
      try {
        const [nonce, body] = ticket.split(".");
        const plain = await crypto.subtle.decrypt(
          params(bytes(nonce)),
          key,
          bytes(body),
        );
        const [expiry, apiKey] = JSON.parse(new TextDecoder().decode(plain));
        if (Date.now() < expiry) return apiKey;
      } catch {
        /* Reject stale or invalid handles uniformly. */
      }
    },
  };
}

// Only this studio's own page may ask, and only for a route it knows.
function checkRequest({ method, headers }: Request, limit: number) {
  const site = headers.get("sec-fetch-site");
  if (
    method !== "POST" ||
    !headers.has("x-phonon") ||
    !headers.get("content-type")?.startsWith("application/json") ||
    (site && site !== "same-origin")
  )
    fail(403, "Request blocked.");
  if (headers.get("x-phonon") !== protocolVersion)
    fail(409, "Phonon updated. Refresh this tab and reconnect your model.");
  if (Number(headers.get("content-length")) > limit)
    fail(413, "Request too large.");
}

// Enforce byte limits on chunked uploads without reserving a full take.
async function readBody(body: Request["body"], limit: number) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    for await (const chunk of body ?? []) {
      size += chunk.byteLength;
      if (size > limit) break;
      text += decoder.decode(chunk, { stream: true });
    }
    if (size <= limit) {
      const data: unknown = JSON.parse(text + decoder.decode());
      return isMap(data) ? data : {};
    }
  } catch {
    fail(400, "Invalid input.");
  }
  fail(413, "Request too large.");
}

type Body = Record<string, unknown>;

function readScore(value: unknown) {
  try {
    return validate(value);
  } catch {
    fail(400, "Reopen your project or undo the last edit.");
  }
}

// Only the notes and sounds of the last interpretation help a correction.
function readPrevious(value: unknown): Previous {
  const { bars, bpm, tracks, style, synth } = readScore(value);
  const lead = isMap(value) ? value.lead : undefined;
  const kept = typeof lead === "number" && tracks[lead]?.length;
  return { bars, bpm, tracks, style, synth, ...(kept && { lead }) };
}

function readFocus({ focus }: Body, { tracks }: Score) {
  if (typeof focus === "number" && tracks[focus]?.length) return focus;
}

function readEdit(data: Body): EditInput {
  const { audio, request } = data;
  if (audio !== undefined) fail(400, "Audio requires a performance request.");
  if (typeof request !== "string" || !request.trim() || request.length > 3000)
    fail(400, "Use a prompt between 1 and 3,000 characters.");
  const score = readScore(data.score);
  return { score, request, focus: readFocus(data, score) };
}

function readTake(vendor: Vendor, data: Body) {
  const { model, audio, take, correction } = data;
  if (
    correction !== undefined &&
    (typeof correction !== "string" ||
      !correction.trim() ||
      correction.length > 500)
  )
    fail(400, "Use a correction up to 500 characters.");
  if (!validTake(take))
    fail(400, "Couldn’t read the timing. Record a new phrase.");
  if (typeof model !== "string" || !audioCapable(vendor, model))
    fail(400, "Audio input does not match the selected model.");
  if (typeof audio !== "string" || !validAudio(audio, take.durationMs))
    fail(400, "Audio arrived incomplete. Record a new phrase.");
  const score = readScore(data.score);
  const previous =
    correction && data.previous ? readPrevious(data.previous) : undefined;
  const focus = readFocus(data, score);
  const input: TakeInput = { score, take, correction, previous, focus };
  return { input, audio };
}

async function answer(path: string, data: Body, user: string, secret: string) {
  const { vendor, key: typed, ticket, model } = data;
  if (vendor !== "openai" && vendor !== "gemini")
    fail(400, "Choose a provider.");
  const vault = await session(secret, user, vendor);
  if (path === "/api/models") {
    // The provider check rejects a missing or malformed key.
    const apiKey = typeof typed === "string" ? typed : "";
    const models = await listModels(vendor, apiKey);
    const expires = Date.now() + sessionMs;
    return { models, expires, ticket: await vault.seal(apiKey, expires) };
  }
  const key =
    typeof ticket === "string" &&
    ticket.length < 2048 &&
    (await vault.open(ticket));
  if (!key)
    fail(401, "Connection expired. Reconnect your model.", undefined, expired);
  const id = typeof model === "string" ? model : "";
  if (path === "/api/edit") {
    const input = readEdit(data);
    const rules = instructions(input.score);
    return { raw: await complete(vendor, key, id, rules, input) };
  }
  const { input, audio } = readTake(vendor, data);
  const { score, take, correction, previous } = input;
  const rules = takeInstructions(take, !!correction, score, !!previous);
  return { raw: await complete(vendor, key, id, rules, input, audio) };
}

export async function api(request: Request, env: Env) {
  try {
    const user = request.headers.get("oai-authenticated-user-id");
    if (!user) fail(401, "Sign in to your private Phonon studio.");
    const path = new URL(request.url).pathname;
    const limit = limits[path];
    if (!limit) fail(404, "Unknown route.");
    checkRequest(request, limit);
    const secret = env.PHONON_SESSION_SECRET;
    if (!secret)
      fail(503, "This studio has no session secret. Contact the host.");
    const data = await readBody(request.body, limit);
    return reply(await answer(path, data, user, secret));
  } catch (error) {
    if (!(error instanceof ApiError))
      return reply({ error: "Unable to reach the model service." }, 502);
    const { message, status, retryAfterMs, reason } = error;
    return reply({ error: message, retryAfterMs, reason }, status);
  }
}
