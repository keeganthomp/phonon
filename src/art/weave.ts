import type { Motion } from "./art.ts";
import { micLevel } from "../audio/audio.ts";
import { colors } from "./palette.ts";
import { drumLane } from "../score/score.ts";

export const lanes = colors.length,
  strands = Math.ceil(88 / lanes),
  steps = 144,
  stride = steps + 1;
const rows = strands * lanes;

// The additive renderer naturally bleaches the densest folds. Deepen the
// midtones of each swatch to preserve track identity where strands overlap.
const palette = colors.flatMap((hex) =>
  [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 1.65),
);
const paper = [1, 0.97, 0.91];
const approach = (x: number, y: number, dt: number, seconds: number) =>
  x + (y - x) * (1 - Math.exp(-dt / seconds));

// Sample sin(frequency*x + phase) across [-1,1]. Restart each row so
// round-off never carries over to the next frame or even the next strand.
function wave(
  out: Float64Array,
  step: number,
  frequency: number,
  phase: number,
) {
  const delta = (2 * frequency * step) / steps;
  const factor = 2 * Math.cos(delta);
  let prev = Math.sin(phase - frequency - delta);
  let next = Math.sin(phase - frequency);
  for (let i = 0; i <= steps; i += step) {
    out[i] = next;
    const v = factor * next - prev;
    prev = next;
    next = v;
  }
}
// Seconds for the ribbon to open when the page loads.
const opens = 1.7;
const halfPi = Math.PI / 2;

