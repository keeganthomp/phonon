import test from "node:test";
import assert from "node:assert/strict";
import { expandGuide } from "../server/guide.ts";
import { api } from "../server/api.ts";
import { responseSchema } from "../server/schema.ts";
import { flashLite } from "../src/model/catalog.ts";
import { modelText } from "../src/model/context.ts";
import {
  agent,
  connect,
  perform,
  lastLimit,
  ModelLimit,
  retryModel,
} from "../src/model/models.ts";
import { audioClip } from "../src/listen/wave.ts";
import { takeInstructions } from "../src/model/instructions.ts";
import { interpretReply } from "../src/model/performance.ts";
import { protocolVersion } from "../src/score/patch.ts";
import { demo } from "./fixture.js";
import { emptyScore } from "../src/score/score.ts";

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
    if (state.reject?.length) return state.reject.shift();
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
    // Responses validates JSON mode against input messages. Instructions,
    // user-entered keywords and base64 audio must not be needed to pass.
    if (!google) {
      const { input, text } = JSON.parse(options.body);
      const parts = Array.isArray(input) ? input.flatMap((m) => m.content) : [];
      if (
        text?.format?.type === "json_object" &&
        !parts.some(
          (part) => part.type === "input_text" && /\bJSON\b/i.test(part.text),
        )
      )
        return Response.json(
          {
            error: {
              type: "invalid_request_error",
              param: "input",
              message:
                "Input messages must contain the word JSON to use json_object.",
            },
          },
          { status: 400 },
        );
    }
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
      assert.deepEqual(JSON.parse(state.client[1].options.body).score, before);
      assert.deepEqual(
        JSON.parse((data.input?.[0].content ?? data.contents[0].parts)[0].text),
        JSON.parse(modelText({ score: before, request: prompt })),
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

test("failed keys and unrecognized upstream errors stay private and never retry", async (t) => {
  const state = studio(t);
  state.status = 401;
  await assert.rejects(select("gemini"), /Gemini rejected the key.*minute/);
  state.status = 200;
  const provider = await select("gemini");
  state.status = 503;
  await assert.rejects(agent(demo(), prompt, provider), /Gemini/);
  assert.deepEqual(
    state.client.map((r) => r.status),
    [401, 200, 503],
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
        "x-phonon": protocolVersion,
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
      assert.deepEqual(JSON.parse(state.client[1].options.body).score, score);
      assert.deepEqual(
        JSON.parse(text),
        JSON.parse(modelText({ score, take })),
      );
      if (vendor === "gemini") {
        assert.equal(
          data.systemInstruction.parts[0].text,
          takeInstructions(take),
        );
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
        assert.equal(data.instructions, takeInstructions(take));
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
              { type: "input_text", text: "Return one JSON object." },
            ],
          },
        ]);
      }
    },
  );

test("text-only selections never receive microphone data", async (t) => {
  const state = studio(t);
  const p = { ...(await select("openai")), model: "gpt-4.1-mini" };
  assert.throws(() => perform(demo(), take, p, clip), /audio model/);
  assert.equal(state.upstream.length, 1);
});

