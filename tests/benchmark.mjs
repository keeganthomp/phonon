import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmark, matches } from "../scripts/benchmark.ts";
import { pcmWave, validAudio } from "../src/listen/wave.ts";

const models = [
  "gpt-6.3-astra",
  "gpt-audio-1.5",
  "gemini-3.5-flash-lite",
  "gemini-helium",
];
const openaiFixture = "openai-fixture";
const geminiFixture = "gemini-fixture";
const env = { OPENAI_API_KEY: openaiFixture, GEMINI_API_KEY: geminiFixture };
const send = [
  "--send",
  "--limit",
  "1",
  ...models.flatMap((m) => ["--model", m]),
];

function corpus(t) {
  const dir = mkdtempSync(join(tmpdir(), "phonon-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "Audio"));
  mkdirSync(join(dir, "Annotations", "Notes"), { recursive: true });
  const wav = pcmWave(9 * 44100, 44100);
  for (let i = 0; i < 44100; i++)
    wav.setInt16(
      44 + 2 * i,
      Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / 44100)),
      true,
    );
  writeFileSync(join(dir, "Audio", "vocadito_1.wav"), wav);
  for (const n of [1, 2])
    writeFileSync(
      join(dir, "Annotations", "Notes", "vocadito_1_notesA" + n + ".csv"),
      "0.3,440,0.5\n0.8," + (n === 1 ? 493.883 : 440) + ",0.5\n8,711,0.1\n",
    );
  return dir;
}

test("one match per attack, exact pitch, inclusive 50 ms threshold and optional pre-roll", () => {
  const ref = [
    [120, 69],
    [240, 71],
  ];
  const notes = [
    [0, 69],
    [10, 69],
    [170, 71],
  ];
  assert.equal(matches(notes, ref, true, true), 2);
  assert.equal(matches(notes, ref, true, false), 0);
  assert.equal(
    matches(
      [
        [120, 70],
        [291, 71],
      ],
      ref,
      true,
      false,
    ),
    0,
  );
  assert.equal(
    matches(
      [
        [120, 70],
        [291, 71],
      ],
      ref,
      false,
      false,
    ),
    1,
  );
});

test("local by default, require opt-in, valid corpus, explicit limit, unique models and all keys before uploading", async (t) => {
  const dir = corpus(t);
  const network = t.mock.method(globalThis, "fetch", () => {
    throw Error();
  });
  const report = await benchmark([dir, "--limit", "1"], env);
  assert.deepEqual(Object.keys(report.aligned), ["local"]);
  assert.equal(report.absolute.A1.expected, 2);
  assert.deepEqual(report.annotators, { noteF1: 0.5, onsetF1: 1 });
  for (const args of [
    send.slice(1),
    send.slice(0, 3),
    ["--send", ...send.slice(3)],
    [...send, "--model", models[0]],
    [...send, "--limit", "2"],
    ["--send", "--limit", "41", "--model", models[0]],
    [...send, "--model", "unsupported"],
    ["--key", "do-not-log"],
  ])
    await assert.rejects(benchmark([dir, ...args], env), /^Error: Usage:/);
  await assert.rejects(
    benchmark([dir, ...send], { OPENAI_API_KEY: env.OPENAI_API_KEY }),
    /GEMINI_API_KEY/,
  );
  await assert.rejects(
    benchmark([dir, "--send", "--limit", "2", ...send.slice(3)], env),
    /vocadito_2/,
  );
  assert.equal(network.mock.callCount(), 0);
});

test("each selected model receives the same trimmed audio and is scored on its validated lead", async (t) => {
  const raw = JSON.stringify({
    lead: 0,
    bpm: 120,
    bars: 1,
    tracks: {
      0: [
        [0, 69, 3],
        [4, 71, 3],
      ],
      2: [[0, 33, 6]],
    },
  });
  const audio = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const google =
      new URL(url).hostname === "generativelanguage.googleapis.com";
    assert.equal(
      init.headers.Authorization,
      google ? undefined : "Bearer " + openaiFixture,
    );
    assert.equal(
      init.headers["x-goog-api-key"],
      google ? geminiFixture : undefined,
    );
    assert.doesNotMatch(init.body, /fixture/);
    const body = JSON.parse(init.body);
    if (url.endsWith("/responses")) {
      audio.push(body.input[0].content[1].audio_url.split(",")[1]);
      return Response.json({
        status: "completed",
        output: [
          { type: "message", content: [{ type: "output_text", text: raw }] },
        ],
      });
    }
    if (url.endsWith("/chat/completions")) {
      audio.push(body.messages[1].content[1].input_audio.data);
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: raw } }],
      });
    }
    audio.push(body.contents[0].parts[1].inlineData.data);
    return Response.json({
      candidates: [
        { finishReason: "STOP", content: { parts: [{ text: raw }] } },
      ],
    });
  });
  const report = await benchmark([corpus(t), ...send], env);
  assert.equal(audio.length, models.length);
  assert.equal(new Set(audio).size, 1);
  assert.ok(validAudio(audio[0], 8000));
  for (const model of models) {
    const { A1, A2, empty } = report.aligned[model];
    assert.equal(empty, 0);
    assert.equal(A1.noteF1, 1);
    assert.equal(A2.noteF1, 0.5);
    assert.equal(A2.onsetF1, 1);
    assert.equal(A2.extra, 1);
    assert.equal(A2.missed, 1);
  }
  assert.doesNotMatch(JSON.stringify(report), /fixture|RIFF|UklGR/);
});

test("an empty take is scored as a miss, provider failures stop the run without disclosing upstream text", async (t) => {
  const dir = corpus(t);
  const network = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      status: "completed",
      output: [
        { type: "message", content: [{ type: "output_text", text: "{}" }] },
      ],
    }),
  );
  const report = await benchmark([dir, ...send.slice(0, 5)], env);
  assert.equal(report.aligned[models[0]].empty, 1);
  assert.equal(report.aligned[models[0]].A1.missed, 2);
  network.mock.mockImplementation(async () =>
    Response.json(
      { error: { message: "private upstream text" } },
      { status: 401 },
    ),
  );
  await assert.rejects(
    benchmark([dir, ...send], env),
    (e) => /clip 1/.test(e.message) && !/private|fixture/.test(e.message),
  );
  assert.equal(network.mock.callCount(), 2);
});
