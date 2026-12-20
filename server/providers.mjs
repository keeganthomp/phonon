import { sectionCue } from "../src/performance.ts";
import { parseReply } from "../src/patch.ts";
import { hasMusic } from "../src/score.ts";
import { responseSchema } from "./schema.mjs";

// Never accept an endpoint from a caller. Credentials belong to one provider.
const openai = "https://api.openai.com/v1";
const gemini = "https://generativelanguage.googleapis.com/v1beta/models";
const maxTokens = 6144;

// Only controlled messages and numeric retry hints may cross the API boundary.
export class ProviderError extends Error {}

function fail(status, message, retryAfterMs) {
  throw Object.assign(new ProviderError(message), { status, retryAfterMs });
}

function retryDelay(headers, details) {
  let wait;
  const after = headers.get("retry-after");
  if (after && /^\d+(?:\.\d+)?$/.test(after)) wait = Number(after) * 1000;
  else if (after?.endsWith("GMT")) {
    const date = Date.parse(headers.get("date"));
    const until = Date.parse(after);
    if (Number.isFinite(until))
      wait = Math.max(0, until - Math.min(Date.now(), date || Infinity));
  }
  for (const detail of details) {
    if (detail?.["@type"] !== "type.googleapis.com/google.rpc.RetryInfo")
      continue;
    const seconds = /^(\d+(?:\.\d+)?)s$/.exec(detail.retryDelay)?.[1];
    if (seconds) wait = Math.max(wait ?? 0, Number(seconds) * 1000);
  }
  if (wait !== undefined)
    return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(wait));
}

function checkBlocked(reason, blockReason) {
  if (
    blockReason ||
    /^(?:safety|recitation|language|prohibited_content|spii|blocklist|content_blocked)$/i.test(
      reason,
    )
  )
    fail(400, "Gemini blocked this request. Try a different phrase.");
}

function geminiFailure(response, error) {
  const { status, headers } = response;
  const code = typeof error?.code === "string" ? error.code : error?.status;
  const details = Array.isArray(error?.details) ? error.details : [];
  const message = typeof error?.message === "string" ? error.message : "";
  if (
    status === 503 &&
    (code === "UNAVAILABLE" || code === "service_unavailable")
  )
    fail(
      503,
      /high demand|overload|capacity|busy/i.test(message)
        ? "Gemini is busy. Try again or change models."
        : "Gemini is temporarily unavailable. Try again shortly.",
      retryDelay(headers, details) ?? 0,
    );
  if (status === 429) {
    // Legacy RESOURCE_EXHAUSTED can mean either a per-minute or a daily cap.
    // Even daily quota errors can include RetryInfo.
    const violations = details.flatMap((d) =>
      Array.isArray(d?.violations) ? d.violations : [],
    );
    const limits = [message, ...violations.map((v) => v?.quotaId)].join(" ");
    if (
      /^quota_exceeded$/i.test(code) ||
      violations.some((v) => v?.quotaValue === "0" || v?.quotaValue === 0) ||
      /daily|monthly|per[ _-]?(day|month)|\brpd\b|hard limit|insufficient credit|limit:\s*0\b/i.test(
        limits,
      )
    )
      fail(
        429,
        "Gemini quota exhausted. Check your project limits in AI Studio.",
      );
    if (
      code === "rate_limit_exceeded" ||
      code === "too_many_requests" ||
      ((code === "RESOURCE_EXHAUSTED" || !code) &&
        /per[ _-]?(minute|second)|\b(rpm|tpm)\b|rate limit exceeded|too many requests/i.test(
          limits,
        ))
    )
      fail(
        429,
        "Gemini rate limit reached. Wait a moment and retry.",
        retryDelay(headers, details),
      );
  }
  checkBlocked(code);
  if (
    status === 401 ||
    (status === 400 &&
      (code === "authentication" ||
        details.some((d) => /^API_KEY_(INVALID|EXPIRED)$/.test(d?.reason)) ||
        /api key (?:not valid|invalid|expired)|invalid api key/i.test(message)))
  )
    fail(401, "Gemini rejected the key. If it’s new, wait a minute and retry.");
  if (status === 400 && /^failed_precondition$/i.test(code))
    fail(
      400,
      "Check your Gemini project’s billing and availability in AI Studio.",
    );
}

