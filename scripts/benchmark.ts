import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ApiError } from "../server/failure.ts";
import { complete } from "../server/providers.ts";
import { comparisonIds, type Vendor } from "../src/model/catalog.ts";
import { measure } from "../src/listen/listen.ts";
import { takeInstructions } from "../src/model/instructions.ts";
import { interpretReply } from "../src/model/performance.ts";
import { validTake, type Phrase } from "../src/model/take.ts";
import {
  byTime,
  drumLane,
  emptyScore,
  toMs,
  trackName,
} from "../src/score/score.ts";
import { audioClip, pcmWave } from "../src/listen/wave.ts";

const rate = 44100;
const seconds = 8; // Fits eight bars even at 220 bpm.
const models = Object.values(comparisonIds).flat();
type Env = Record<string, string | undefined>;
type Attack = [ms: number, pitch: number];
type Row = { notes: Attack[]; refs: Attack[][]; ms: number; lead?: string };
type Selected = { id: string; vendor: Vendor; key: string };
class BenchmarkError extends Error {}

function options(args: string[], env: Env) {
  const usage = new BenchmarkError(
    "Usage: node scripts/benchmark.ts DATA [--limit 1-40] [--send --limit N --model ID …]\nSupported models: " +
      models.join(", "),
  );
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        limit: { type: "string", multiple: true },
        send: { type: "boolean" },
        model: { type: "string", multiple: true },
      },
    });
  } catch {
    throw usage;
  }
  const {
    positionals,
    values: { limit = [], send = false, model = [] },
  } = parsed;
  const count = Number(limit[0] ?? 40);
  if (
    positionals.length !== 1 ||
    limit.length > 1 ||
    (send && !limit.length) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 40 ||
    send !== !!model.length ||
    new Set(model).size !== model.length
  )
    throw usage;
  const requests = model.map((id): Selected => {
    if (!models.includes(id)) throw usage;
    const vendor = comparisonIds.gemini.includes(id) ? "gemini" : "openai";
    const variable = vendor === "gemini" ? "GEMINI_API_KEY" : "OPENAI_API_KEY";
    const key = env[variable];
    if (!key || !/^[!-~]{1,1024}$/.test(key))
      throw new BenchmarkError("Set " + variable + " in the environment.");
    return { id, vendor, key };
  });
  return { dir: positionals[0], limit: count, requests };
}

function readClip(dir: string, id: number) {
  const name = "vocadito_" + id;
  try {
    const wav = readFileSync(join(dir, "Audio", name + ".wav"));
    const length = (wav.length - 44) / 2;
    if (
      length < seconds * rate ||
      !Number.isInteger(length) ||
      !wav
        .subarray(0, 44)
        .equals(Buffer.from(pcmWave(length, rate).buffer, 0, 44))
    )
      throw Error();
    const samples = new Float32Array(seconds * rate);
    for (let i = 0; i < samples.length; i++)
      samples[i] = wav.readInt16LE(44 + 2 * i) / 32768;
    const refs = [1, 2].map((n) => {
      const csv = readFileSync(
        join(dir, "Annotations", "Notes", name + "_notesA" + n + ".csv"),
        "utf8",
      );
      const notes: Attack[] = [];
      for (const row of csv.trim().split("\n")) {
        const [at, hz, length] = row.split(",").map(Number);
        if (
          !(at >= 0 && hz > 0 && length > 0) ||
          !Number.isFinite(at + hz + length)
        )
          throw Error();
        if (at < seconds)
          notes.push([
            Math.round(at * 1000),
            Math.round(69 + 12 * Math.log2(hz / 440)),
          ]);
      }
      if (!notes.length) throw Error();
      return notes.sort(byTime);
    });
    return { samples, refs };
  } catch {
    throw new BenchmarkError(
      "Check the WAV and both note annotations for " + name + ".",
    );
  }
}

// Greedy pairing within each pitch (or all attacks) maximizes one-to-one
// matches inside a fixed tolerance. Discard attacks too early to match again.
export function matches(
  notes: Attack[],
  ref: Attack[],
  pitched: boolean,
  relative: boolean,
) {
  const offset = relative && notes.length ? notes[0][0] - ref[0][0] : 0;
  const next = new Map<number, number>();
  let count = 0;
  for (const [at, pitch] of notes) {
    const key = pitched ? pitch : 0;
    let i = next.get(key) ?? 0;
    while (
      i < ref.length &&
      (ref[i][0] < at - offset - 50 || (pitched && ref[i][1] !== pitch))
    )
      i++;
    if (i < ref.length && ref[i][0] <= at - offset + 50) {
      count++;
      i++;
    }
    next.set(key, i);
  }
  return count;
}

