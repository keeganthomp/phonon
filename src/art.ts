import {
  BufferGeometry,
  BufferAttribute,
  DynamicDrawUsage,
  Mesh,
  Scene,
  OrthographicCamera,
  ShaderMaterial,
  WebGLRenderer,
  AdditiveBlending,
  DoubleSide,
} from "three";
import { micLevel } from "./audio";
import type { Score } from "./score.ts";
import { colors } from "./palette.ts";

export type Motion = {
  score: () => Score;
  playing: () => boolean;
  recording: () => string;
  busy: () => string;
  peaks: Float32Array;
  changed: Float64Array;
  frame: (now: number, level: Float32Array) => void;
};
const lanes = colors.length,
  strands = 22,
  rows = strands * lanes,
  steps = 144,
  stride = steps + 1;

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
const halfPi = Math.PI / 2;

// Each strand travels around the same twisted surface. Both renderers consume
// the same projected paths. Depth controls line weight as the surface turns.
class Weave {
  sampleStep = 1;
  // Reused across all strands and frames.
  waves = Array.from({ length: 8 }, () => new Float64Array(stride));
  points = new Float32Array(rows * stride * 3);
  inks = new Float32Array(lanes * 3);
  level = new Float32Array(lanes);
  density = new Float32Array(lanes);
  flow = new Float64Array(lanes);
  opacity = new Float32Array(lanes).fill(1);
  phase = 0;
  speed = 0;
  resting = 0;
  listening = 0;
  input = 0;
  edit = -1;
  lastChange = 0;
  wet = 0;
  compute(m: Motion, dt: number, now: number, reduced: boolean) {
    const p = m.score(),
      rec = !!m.recording(),
      playing = m.playing(),
      motion = reduced ? 0 : 1;
    this.speed = approach(this.speed, playing ? p.bpm / 96 : 0, dt, 0.32);
    this.listening = approach(this.listening, rec ? 1 : 0, dt, 0.18);
    this.input = approach(this.input, rec ? micLevel() : 0, dt, 0.055);
    this.wet = approach(this.wet, p.wet, dt, 0.4);
    const empty = !p.tracks.some((track, k) => track.length && p.levels[k]);
    this.resting = approach(this.resting, empty ? 1 : 0, dt, 0.24);
    const quiet = this.resting * (1 - this.listening);
    const warmth = quiet + this.listening * (1 - 0.22 * this.input);
    const decay = Math.exp(-dt / 0.045);
    let change = 0;
    for (let k = 0; k < lanes; k++) {
      const v = playing ? Math.min(1, m.peaks[k] * 2.3) : 0;
      this.level[k] = approach(
        this.level[k],
        v,
        dt,
        v > this.level[k] ? 0.036 : k === 3 ? 0.105 : 0.23,
      );
      this.opacity[k] = approach(
        this.opacity[k],
        p.levels[k] && p.tracks[k].length
          ? Math.min(1, 0.43 + p.levels[k] * 0.5)
          : 0.012,
        dt,
        0.22,
      );
      // All lanes share the transport. Notes per bar set the speed of
      // the smaller ripples, while post-gain peaks drive individual attacks.
      this.density[k] = approach(
        this.density[k],
        Math.sqrt(p.tracks[k].length / 64),
        dt,
        0.4,
      );
      this.flow[k] +=
        dt * motion * (0.22 + this.speed * (0.42 + 1.72 * this.density[k]));
      for (let channel = 0; channel < 3; channel++) {
        const i = k * 3 + channel;
        this.inks[i] = palette[i] * (1 - warmth) + paper[channel] * warmth;
      }
      m.peaks[k] *= decay;
      change = Math.max(change, m.changed[k]);
    }
    if (change > this.lastChange) {
      this.lastChange = change;
      this.edit = 0;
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
      0.82 - quiet * 0.64 - 0.35 * this.listening + 0.34 * this.input * motion;
    const twist = 0.82 + 0.24 * Math.sin(t * 0.61) + 0.32 * this.wet;
    const drive = 0.14 * Math.sin(0.84 * t);
    const micRipple = 0.14 * this.input * motion;
    const step = this.sampleStep;
    const [base, harmonic, bend, ribbon, ripple, mic, side, sheen] = this.waves;
    wave(side, step, 5.1, t * 0.54 + halfPi);
    for (let j = 0; j < rows; j++) {
      const lane = Math.floor(j / strands);
      const z = (j / (rows - 1)) * 2 - 1;
      const tLane = this.flow[lane];
      const level = this.level[lane];
      const live = (1 - this.listening) * motion;
      const fade =
        this.opacity[lane] * (1 - quiet - this.listening) +
        this.listening +
        0.25 * quiet;
      const crest = 0.86 + 0.86 * level + 0.38 * this.input;
      const stretch = amplitude * (1 + live * 0.31 * level);
      const phi =
        z * twist + live * (0.15 * Math.sin(tLane + lane) + 0.08 * level);
      const frequency = 7 + 8 * this.density[lane];
      const detail = live * (0.034 + 0.068 * level);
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
        // Compress only the outer peaks to keep the contour inside the stage.
        const outer = Math.max(0, Math.abs(y) - 0.58);
        const ix = (j * stride + i) * 3;
        const px = x + env * (0.105 * slope * side[i] + 0.034 * z);
        this.points[ix] = px;
        this.points[ix + 1] =
          y - (Math.sign(y) * outer * outer) / (0.3 + outer);
        // Canvas strokes use only one opacity per strand.
        if (step !== 1 && i !== steps / 2) continue;
        const spec =
          0.5 + 0.5 * (step === 1 ? sheen[i] : Math.cos(phi * 2.9 - t * 1.4));
        const hit =
          this.edit < 0 || m.changed[lane] !== change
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
          Math.min(1, w * 2);
      }
    }
    m.frame(now, this.level);
  }
}
function makeRenderer(shape: Weave) {
  let canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    powerPreference: "low-power",
  });
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const software =
    info &&
    /swiftshader|llvmpipe|software rasterizer/i.test(
      gl!.getParameter(info.UNMASKED_RENDERER_WEBGL),
    );
  if (!gl || software) {
    if (gl) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas = document.createElement("canvas");
    }
    shape.sampleStep = 2;
    const ctx = canvas.getContext("2d")!;
    let line = 1;
    return {
      canvas,
      size(w: number, h: number, d: number) {
        canvas.width = w * d;
        canvas.height = h * d;
        line = 0.8 * d;
      },
      draw() {
        const w = canvas.width / 2,
          h = canvas.height / 2,
          pts = shape.points;
        ctx.clearRect(0, 0, w * 2, h * 2);
        ctx.lineWidth = line;
        ctx.globalCompositeOperation = "lighter";
        for (let j = 0; j < rows; j++) {
          if (j % strands === 0) {
            const ch = (j / strands) * 3,
              ink = shape.inks;
            ctx.strokeStyle = `rgb(${ink[ch] * 255},${ink[ch + 1] * 255},${ink[ch + 2] * 255})`;
          }
          ctx.beginPath();
          for (let i = 0; i <= steps; i += shape.sampleStep) {
            const k = (j * stride + i) * 3;
            ctx.lineTo(w * (1 + pts[k]), h * (1 - pts[k + 1]));
          }
          ctx.globalAlpha = Math.min(
            0.71,
            0.95 * pts[(j * stride + steps / 2) * 3 + 2],
          );
          ctx.stroke();
        }
      },
      dispose() {},
    };
  }
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true });
  const scene = new Scene(),
    camera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  const geo = new BufferGeometry(),
    size = rows * stride;
  const sides = new Float32Array(size * 2),
    idx = new Uint16Array(rows * steps * 6);
  const pairs = new Float32Array(size * 6);
  for (let j = 0, k = 0; j < rows; j++)
    for (let i = 0; i <= steps; i++) {
      const n = (j * stride + i) * 2;
      sides[n] = -1;
      sides[n + 1] = 1;
      if (i < steps) {
        idx.set([n, n + 1, n + 2, n + 1, n + 3, n + 2], k);
        k += 6;
      }
    }
  const attr = new BufferAttribute(pairs, 3).setUsage(DynamicDrawUsage);
  geo.setAttribute("position", attr);
  geo.setAttribute("side", new BufferAttribute(sides, 1));
  geo.setIndex(new BufferAttribute(idx, 1));
  let aspect = 1,
    width = 0;
  const uniforms = { inks: { value: shape.inks } };
  const mat = new ShaderMaterial({
    side: DoubleSide,
    transparent: true,
    blending: AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader: `
      attribute float side;
      uniform vec3 inks[${lanes}];
      varying float edge,light;
      varying vec3 ink;
      void main(){
        edge=side;
        light=position.z;
        ink=inks[gl_VertexID / ${2 * stride * strands}];
        gl_Position=vec4(position.xy,0.,1.);
      }`,
    fragmentShader: `
      varying float edge,light;
      varying vec3 ink;
      void main(){
        float alpha=(1.-smoothstep(.06,1.,abs(edge)))*light;
        gl_FragColor=vec4(ink,alpha);
      }`,
  });
  mat.forceSinglePass = true;
  const mesh = new Mesh(geo, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return {
    canvas,
    size(w: number, h: number, d: number) {
      renderer.setSize(Math.round(w * d), Math.round(h * d), false);
      width = (2 * Math.max(0.74, 1.01 / d)) / h;
      aspect = h / w;
    },
    draw() {
      const pts = shape.points;
      for (let k = 0; k < pts.length; k += 3) {
        const i = 2 * k;
        pairs[i] = pairs[i + 3] = pts[k];
        // Steep sections on tall screens need extra vertical coverage to
        // maintain the same apparent stroke width across the waveform.
        const slope =
          k > 0 && k + 3 < pts.length
            ? (aspect * (pts[k + 4] - pts[k - 2])) /
              Math.max(0.008, pts[k + 3] - pts[k - 3])
            : 0;
        const radius = width * Math.sqrt(1 + Math.min(12, slope * slope));
        pairs[i + 1] = pts[k + 1] - radius;
        pairs[i + 4] = pts[k + 1] + radius;
        pairs[i + 2] = pairs[i + 5] = pts[k + 2];
      }
      attr.needsUpdate = true;
      renderer.render(scene, camera);
    },
    dispose() {
      geo.dispose();
      mat.dispose();
      renderer.dispose();
    },
  };
}
export function sculpture(el: HTMLDivElement, state: Motion) {
  const weave = new Weave();
  const renderer = makeRenderer(weave),
    reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const { canvas } = renderer;
  el.append(canvas);
  let last = 0,
    id = 0,
    slow = 0,
    budget = 1.75,
    lost = false;
  const size = () =>
    renderer.size(
      Math.max(1, el.clientWidth),
      Math.max(1, el.clientHeight),
      Math.min(devicePixelRatio, budget),
    );
  const observer = new ResizeObserver(size);
  observer.observe(el);
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    size();
  });
  function tick(ms: number) {
    id = requestAnimationFrame(tick);
    const elapsed = last ? ms - last : 16;
    if (reduce.matches && elapsed < 66) return;
    last = ms;

    if (!reduce.matches && elapsed < 200) {
      slow = Math.max(0, slow + (elapsed > 30 ? 1 : -0.4));
      if (slow > 12 && budget > 0.85) {
        budget = Math.max(0.85, Math.min(devicePixelRatio, budget) - 0.3);
        size();
        slow = 0;
      }
    }
    weave.compute(state, Math.min(0.044, elapsed * 0.001), ms, reduce.matches);
    if (!lost) renderer.draw();
  }
  function visibility() {
    cancelAnimationFrame(id);
    last = 0;
    if (!document.hidden) id = requestAnimationFrame(tick);
  }
  size();
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    cancelAnimationFrame(id);
    document.removeEventListener("visibilitychange", visibility);
    observer.disconnect();
    renderer.dispose();
    canvas.remove();
  };
}
