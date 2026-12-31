import { invalid, isMap } from "./command.ts";
import { choice, object, range } from "./schema.ts";
import {
  activeLanes,
  byTime,
  clamp,
  drumLane,
  maxSteps,
  minLength,
  names,
  steps,
  toSteps,
  validate,
  minPitch,
  maxPitch,
  type Note,
  type Score,
} from "./score.ts";

export const grids = [4, 8, 12, 16, 24, 32];
const scales: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
};
const fields = {
  grid: choice(grids),
  swing: range(0.5, 0.75),
  strength: range(0, 1),
  source: choice(names.map((_, i) => i)),
  ms: range(0, 50),
  velocity: range(0, 0.5),
  seed: range(0, 2147483647, "integer"),
  gain: range(0.01, 4),
  ratio: range(0.05, 4),
  root: range(0, 11, "integer"),
  scale: { type: "string", enum: Object.keys(scales) },
  interval: range(-87, 87, "integer"),
  direction: { type: "string", enum: ["up", "down", "upDown", "asPlayed"] },
  gate: range(0.05, 1),
};
const defaults = {
  grid: 16,
  swing: 0.5,
  strength: 1,
  ms: 10,
  velocity: 0.08,
  seed: 1,
  direction: "up",
  gate: 0.85,
};
type Key = keyof typeof fields;
type Params = {
  [K in Key]: (typeof fields)[K] extends { enum: string[] } ? string : number;
};
type Tool = {
  args: Key[];
  pitched?: true;
  run(notes: Note[], params: Params, score: Score, connected: number): Note[];
};

function nearest(values: number[], target: number) {
  return values.reduce((a, b) =>
    Math.abs(b - target) < Math.abs(a - target) ? b : a,
  );
}

// All chord voices share one timing decision. Never squeeze distinct attacks
// into the same slot, even when blending only partway toward the grid.
function attacks(notes: Note[]) {
  const groups: Note[][] = [];
  for (const note of notes) {
    const last = groups.at(-1);
    if (last && Math.fround(last[0][0]) === Math.fround(note[0]))
      last.push(note);
    else groups.push([note]);
  }
  return groups;
}

function retime(
  notes: Note[],
  strength: number,
  connected: number,
  target: (at: number, voices: Note[], before: number, after: number) => number,
) {
  if (!strength) return notes;
  const groups = attacks(notes);
  const starts = groups.map(([n]) => n[0]);
  const targets = groups.map((voices, i) =>
    target(starts[i], voices, starts[i - 1] ?? 0, starts[i + 1] ?? Infinity),
  );
  // Compare at audio-worklet precision, including fractional MIDI imports.
  const slots = targets.map(Math.fround);
  for (const [i, voices] of groups.entries()) {
    const t = starts[i],
      to = targets[i];
    if (slots[i] === slots[i - 1] || slots[i] === slots[i + 1]) continue;
    const at = strength === 1 ? to : t + (to - t) * strength;
    for (const n of voices) n[0] = at;
  }
  // A connected release follows the next attack. Preserve detached rests
  // proportionally if snapping just the starts would erase them.
  for (let i = 1; connected && i < groups.length; i++) {
    if (groups[i - 1].length > 1 || groups[i].length > 1) continue;
    const prev = groups[i - 1][0];
    const interval = starts[i] - starts[i - 1];
    const gap = interval - prev[2];
    const span = groups[i][0][0] - prev[0];
    if (gap < -connected || interval === span) continue;
    if (gap > connected) {
      if (span <= prev[2]) prev[2] = Math.max(0.1, (prev[2] * span) / interval);
    } else prev[2] = clamp(span - gap, minLength, maxSteps);
  }
  return notes;
}

// Called only on private, time-sorted notes, for takes and subsequent edits.
export function quantizeNotes(
  notes: Note[],
  { grid, swing, strength }: Pick<Params, "grid" | "swing" | "strength">,
  end: number,
  connected: number,
) {
  const pair = 32 / grid;
  return retime(notes, strength, connected, (t) => {
    const index = Math.floor(t / pair);
    // The same triplet boundary must compare equal from either side.
    const slot = nearest(
      [index * pair, (index + swing) * pair, (index + 1) * pair],
      t,
    );
    // A late hit must not round into a new, otherwise empty bar.
    return slot >= maxSteps || (t < end && slot >= end) ? t : slot;
  });
}