function checkProvider(provider, key) {
  if (provider !== "openai" && provider !== "gemini")
    fail(400, "Choose OpenAI or Google Gemini.");
  if (typeof key !== "string" || !/^[!-~]{1,1024}$/.test(key))
    fail(401, "Enter a valid API key.");
}

async function request(
  url,
  key,
  body,
  signal = AbortSignal.timeout(body ? 25000 : 8000),
) {
  const google = url.startsWith(gemini);
  const name = google ? "Gemini" : "OpenAI";
  const headers = google
    ? { "x-goog-api-key": key }
    : { Authorization: "Bearer " + key };
  let response;
  try {
    response = await fetch(url, {
      method: body ? "POST" : "GET",
      // Older Workers reject "error" before sending. Never forward a key.
      redirect: "manual",
      headers: body
        ? { ...headers, "Content-Type": "application/json" }
        : headers,
      body: body && JSON.stringify(body),
      signal,
    });
    if (response.ok) return await response.json();
  } catch {
    if (signal.aborted) fail(504, `${name} timed out. Try a shorter request.`);
    if (response)
      fail(502, `Couldn’t read the response from ${name}. Try again.`);
    fail(502, `Couldn’t reach ${name}. Try again.`);
  }
  const { status } = response;
  if (status >= 300 && status < 400)
    fail(502, "Provider redirect blocked to protect your API key.");
  if (google) {
    const problem = await response.json().catch(() => null);
    const error = problem?.error;
    geminiFailure(response, error);
    // Some Gemini versions reject a grammar before generation. Only in that
    // case retry as JSON, with the same deadline, audio and selected model.
    if (
      status === 400 &&
      body?.generationConfig?.responseJsonSchema &&
      (error?.status === "INVALID_ARGUMENT" ||
        error?.code === "invalid_request") &&
      /schema|too many states|constraint grammar/i.test(error.message)
    ) {
      const { responseJsonSchema, ...generationConfig } = body.generationConfig;
      return request(url, key, { ...body, generationConfig }, signal);
    }
  }
  if (status === 400)
    fail(400, `${name} rejected this request. Try another model.`);
  if (status === 401)
    fail(401, `${name} rejected the key. Check your API key.`);
  if (status === 402)
    fail(402, `Check your ${name} billing balance and add credits.`);
  if (status === 403)
    fail(403, `${name} denied access. Check your project and key permissions.`);
  if (status === 404)
    fail(404, `${name} couldn’t find that model. Refresh the model list.`);
  if (status === 429)
    fail(429, `${name} usage limit reached. Check your API quota.`);
  if (status === 500)
    fail(500, `${name} had an internal error. Try again shortly.`);
  if (status === 504) fail(504, `${name} timed out. Try a shorter request.`);
  fail(502, `${name} service unavailable. Try again.`);
}

function isTextModel(provider, id) {
  if (typeof id !== "string" || !/^[a-z0-9.-]{1,100}$/.test(id)) return false;
  if (provider === "openai")
    return (
      /^gpt-(4o|4\.1|[56](?:\.\d+)?)(?:-|$)/.test(id) &&
      !/audio|transcribe|tts|realtime|search|image|codex|chat|research/.test(id)
    );
  return (
    id.startsWith("gemini-") &&
    !/audio|tts|live|image|robotics|embedding|computer-use|research|translate|transcribe|nano-banana|customtools/.test(
      id,
    )
  );
}

// Prefer small, stable general-purpose aliases over dated snapshots.
function order(id) {
  const variant = /-\d{4}-\d\d-\d\d|preview|-exp/.test(id) ? 4 : 0;
  if (id === "gemini-helium") return -1;
  if (/luna|nano|flash-lite|hydrogen|helium/.test(id)) return variant;
  if (/mini|flash|neon|terra/.test(id)) return variant + 1;
  return variant + 2;
}

