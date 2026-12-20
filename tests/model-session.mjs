import test from "node:test";
import assert from "node:assert/strict";
import { api } from "../server/api.mjs";
import { agent, connect } from "../src/models.ts";
import { demo } from "../src/score.ts";

const key = "test-only-provider-key";
const ids = { openai: "gpt-4.1-mini", gemini: "gemini-2.5-flash" };
const prompt = "Quiet the pads and slow the beat";
const edit = '{"levels":{"1":0.3},"bpm":88}';

// Run both sides of the HTTP boundary. Only the identity header and external
// model responses are simulated. No network requests leave this process.
function studio(t) {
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
              { finishReason: "STOP", content: { parts: [{ text: edit }] } },
            ],
          }
        : {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: edit }],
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

test("oversized bodies without a content length are rejected before processing", async () => {
  const request = new Request("https://studio.test/api/models", {
    method: "POST",
    headers: {
      "oai-authenticated-user-id": "owner",
      "x-phonon": "1",
      "content-type": "application/json",
    },
    body: " ".repeat(2049),
  });
  const response = await api(request, {
    PHONON_SESSION_SECRET: btoa("x".repeat(32)),
  });
  assert.equal(response.status, 413);
});
