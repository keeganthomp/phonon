import { applyPatch, instructions, parseReply } from "./patch.ts";
import { draft, validate, type Note, type Score } from "./score.ts";
import type { Measurements } from "./listen.ts";

export const destinations = { Hum: 0, Bass: 2, Beatbox: 3 } as const;
export type Take = keyof typeof destinations;
export type Target = Take | "Auto";
export type Phrase = Measurements & {
  target: Target;
  durationMs: number;
  transcript?: string;
};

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
    (take.transcript !== undefined &&
      (typeof take.transcript !== "string" || take.transcript.length > 3000)) ||
    Object.keys(take).some(
      (k) =>
        !["target", "durationMs", "hits", "tones", "transcript"].includes(k),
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
        Number.isInteger(row[1]) &&
        row[1] >= 1 &&
        row[1] <= (drums ? 3 : 127) &&
        row[2] > 0 &&
        row[2] <= 1 &&
        (drums || (row[3] > 0 && row[3] <= take.durationMs + 50)),
    );
  return valid(take.hits, true) && valid(take.tones, false);
}

export const takeInstructions = `You are a musician interpreting a single microphone phrase. Return exactly one compact JSON object.
Listen to the clip if supplied. The take includes competing measurements of the same sound, not separate instruments. hits = [startMs, tentative drum ID, strength], tones = [startMs, MIDI, strength, durationMs]. Timing and strengths come from the performance. The transcript if present is approximate and often mistakes vocal percussion for words.
For beatboxing return {"drums":[1,3,2,3]} with one integer per hit, in order. 1 kick (b/p/boom), 2 snare (pf/k/ka), 3 hat (ts/t/ch), 0 spurious. Correct misidentified hits by ear. Do not make pitched kicks into bass.
For hum or scat return {"keys":[60,62,0,65]} or low bass {"bass":[36,38,36,40]} with one MIDI per tone, 0 to discard. Correct octave slips. Keep repeated syllables and accents. Choose the best lane. Use multiple lanes only for distinctly different sounds, never double the same gesture. For explicit target Beatbox, Bass or Hum, return only drums, bass or keys respectively. Keep every intentional event. Do not invent a backing or extend the phrase.
Only in Auto, interpret spoken creative directions as {"edit":PATCH} using the score rules below. Honor explicit arrangement requests. A clear transport command is {"transport":"play"} with play, pause, stop, rewind, undo, redo or stop listening. Return {} for unrelated speech, noise or uncertainty.
Score rules for PATCH only:
${instructions}`;

const instruments = { drums: "Beatbox", keys: "Hum", bass: "Bass" } as const;
type Outcome = { score: Score; lanes: number[] } | { transport: string };

// The model chooses which sounds count and what they mean. Never ask it to
// reconstruct milliseconds or dynamics from a text description.
export function interpretReply(
  score: Score,
  take: Phrase,
  raw: string,
): Outcome {
  const reply = parseReply(raw);
  const keys = Object.keys(reply);
  if (take.target === "Auto" && keys.length === 1) {
    if (keys[0] === "edit")
      return {
        score: applyPatch(score, reply.edit),
        lanes: [],
      };
    if (
      typeof reply.transport === "string" &&
      /^(play|pause|stop|rewind|undo|redo|stop listening)$/.test(
        reply.transport,
      )
    )
      return { transport: reply.transport };
  }
  const result = draft(score);
  const lanes: number[] = [];
  let start = Infinity;
  for (const key of keys) {
    if (!Object.hasOwn(instruments, key))
      throw Error("Unexpected instrument. Take unchanged.");
    const instrument = instruments[key as keyof typeof instruments];
    const lane = destinations[instrument];
    const labels = reply[key];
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
        lane === 3 ? 1 : Math.max(0.1, (duration * score.bpm) / 15000),
        velocity,
      ]);
    }
    if (notes.length) {
      lanes.push(lane);
      result.tracks[lane] = notes;
      if (!result.levels[lane]) result.levels[lane] = 0.9;
    }
  }
  if (!lanes.length) throw Error("No clear idea detected. Try a target track.");
  for (const lane of lanes) {
    const notes = result.tracks[lane];
    for (const note of notes) {
      note[0] = ((note[0] - start) * score.bpm) / 15000;
      if (note[0] >= 128)
        throw Error("Take exceeds eight bars. Try a shorter phrase.");
    }
  }
  return { score: validate(result, score), lanes };
}