const groove: Tool["run"] = (
  notes,
  { source, grid, strength },
  score,
  connected,
) => {
  const slot = (t: number) => Math.round((t * grid) / 16);
  const timing = new Map<number, Note>();
  for (const n of score.tracks[source]) {
    const i = slot(n[0]);
    const current = timing.get(i);
    if (!current || (n[3] ?? 1) > (current[3] ?? 1)) timing.set(i, n);
  }
  return retime(
    notes,
    strength,
    connected,
    (t) => timing.get(slot(t))?.[0] ?? t,
  );
};

const humanize: Tool["run"] = (
  notes,
  { ms, velocity, seed },
  score,
  connected,
) => {
  const random = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2147483648 - 1;
  const width = toSteps(ms, score.bpm);
  return retime(notes, 1, connected, (at, voices, before, after) => {
    const drift = width * random();
    if (velocity) {
      const peak = Math.max(...voices.map((n) => n[3] ?? 1));
      const gain = Math.min(1 / peak, 1 + velocity * random());
      for (const n of voices) n[3] = (n[3] ?? 1) * gain;
    }
    // Leave room for each neighbor's drift, including at the loop seam.
    const end = steps(score);
    const moved =
      at +
      clamp(drift, -0.45 * (at - before), 0.45 * (Math.min(end, after) - at));
    const slot = Math.fround(moved);
    return slot > Math.fround(before) &&
      slot < Math.fround(Math.min(end, after))
      ? moved
      : at;
  });
};

const arpeggiate: Tool["run"] = (notes, { grid, direction, gate }, score) => {
  const result: Note[] = [];
  const step = 16 / grid;
  // Restart the pulse after a rest or a fresh chord. Overlapping notes
  // join and leave the active set at their own attacks and releases.
  for (let i = 0; i < notes.length;) {
    const first = i,
      start = notes[i][0];
    let end = start;
    do {
      end = Math.max(end, notes[i][0] + notes[i][2]);
      i++;
    } while (i < notes.length && Math.fround(notes[i][0]) < Math.fround(end));
    const phrase = notes.slice(first, i);
    if (direction !== "asPlayed") phrase.sort((a, b) => a[1] - b[1]);
    for (let j = 0; ; j++) {
      const at = start + j * step;
      const tick = Math.fround(at);
      if (tick >= Math.min(steps(score), Math.fround(end))) break;
      const held = phrase.filter(
        ([t, , len]) => Math.fround(t) <= tick && Math.fround(t + len) > tick,
      );
      const last = held.length - 1;
      const index =
        direction === "down"
          ? last - (j % held.length)
          : direction === "upDown" && last
            ? last - Math.abs(last - (j % (2 * last)))
            : j % held.length;
      const n: Note = [...held[index]];
      n[2] = Math.max(
        0.1,
        Math.min(step * gate, n[0] + n[2] - at, steps(score) - at),
      );
      n[0] = at;
      result.push(n);
    }
  }
  return result;
};

const tools: Record<string, Tool> = {
  quantize: {
    args: ["grid", "strength", "swing"],
    run: (notes, p, s, c) => quantizeNotes(notes, p, steps(s), c),
  },
  groove: { args: ["source", "grid", "strength"], run: groove },
  humanize: { args: ["ms", "velocity", "seed"], run: humanize },
  velocity: {
    args: ["gain"],
    run: (notes, { gain }) => {
      for (const n of notes) n[3] = Math.min(1, (n[3] ?? 1) * gain);
      return notes;
    },
  },
  reverse: {
    args: [],
    run: (notes, _, score, connected) => {
      // Drum lengths are MIDI gates only. Reverse a kit around its outer
      // attacks so simultaneous hits stay grouped even with different gates.
      const end = connected ? steps(score) : notes[0][0] + notes.at(-1)![0];
      for (const n of notes)
        n[0] = Math.max(0, end - n[0] - (connected ? n[2] : 0));
      return notes.sort(byTime);
    },
  },
  gate: {
    pitched: true,
    args: ["ratio"],
    run: (notes, { ratio }) => {
      for (const n of notes) n[2] = clamp(n[2] * ratio, minLength, maxSteps);
      return notes;
    },
  },
  legato: {
    pitched: true,
    args: [],
    run: (notes) => {
      const groups = attacks(notes);
      for (let i = 1; i < groups.length; i++)
        for (const n of groups[i - 1])
          n[2] = Math.max(0.1, groups[i][0][0] - n[0]);
      return notes;
    },
  },
  transpose: {
    pitched: true,
    args: ["interval"],
    run: (notes, { interval }) => {
      for (const n of notes) n[1] += interval;
      return notes;
    },
  },
  harmonize: {
    pitched: true,
    args: ["interval"],
    run: (notes, { interval }) => {
      if (!interval) invalid();
      const result: Note[] = [];
      for (const chord of attacks(notes)) {
        const held = new Set(chord.map((n) => n[1]));
        for (const n of chord) {
          result.push(n);
          const pitch = n[1] + interval;
          if (!held.has(pitch))
            result.push([n[0], pitch, n[2], (n[3] ?? 1) * 0.75]);
        }
      }
      return result;
    },
  },
  scale: {
    pitched: true,
    args: ["root", "scale"],
    run: (notes, { root, scale }) => {
      const pitches = Array.from(
        { length: maxPitch - minPitch + 1 },
        (_, i) => i + minPitch,
      ).filter((p) => scales[scale].includes((p - root) % 12));
      for (const n of notes) n[1] = nearest(pitches, n[1]);
      return notes;
    },
  },
  arpeggiate: {
    pitched: true,
    args: ["grid", "direction", "gate"],
    run: arpeggiate,
  },
};

