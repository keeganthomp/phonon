import { applyPatch, instructions, parseReply } from "./patch.ts";
import { draft, dry, validate, type Note, type Score } from "./score.ts";
import type { Measurements } from "./listen.ts";

export const destinations = { Hum: 0, Bass: 2, Beatbox: 3 } as const;
export type Take = keyof typeof destinations;
export type Target = Take | "Auto";
export type Phrase = Measurements & { target: Target; durationMs: number };

export function audioCapable(vendor: string, model: string) {
  return vendor === "gemini"
    ? /^gemini-/.test(model)
    : vendor === "openai" &&
        /^gpt-6\.3-astra(?:-\d{4}-\d\d-\d\d)?$/.test(model);
}

export function validTake(take: Phrase): boolean {
  if (
    !take ||
    typeof take.target !== "string" ||
    !Number.isFinite(take.durationMs) ||
    take.durationMs < 1 ||
    take.durationMs > 52000 ||
    (take.target !== "Auto" && !Object.hasOwn(destinations, take.target)) ||
    Object.keys(take).some(
      (k) => !["target", "durationMs", "hits", "tones"].includes(k),
    )
  )
    return false;
  const valid = (items: number[][], drums: boolean) =>
    Array.isArray(items) &&
    items.length <= 128 &&
    items.every(
      (row, i) =>
        Array.isArray(row) &&
        row.length === (drums ? 3 : 4) &&
        row.every(Number.isFinite) &&
        row[0] >= 0 &&
        row[0] < take.durationMs &&
        (!i || row[0] > items[i - 1][0]) &&
        row[2] > 0 &&
        row[2] <= 1 &&
        (drums
          ? row[1] >= 0 && row[1] <= 16
          : Number.isInteger(row[1]) &&
            row[1] >= 1 &&
            row[1] <= 127 &&
            row[3] > 0 &&
            row[3] <= take.durationMs + 50),
    );
  return valid(take.hits, true) && valid(take.tones, false);
}

export const takeInstructions = `Listen to the recorded phrase. Decide whether this is performed music, a spoken direction or neither. Return one compact JSON object.
Musical input: interpret the user's intended beat and notes by ear. The take has two measurements of the SAME sound. hits = [startMs, brightness, strength], tones = [startMs, approximate MIDI, strength, durationMs]. Use the audio as the authority.
For beatboxing return one integer per hit, in order. 1 kick (b/p/boom), 2 snare (pf/k/ka), 3 hat (ts/t/ch), 0 spurious. Do not turn pitched kicks into bass. For humming or scat, give the intended integer MIDI per tone, 0 for a false detection. Infer key, chord changes and contour from voice and score. Correct out-of-tune or octave errors, keep deliberate chromatic notes, repeated syllables and dynamics. Use keys for melody or bass for low bass lines. Do not invent an accompaniment. Only split lanes for distinct gestures. Target Beatbox, Hum or Bass restricts the output to drums, keys or bass respectively.
Infer timing from the intervals, accents and the existing score. Always include timing for music. Example {"timing":{"bpm":112,"grid":16,"swing":0.5,"strength":0.92},"drums":[1,3,2,3]}. bpm is the performed pulse, 40–220. The first phrase sets tempo. On later takes fit the performance to the existing loop without changing session tempo. Prefer the session bpm when ambiguous. grid = intended subdivisions per 4/4 bar, 4/8/16/32 straight, 12/24 triplets or 0 for free timing. swing = position of the second beat of each subdivision pair, 0.5 straight through 0.75 heavy. strength = 0–1 timing correction. Pull sloppy attacks to the intended grid while retaining groove. For uncertain or expressive timing use grid 0. Optional offset in sixteenth notes 0–15 places a pickup or offbeat. Example melody {"timing":{"bpm":96,"grid":8},"keys":[60,62,0,65]}.
Only in Auto, interpret spoken directions as {"edit":PATCH} using the rules below, or a transport command (also "stop listening"). A performance cannot include effects or an edit. Return {} for unrelated speech or noise.
${instructions}`;

const instruments = { drums: "Beatbox", keys: "Hum", bass: "Bass" } as const;
type Outcome = { score: Score; lanes: number[] } | { transport: string };

