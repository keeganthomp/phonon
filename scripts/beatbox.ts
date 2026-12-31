import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { colors, drumSounds } from "../src/listen/drums.ts";
import { measure, type Hit } from "../src/listen/listen.ts";
import { audioClip, readClip } from "../src/listen/wave.ts";

// Scores the on-device drum names against labeled beatboxing, and fits them.
const usage = "Usage: node scripts/beatbox.ts DATA [--fit]";
const weightsFile = fileURLToPath(
  new URL("../src/listen/drum-weights.json", import.meta.url),
);
// 0 is an attack nobody labeled, such as the vowel after a consonant.
const sounds: Record<string, number> = {
  kd: 1,
  sd: 2,
  hhc: 3,
  hho: 3,
  Kick: 1,
  Snare: 2,
  HH: 3,
};
const classes = 4;
const takeSeconds = 10,
  toleranceMs = 50,
  folds = 7;

type Take = {
  person: string;
  group: string;
  samples: Float32Array;
  hits: Hit[];
  // The sound of each hit, and how many the person made.
  labels: number[];
  made: number;
};

function readWave(path: string) {
  const file = readFileSync(path);
  const view = new DataView(file.buffer, file.byteOffset, file.length);
  let channels = 0,
    rate = 0,
    bytes = 0;
  for (let at = 12; at + 8 <= file.length;) {
    const id = file.toString("latin1", at, at + 4),
      length = view.getUint32(at + 4, true),
      body = at + 8;
    if (id === "fmt ") {
      channels = view.getUint16(body + 2, true);
      rate = view.getUint32(body + 4, true);
      bytes = view.getUint16(body + 14, true) / 8;
    }
    if (id === "data") {
      if (bytes !== 2 && bytes !== 3) throw Error("Expected PCM: " + path);
      const frame = channels * bytes;
      const samples = Float32Array.from(
        { length: Math.floor(Math.min(length, file.length - body) / frame) },
        (_, i) => {
          let sum = 0;
          for (let c = 0; c < channels; c++)
            sum += file.readIntLE(body + i * frame + c * bytes, bytes);
          return sum / channels / 2 ** (8 * bytes - 1);
        },
      );
      return { samples, rate };
    }
    at = body + length + (length % 2);
  }
  throw Error("No audio in " + path);
}

// Give each labeled sound to the closest hit that is still free.
function label(hits: Hit[], truth: [ms: number, sound: number][]) {
  const labels = hits.map(() => 0);
  const pairs = truth
    .flatMap(([at, sound], t) =>
      hits.map(([ms], h) => ({ gap: Math.abs(ms - at), sound, t, h })),
    )
    .filter(({ gap }) => gap <= toleranceMs)
    .sort((a, b) => a.gap - b.gap);
  const heard = new Set<number>();
  for (const { sound, t, h } of pairs)
    if (!heard.has(t) && !labels[h]) {
      heard.add(t);
      labels[h] = sound;
    }
  return labels;
}