const menu = (pitched: boolean) =>
  Object.entries(tools)
    .filter(([, tool]) => !!tool.pitched === pitched)
    .map(([name, tool]) => {
      const args = tool.args.map(
        (k) => k + (Object.hasOwn(defaults, k) ? "?" : ""),
      );
      return name + (args.length ? "(" + args.join(",") + ")" : "");
    })
    .join(", ");

export const transformRules = `Whole-track MIDI: {"transform":{"lane":0,"op":"quantize","grid":8,"strength":0.7}}. Only use listed fields (? optional): ${menu(false)}. Pitched only: ${menu(true)}.
grid per bar ${grids.join("/")} (default 16), swing .5–.75, strength 0–1, source another lane, ms 0–50, velocity variation 0–.5, ratio and gain multipliers, interval signed semitones, root C=0, scale ${fields.scale.enum.join("/")}, direction ${fields.direction.enum.join("/")}, gate .05–1.`;

export function transformSchema(score: Score, active = activeLanes(score)) {
  const pitched = active.some((i) => i !== drumLane);
  const allowed = Object.entries(tools).filter(
    ([op, t]) =>
      (!t.pitched || pitched) && (op !== "groove" || active.length > 1),
  );
  const keys = new Set(allowed.flatMap(([, t]) => t.args));
  return object(
    {
      lane: choice(active),
      op: { type: "string", enum: allowed.map(([op]) => op) },
      ...Object.fromEntries(
        Array.from(keys, (k) => [
          k,
          k === "source" ? choice(active) : fields[k],
        ]),
      ),
    },
    "op",
    "lane",
  );
}

export function applyTransform(score: Score, command: unknown): Score {
  if (!isMap(command)) invalid();
  const { op, lane, ...args } = { ...command };
  if (
    typeof op !== "string" ||
    !Object.hasOwn(tools, op) ||
    typeof lane !== "number" ||
    !Number.isInteger(lane) ||
    !score.tracks[lane]?.length
  )
    invalid();
  const tool = tools[op];
  if (
    (tool.pitched && lane === drumLane) ||
    Object.keys(args).some((k) => !tool.args.includes(k as Key))
  )
    invalid();
  const params = { ...defaults, ...args } as Params;
  for (const k of tool.args) {
    const value = params[k],
      field = fields[k];
    if ("enum" in field) {
      if (!(field.enum as readonly (number | string)[]).includes(value))
        invalid();
    } else if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < field.minimum ||
      value > field.maximum ||
      (field.type === "integer" && !Number.isInteger(value))
    )
      invalid();
  }
  if (
    op === "groove" &&
    (params.source === lane || !score.tracks[params.source].length)
  )
    invalid();
  const tracks = score.tracks.slice();
  const notes = tracks[lane].map((n): Note => [...n]).sort(byTime);
  tracks[lane] = tool.run(
    notes,
    params,
    score,
    lane === drumLane ? 0 : toSteps(20, score.bpm),
  );
  return validate({ ...score, tracks }, score);
}