// Each strand travels around the same twisted surface. Both renderers consume
// the same projected paths. Depth controls line weight as the surface turns.
export class Weave {
  visible = 0;
  // Reused across all strands and frames.
  waves = Array.from({ length: 8 }, () => new Float64Array(stride));
  points = new Float32Array(rows * stride * 3);
  inks = new Float32Array(lanes * 3);
  level = new Float32Array(lanes);
  density = new Float32Array(lanes);
  flow = new Float64Array(lanes);
  opacity = new Float32Array(lanes);
  ready = false;
  // The entrance: 0 is a point of light, 1 is the whole ribbon.
  opening = 0;
  phase = 0;
  speed = 0;
  resting = 0;
  listening = 0;
  input = 0;
  edit = -1;
  lastChange = 0;
  // The ribbon draws in while new parts wait, then bursts open as they land.
  gather = 0;
  surge = 0;
  lastDrop = 0;
  compute(m: Motion, dt: number, reduced: boolean, step: number) {
    const p = m.score(),
      rec = !!m.recording(),
      playing = m.playing(),
      motion = reduced ? 0 : 1;
    this.speed = approach(this.speed, playing ? p.bpm / 96 : 0, dt, 0.32);
    this.listening = approach(this.listening, rec ? 1 : 0, dt, 0.18);
    this.input = approach(this.input, rec ? micLevel() : 0, dt, 0.055);
    this.opening = reduced ? 1 : Math.min(1, this.opening + dt / opens);
    const open = 1 - (1 - this.opening) ** 3;
    const empty = !p.tracks.some((track, k) => track.length && p.levels[k]);
    // Start at the actual mix, without flashing every lane before fading.
    const mixTime = this.ready ? dt : Infinity;
    this.ready = true;
    this.resting = approach(this.resting, empty ? 1 : 0, mixTime, 0.24);
    const waiting = m.waiting();
    this.gather = approach(this.gather, waiting.length ? 1 : 0, dt, 0.5);
    this.surge *= Math.exp(-dt / 0.85);
    if (m.dropped() > this.lastDrop) {
      this.lastDrop = m.dropped();
      this.surge = 1;
      this.gather = 0;
    }
    const quiet = this.resting * (1 - this.listening);
    const warmth = 0.32 * quiet + this.listening * (1 - 0.22 * this.input);
    const decay = Math.exp(-dt / 0.045);
    let change = 0;
    for (let k = 0; k < lanes; k++) {
      const v = playing ? Math.min(1, m.peaks[k] * 2.3) : 0;
      this.level[k] = approach(
        this.level[k],
        v,
        dt,
        v > this.level[k] ? 0.036 : k === drumLane ? 0.105 : 0.23,
      );
      this.opacity[k] = approach(
        this.opacity[k],
        p.levels[k] && p.tracks[k].length && !waiting.includes(k)
          ? Math.min(1, 0.43 + p.levels[k] * 0.5)
          : 0,
        mixTime,
        0.22,
      );
      // All lanes share the transport. Notes per bar set the speed of
      // the smaller ripples, while post-gain peaks drive individual attacks.
      this.density[k] = approach(
        this.density[k],
        Math.sqrt(Math.min(2, p.tracks[k].length / (8 * p.bars))),
        mixTime,
        0.4,
      );
      this.flow[k] +=
        dt * motion * (0.22 + this.speed * (0.42 + 1.72 * this.density[k]));
      m.peaks[k] *= decay;
      change = Math.max(change, m.changed[k]);
    }
    if (change > this.lastChange) {
      this.lastChange = change;
      this.edit = reduced ? -1 : 0;
    }
    if (this.edit >= 0) {
      this.edit += dt;
      if (this.edit > 1.15) this.edit = -1;
    }
    this.phase +=
      dt *
      (0.27 +
        0.56 * this.speed +
        (m.busy() ? 0.56 : 0) +
        0.22 * this.listening) *
      motion;
    const t = this.phase;
    const amplitude =
      (0.88 -
        quiet * 0.48 -
        0.41 * this.listening +
        0.34 * this.input * motion) *
      (1 + motion * (0.5 * this.surge - 0.45 * this.gather)) *
      open;
    const twist = 0.82 + 0.24 * Math.sin(t * 0.61);
    const drive = 0.14 * Math.sin(0.84 * t);
    const micRipple = this.input > 0.0001 ? 0.14 * this.input * motion : 0;
    const [base, harmonic, bend, ribbon, ripple, mic, side, sheen] = this.waves;
    const live = (1 - this.listening) * motion;
    wave(side, step, 5.1, t * 0.54 + halfPi);
    // Pack only visible strands into the shared buffers. Keep z in original
    // lane order so a part never shifts when another fades in or out.
    this.visible = 0;
    for (let lane = 0; lane < lanes; lane++) {
      const fade =
        this.opacity[lane] * (1 - quiet - this.listening) +
        this.listening +
        0.5 * quiet;
      if (fade < 0.002) continue;
      for (let c = 0; c < 3; c++)
        this.inks[this.visible * 3 + c] =
          palette[lane * 3 + c] * (1 - warmth) + paper[c] * warmth;
      const first = this.visible++ * strands;
      const tLane = this.flow[lane];
      const level = this.level[lane];
      const crest =
        0.86 + 0.86 * level + 0.38 * this.input + 0.6 * motion * this.surge;
      const stretch = amplitude * (1 + live * 0.31 * level);
      const shift = live * (0.15 * Math.sin(tLane + lane) + 0.08 * level);
      const frequency = 7 + 8 * this.density[lane];
      const detail = live * (0.034 + 0.068 * level);
      const editing = this.edit >= 0 && m.changed[lane] === change;
      for (let j = 0; j < strands; j++) {
        const z = ((lane * strands + j) / (rows - 1)) * 2 - 1;
        const phi = z * twist + shift;
        const depth = Math.cos(phi),
          slope = Math.sin(phi);
        wave(base, step, 6.8, t + phi);
        wave(harmonic, step, 11.2, -0.74 * t - phi);
        wave(bend, step, 4.2, -0.56 * t + 0.45 * phi + halfPi);
        wave(ribbon, step, 8.7, 1.2 * t + z * 2.6);
        wave(ripple, step, frequency, phi - 2 * tLane);
        if (micRipple) wave(mic, step, 27, -4 * t + phi);
        if (step === 1) wave(sheen, step, 7, phi * 2.9 - t * 1.4 + halfPi);
        for (let i = 0; i <= steps; i += step) {
          const x = (i / steps) * 2 - 1;
          const w = 1 - x * x,
            env = w * w;
          const y =
            env *
            (0.55 * base[i] +
              0.19 * harmonic[i] +
              0.58 * z * bend[i] +
              drive +
              0.17 * ribbon[i] +
              detail * ripple[i] +
              micRipple * mic[i]) *
            stretch;
          // Ease tall crests toward the edge of the stage without flattening
          // them.
          const eased = (0.96 * y) / Math.sqrt(1 + y * y);
          const ix = ((first + j) * stride + i) * 3;
          const px = x + env * (0.105 * slope * side[i] + 0.034 * z);
          this.points[ix] = px;
          this.points[ix + 1] = eased;
          // Canvas strokes use only one opacity per strand.
          if (step !== 1 && i !== steps / 2) continue;
          const spec =
            0.5 + 0.5 * (step === 1 ? sheen[i] : Math.cos(phi * 2.9 - t * 1.4));
          const hit = !editing
            ? 0
            : Math.max(0, 1 - 4 * Math.abs(px + 1.3 - 2.6 * this.edit));
          this.points[ix + 2] =
            (0.09 +
              0.44 * spec * spec +
              0.11 * depth +
              0.08 * Math.abs(z) +
              hit * 0.43) *
            crest *
            fade *
            Math.min(1, w * 2) *
            Math.min(1, Math.max(0, 4 * (1.25 * open - Math.abs(x))));
        }
      }
    }
  }
}