test("malformed, missing, unwanted or mismatched audio never reaches a model", async (t) => {
  const state = studio(t, labels);
  const { vendor, model, ticket } = await select("openai");
  const payload = { score: demo(), vendor, model, ticket, take, audio: clip };
  const send = async (change) =>
    (
      await fetch("/api/take", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Phonon": protocolVersion,
        },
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

test("outdated tabs get a refresh instruction before credentials or music leave the studio", async (t) => {
  const state = studio(t);
  for (const path of ["models", "edit", "take"]) {
    const response = await fetch("/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Phonon": "1" },
      body: JSON.stringify({
        vendor: "gemini",
        score: { wet: 0.3, bright: 0.6 },
      }),
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /Refresh/);
  }
  assert.equal(state.upstream.length, 0);
});

test("Helium edits go from prompt through the session to a playable layered loop in one generation", async (t) => {
  const { emptyScore } = await import("../src/score/score.ts");
  const pattern = {
    tracks: {
      3: [
        [0, 1, 1],
        [0, 3, 1],
        [4, 2, 1],
      ],
    },
    repeat: 16,
  };
  const state = studio(t, JSON.stringify(pattern));
  const result = await agent(
    emptyScore(),
    "Start a house beat",
    await select("gemini"),
  );
  assert.equal(state.upstream.length, 2);
  const { generationConfig } = JSON.parse(state.upstream[1].options.body);
  const { anyOf } = generationConfig.responseJsonSchema;
  assert.ok(!anyOf.some((schema) => schema.properties.effects));
  const tracks = anyOf[0].properties.tracks;
  assert.equal(tracks.additionalProperties, false);
  assert.deepEqual(
    tracks.properties[3].items.prefixItems[1].enum,
    [1, 2, 3, 4, 5, 6, 7],
  );
  assert.equal(tracks.properties[0].items.prefixItems[1].minimum, 21);
  assert.equal(result.tracks[3].length, 24);
  assert.deepEqual(result.tracks[3].slice(-3), [
    [112, 1, 1],
    [112, 3, 1],
    [116, 2, 1],
  ]);
  assert.deepEqual(result.effects, emptyScore().effects);
});

test("Helium receives a target-specific grammar matching the measured phrase", async (t) => {
  const raw = '{"timing":{"bpm":100,"grid":8},"drums":[1,3,2,3]}';
  const state = studio(t, raw);
  const p = await select("gemini");
  const phrase = {
    ...take,
    target: "Beatbox",
    hits: [30, 255, 540, 790].map((ms) => [ms, 1, 0.8]),
  };
  const before = demo();
  const result = interpretReply(
    before,
    phrase,
    await perform(before, phrase, p, clip),
  );
  const config = () => JSON.parse(state.upstream.at(-1).options.body);
  const { systemInstruction, generationConfig } = config();
  assert.ok(!systemInstruction.parts[0].text.includes("transport"));
  const { anyOf } = generationConfig.responseJsonSchema;
  const { timing, drums } = anyOf[0].properties;
  assert.deepEqual(timing.required, ["bpm", "grid", "bars"]);
  assert.deepEqual(drums.items.enum, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(drums.minItems, 4);
  assert.equal(drums.maxItems, 4);
  assert.ok(
    anyOf.every((s) =>
      Object.keys(s.properties).every((k) =>
        ["timing", "drums", "extra"].includes(k),
      ),
    ),
  );
  assert.deepEqual(result.lanes, [3]);
  assert.deepEqual(
    result.score.tracks[3].map((n) => n[1]),
    [1, 3, 2, 3],
  );
  await perform(before, { ...phrase, target: "Auto" }, p, clip);
  const commands = config().generationConfig.responseJsonSchema.anyOf;
  assert.ok(
    commands.some((s) =>
      s.properties.transport?.enum.includes("stop listening"),
    ),
  );
  assert.ok(commands.some((s) => s.properties.edit));
  assert.equal(commands[0].properties.keys.minItems, 1);
  assert.equal(commands[0].properties.drums.maxItems, 4);
});

test("long takes keep exact label counts without expanding Gemini's grammar", () => {
  const phrase = {
    target: "Auto",
    durationMs: 16000,
    hits: Array.from({ length: 128 }, (_, i) => [125 * i, 1, 0.8]),
    tones: Array.from({ length: 33 }, (_, i) => [400 * i, 57, 0.8, 350]),
  };
  const score = demo();
  const { properties } = responseSchema({ score, take: phrase }).anyOf[0];
  for (const lane of ["drums", "keys", "bass", "pads", "synth"]) {
    const count = lane === "drums" ? phrase.hits.length : phrase.tones.length;
    const schema = properties[lane];
    assert.equal(schema.minItems, undefined);
    assert.equal(schema.maxItems, undefined);
    assert.ok(schema.description.includes(String(count)));
    for (const size of [count - 1, count + 1]) {
      const reply = JSON.stringify({ [lane]: Array(size).fill(0) });
      assert.throws(
        () => interpretReply(score, phrase, reply),
        /lost the timing/,
      );
    }
  }
  assert.deepEqual(score, demo());
});

test("feedback reaches the same audio model with the original WAV and score", async (t) => {
  const state = studio(t, labels);
  const provider = await select("gemini");
  const score = demo();
  const feedback = "Keep the first pitch and shorten the last note";
  await perform(score, take, provider, clip, { correction: feedback });
  const body = JSON.parse(state.upstream[1].options.body);
  const parts = body.contents[0].parts;
  assert.deepEqual(JSON.parse(parts[0].text), {
    score,
    take,
    correction: feedback,
  });
  assert.equal(parts[1].inlineData.data, clip);
  assert.equal(state.upstream.length, 2);
  await assert.rejects(
    perform(score, take, provider, clip, { correction: "x".repeat(501) }),
    /500 characters/,
  );
  assert.equal(state.upstream.length, 2);
});

const busy = () =>
  Response.json(
    {
      error: {
        code: 503,
        status: "UNAVAILABLE",
        message: "High demand " + key,
      },
    },
    { status: 503 },
  );
test("a busy Gemini retries the same take, correction and selected model within a single deadline", async (t) => {
  const state = studio(t, labels);
  const provider = await select("gemini");
  state.reject = [busy()];
  const notices = [];
  const raw = await perform(demo(), take, provider, clip, {
    correction: "Crisper attacks",
    onRetry: (s) => notices.push(s),
  });
  assert.equal(raw, labels);
  assert.deepEqual(notices, ["Gemini busy · Retry 1 of 2"]);
  const [, failed, ok] = state.client;
  assert.equal(failed.status, 503);
  assert.ok(!failed.body.includes(key));
  assert.equal(ok.options.signal, failed.options.signal);
  assert.equal(ok.options.body, failed.options.body);
  assert.equal(state.upstream.length, 3);
  assert.equal(state.upstream[1].url, state.upstream[2].url);
  assert.equal(state.upstream[1].options.body, state.upstream[2].options.body);
});

test("repeated overload stops after two retries and leaves the score unchanged", async (t) => {
  const state = studio(t);
  const provider = await select("gemini");
  const score = demo();
  state.reject = [busy(), busy(), busy()];
  await assert.rejects(agent(score, prompt, provider), /Gemini Helium is busy/);
  assert.equal(state.client.length, 4);
  assert.deepEqual(score, demo());
});

test("cancel while waiting prevents resubmission; long and daily limits never auto-retry", async (t) => {
  const state = studio(t);
  const provider = await select("gemini");
  const controller = new AbortController();
  state.reject = [busy()];
  await assert.rejects(
    perform(demo(), take, provider, clip, {
      signal: controller.signal,
      onRetry: () => controller.abort(),
    }),
    { name: "AbortError" },
  );
  for (const [status, code] of [
    [429, "quota_exceeded"],
    [503, "service_unavailable"],
  ]) {
    state.reject = [
      Response.json(
        { error: { code } },
        { status, headers: { "Retry-After": "60" } },
      ),
    ];
    await assert.rejects(agent(demo(), prompt, provider), /Gemini/);
  }
  assert.equal(state.client.length, 4);
});

test("a follow-up can move the focused part without rewriting its notes or changing other tracks", async (t) => {
  const state = studio(t, '{"move":[0,4],"synth":1}');
  const p = demo();
  p.levels[4] = 0;
  const result = await agent(p, "Make that a pluck", await select("gemini"), {
    focus: 0,
  });
  const { contents, generationConfig } = JSON.parse(
    state.upstream.at(-1).options.body,
  );
  assert.equal(JSON.parse(contents[0].parts[0].text).focus, 0);
  const move = generationConfig.responseJsonSchema.anyOf.find(
    (s) => s.properties.move,
  );
  assert.equal(move.properties.tracks, undefined);
  assert.deepEqual(move.properties.move.prefixItems[1].enum, [4]);
  assert.equal(result.synth, 1);
  assert.equal(result.tracks[4], p.tracks[0]);
  assert.ok(result.levels[4] > 0);
  assert.deepEqual(result.tracks[0], []);
  assert.deepEqual(result.tracks.slice(1, 4), p.tracks.slice(1, 4));
});

test("a retry sends only the previous isolated performance and can correct a specific note", async (t) => {
  const raw = '{"adjust":{"lane":0,"notes":[1],"transpose":-1}}';
  const state = studio(t, raw);
  const p = await select("gemini");
  const base = demo();
  const previous = {
    ...base,
    bars: 1,
    tracks: [[[0, 57, 3, 0.8]], [], [], [], []],
  };
  const answer = await perform(base, take, p, clip, {
    correction: "one semitone lower",
    previous,
  });
  const body = JSON.parse(state.upstream.at(-1).options.body);
  const context = JSON.parse(body.contents[0].parts[0].text);
  assert.deepEqual(context.previous.tracks, previous.tracks);
  assert.ok(!context.previous.effects);
  const choices = body.generationConfig.responseJsonSchema.anyOf;
  assert.ok(
    choices.every((s) => !s.properties.transport && !s.properties.edit),
  );
  assert.deepEqual(
    choices.find((s) => s.properties.adjust).properties.adjust.properties.lane
      .enum,
    [0],
  );
  const next = interpretReply(base, take, answer, previous);
  assert.deepEqual(next.score.tracks[0][0], [0, 56, 3, 0.8]);
  assert.equal(next.score.tracks[3], base.tracks[3]);
  assert.equal(state.upstream.length, 2);
});

for (const vendor of Object.keys(ids))
  test(
    vendor +
      " first take omits default BPM and loop length and supplies timing evidence",
    async (t) => {
      const state = studio(t, labels);
      const { emptyScore } = await import("../src/score/score.ts");
      const before = emptyScore();
      const p = await select(vendor);
      const phrase = {
        ...take,
        target: "Auto",
        hits: [0, 249, 501, 750].map((at) => [at, 0.7, 1]),
      };
      await perform(before, phrase, p, clip);
      const body = JSON.parse(state.upstream.at(-1).options.body);
      const parts = body.input?.[0].content ?? body.contents[0].parts;
      const context = JSON.parse(parts[0].text);
      assert.ok(!("bpm" in context.score));
      assert.ok(!("bars" in context.score));
      assert.match(parts.at(-1).text, /120 BPM at grid 8/);
      assert.deepEqual(before, emptyScore());
    },
  );

for (const vendor of Object.keys(ids))
  test(
    vendor +
      " receives the original audio and writes a shaped loop in a single generation",
    async (t) => {
      const reply = {
        bpm: 97,
        bars: 1,
        lead: 4,
        synth: 1,
        tracks: {
          4: [
            [0, 57, 3, 0.8],
            [4, 60, 4, 0.73],
          ],
          2: [[0, 33, 7, 0.47]],
        },
      };
      const state = studio(t, JSON.stringify(reply));
      const provider = await select(vendor);
      const phrase = { ...take, shape: true, target: "Auto" };
      const base = emptyScore();
      const raw = await perform(base, phrase, provider, clip);
      const { score, lanes } = interpretReply(base, phrase, raw);
      assert.equal(state.upstream.length, 2);
      const body = JSON.parse(state.upstream[1].options.body);
      const parts = body.input?.[0].content ?? body.contents[0].parts;
      const context = JSON.parse(parts[0].text);
      assert.equal(context.score.bpm, undefined);
      assert.deepEqual(context.take, phrase);
      assert.ok(
        (parts[1].inlineData?.data ?? parts[1].audio_url).endsWith(clip),
      );
      const instructions =
        body.instructions ?? body.systemInstruction.parts[0].text;
      assert.match(instructions, /musician learning/);
      assert.doesNotMatch(instructions, /one label|one pitch per/);
      if (vendor === "gemini") {
        const schema = body.generationConfig.responseJsonSchema.anyOf[0];
        assert.deepEqual(schema.required, ["bpm", "bars", "lead", "tracks"]);
        assert.equal(
          schema.properties.tracks.properties[4].items.prefixItems[1].minimum,
          21,
        );
      }
      assert.deepEqual(lanes, [4, 2]);
      assert.equal(score.bpm, 97);
      assert.deepEqual(score.tracks[4], reply.tracks[4]);
    },
  );

test("a daily limit keeps the same take available for an explicit Flash-Lite retry", async (t) => {
  const state = studio(t, labels);
  const p = await select("gemini");
  p.models.push(flashLite);
  state.reject = [
    Response.json(
      {
        error: {
          status: "RESOURCE_EXHAUSTED",
          message: key,
          details: [
            {
              violations: [
                {
                  quotaId: "GenerateRequestsPerDayPerProjectPerModel",
                  quotaValue: "20",
                },
              ],
            },
          ],
        },
      },
      { status: 429, headers: { "retry-after": "1" } },
    ),
  ];
  const score = demo();
  await assert.rejects(
    perform(score, take, p, clip),
    (error) =>
      error instanceof ModelLimit &&
      error.reason === "daily" &&
      /Helium.*Daily quota.*Pacific/.test(error.message) &&
      !error.message.includes(key),
  );
  assert.equal(lastLimit(p, p.model), "Daily limit");
  assert.equal(
    lastLimit({ ...p, models: p.models.slice() }, p.model),
    undefined,
  );
  const alternate = retryModel(p);
  assert.equal(alternate.model, flashLite);
  assert.equal(p.model, "gemini-helium");
  assert.equal(state.upstream.length, 2);
  assert.equal(retryModel(alternate), undefined);
  await perform(score, take, alternate, clip);
  assert.equal(state.upstream.length, 3);
  const [first, second] = state.upstream.slice(1);
  assert.ok(first.url.includes("gemini-helium:generateContent"));
  assert.ok(second.url.includes(flashLite + ":generateContent"));
  assert.deepEqual(
    JSON.parse(first.options.body).contents,
    JSON.parse(second.options.body).contents,
  );
  assert.equal(lastLimit(p, p.model), "Daily limit");
  await perform(score, take, p, clip);
  assert.equal(lastLimit(p, p.model), undefined);
  assert.deepEqual(score, demo());
});

test("busy, zero grant, unknown quota and per-minute limits stay distinct without exposing upstream text", async (t) => {
  const state = studio(t);
  const provider = await select("gemini");
  for (const [status, expect, detail, pattern] of [
    [
      429,
      "allocation",
      { violations: [{ quotaId: "RequestsPerDay", quotaValue: 0 }] },
      /zero quota/,
    ],
    [429, "quota", {}, /quota limit/],
    [
      429,
      "rate",
      { violations: [{ quotaId: "RequestsPerMinute" }] },
      /rate limit/,
    ],
    [503, "busy", {}, /is busy/],
  ]) {
    const message = (status === 503 ? "High demand " : "") + key;
    state.reject = [
      Response.json(
        {
          error: {
            status: status === 503 ? "UNAVAILABLE" : "RESOURCE_EXHAUSTED",
            message,
            details: [detail],
          },
        },
        { status },
      ),
    ];
    const stop = new AbortController();
    const check = agent(demo(), prompt, provider, {
      signal: stop.signal,
      onRetry: () => stop.abort(),
    });
    if (status === 503) await assert.rejects(check, { name: "AbortError" });
    else
      await assert.rejects(
        check,
        (e) => e.reason === expect && pattern.test(e.message),
      );
    const response = JSON.parse(state.client.at(-1).body);
    assert.equal(response.reason, expect);
    assert.ok(!response.error.includes(key));
    if (expect !== "daily") assert.ok(!response.error.includes("midnight"));
  }
  assert.equal(state.upstream.length, 5);
  assert.equal(retryModel(provider), undefined);
});

const sung = {
  ...take,
  shape: true,
  target: "Auto",
  tones: [55, 57, 59, 55].map((pitch, i) => [
    i * 250,
    pitch,
    i % 2 ? 0.5 : 1,
    200,
  ]),
};

for (const vendor of Object.keys(ids))
  test(
    vendor + " can adopt a rhythm and correct a sung pitch in one request",
    async (t) => {
      const answer = {
        lead: 4,
        synth: 1,
        guide: [55, 57, 60, 55],
        backing: { lane: 2, notes: [[0, 36, 6, 0.18]] },
      };
      const state = studio(t, JSON.stringify(answer));
      const provider = await select(vendor);
      const base = emptyScore();
      const raw = await perform(base, sung, provider, clip);
      const { score, lanes } = interpretReply(base, sung, raw);
      assert.deepEqual(lanes, [4, 2]);
      assert.equal(score.synth, 1);
      assert.equal(score.bars, 1);
      assert.equal(score.bpm, 120);
      assert.deepEqual(
        score.tracks[4],
        answer.guide.map((pitch, i) => [i * 2, pitch, 1.6, i % 2 ? 0.45 : 0.9]),
      );
      assert.deepEqual(score.tracks[2], answer.backing.notes);
      assert.equal(state.upstream.length, 2);
      const body = JSON.parse(state.upstream[1].options.body);
      const parts = body.input?.[0].content ?? body.contents[0].parts;
      assert.match(parts.at(-1).text, /4 corrected MIDI pitches/);
      if (vendor === "gemini") {
        const schemas = body.generationConfig.responseJsonSchema.anyOf;
        const guided = schemas.find((s) => s.properties.guide).properties;
        assert.deepEqual(guided.lead.enum, [0, 1, 2, 4]);
        assert.equal(guided.guide.maxItems, 4);
        assert.ok(guided.backing);
        assert.ok(!guided.tracks);
        assert.ok(schemas.some((s) => s.properties.tracks));
      }
    },
  );

test("the model assigns each timbre once and keeps every offbeat and accent", async (t) => {
  const state = studio(t, '{"lead":3,"guide":[6,4,3]}');
  const provider = await select("gemini");
  const beat = {
    ...sung,
    tones: [],
    hits: [0.08, 0.58, 0.33, 0.57].map((brightness, i) => [
      [0, 300, 500, 800][i],
      brightness,
      i % 2 ? 0.5 : 1,
    ]),
  };
  const base = emptyScore();
  base.bpm = 120;
  base.bars = 1;
  base.tracks[0] = [[0, 60, 1]];
  const raw = await perform(base, beat, provider, clip);
  const { score } = interpretReply(base, beat, raw);
  assert.deepEqual(score.tracks[3], [
    [0, 6, 1, 0.9],
    [2.4, 3, 1, 0.45],
    [4, 4, 1, 0.9],
    [6.4, 3, 1, 0.45],
  ]);
  assert.equal(score.tracks[0], base.tracks[0]);
  const body = JSON.parse(state.upstream.at(-1).options.body);
  const schema = body.generationConfig.responseJsonSchema.anyOf[0].properties;
  assert.equal(schema.guide.maxItems, 3);
  assert.deepEqual(schema.lead.enum, [3]);
  assert.ok(!schema.backing);
});

test("ambiguous or incomplete guide replies fail without adding notes or a second call", async (t) => {
  const valid = { lead: 0, guide: [55, 57, 60, 55] };
  const state = studio(t);
  const provider = await select("gemini");
  const base = emptyScore();
  for (const change of [
    { guide: [55, 57] },
    { lead: 3 },
    { tracks: { 0: [[0, 55, 2]] } },
    { backing: { lane: 0, notes: [[0, 55, 2]] } },
    { transport: "undo" },
  ]) {
    state.reject = [
      Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [{ text: JSON.stringify({ ...valid, ...change }) }],
            },
          },
        ],
      }),
    ];
    await assert.rejects(
      perform(base, sung, provider, clip),
      /lost the rhythm/,
    );
  }
  assert.equal(state.upstream.length, 6);
  assert.deepEqual(base, emptyScore());
});

