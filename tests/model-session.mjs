import test from "node:test";
import assert from "node:assert/strict";
import { api } from "../server/api.mjs";
import { agent, connect, perform } from "../src/models.ts";
import { audioClip } from "../src/wave.ts";
import { interpretReply, takeInstructions } from "../src/performance.ts";
import { demo } from "../src/score.ts";

const key = "test-only-provider-key";
const ids = { openai: "gpt-6.3-astra", gemini: "gemini-helium" };
const prompt = "Quiet the pads and slow the beat";
const edit = '{"levels":{"1":0.3},"bpm":88}';

// Run both sides of the HTTP boundary. Only the identity header and external
// model responses are simulated. No network requests leave this process.
function studio(t, reply = edit) {
  const env = { PHONON_SESSION_SECRET: btoa("x".repeat(32)) };
  const state = {
    user: "owner",
    site: "same-origin",
    status: 200,
    upstream: [],
    client: [],
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith("/api/")) {
      const req = new Request("https://studio.test" + url, options);
      if (state.user) req.headers.set("oai-authenticated-user-id", state.user);
      req.headers.set("sec-fetch-site", state.site);
      const response = await api(req, env);
      state.client.push({
        url,
        options,
        status: response.status,
        cache: response.headers.get("cache-control"),
        body: await response.clone().text(),
      });
      return response;
    }
    state.upstream.push({ url, options });
    if (state.status !== 200)
      return new Response(key, { status: state.status });
    const google =
      new URL(url).hostname === "generativelanguage.googleapis.com";
    if (options.method === "GET")
      return Response.json(
        google
          ? {
              models: [
                {
                  name: "models/" + ids.gemini,
                  supportedGenerationMethods: ["generateContent"],
                },
              ],
            }
          : { data: [{ id: ids.openai }] },
      );
    return Response.json(
      google
        ? {
            candidates: [
              { finishReason: "STOP", content: { parts: [{ text: reply }] } },
            ],
          }
        : {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: reply }],
              },
            ],
          },
    );
  });
  return state;
}

async function select(vendor) {
  const connection = await connect(
    vendor,
    " " + key + " ",
    new AbortController().signal,
  );
  assert.deepEqual(connection.models, [ids[vendor]]);
  return { ...connection, model: connection.models[0] };
}

for (const vendor of Object.keys(ids))
  test(
    vendor + " discovers a model and applies a private session edit",
    async (t) => {
      const state = studio(t);
      const provider = await select(vendor);
      const before = demo();
      const result = await agent(before, prompt, provider);
      const expected = demo();
      expected.bpm = 88;
      expected.levels[1] = 0.3;
      assert.deepEqual(result, expected);
      assert.deepEqual(before, demo());
      assert.deepEqual(
        state.client.map((r) => r.url),
        ["/api/models", "/api/edit"],
      );
      assert.ok(!JSON.stringify(provider).includes(key));
      assert.ok(!JSON.stringify(state.client[1]).includes(key));
      for (const { body, cache } of state.client) {
        assert.ok(!body.includes(key));
        assert.match(cache, /no-store/);
      }
      assert.equal(state.upstream.length, 2);
      for (const { url, options } of state.upstream) {
        assert.equal(
          new URL(url).hostname,
          vendor === "openai"
            ? "api.openai.com"
            : "generativelanguage.googleapis.com",
        );
        if (vendor === "openai")
          assert.equal(options.headers.Authorization, "Bearer " + key);
        else assert.equal(options.headers["x-goog-api-key"], key);
        assert.ok(!url.includes(key));
        assert.ok(!JSON.stringify(options).includes(provider.ticket));
      }
      const data = JSON.parse(state.upstream[1].options.body);
      assert.ok(!JSON.stringify(data).includes(key));
      assert.deepEqual(
        JSON.parse(data.input ?? data.contents[0].parts[0].text),
        { score: before, request: prompt },
      );
    },
  );

test("anonymous, cross-origin and mismatched sessions stop before upstream requests", async (t) => {
  const state = studio(t);
  state.user = "";
  await assert.rejects(select("openai"), /Sign in/);
  state.user = "owner";
  state.site = "cross-site";
  await assert.rejects(select("openai"), /blocked/);
  state.site = "same-origin";
  const provider = await select("openai");
  const attempt = async (p) =>
    assert.rejects(agent(demo(), prompt, p), /Reconnect/);
  state.user = "other";
  await attempt(provider);
  state.user = "owner";
  await attempt({ ...provider, vendor: "gemini", model: ids.gemini });
  t.mock.method(Date, "now", () => Number.MAX_SAFE_INTEGER);
  await attempt(provider);
  assert.deepEqual(
    state.client.map((r) => r.status),
    [401, 403, 200, 401, 401, 401],
  );
  assert.equal(state.upstream.length, 1);
});

