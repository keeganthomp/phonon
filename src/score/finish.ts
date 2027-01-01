import { dry, type Rack } from "./effects.ts";

// A finish mixes and masters the whole loop in one choice. It sits under each
// track's own effects, which add to it, and never appears among them.
type Finish = {
  name: string;
  detail: string;
  // In track order: keys, pads, bass, drums, synth.
  racks: Partial<Rack>[];
  // In the order of the engine's finish arguments.
  master: {
    // How far the other parts dip under a kick.
    duck: number;
    // Compression that holds the parts together.
    glue: number;
    // Saturation that rounds the peaks.
    tape: number;
    // The length of the reverb, from a plate to a cathedral.
    space: number;
    // Gain before the limiter, from unity.
    lift: number;
  };
};

export const finishes: Finish[] = [
  {
    name: "Studio",
    detail: "Polished and balanced",
    racks: [
      { reverb: 0.24, delay: 0.06, highpass: 0.16, air: 0.26, compressor: 0.2 },
      { reverb: 0.34, highpass: 0.25, air: 0.2, chorus: 0.2 },
      { compressor: 0.4, drive: 0.06 },
      { reverb: 0.08, air: 0.3, bass: 0.1, compressor: 0.2 },
      { reverb: 0.24, delay: 0.16, highpass: 0.18, air: 0.16, compressor: 0.2 },
    ],
    master: { duck: 0.32, glue: 0.5, tape: 0.3, space: 0.15, lift: 0.1 },
  },
  {
    name: "Dream",
    detail: "Long halls, soft echoes",
    racks: [
      { reverb: 0.62, delay: 0.24, highpass: 0.22, air: 0.2, chorus: 0.24 },
      { reverb: 0.7, highpass: 0.27, air: 0.2, chorus: 0.4 },
      { compressor: 0.4, chorus: 0.06 },
      { reverb: 0.3, delay: 0.04, highpass: 0.05, air: 0.1 },
      { reverb: 0.6, delay: 0.34, highpass: 0.24, chorus: 0.26 },
    ],
    master: { duck: 0.4, glue: 0.5, tape: 0.2, space: 0.8, lift: 0 },
  },
  {
    name: "Tape",
    detail: "Warm, worn, close",
    racks: [
      { reverb: 0.16, filter: 0.25, drive: 0.2, chorus: 0.3, compressor: 0.3 },
      { reverb: 0.24, filter: 0.27, drive: 0.14, chorus: 0.42, highpass: 0.2 },
      { filter: 0.34, drive: 0.16, compressor: 0.5, bass: 0.12 },
      { reverb: 0.07, filter: 0.22, drive: 0.24, compressor: 0.45, crush: 0.1 },
      { reverb: 0.2, delay: 0.2, filter: 0.25, drive: 0.2, chorus: 0.24 },
    ],
    master: { duck: 0.3, glue: 0.7, tape: 0.8, space: 0, lift: 0.25 },
  },
  {
    name: "Club",
    detail: "Loud, deep, pumping",
    racks: [
      { reverb: 0.2, delay: 0.1, highpass: 0.24, air: 0.3, compressor: 0.5 },
      { reverb: 0.34, highpass: 0.3, air: 0.24, drive: 0.06, chorus: 0.3 },
      { drive: 0.16, compressor: 0.7, bass: 0.2 },
      { reverb: 0.06, air: 0.24, bass: 0.26, drive: 0.08, compressor: 0.5 },
      { reverb: 0.22, delay: 0.24, highpass: 0.24, air: 0.16, compressor: 0.5 },
    ],
    master: { duck: 0.85, glue: 0.7, tape: 0.4, space: 0.3, lift: 0.5 },
  },
  {
    name: "Raw",
    detail: "Nothing added",
    racks: [{}, {}, {}, {}, {}],
    master: { duck: 0, glue: 0, tape: 0, space: 0, lift: 0 },
  },
];
export const finishNames = finishes.map(({ name }) => name);
// The engine on its own.
export const rawFinish = finishNames.indexOf("Raw");

// Adding to an effect moves it toward full, and never past it.
export function finished(finish: number, lane: number, own: Rack): Rack {
  const rack = { ...dry(), ...finishes[finish].racks[lane] };
  for (const [id, amount] of Object.entries(own)) {
    const under = rack[id as keyof Rack] ?? 0;
    rack[id as keyof Rack] = under + amount - under * amount;
  }
  return rack;
}