test("a pinned lane has no guide backing and corrections or breaks use a full score", async (t) => {
  const state = studio(t, "{}");
  const provider = await select("gemini");
  const send = async (phrase, options) => {
    await perform(emptyScore(), phrase, provider, clip, options);
    return JSON.parse(
      state.upstream.at(-1).options.body,
    ).generationConfig.responseJsonSchema.anyOf.find((s) => s.properties.guide)
      ?.properties;
  };
  const pinned = await send({ ...sung, target: "Bass" });
  assert.deepEqual(pinned.lead.enum, [2]);
  assert.ok(!pinned.backing);
  assert.equal(
    await send(sung, { correction: "Make the last note longer" }),
    undefined,
  );
  const tones = sung.tones.map(([at, ...note], i) => [
    i === 0 ? 0 : at + 230,
    ...note,
  ]);
  assert.equal(await send({ ...sung, tones }), undefined);
});

const chain = {
  edits: [
    { region: { op: "trim", from: 16, to: 32 } },
    { transform: { op: "transpose", lane: 0, interval: 2 } },
    { adjust: { lane: 0, notes: [1], gain: 0.75 } },
    {
      effects: { 0: { chorus: 0.3, highpass: 0.15 }, 3: { compressor: 0.35 } },
    },
  ],
};
for (const vendor of Object.keys(ids))
  for (const spoken of [true, false]) {
    test(
      vendor +
        " applies a complete " +
        (spoken ? "spoken" : "typed") +
        " tool chain with one generation",
      async (t) => {
        const state = studio(
          t,
          JSON.stringify(spoken ? { edit: chain } : chain),
        );
        const provider = await select(vendor);
        const before = demo();
        const phrase = { ...take, target: "Auto", shape: true };
        const result = spoken
          ? interpretReply(
              before,
              phrase,
              await perform(before, phrase, provider, clip),
            ).score
          : await agent(
              before,
              "Keep bar two. Transpose Keys up two, soften its first note, add chorus and high-pass to Keys and compress drums.",
              provider,
            );
        assert.equal(result.bars, 1);
        // The final key from bar one rings 0.8 steps into the selection.
        const [at, note, duration, velocity] = result.tracks[0][0];
        assert.deepEqual([at, note, velocity], [0, 78, 0.75]);
        assert.ok(Math.abs(duration - 0.8) < 1e-9);
        assert.deepEqual(result.tracks[0][1], [0, 74, 2.8]);
        assert.equal(result.effects[0].chorus, 0.3);
        assert.equal(result.effects[3].compressor, 0.35);
        assert.equal(state.upstream.length, 2);
        const body = JSON.parse(state.upstream[1].options.body);
        const system =
          body.instructions ?? body.systemInstruction.parts[0].text;
        for (const name of [
          "edits",
          "region",
          "harmonize",
          "drive",
          "chorus",
          "arpeggiate",
        ])
          assert.ok(system.includes(name), name);
        if (vendor === "gemini") {
          const schema = body.generationConfig.responseJsonSchema;
          const options = spoken
            ? schema.anyOf.find((s) => s.properties.edit).properties.edit.anyOf
            : schema.anyOf;
          const batch = options.find((s) => s.properties.edits).properties
            .edits;
          const inner = (id) =>
            batch.items.anyOf.find((s) => s.properties[id]).properties[id]
              .properties;
          assert.equal(inner("effects")[0].$ref, "#/$defs/rack");
          assert.equal(schema.$defs.rack.properties.chorus.maximum, 1);
          assert.equal(inner("effects")[4], undefined);
          assert.equal(inner("adjust").notes.items.maximum, 128);
          assert.deepEqual(inner("transform").lane.enum, [0, 1, 2, 3]);
        }
        assert.deepEqual(before, demo());
      },
    );
  }