export async function listModels(provider, key) {
  checkProvider(provider, key);
  const google = provider === "gemini";
  const result = await request(
    google ? gemini + "?pageSize=1000" : openai + "/models",
    key,
  );
  const entries = google ? result?.models : result?.data;
  if (!Array.isArray(entries)) fail(502, "Invalid model list. Try again.");
  const found = new Set();
  for (const entry of entries) {
    if (
      google &&
      (!Array.isArray(entry?.supportedGenerationMethods) ||
        !entry.supportedGenerationMethods.includes("generateContent") ||
        typeof entry.name !== "string")
    )
      continue;
    const id = google ? entry.name.replace(/^models\//, "") : entry?.id;
    if (isTextModel(provider, id)) found.add(id);
  }
  const models = [...found];
  if (!models.length)
    fail(403, "No compatible text models found for this key.");
  const { compare } = new Intl.Collator("en", { numeric: true });
  return models.sort((a, b) => order(a) - order(b) || compare(b, a));
}

export async function complete(
  provider,
  key,
  model,
  instructions,
  input,
  audio,
) {
  checkProvider(provider, key);
  if (!isTextModel(provider, model))
    fail(400, "Choose a supported text model.");
  // Empty project defaults used to bias the first recording toward 96 BPM
  // and eight bars. Leave those decisions to the selected audio model.
  const cue =
    input?.take &&
    sectionCue(
      input.take,
      input.score && hasMusic(input.score) ? input.score.bpm : undefined,
    );
  const context =
    input?.take && input.score && !hasMusic(input.score)
      ? { ...input, score: { ...input.score, bpm: undefined, bars: undefined } }
      : input;
  const text = typeof context === "string" ? context : JSON.stringify(context);
  let parts;
  if (provider === "openai") {
    const content =
      audio === undefined
        ? text
        : [
            {
              role: "user",
              content: [
                { type: "input_text", text },
                {
                  type: "input_audio",
                  audio_url: "data:audio/wav;base64," + audio,
                },
                ...(cue ? [{ type: "input_text", text: cue }] : []),
              ],
            },
          ];
    const result = await request(openai + "/responses", key, {
      model,
      instructions,
      input: content,
      store: false,
      max_output_tokens: maxTokens,
      text: { format: { type: "json_object" } },
    });
    if (result?.status === "completed" && Array.isArray(result.output))
      parts = result.output.flatMap((m) =>
        m?.type === "message" && Array.isArray(m.content)
          ? m.content.filter((p) => p?.type === "output_text")
          : [],
      );
  } else {
    const inputParts = [{ text }];
    if (audio !== undefined)
      inputParts.push({ inlineData: { mimeType: "audio/wav", data: audio } });
    if (cue) inputParts.push({ text: cue });
    const result = await request(
      gemini + "/" + encodeURIComponent(model) + ":generateContent",
      key,
      {
        systemInstruction: { parts: [{ text: instructions }] },
        contents: [{ role: "user", parts: inputParts }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: responseSchema(input),
          maxOutputTokens: maxTokens,
          ...(/^gemini-helium(?:-|$)/.test(model) && {
            thinkingConfig: { thinkingLevel: "MINIMAL" },
          }),
        },
      },
    );
    const candidate = result?.candidates?.[0];
    checkBlocked(candidate?.finishReason, result?.promptFeedback?.blockReason);
    if (candidate?.finishReason === "MAX_TOKENS")
      fail(502, "The edit was cut short. Try one track at a time.");
    if (candidate?.finishReason === "MALFORMED_FUNCTION_CALL")
      fail(502, "Gemini missed the edit. Try a shorter request.");
    if (
      candidate?.finishReason === "STOP" &&
      Array.isArray(candidate.content?.parts)
    )
      parts = candidate.content.parts.filter((p) => !p?.thought);
  }
  try {
    const raw = parts?.map((p) => p?.text).join("");
    return JSON.stringify(parseReply(raw));
  } catch {
    fail(502, "No complete score edit returned. Try a simpler request.");
  }
}
