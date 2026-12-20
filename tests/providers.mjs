import test from "node:test";
import assert from "node:assert/strict";
import { listModels, complete } from "../server/providers.mjs";

const key = "dummy-key",
  prompt = "Return a JSON score patch",
  input = { request: "slower" };
const run = (provider, model) => complete(provider, key, model, prompt, input);

test("OpenAI discovery and Responses output ignore non-message items", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer " + key);
    assert.equal(init.redirect, "manual");
    if (url === "https://api.openai.com/v1/models")
      return Response.json({
        data: [
          "gpt-4o",
          "gpt-4o-mini-transcribe",
          "gpt-4.1-nano",
          "gpt-6-luna",
          "gpt-image-1",
          "gpt-4o",
        ].map((id) => ({ id })),
      });
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(init.body);
    assert.equal(body.store, false);
    assert.deepEqual(JSON.parse(body.input), input);
    assert.equal(body.instructions, prompt);
    return Response.json({
      status: "completed",
      output: [
        { type: "reasoning" },
        {
          type: "message",
          content: [{ type: "output_text", text: '{"bpm":90}' }],
        },
      ],
    });
  });
  const ids = await listModels("openai", key);
  assert.deepEqual(ids, ["gpt-6-luna", "gpt-4.1-nano", "gpt-4o"]);
  assert.equal(await run("openai", ids[0]), '{"bpm":90}');
  assert.equal(fetch.mock.callCount(), 2);
});

test("Gemini discovery, generation and thought exclusion", async (t) => {
  const api = "https://generativelanguage.googleapis.com/v1beta/models";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers["x-goog-api-key"], key);
    assert.equal(init.redirect, "manual");
    if (url === api + "?pageSize=1000")
      return Response.json({
        models: [
          "gemini-4-carbon",
          "gemini-2.5-flash-lite",
          "gemini-4-live",
          "gemini-3-pro-image",
          "gemini-hidden",
        ].map((name) => ({
          name: "models/" + name,
          supportedGenerationMethods:
            name === "gemini-hidden" ? [] : ["generateContent"],
        })),
      });
    assert.equal(url, api + "/gemini-2.5-flash-lite:generateContent");
    const body = JSON.parse(init.body);
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.equal(body.systemInstruction.parts[0].text, prompt);
    assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), input);
    return Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [
              { thought: true, text: "internal" },
              { text: '{"bpm":' },
              { text: "85}" },
            ],
          },
        },
      ],
    });
  });
  const models = await listModels("gemini", key);
  assert.deepEqual(models, ["gemini-2.5-flash-lite", "gemini-4-carbon"]);
  assert.equal(await run("gemini", models[0]), '{"bpm":85}');
});

test("provider redirects stop at the first hop for discovery and edits", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.redirect("https://example.com/" + key, 307),
  );
  for (const [vendor, model] of [
    ["gemini", "gemini-2.5-flash"],
    ["openai", "gpt-4o"],
  ]) {
    for (const request of [
      () => listModels(vendor, key),
      () => run(vendor, model),
    ]) {
      await assert.rejects(
        request,
        (e) =>
          e.status === 502 &&
          /redirect blocked/.test(e.message) &&
          !e.message.includes(key),
      );
    }
  }
  assert.equal(fetch.mock.callCount(), 4);
  for (const {
    arguments: [, options],
  } of fetch.mock.calls)
    assert.equal(options.redirect, "manual");
});

test("invalid providers and models never receive credentials", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail());
  await assert.rejects(listModels("other", key), { status: 400 });
  await assert.rejects(run("gemini", "gemini-x?key=abc"), { status: 400 });
  await assert.rejects(run("openai", "gemini-4-neon"), { status: 400 });
  assert.equal(fetch.mock.callCount(), 0);
});

test("errors, truncation and malformed results cannot leak upstream response data", async (t) => {
  let result;
  t.mock.method(globalThis, "fetch", async () => result);
  for (const status of [401, 403, 429, 503]) {
    result = new Response(key, { status });
    await assert.rejects(
      run("openai", "gpt-4o"),
      (e) =>
        e.status === (status === 503 ? 502 : status) &&
        !e.message.includes(key),
    );
  }
  for (const [status, text] of [
    ["incomplete", '{"bpm":90}'],
    ["completed", key],
    ["completed", "[]"],
  ]) {
    result = Response.json({
      status,
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    });
    await assert.rejects(
      run("openai", "gpt-4o"),
      (e) => e.status === 502 && !e.message.includes(key),
    );
  }
});

test("changing models does not discard other connections or send a new request", async (t) => {
  const { createModels, customEndpoint } = await import("../src/models.ts");
  t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected network access"),
  );
  const models = createModels();
  const a = { vendor: "openai", models: ["a", "b"], ticket: "first" };
  const b = { vendor: "gemini", models: ["c"], ticket: "second" };
  models.save(a);
  models.save(b);
  models.choose({ ...a, model: "a" });
  models.choose({ ...b, model: "c" });
  assert.equal(models.cloud("openai"), a);
  assert.equal(models.active().model, "c");
  models.remove(a);
  assert.equal(models.active().model, "c");
  models.remove(b);
  assert.equal(models.active(), undefined);
  assert.equal(
    customEndpoint("http://localhost:11434/v1/"),
    "http://localhost:11434/v1",
  );
  for (const url of [
    "http://example.com",
    "https://example.com/?value=123",
    "https://test@example.com/",
  ])
    assert.throws(() => customEndpoint(url));
});

test("only a rejected Gemini grammar can downgrade to JSON within the original deadline", async (t) => {
  const options = [];
  let reason = "Request contains too many states in response schema";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    options.push([url, init]);
    if (JSON.parse(init.body).generationConfig.responseJsonSchema)
      return Response.json(
        { error: { status: "INVALID_ARGUMENT", message: reason } },
        { status: 400 },
      );
    return Response.json({
      candidates: [
        { finishReason: "STOP", content: { parts: [{ text: '{"bpm":90}' }] } },
      ],
    });
  });
  assert.equal(await run("gemini", "gemini-helium"), '{"bpm":90}');
  assert.equal(options.length, 2);
  assert.equal(options[0][0], options[1][0]);
  assert.equal(options[0][1].signal, options[1][1].signal);
  const first = JSON.parse(options[0][1].body);
  delete first.generationConfig.responseJsonSchema;
  assert.deepEqual(first, JSON.parse(options[1][1].body));
  reason = "Unsupported input";
  await assert.rejects(run("gemini", "gemini-helium"), { status: 400 });
  assert.equal(options.length, 3);
});