test("a model can connect clipped vowels while preserving the final release and dynamics", async (t) => {
  const guide = [55, 57, 60, 55];
  studio(t, JSON.stringify({ lead: 0, guide, gate: 0.9 }));
  const provider = await select("gemini");
  const base = emptyScore();
  const phrase = {
    ...sung,
    tones: sung.tones.map(([at, p, v]) => [at, p, v, 100]),
  };
  const raw = await perform(base, phrase, provider, clip);
  const { score } = interpretReply(base, phrase, raw);
  assert.deepEqual(
    score.tracks[0],
    guide.map((pitch, i) => [
      2 * i,
      pitch,
      i === 3 ? 0.8 : 1.8,
      i % 2 ? 0.45 : 0.9,
    ]),
  );
  assert.deepEqual(score.effects, base.effects);
});

test("guide articulation is explicit, pitched only and cannot fill a long rest", () => {
  const guide = {
    count: 4,
    leads: [0],
    bpm: 120,
    grid: [0, 2, 10, 12],
    lengths: [1, 1, 2, 1],
    bars: 1,
  };
  const reply = { lead: 0, guide: [50, 55, 60, 55] };
  const lengths = (r) => expandGuide(r, guide).tracks[0].map((n) => n[2]);
  assert.deepEqual(lengths(reply), guide.lengths);
  assert.deepEqual(lengths({ ...reply, gate: 0.9 }), [1.8, 1, 2, 1]);
  for (const gate of [0, 1.01, NaN, "0.9", null])
    assert.equal(expandGuide({ ...reply, gate }, guide), undefined);
  assert.equal(
    expandGuide(
      { lead: 3, guide: [1, 2, 1, 2], gate: 0.9 },
      { ...guide, lengths: undefined, leads: [3] },
    ),
    undefined,
  );
});

