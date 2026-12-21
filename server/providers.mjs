import { flashLite, helium, chatAudioModel } from "../src/catalog.ts";
import { modelText } from "../src/context.ts";
import { recordingContext, expandGuide } from "./guide.mjs";
import { parseReply } from "../src/patch.ts";
import { responseSchema } from "./schema.mjs";

// Never accept an endpoint from a caller. Credentials belong to one provider.
const openai = "https://api.openai.com/v1";
const gemini = "https://generativelanguage.googleapis.com/v1beta/models";
const maxTokens = 6144;

// Only controlled messages and numeric retry hints may cross the API boundary.
export class ProviderError extends Error {}

function fail(status, message, retryAfterMs, reason) {
  throw Object.assign(new ProviderError(message), {
    status,
    retryAfterMs,
    reason,
  });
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
  if (status === 503) {
    const busy = /high demand|overload|capacity|busy/i.test(message);
    const temporary =
      busy || code === "UNAVAILABLE" || code === "service_unavailable";
    fail(
      503,
      busy
        ? "Gemini is busy. Try again or change models."
        : "Gemini is temporarily unavailable. Try again shortly.",
      temporary ? (retryDelay(headers, details) ?? 0) : undefined,
      busy ? "busy" : "unavailable",
    );
  }
  if (status === 429) {
    // RetryInfo also accompanies hard limits. Only short, explicit rate
    // limits can be retried. Never promise a reset for an unspecified 429.
    const violations = details.flatMap((d) =>
      Array.isArray(d?.violations) ? d.violations : [],
    );
    const limits = [message, ...violations.map((v) => v?.quotaId)].join(" ");
    if (
      violations.some((v) => v?.quotaValue === "0" || v?.quotaValue === 0) ||
      /limit:\s*0\b/i.test(limits)
    )
      fail(
        429,
        "This project has zero quota for this model. Check your tier in AI Studio.",
        undefined,
        "allocation",
      );
    if (/daily|per[ _-]?day|\brpd\b/i.test(limits))
      fail(
        429,
        "Daily quota reached. Resets at midnight Pacific.",
        undefined,
        "daily",
      );
    if (
      !/^quota_exceeded$/i.test(code) &&
      !/monthly|per[ _-]?month|hard limit|insufficient credit/i.test(limits) &&
      (code === "rate_limit_exceeded" ||
        code === "too_many_requests" ||
        ((code === "RESOURCE_EXHAUSTED" || !code) &&
          /per[ _-]?(minute|second)|\b(rpm|tpm)\b|rate limit exceeded|too many requests/i.test(
            limits,
          )))
    )
      fail(
        429,
        "Gemini rate limit reached. Wait a moment and retry.",
        retryDelay(headers, details),
        "rate",
      );
    fail(
      429,
      "Gemini quota limit reached. Check project limits in AI Studio.",
      undefined,
      "quota",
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

// Never echo provider text or arbitrary parameter names. They may contain
// the caller's key, recording, score or prompt.
function openaiFailure(status, error, body) {
  const code = error?.code ?? error?.type;
  const param = typeof error?.param === "string" ? error.param : "";
  const message = typeof error?.message === "string" ? error.message : "";
  if (status === 429) {
    if (code === "insufficient_quota" || code === "billing_hard_limit_reached")
      fail(
        429,
        "OpenAI API quota exhausted. Check project billing and limits.",
      );
    if (code === "rate_limit_exceeded")
      fail(429, "OpenAI rate limit reached. Wait a moment and retry.");
    return;
  }
  if (status !== 400 && status !== 422) return;
  if (code === "invalid_api_key")
    fail(401, "OpenAI rejected the key. Reconnect with a valid API key.");
  if (code === "context_length_exceeded" || code === "audio_too_large")
    fail(400, "OpenAI input too long. Try a shorter phrase or a smaller loop.");
  if (code === "content_policy_violation")
    fail(400, "OpenAI blocked this request. Try a different phrase.");
  if (param === "service_tier")
    fail(400, "OpenAI denied this service tier. Check project settings.");
  if (param === "model" || code === "model_not_found")
    fail(
      400,
      "Model unavailable for this request. Choose another OpenAI model.",
    );
  if (
    code === "invalid_audio" ||
    /input_audio|audio_url/.test(param) ||
    /audio (?:input|format)|input_audio|audio_url|decode (?:the )?audio/i.test(
      message,
    )
  )
    fail(400, "OpenAI couldn’t read this clip. Try a different audio model.");
  if (
    /json_object|word ['"]?json|response_format/i.test(message) ||
    /^(?:response_format|text\.format)(?:\.|$)/.test(param)
  )
    fail(400, "OpenAI declined the score format. Choose another model.");
  if (!body)
    fail(400, "OpenAI couldn’t list models. Check the API project and key.");
  if (code === "unsupported_parameter" || code === "unsupported_value")
    fail(
      400,
      "This OpenAI model doesn’t support a request setting. Switch models.",
    );
  fail(
    status,
    `OpenAI couldn’t process this request (${status}). Try another model.`,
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
  const error = (await response.json().catch(() => null))?.error;
  if (google) {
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
    if (status === 400)
      fail(400, "Gemini rejected this request. Try another model.");
  } else {
    // Retry only a pre-generation rejection of the optional JSON setting.
    // Keep the original prompt, audio, model, validator and timeout.
    if (
      status === 400 &&
      body?.text?.format?.type === "json_object" &&
      (error?.code === "unsupported_parameter" ||
        error?.code === "unsupported_value") &&
      ["text.format", "text.format.type", "response_format"].includes(
        error.param,
      )
    ) {
      const { text, ...plain } = body;
      return request(url, key, plain, signal);
    }
    openaiFailure(status, error, body);
  }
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
      id === chatAudioModel ||
      (/^gpt-(4o|4\.1|[56](?:\.\d+)?)(?:-|$)/.test(id) &&
        !/audio|transcribe|tts|realtime|search|image|codex|chat|research/.test(
          id,
        ))
    );
  return (
    id.startsWith("gemini-") &&
    !/audio|tts|live|image|omni|robotics|embedding|computer-use|research|translate|transcribe|nano-banana|customtools/.test(
      id,
    )
  );
}

// Prefer small, stable general-purpose aliases over dated snapshots.
function order(id) {
  const variant = /-\d{4}-\d\d-\d\d|preview|-exp/.test(id) ? 4 : 0;
  if (id === flashLite || id === chatAudioModel) return -3;
  if (id === helium) return -2;
  if (id === "gemini-3.1-flash-lite") return -1;
  if (/luna|nano|flash-lite|hydrogen|helium/.test(id)) return variant;
  if (/mini|flash|neon|terra/.test(id)) return variant + 1;
  return variant + 2;
}

// Default thinking can outlast an entire loop. Only set a level for models
// with a known minimum. Some Flash versions reject MINIMAL.
function thinkingConfig(id) {
  if (/^gemini-helium(?:-|$)|^gemini-3\.[56]-flash$/.test(id))
    return { thinkingLevel: "MINIMAL" };
  if (/^gemini-(3\.[78]-flash|4-(hydrogen|neon|carbon|argon))$/.test(id))
    return { thinkingLevel: "LOW" };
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
  const { context, cue, guide } = input?.take
    ? recordingContext(input)
    : { context: input };
  const text = modelText(context);
  let parts;
  if (provider === "openai" && model === chatAudioModel) {
    // Chat Completions takes raw base64 WAV and returns only the score text.
    const content = [{ type: "text", text }];
    if (audio !== undefined)
      content.push({
        type: "input_audio",
        input_audio: { data: audio, format: "wav" },
      });
    if (cue) content.push({ type: "text", text: cue });
    const result = await request(openai + "/chat/completions", key, {
      model,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content },
      ],
      store: false,
      modalities: ["text"],
      max_completion_tokens: maxTokens,
    });
    const choice = result?.choices?.[0];
    if (
      choice?.finish_reason === "stop" &&
      !choice.message?.refusal &&
      typeof choice.message?.content === "string"
    )
      parts = [{ text: choice.message.content }];
  } else if (provider === "openai") {
    // JSON mode checks the input messages. Top-level instructions alone
    // can fail validation, even when the score itself is serialized JSON.
    const content = [{ type: "input_text", text }];
    if (audio !== undefined)
      content.push({
        type: "input_audio",
        audio_url: "data:audio/wav;base64," + audio,
      });
    content.push({
      type: "input_text",
      text: (cue ? cue + "\n" : "") + "Return one JSON object.",
    });
    const result = await request(openai + "/responses", key, {
      model,
      instructions,
      input: [{ role: "user", content }],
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
          responseJsonSchema: responseSchema(input, guide),
          maxOutputTokens: maxTokens,
          thinkingConfig: thinkingConfig(model),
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
  let reply;
  try {
    const raw = parts?.map((p) => p?.text).join("");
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
