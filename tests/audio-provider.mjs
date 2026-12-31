import test from "node:test";
import assert from "node:assert/strict";
import { complete, listModels } from "../server/providers.ts";
import { audioCapable } from "../src/model/catalog.ts";
import { takeInstructions } from "../src/model/instructions.ts";
import { interpretReply } from "../src/model/performance.ts";
import { emptyScore } from "../src/score/score.ts";
import { audioClip } from "../src/listen/wave.ts";

const model = "gpt-audio-1.5";
const vendor = "openai";
const token = "fixture";
const run = (input, audio) =>
  complete(vendor, token, model, "Return JSON", input, audio);

test("OpenAI discovery only admits the supported GPT Audio alias", async (t) => {
  const other = [
    "gpt-audio",
    "gpt-audio-mini",
    model + "-preview",
    "gpt-4o-audio",
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ data: [model, ...other].map((id) => ({ id })) }),
  );
  assert.deepEqual(await listModels(vendor, token), [model]);
  assert.ok(audioCapable(vendor, model));
  for (const id of other) assert.equal(audioCapable(vendor, id), false);
  assert.equal(audioCapable("gemini", model), false);
});

test("GPT Audio sends a WAV and its timing cue, then keeps the same model for edits", async (t) => {
  const score = emptyScore();
  const take = {
    target: "Auto",
    shape: true,
    durationMs: 1000,
    hits: [],
    tones: [55, 58, 60, 58].map((pitch, i) => [i * 250, pitch, 0.9, 210]),
  };
  const clip = audioClip(new Float32Array(16000), 16000);
  const loop = { lead: 0, bars: 1, bpm: 120, tracks: { 0: [[0, 55, 2, 0.9]] } };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    const content = JSON.stringify(calls.length === 1 ? loop : { bpm: 100 });
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content } }],
    });
  });
  const instructions = takeInstructions(take);
  const raw = await complete(
    vendor,
    token,
    model,
    instructions,
    { score, take },
    clip,
  );
  assert.deepEqual(
    interpretReply(score, take, raw).score.tracks[0],
    loop.tracks[0],
  );
  const edit = { score, request: "Change to 100 BPM" };
  assert.deepEqual(JSON.parse(await run(edit)), { bpm: 100 });
  assert.equal(calls.length, 2);
  for (const { url, body } of calls) {
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    assert.deepEqual(body.modalities, ["text"]);
    assert.equal(body.response_format, undefined);
  }
  const [system, user] = calls[0].body.messages;
  assert.deepEqual(system, { role: "system", content: instructions });
  const [context, audio, cue] = user.content;
  assert.deepEqual(JSON.parse(context.text).take, take);
  assert.deepEqual(audio, {
    type: "input_audio",
    input_audio: { format: "wav", data: clip },
  });
  assert.match(cue.text, /120 BPM/);
  assert.deepEqual(calls[1].body.messages[1].content, [
    { type: "text", text: JSON.stringify(edit) },
  ]);
});

test("GPT Audio cannot apply truncated, refused or malformed output", async (t) => {
  let choice;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [choice] }),
  );
  for (const [finish_reason, content, refusal] of [
    ["length", '{"bpm":105}'],
    ["stop", '{"bpm":105}', "refusal"],
    ["stop", "[]"],
    ["stop", "nonsense"],
  ]) {
    choice = { finish_reason, message: { content, refusal } };
    await assert.rejects(run({ score: emptyScore(), request: "slower" }), {
      status: 502,
      message: /No complete score/,
    });
  }
});