test("only an unsupported OpenAI JSON option can retry once on the same model and deadline", async (t) => {
  const state = studio(t, labels);
  const chosen = await select("openai");
  const rejected = () =>
    Response.json(
      {
        error: {
          type: "invalid_request_error",
          param: "text.format.type",
          code: "unsupported_value",
          message: key,
        },
      },
      { status: 400 },
    );
  state.reject = [rejected()];
  const base = emptyScore();
  const raw = await perform(base, take, chosen, clip);
  assert.equal(raw, labels);
  assert.deepEqual(interpretReply(base, take, raw).lanes, [0]);
  assert.equal(state.upstream.length, 3);
  const [, a, b] = state.upstream;
  assert.equal(a.url, b.url);
  assert.equal(a.options.signal, b.options.signal);
  const { text, ...plain } = JSON.parse(a.options.body);
  assert.equal(text.format.type, "json_object");
  assert.deepEqual(JSON.parse(b.options.body), plain);
  assert.equal(plain.model, chosen.model);
  assert.ok(plain.input[0].content.some((p) => p.text?.includes("JSON")));
  state.reject = [rejected(), rejected()];
  await assert.rejects(agent(base, prompt, chosen), /score format/);
  assert.equal(state.upstream.length, 5);
  assert.deepEqual(base, emptyScore());
});

