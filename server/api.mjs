import { complete, listModels, ProviderError } from "./providers.mjs";
import { instructions, protocolVersion } from "../src/patch.ts";
import {
  audioCapable,
  takeInstructions,
  validTake,
} from "../src/performance.ts";
import { validAudio } from "../src/wave.ts";
import { validate } from "../src/score.ts";

const utf8 = new TextEncoder();
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const encode = (data) => btoa(String.fromCharCode(...new Uint8Array(data)));
const reply = (value, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const failure = (error, status = 400, retryAfterMs, reason) =>
  reply({ error, retryAfterMs, reason }, status);
const limits = {
  "/api/models": 2048,
  "/api/edit": 64 * 1024,
  "/api/take": 2_400_000,
};

// No per-user server state. Only the authenticated visitor on this site can
// reuse the encrypted, provider-specific session handle, for up to eight hours.
async function session(secret, user, vendor) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const params = (iv) => ({
    name: "AES-GCM",
    iv,
    additionalData: utf8.encode(JSON.stringify([user, vendor])),
  });
  return {
    async seal(apiKey) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plain = utf8.encode(
        JSON.stringify([Date.now() + 8 * 3600000, apiKey]),
      );
      return (
        encode(iv) +
        "." +
        encode(await crypto.subtle.encrypt(params(iv), key, plain))
      );
    },
    async open(ticket) {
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

export async function api(request, env) {
  const user = request.headers.get("oai-authenticated-user-id");
  if (!user) return failure("Sign in to your private Phonon studio.", 401);
  const path = new URL(request.url).pathname;
  const limit = limits[path];
  if (!limit) return failure("Unknown route.", 404);
  const site = request.headers.get("sec-fetch-site");
  if (
    request.method !== "POST" ||
    !request.headers.has("x-phonon") ||
    !request.headers.get("content-type")?.startsWith("application/json") ||
    (site && site !== "same-origin")
  )
    return failure("Request blocked.", 403);
  if (request.headers.get("x-phonon") !== protocolVersion)
    return failure(
      "Phonon updated. Refresh this tab and reconnect your model.",
      409,
    );
  if (!env.PHONON_SESSION_SECRET)
    return failure("This studio has no session secret. Contact the host.", 503);

  if (Number(request.headers.get("content-length")) > limit)
    return failure("Request too large.", 413);
  let data;
  try {
    if (!request.body) return failure("Invalid input.");
    // Enforce byte limits on chunked uploads without reserving a full take.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0,
      text = "";
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) return failure("Request too large.", 413);
      text += decoder.decode(chunk, { stream: true });
    }
    data = JSON.parse(text + decoder.decode());
  } catch {
    return failure("Invalid input.");
  }
  const vendor = data?.vendor;
  if (vendor !== "openai" && vendor !== "gemini")
    return failure("Choose a provider.");
  try {
    const vault = await session(env.PHONON_SESSION_SECRET, user, vendor);
    if (path === "/api/models") {
      const models = await listModels(vendor, data.key);
      return reply({ models, ticket: await vault.seal(data.key) });
    }
    const key =
      typeof data.ticket === "string" &&
      data.ticket.length < 2048 &&
      (await vault.open(data.ticket));
    if (!key) return failure("Session expired. Reconnect your provider.", 401);
    const { model, take, audio, correction } = data;
    const recording = path === "/api/take";
    if (recording) {
      if (
        correction !== undefined &&
        (typeof correction !== "string" ||
          !correction.trim() ||
          correction.length > 500)
      )
        return failure("Use a correction up to 500 characters.");
      if (!validTake(take))
        return failure("Couldn’t read the timing. Record a new phrase.");
      if (typeof model !== "string" || !audioCapable(vendor, model))
        return failure("Audio input does not match the selected model.");
      if (!validAudio(audio, take.durationMs))
        return failure("Audio arrived incomplete. Record a new phrase.");
    } else {
      if (audio !== undefined)
        return failure("Audio requires a performance request.");
      if (
        typeof data.request !== "string" ||
        !data.request.trim() ||
        data.request.length > 3000
      )
        return failure("Use a prompt between 1 and 3,000 characters.");
    }
    let score, previous;
    try {
      score = validate(data.score);
      if (recording && correction && data.previous) {
        const { bars, bpm, tracks, style, synth } = validate(data.previous);
        const lead = data.previous.lead;
        previous = {
          bars,
          bpm,
          tracks,
          style,
          synth,
          ...(Number.isInteger(lead) && tracks[lead]?.length && { lead }),
        };
      }
    } catch {
      return failure("Reopen your project or undo the last edit.");
    }
    const focus =
      Number.isInteger(data.focus) && score.tracks[data.focus]?.length
        ? data.focus
        : undefined;
    const raw = recording
      ? await complete(
          vendor,
          key,
          model,
          takeInstructions(take, !!correction, score, !!previous),
          { score, take, correction, previous, focus },
          audio,
        )
      : await complete(vendor, key, model, instructions(score), {
          score,
          request: data.request,
          focus,
        });
    return reply({ raw });
  } catch (e) {
    if (e instanceof ProviderError)
      return failure(e.message, e.status, e.retryAfterMs, e.reason);
    return failure("Unable to reach the model service.", 502);
  }
}