// How often the two annotators agree with each other, scored the same way.
function agreement(rows: Row[], pitched: boolean) {
  let count = 0,
    total = 0;
  for (const {
    refs: [a, b],
  } of rows) {
    count += matches(b, a, pitched, false);
    total += a.length + b.length;
  }
  return Number(((2 * count) / total).toFixed(4));
}

function summary(rows: Row[], relative: boolean) {
  const elapsed = rows.map((r) => r.ms).sort((a, b) => a - b);
  const percentile = (q: number) =>
    Math.round(elapsed[Math.ceil(rows.length * q) - 1]);
  const annotations = [0, 1].map((index) => {
    let pitched = 0,
      attacks = 0,
      expected = 0,
      predicted = 0;
    for (const { notes, refs } of rows) {
      const ref = refs[index];
      expected += ref.length;
      predicted += notes.length;
      pitched += matches(notes, ref, true, relative);
      attacks += matches(notes, ref, false, relative);
    }
    const f1 = (count: number) =>
      Number(((2 * count) / (expected + predicted)).toFixed(4));
    return {
      expected,
      predicted,
      noteF1: f1(pitched),
      onsetF1: f1(attacks),
      extra: predicted - pitched,
      missed: expected - pitched,
    };
  });
  const leads: Record<string, number> = {};
  for (const { lead } of rows) if (lead) leads[lead] = (leads[lead] ?? 0) + 1;
  return {
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    empty: rows.filter((r) => !r.notes.length).length,
    leads,
    A1: annotations[0],
    A2: annotations[1],
  };
}

async function play(
  { id, vendor, key }: Selected,
  take: Phrase,
  audio: string,
  clip: number,
): Promise<Omit<Row, "refs">> {
  const score = emptyScore();
  const start = performance.now();
  let raw;
  try {
    raw = await complete(
      vendor,
      key,
      id,
      takeInstructions(take, false, score),
      { score, take },
      audio,
    );
  } catch (e) {
    const reason = e instanceof ApiError ? e.message : "Provider failed.";
    throw new BenchmarkError(id + " on clip " + clip + ": " + reason);
  }
  let reply;
  try {
    reply = interpretReply(score, take, raw);
  } catch {
    // A rejected musical result contributes zero matches to both references.
  }
  const ms = performance.now() - start;
  if (!reply || !("partBars" in reply)) return { notes: [], ms };
  const { bpm } = reply.score;
  const lane = reply.lanes[0];
  const notes = reply.score.tracks[lane].map(([step, pitch]): Attack => [
    Math.round(toMs(step, bpm)),
    lane === drumLane ? -1 : pitch,
  ]);
  return { notes, ms, lead: trackName(reply.score, lane) };
}

export async function benchmark(args: string[], env: Env = {}) {
  const { dir, limit, requests } = options(args, env);
  // Fail before any upload on missing files or annotations.
  const local: Row[] = [];
  const clips: { refs: Attack[][]; take: Phrase; audio: string }[] = [];
  for (let i = 0; i < limit; i++) {
    const { samples, refs } = readClip(dir, i + 1);
    const start = performance.now();
    const take: Phrase = {
      target: "Auto",
      shape: true,
      durationMs: seconds * 1000,
      ...measure(samples, rate, 40),
    };
    if (!validTake(take))
      throw new BenchmarkError("Invalid measurements on clip " + (i + 1));
    local.push({
      refs,
      notes: take.tones.map(([ms, pitch]) => [ms, pitch]),
      ms: performance.now() - start,
    });
    if (requests.length)
      clips.push({ refs, take, audio: audioClip(samples, rate) });
  }
  const remote: Record<string, Row[]> = Object.fromEntries(
    requests.map((r) => [r.id, []]),
  );
  for (const [i, { take, audio, refs }] of clips.entries()) {
    for (const request of requests) {
      const row = await play(request, take, audio, i + 1);
      remote[request.id].push({ refs, ...row });
    }
  }
  const aligned: Record<string, ReturnType<typeof summary>> = {
    local: summary(local, true),
  };
  for (const [id, rows] of Object.entries(remote))
    aligned[id] = summary(rows, true);
  return {
    clips: limit,
    secondsPerClip: seconds,
    annotators: {
      noteF1: agreement(local, true),
      onsetF1: agreement(local, false),
    },
    absolute: summary(local, false),
    aligned,
  };
}

if (import.meta.main) {
  try {
    console.log(
      JSON.stringify(
        await benchmark(process.argv.slice(2), process.env),
        null,
        2,
      ),
    );
  } catch (e) {
    console.error(
      e instanceof BenchmarkError ? e.message : "Benchmark failed.",
    );
    process.exitCode = 1;
  }
}