test("OpenAI request errors give safe guidance without echoing user data or replaying an edit", async (t) => {
  const state = studio(t);
  const provider = await select("openai");
  const before = demo();
  for (const [status, code, param, expected] of [
    [400, "invalid_api_key", null, /key/],
    [400, "invalid_request_error", "model", /Model unavailable/],
    [400, "unsupported_parameter", "service_tier", /service tier/],
    [400, "invalid_audio", "input", /clip/],
    [400, "unsupported_value", "max_output_tokens", /request setting/],
    [400, "context_length_exceeded", "input", /too long/],
    [400, "content_policy_violation", "input", /blocked/],
    [400, null, "text.format", /score format/],
    [400, "unknown", key, /\(400\)/],
    [422, null, null, /\(422\)/],
    [429, "insufficient_quota", null, /billing/],
    [429, "rate_limit_exceeded", null, /rate limit/],
  ]) {
    const requests = state.upstream.length;
    state.reject = [
      Response.json(
        { error: { code, param, message: key + prompt + provider.ticket } },
        { status, headers: { "retry-after": "1" } },
      ),
    ];
    await assert.rejects(agent(before, prompt, provider), expected);
    const { body } = state.client.at(-1);
    for (const secret of [key, prompt, provider.ticket])
      assert.ok(!body.includes(secret));
    assert.equal(state.upstream.length, requests + 1);
    assert.deepEqual(before, demo());
  }
});
