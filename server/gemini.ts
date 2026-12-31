import { isMap } from "../src/score/command.ts";
import { fail } from "./failure.ts";
import {
  joinText,
  maxTokens,
  request,
  type Prompt,
  type Provider,
  type Refusal,
} from "./request.ts";
import { responseSchema } from "./schema.ts";

const endpoint = "https://generativelanguage.googleapis.com/v1beta/models";

type Detail = Record<string, unknown>;
const maps = (value: unknown): Detail[] =>
  Array.isArray(value) ? value.filter(isMap) : [];

function retryDelay(headers: Headers, details: Detail[]) {
  let wait: number | undefined;
  const after = headers.get("retry-after");
  if (after && /^\d+(?:\.\d+)?$/.test(after)) wait = Number(after) * 1000;
  else if (after?.endsWith("GMT")) {
    const date = Date.parse(headers.get("date") ?? "");
    const until = Date.parse(after);
    if (Number.isFinite(until))
      wait = Math.max(0, until - Math.min(Date.now(), date || Infinity));
  }
  for (const detail of details) {
    if (detail["@type"] !== "type.googleapis.com/google.rpc.RetryInfo")
      continue;
    const seconds = /^(\d+(?:\.\d+)?)s$/.exec(String(detail.retryDelay))?.[1];
    if (seconds) wait = Math.max(wait ?? 0, Number(seconds) * 1000);
  }
  if (wait !== undefined)
    return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(wait));
}

const blocked =
  /^(?:safety|recitation|language|prohibited_content|spii|blocklist|content_blocked)$/i;
function checkBlocked(reason: unknown, blockReason?: unknown) {
  if (blockReason || blocked.test(String(reason)))
    fail(400, "Gemini blocked this request. Try a different phrase.");
}

function explainOutage(message: string, code: unknown, wait?: number): never {
  const busy = /high demand|overload|capacity|busy/i.test(message);
  const temporary =
    busy || code === "UNAVAILABLE" || code === "service_unavailable";
  fail(
    503,
    busy
      ? "Gemini is busy. Try again or change models."
      : "Gemini is temporarily unavailable. Try again shortly.",
    temporary ? (wait ?? 0) : undefined,
    busy ? "busy" : "unavailable",
  );
}

// RetryInfo also accompanies hard limits. Only short, explicit rate
// limits can be retried. Never promise a reset for an unspecified 429.
function explainLimit(
  message: string,
  code: unknown,
  details: Detail[],
  wait?: number,
): never {
  const violations = details.flatMap((d) => maps(d.violations));
  const limits = [message, ...violations.map((v) => v.quotaId)].join(" ");
  if (
    violations.some((v) => v.quotaValue === "0" || v.quotaValue === 0) ||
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
    !/^quota_exceeded$/i.test(String(code)) &&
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
      wait,
      "rate",
    );
  fail(
    429,
    "Gemini quota limit reached. Check project limits in AI Studio.",
    undefined,
    "quota",
  );
}

function explain(
  { status, headers, code: named, message, error }: Refusal,
  body?: Record<string, unknown>,
) {
  const code = typeof named === "string" ? named : error.status;
  const details = maps(error.details);
  if (status === 503)
    explainOutage(message, code, retryDelay(headers, details));
  if (status === 429)
    explainLimit(message, code, details, retryDelay(headers, details));
  checkBlocked(code);
  if (
    status === 401 ||
    (status === 400 &&
      (code === "authentication" ||
        details.some((d) =>
          /^API_KEY_(INVALID|EXPIRED)$/.test(String(d.reason)),
        ) ||
        /api key (?:not valid|invalid|expired)|invalid api key/i.test(message)))
  )
    fail(401, "Gemini rejected the key. If it’s new, wait a minute and retry.");
  if (status !== 400) return;
  if (/^failed_precondition$/i.test(String(code)))
    fail(
      400,
      "Check your Gemini project’s billing and availability in AI Studio.",
    );
  // Some Gemini versions reject a grammar before generation. Only in that
  // case retry as JSON, with the same deadline, audio and selected model.
  const config = body?.generationConfig;
  if (
    isMap(config) &&
    config.responseJsonSchema &&
    (error.status === "INVALID_ARGUMENT" || named === "invalid_request") &&
    /schema|too many states|constraint grammar/i.test(message)
  ) {
    const { responseJsonSchema, ...generationConfig } = config;
    return { ...body, generationConfig };
  }
  fail(400, "Gemini rejected this request. Try another model.");
}

// Default thinking can outlast an entire loop. Only set a level for models
// with a known minimum. Some Flash versions reject MINIMAL.
function thinkingConfig(id: string) {
  if (/^gemini-helium(?:-|$)|^gemini-3\.[56]-flash$/.test(id))
    return { thinkingLevel: "MINIMAL" };
  if (/^gemini-(3\.[78]-flash|4-(hydrogen|neon|carbon|argon))$/.test(id))
    return { thinkingLevel: "LOW" };
}

type Entry = { name?: unknown; supportedGenerationMethods?: unknown };
type Generation = {
  candidates: {
    finishReason?: string;
    content?: { parts?: ({ text?: string; thought?: boolean } | null)[] };
  }[];
  promptFeedback: { blockReason?: string };
};

async function generate(prompt: Prompt) {
  const { key, model, instructions, input, text, cue, audio, guide } = prompt;
  const parts: object[] = [{ text }];
  if (audio !== undefined)
    parts.push({ inlineData: { mimeType: "audio/wav", data: audio } });
  if (cue) parts.push({ text: cue });
  const result = await request<Generation>(
    gemini,
    `${endpoint}/${encodeURIComponent(model)}:generateContent`,
    key,
    {
      systemInstruction: { parts: [{ text: instructions }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: responseSchema(input, guide),
        maxOutputTokens: maxTokens,
        thinkingConfig: thinkingConfig(model),
      },
    },
  );
  const { finishReason, content } = result?.candidates?.[0] ?? {};
  checkBlocked(finishReason, result?.promptFeedback?.blockReason);
  if (finishReason === "MAX_TOKENS")
    fail(502, "The edit was cut short. Try one track at a time.");
  if (finishReason === "MALFORMED_FUNCTION_CALL")
    fail(502, "Gemini missed the edit. Try a shorter request.");
  if (finishReason === "STOP" && Array.isArray(content?.parts))
    return joinText(content.parts.filter((part) => !part?.thought));
}

export const gemini: Provider = {
  name: "Gemini",
  authorize: (key) => ({ "x-goog-api-key": key }),
  explain,
  accepts: (id) =>
    id.startsWith("gemini-") &&
    !/audio|tts|live|image|omni|robotics|embedding|computer-use|research|translate|transcribe|nano-banana|customtools/.test(
      id,
    ),
  async list(key) {
    const result = await request<{ models: (Entry | null)[] }>(
      gemini,
      endpoint + "?pageSize=1000",
      key,
    );
    if (!Array.isArray(result?.models)) return;
    return result.models.flatMap((entry) => {
      const { name, supportedGenerationMethods: methods } = entry ?? {};
      return typeof name === "string" &&
        Array.isArray(methods) &&
        methods.includes("generateContent")
        ? [name.replace(/^models\//, "")]
        : [];
    });
  },
  generate,
};
