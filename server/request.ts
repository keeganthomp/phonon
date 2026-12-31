import { isMap } from "../src/score/command.ts";
import type { ModelInput } from "../src/model/context.ts";
import { fail } from "./failure.ts";
import type { Guide } from "./guide.ts";

export const maxTokens = 6144;

type Json = Record<string, unknown>;

// What an upstream error can say. Read it to choose a controlled message.
// Never echo provider text or arbitrary parameter names. They may contain
// the caller's key, recording, score or prompt.
export type Refusal = {
  status: number;
  headers: Headers;
  code: unknown;
  message: string;
  error: Json;
};

export type Prompt = {
  key: string;
  model: string;
  instructions: string;
  input: ModelInput;
  text: string;
  cue?: string;
  audio?: string;
  guide?: Guide;
};

export type Provider = {
  name: string;
  authorize(key: string): Record<string, string>;
  // Throw for a failure with a clear cause. Return a body to resend when the
  // provider refused an optional setting before generating anything.
  explain(refusal: Refusal, body?: Json): Json | undefined;
  accepts(model: string): boolean;
  list(key: string): Promise<unknown[] | undefined>;
  // The model's complete reply, or nothing if it stopped early or refused.
  generate(prompt: Prompt): Promise<string | undefined>;
};

export const joinText = (parts: ({ text?: string } | null)[]) =>
  parts.map((part) => part?.text).join("");

const causes = (name: string): Partial<Record<number, string>> => ({
  401: `${name} rejected the key. Check your API key.`,
  402: `Check your ${name} billing balance and add credits.`,
  403: `${name} denied access. Check your project and key permissions.`,
  404: `${name} couldn’t find that model. Refresh the model list.`,
  429: `${name} usage limit reached. Check your API quota.`,
  500: `${name} had an internal error. Try again shortly.`,
  504: `${name} timed out. Try a shorter request.`,
});

// Every field of a reply is optional. The caller names the shape it reads.
export async function request<Reply extends object>(
  provider: Provider,
  url: string,
  key: string,
  body?: Json,
  signal = AbortSignal.timeout(body ? 25000 : 8000),
): Promise<Partial<Reply> | null> {
  const { name } = provider;
  let response: Response | undefined;
  try {
    response = await fetch(url, {
      method: body ? "POST" : "GET",
      // Older Workers reject "error" before sending. Never forward a key.
      redirect: "manual",
      headers: {
        ...provider.authorize(key),
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
      signal,
    });
    if (response.ok) return (await response.json()) as Partial<Reply> | null;
  } catch {
    if (signal.aborted) fail(504, `${name} timed out. Try a shorter request.`);
    if (response)
      fail(502, `Couldn’t read the response from ${name}. Try again.`);
    fail(502, `Couldn’t reach ${name}. Try again.`);
  }
  const { status, headers } = response;
  if (status >= 300 && status < 400)
    fail(502, "Provider redirect blocked to protect your API key.");
  const payload: unknown = await response.json().catch(() => null);
  const error = isMap(payload) && isMap(payload.error) ? payload.error : {};
  const { code, message } = error;
  const retry = provider.explain(
    {
      status,
      headers,
      code,
      message: typeof message === "string" ? message : "",
      error,
    },
    body,
  );
  // Keep the original prompt, audio, model, validator and deadline.
  if (retry) return request<Reply>(provider, url, key, retry, signal);
  const cause = causes(name)[status];
  if (cause) fail(status, cause);
  fail(502, `${name} service unavailable. Try again.`);
}