test("failed key and HTTP errors are redacted, with no silent retry", async (t) => {
  const state = studio(t);
  state.status = 401;
  await assert.rejects(select("gemini"), /Gemini rejected the key.*minute/);
  state.status = 200;
  const provider = await select("gemini");
  state.status = 503;
  await assert.rejects(agent(demo(), prompt, provider), /service unavailable/);
  assert.deepEqual(
    state.client.map((r) => r.status),
    [401, 200, 502],
  );
  assert.ok(state.client.every((r) => !r.body.includes(key)));
  assert.equal(state.upstream.length, 3);
});

test("each route enforces its byte cap without a declared size", async () => {
  for (const [path, limit] of [
    ["models", 2048],
    ["edit", 65536],
    ["take", 2400000],
  ]) {
    const request = new Request("https://studio.test/api/" + path, {
      method: "POST",
      headers: {
        "oai-authenticated-user-id": "owner",
        "x-phonon": "1",
        "content-type": "application/json",
      },
      body: " ".repeat(limit - 1) + "é",
    });
    const response = await api(request, {
      PHONON_SESSION_SECRET: btoa("x".repeat(32)),
    });
    assert.equal(response.status, 413);
  }
});

const take = {
  target: "Hum",
  durationMs: 1000,
  tones: [[30, 57, 0.8, 650]],
  hits: [],
  transcript: "la",
};
const labels = '{"keys":[57]}';
const clip = audioClip(new Float32Array(16000), 16000);

for (const vendor of Object.keys(ids))
  test(
    vendor + " attaches WAV and event context once for a recorded take",
    async (t) => {
      const state = studio(t, labels);
      const p = await select(vendor);
      const score = demo();
      const raw = await perform(score, take, p, clip);
      assert.equal(raw, labels);
      const { lanes, score: next } = interpretReply(score, take, raw);
      assert.deepEqual(lanes, [0]);
      assert.deepEqual(next.tracks[0], [
        [0, 57, (650 * score.bpm) / 15000, 0.8],
      ]);
      assert.equal(state.client[1].url, "/api/take");
      assert.ok(!state.client[1].options.body.includes(key));
      assert.ok(!state.client[1].body.includes(clip));
      assert.equal(state.upstream.length, 2);
      const { body } = state.upstream[1].options;
      assert.ok(!body.includes(p.ticket));
      const data = JSON.parse(body);
      const text = (data.input?.[0].content ?? data.contents[0].parts)[0].text;
      assert.deepEqual(JSON.parse(text), { score, take });
      if (vendor === "gemini") {
        assert.equal(data.systemInstruction.parts[0].text, takeInstructions);
        assert.deepEqual(data.contents, [
          {
            role: "user",
            parts: [
              { text },
              { inlineData: { mimeType: "audio/wav", data: clip } },
            ],
          },
        ]);
        assert.deepEqual(data.generationConfig.thinkingConfig, {
          thinkingLevel: "MINIMAL",
        });
      } else {
        assert.equal(data.instructions, takeInstructions);
        assert.equal(data.store, false);
        assert.deepEqual(data.input, [
          {
            role: "user",
            content: [
              { type: "input_text", text },
              {
                type: "input_audio",
                audio_url: "data:audio/wav;base64," + clip,
              },
            ],
          },
        ]);
      }
    },
  );

test("non-audio model receives only the score and performance events", async (t) => {
  const state = studio(t, labels);
  const p = { ...(await select("openai")), model: "gpt-4.1-mini" };
  const score = demo();
  assert.equal(await perform(score, take, p), labels);
  assert.deepEqual(
    JSON.parse(JSON.parse(state.upstream[1].options.body).input),
    { score, take },
  );
});

test("malformed, missing, unwanted or mismatched audio never reaches a model", async (t) => {
  const state = studio(t, labels);
  const { vendor, model, ticket } = await select("openai");
  const payload = { score: demo(), vendor, model, ticket, take, audio: clip };
  const send = async (change) =>
    (
      await fetch("/api/take", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Phonon": "1" },
        body: JSON.stringify({ ...payload, ...change }),
      })
    ).status;
  for (const change of [
    { audio: undefined },
    { audio: null },
    { audio: "bad" },
    { audio: "data:audio/wav;base64," + clip },
    { take: { ...take, target: "unknown" } },
    { take: { ...take, durationMs: 2000 } },
    { score: {} },
    { model: "gpt-4.1-mini" },
    { model: "gpt-4.1-mini", audio: null },
  ])
    assert.equal(await send(change), 400);
  state.user = "visitor";
  assert.equal(await send({}), 401);
  assert.equal(state.upstream.length, 1);
});
