import { chatAudioModel } from "../src/model/catalog.ts";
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

const endpoint = "https://api.openai.com/v1";

const jsonSettings = ["text.format", "text.format.type", "response_format"];
const unsupported = (code: unknown) =>
  code === "unsupported_parameter" || code === "unsupported_value";

function explain(
  { status, code: named, message, error }: Refusal,
  body?: Record<string, unknown>,
) {
  const code = named ?? error.type;
  const param = typeof error.param === "string" ? error.param : "";
  // Retry only a pre-generation rejection of the optional JSON setting.
  if (
    status === 400 &&
    isMap(body?.text) &&
    unsupported(named) &&
    jsonSettings.includes(param)
  ) {
    const { text, ...plain } = body;
    return plain;
  }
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
  if (unsupported(code))
    fail(
      400,
      "This OpenAI model doesn’t support a request setting. Switch models.",
    );
  fail(
    status,
    `OpenAI couldn’t process this request (${status}). Try another model.`,
  );
}

type Chat = {
  choices: {
    finish_reason?: string;
    message?: { content?: unknown; refusal?: unknown };
  }[];
};

// Chat Completions takes raw base64 WAV and returns only the score text.
async function chat({ key, model, instructions, text, cue, audio }: Prompt) {
  const content: object[] = [{ type: "text", text }];
  if (audio !== undefined)
    content.push({
      type: "input_audio",
      input_audio: { data: audio, format: "wav" },
    });
  if (cue) content.push({ type: "text", text: cue });
  const result = await request<Chat>(
    openai,
    endpoint + "/chat/completions",
    key,
    {
      model,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content },
      ],
      store: false,
      modalities: ["text"],
      max_completion_tokens: maxTokens,
    },
  );
  const { finish_reason, message } = result?.choices?.[0] ?? {};
  if (
    finish_reason === "stop" &&
    !message?.refusal &&
    typeof message?.content === "string"
  )
    return message.content;
}

type Responses = {
  status: string;
  output: ({
    type?: string;
    content?: ({ type?: string; text?: string } | null)[];
  } | null)[];
};

async function respond({ key, model, instructions, text, cue, audio }: Prompt) {
  // JSON mode checks the input messages. Top-level instructions alone
  // can fail validation, even when the score itself is serialized JSON.
  const content: object[] = [{ type: "input_text", text }];
  if (audio !== undefined)
    content.push({
      type: "input_audio",
      audio_url: "data:audio/wav;base64," + audio,
    });
  content.push({
    type: "input_text",
    text: (cue ? cue + "\n" : "") + "Return one JSON object.",
  });
  const result = await request<Responses>(
    openai,
    endpoint + "/responses",
    key,
    {
      model,
      instructions,
      input: [{ role: "user", content }],
      store: false,
      max_output_tokens: maxTokens,
      text: { format: { type: "json_object" } },
    },
  );
  if (result?.status !== "completed" || !Array.isArray(result.output)) return;
  return joinText(
    result.output.flatMap((item) =>
      item?.type === "message" && Array.isArray(item.content)
        ? item.content.filter((part) => part?.type === "output_text")
        : [],
    ),
  );
}

export const openai: Provider = {
  name: "OpenAI",
  authorize: (key) => ({ Authorization: "Bearer " + key }),
  explain,
  accepts: (id) =>
    id === chatAudioModel ||
    (/^gpt-(4o|4\.1|[56](?:\.\d+)?)(?:-|$)/.test(id) &&
      !/audio|transcribe|tts|realtime|search|image|codex|chat|research/.test(
        id,
      )),
  async list(key) {
    const result = await request<{ data: ({ id?: unknown } | null)[] }>(
      openai,
      endpoint + "/models",
      key,
    );
    if (Array.isArray(result?.data)) return result.data.map((m) => m?.id);
  },
  generate: (prompt) =>
    prompt.model === chatAudioModel ? chat(prompt) : respond(prompt),
};