// Every recording that has labels beside it, cut into phrases and measured
// just as the app would.
function* takes(dir: string): Generator<Take> {
  for (const entry of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/^[^.].*\.csv$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const { samples, rate } = readWave(path.replace(/csv$/, "wav"));
    const truth = readFileSync(path, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((row) => row.split(",").map((cell) => cell.trim()))
      // A few rows were left without a name.
      .filter(([, name]) => name)
      .map(([at, name]): [number, number] => {
        const sound = sounds[name];
        if (!sound) throw Error(`Unknown sound "${name}" in ${path}`);
        return [1000 * Number(at), sound];
      });
    const person = /^P\d+_/.test(entry.name)
      ? basename(dirname(path))
      : entry.name.slice(0, 3);
    const group =
      basename(dirname(dirname(path))) +
      (/^P\d+_(?!Improv)/.test(entry.name) ? ", one sound" : ", beats");
    for (let from = 0; from < samples.length; from += takeSeconds * rate) {
      const part = samples.subarray(from, from + takeSeconds * rate);
      const start = (1000 * from) / rate;
      const inside = truth
        .map(([at, sound]): [number, number] => [at - start, sound])
        .filter(([at]) => at >= 0 && at < 1000 * takeSeconds);
      const { hits } = measure(part, rate, 40);
      if (!hits.length || !inside.length) continue;
      yield {
        person,
        group,
        samples: readClip(audioClip(part, rate)),
        hits,
        labels: label(hits, inside),
        made: inside.length,
      };
    }
  }
}

const percent = (x: number) => (100 * x).toFixed(1) + "%";

// `named` counts the sounds people made that got the right name. `loop` is the
// F1 of what reaches the loop, so extra drums cost as much as missing ones.
function score(all: Take[], weights?: (take: Take) => number[][]) {
  const report: Record<string, { made: number; named: string; loop: string }> =
    {};
  for (const group of new Set(all.map((take) => take.group))) {
    let made = 0,
      right = 0,
      kept = 0;
    for (const take of all.filter((take) => take.group === group)) {
      const names = drumSounds(take.samples, take.hits, weights?.(take));
      made += take.made;
      kept += names.filter(Boolean).length;
      right += names.filter((x, i) => x && x === take.labels[i]).length;
    }
    report[group] = {
      made,
      named: percent(right / made),
      loop: percent((2 * right) / (made + kept)),
    };
  }
  console.table(report);
}

// Deterministic noise, so a fit can be repeated exactly.
function randomizer(seed: number) {
  return () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 31 - 1;
}

// The same take through a thin mic, a dull mic and a noisy room, with the
// attacks found a little early or late.
function* variations({ samples, hits }: Take) {
  const random = randomizer(1);
  const peak = samples.reduce((top, x) => Math.max(top, Math.abs(x)), 0);
  const noisy = (level: number) => (x: number) => x + level * peak * random();
  const shifted = (by: number) =>
    hits.map(([ms, ...rest]): Hit => [ms + by, ...rest]);
  yield { samples, hits };
  yield {
    samples: samples
      .map((x, i) => x - 0.6 * (samples[i - 1] ?? 0))
      .map(noisy(0.01)),
    hits,
  };
  let low = 0;
  yield {
    samples: samples.map((x) => (low += 0.5 * (x - low))),
    hits: shifted(4),
  };
  yield { samples: samples.map(noisy(0.04)), hits: shifted(-3) };
}

type Example = { color: number[]; label: number; weight: number };
// Beats teach the most. One sound over and over has nothing to compare with.
function examples(take: Take): Example[] {
  const beats = take.group.endsWith("beats");
  const heard = beats ? [...variations(take)] : [take];
  return heard.flatMap(({ samples, hits }) =>
    colors(samples, hits).map((color, i) => ({
      color,
      label: take.labels[i],
      weight: beats ? 1 : 0.4,
    })),
  );
}

// Multinomial logistic regression on standardized colors, by Adam.
function fit(data: Example[]) {
  const shrink = 0.1,
    steps = 100,
    rate = 0.03;
  const width = data[0].color.length;
  const total = data.reduce((sum, { weight }) => sum + weight, 0);
  const mean = new Float64Array(width),
    spread = new Float64Array(width);
  for (const { color, weight } of data)
    color.forEach((x, i) => (mean[i] += (weight * x) / total));
  for (const { color, weight } of data)
    color.forEach(
      (x, i) => (spread[i] += (weight * (x - mean[i]) ** 2) / total),
    );
  const inputs = data.map(({ color }) =>
    Float64Array.from({ length: width + 1 }, (_, i) =>
      i < width ? (color[i] - mean[i]) / (Math.sqrt(spread[i]) + 1e-6) : 1,
    ),
  );
  const rows = Array.from({ length: classes }, () => ({
    weights: new Float64Array(width + 1),
    slope: new Float64Array(width + 1),
    momentum: new Float64Array(width + 1),
    scale: new Float64Array(width + 1),
  }));
  const odds = new Float64Array(classes);
  for (let step = 1; step <= steps; step++) {
    data.forEach(({ label, weight }, n) => {
      const input = inputs[n];
      let sum = 0;
      rows.forEach(({ weights }, k) => {
        let x = 0;
        for (let i = 0; i <= width; i++) x += weights[i] * input[i];
        sum += odds[k] = Math.exp(x);
      });
      rows.forEach(({ slope }, k) => {
        const miss = (weight * (odds[k] / sum - (k === label ? 1 : 0))) / total;
        for (let i = 0; i <= width; i++) slope[i] += miss * input[i];
      });
    });
    for (const { weights, slope, momentum, scale } of rows)
      for (let i = 0; i <= width; i++) {
        const g = slope[i] + (i < width ? shrink * weights[i] : 0);
        slope[i] = 0;
        momentum[i] = 0.9 * momentum[i] + 0.1 * g;
        scale[i] = 0.999 * scale[i] + 0.001 * g * g;
        weights[i] -=
          (rate * (momentum[i] / (1 - 0.9 ** step))) /
          (Math.sqrt(scale[i] / (1 - 0.999 ** step)) + 1e-8);
      }
  }
  // Fold the standardization back in, so the app only has to multiply.
  return rows.map(({ weights }) => {
    const row = Array.from(
      mean,
      (_, i) => weights[i] / (Math.sqrt(spread[i]) + 1e-6),
    );
    const bias = row.reduce((sum, x, i) => sum - x * mean[i], weights[width]);
    return [...row, bias].map((x) => Math.round(1000 * x) / 1000);
  });
}

// Score every person with weights fitted to the others, then fit to everyone.
function refit(all: Take[]) {
  const people = [...new Set(all.map((take) => take.person))];
  const fold = (take: Take) => people.indexOf(take.person) % folds;
  const data = all.map((take) => ({ fold: fold(take), rows: examples(take) }));
  const weights = Array.from({ length: folds }, (_, k) =>
    fit(data.filter((x) => x.fold !== k).flatMap((x) => x.rows)),
  );
  score(all, (take) => weights[fold(take)]);
  writeFileSync(
    weightsFile,
    JSON.stringify(fit(data.flatMap((x) => x.rows))) + "\n",
  );
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { fit: { type: "boolean" } },
  });
} catch {
  throw Error(usage);
}
const [data] = parsed.positionals;
if (!data) throw Error(usage);
const all = [...takes(data)];
if (parsed.values.fit) refit(all);
else score(all);