// The model specifies the pulse, subdivision, feel and pitch. The renderer
// applies the plan to measured onsets with no independent tempo or key guess.
function placement(value: unknown, sessionBpm: number) {
  const plan = value === undefined ? {} : parseReply(value);
  const {
    bpm = sessionBpm,
    grid = 0,
    swing = 0.5,
    strength = 1,
    offset = 0,
  } = plan;
  if (
    Object.keys(plan).some(
      (k) => !["bpm", "grid", "swing", "strength", "offset"].includes(k),
    ) ||
    typeof bpm !== "number" ||
    !Number.isFinite(bpm) ||
    bpm < 40 ||
    bpm > 220 ||
    typeof grid !== "number" ||
    ![0, 4, 8, 12, 16, 24, 32].includes(grid) ||
    typeof swing !== "number" ||
    !(swing >= 0.5 && swing <= 0.75) ||
    typeof strength !== "number" ||
    !(strength >= 0 && strength <= 1) ||
    typeof offset !== "number" ||
    !(offset >= 0 && offset < 16)
  )
    throw Error("Invalid model timing. No changes applied.");
  const steps = (ms: number) => (ms * bpm) / 15000;
  const place = (notes: Note[], origin: number) => {
    const original = notes.map((n) => steps(n[0] - origin) + offset);
    const positions = original.map((t) => {
      if (!grid || !strength) return t;
      const pair = 32 / grid;
      const base = Math.floor(t / pair) * pair;
      const nearest = [base, base + swing * pair, base + pair].reduce((a, b) =>
        Math.abs(b - t) < Math.abs(a - t) ? b : a,
      );
      if (nearest >= 128) return t;
      return strength === 1 ? nearest : t + (nearest - t) * strength;
    });
    for (let i = 0; i < notes.length; i++) {
      // Do not collapse fast doubles, flams or fills onto the same sample.
      const t = positions[i];
      notes[i][0] =
        t === positions[i - 1] || t === positions[i + 1] ? original[i] : t;
      if (notes[i][0] >= 128)
        throw Error("Take exceeds eight bars. Try a shorter phrase.");
    }
  };
  return { bpm, steps, place };
}

export function interpretReply(
  score: Score,
  take: Phrase,
  raw: string,
): Outcome {
  const reply = parseReply(raw);
  if (take.target === "Auto" && Object.keys(reply).length === 1) {
    if (Object.hasOwn(reply, "edit"))
      return { score: applyPatch(score, reply.edit), lanes: [] };
    if (
      typeof reply.transport === "string" &&
      /^(play|pause|stop|rewind|undo|redo|stop listening)$/.test(
        reply.transport,
      )
    )
      return { transport: reply.transport };
  }
  const plan = placement(reply.timing, score.bpm);
  const result = draft(score);
  if (!score.tracks.some((lane) => lane.length)) result.bpm = plan.bpm;
  const lanes: number[] = [];
  let start = Infinity;
  for (const [key, labels] of Object.entries(reply)) {
    if (key === "timing") continue;
    if (!Object.hasOwn(instruments, key))
      throw Error("Unexpected instrument. Take unchanged.");
    const instrument = instruments[key as keyof typeof instruments];
    const lane = destinations[instrument];
    const timing = lane === 3 ? take.hits : take.tones;
    if (
      (take.target !== "Auto" && take.target !== instrument) ||
      !Array.isArray(labels) ||
      labels.length !== timing.length
    )
      throw Error("Model lost the timing. Try a shorter phrase.");
    const notes: Note[] = [];
    for (let i = 0; i < labels.length; i++) {
      const id = labels[i];
      if (id === 0) continue;
      const [ms, , velocity, duration] = timing[i];
      start = Math.min(start, ms);
      notes.push([
        ms,
        id,
        lane === 3 ? 1 : Math.max(0.1, plan.steps(duration)),
        velocity,
      ]);
    }
    if (notes.length) {
      lanes.push(lane);
      result.tracks[lane] = notes;
      result.effects[lane] = dry();
      if (!result.levels[lane]) result.levels[lane] = 0.9;
    }
  }
  if (!lanes.length) throw Error("No clear idea detected. Try a target track.");
  for (const lane of lanes) plan.place(result.tracks[lane], start);
  return { score: validate(result, score), lanes };
}
