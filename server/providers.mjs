import { responseSchema } from "./schema.mjs";

// Never accept an endpoint from a caller. Credentials belong to one provider.
const openai = "https://api.openai.com/v1";
const gemini = "https://generativelanguage.googleapis.com/v1beta/models";
const maxTokens = 6144;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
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
  const headers = url.startsWith(openai + "/")
    ? { Authorization: "Bearer " + key }
    : { "x-goog-api-key": key };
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
    if (signal.aborted) fail(504, "Model timed out. Try a faster model.");
    if (response) fail(502, "Invalid provider response. Try again.");
    fail(502, "Couldn’t reach the model provider. Try again.");
  }
  const { status } = response;
  if (status >= 300 && status < 400)
    fail(502, "Provider redirect blocked to protect your API key.");
  if (status === 401 && !body && url.startsWith(gemini))
    fail(401, "Gemini rejected the key. If it’s new, wait a minute and retry.");
  if (status === 401 || (!body && status === 400))
    fail(401, "API key rejected. Check your key.");
  if (status === 403) fail(403, "Check the model and API key permissions.");
  if (status === 429)
    fail(429, "Rate or usage limit reached. Check your API quota.");
  if (status === 400 && body?.generationConfig?.responseJsonSchema) {
    // Some Gemini versions reject a grammar before generation. Only in that
    // case retry as JSON, with the same deadline, audio and selected model.
    const problem = await response.json().catch(() => null);
    const error = problem?.error;
    if (
      error?.status === "INVALID_ARGUMENT" &&
      /schema|too many states|constraint grammar/i.test(error.message)
    ) {
      const { responseJsonSchema, ...generationConfig } = body.generationConfig;
      return request(url, key, { ...body, generationConfig }, signal);
    }
  }
  if (status === 400 || status === 404)
    fail(400, "Request rejected. Check your key or try another model.");
  fail(502, "Model service unavailable. Try again.");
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
    !/audio|tts|live|image|robotics|embedding|computer-use|research|translate/.test(
      id,
    )
  );
}

// Prefer small, stable general-purpose aliases over dated snapshots.
function order(id) {
  const variant = /-\d{4}-\d\d-\d\d|preview|-exp/.test(id) ? 4 : 0;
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
  const text = typeof input === "string" ? input : JSON.stringify(input);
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
    const patch = JSON.parse(raw);
    if (patch && typeof patch === "object" && !Array.isArray(patch)) return raw;
  } catch {
    // Parsing errors may contain fragments of the upstream reply.
  }
  fail(502, "No complete score edit returned. Try a simpler request.");
}
