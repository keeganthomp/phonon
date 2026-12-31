import { lanes, steps, stride, strands, type Weave } from "./weave.ts";

export type Renderer = {
  canvas: HTMLCanvasElement;
  // Points to skip along each strand.
  step: number;
  size: (width: number, height: number, density: number) => void;
  draw: () => void;
  // Rebuild GPU objects after the browser drops and returns the context.
  restore: () => void;
  dispose: () => void;
};

// One instance per segment, read from four neighboring points in the shared
// path buffer. The GPU widens each segment, so only the centerlines upload.
const vertex = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 before;
  layout(location=1) in vec3 from;
  layout(location=2) in vec3 to;
  layout(location=3) in vec3 after;
  uniform vec3 inks[${lanes}];
  uniform float aspect, width;
  // Draw one strand in this many.
  uniform int every;
  out float edge, light;
  flat out vec3 ink;
  void main() {
    bool end = gl_VertexID > 1;
    vec3 point = end ? to : from;
    vec2 span = end ? after.xy - from.xy : to.xy - before.xy;
    // Steep sections on tall screens need extra vertical coverage to keep the
    // same apparent stroke width across the waveform.
    float slope = aspect * span.y / max(.008, span.x);
    edge = (gl_VertexID & 1) == 0 ? -1. : 1.;
    light = point.z;
    ink = inks[gl_InstanceID / ${stride * strands}];
    // Collapse skipped strands, and the segment that would join two strands.
    bool skipped = gl_InstanceID / ${stride} % every != every / 2;
    float joined = skipped || gl_InstanceID % ${stride} == ${steps} ? 0. : 1.;
    float radius = width * sqrt(1. + min(12., slope * slope));
    gl_Position = vec4(point.x, point.y + edge * radius, 0., 1.) * vec4(vec3(joined), 1.);
  }`;
const fragment = `#version 300 es
  precision highp float;
  in float edge, light;
  flat in vec3 ink;
  uniform float gain;
  out vec4 color;
  void main() {
    color = vec4(ink, (1. - smoothstep(.06, 1., abs(edge))) * light * gain);
  }`;
const uniformNames = ["inks", "aspect", "width", "every", "gain"] as const;
const pointBytes = 3 * Float32Array.BYTES_PER_ELEMENT;

function compile(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return program;
}

function glRenderer(
  shape: Weave,
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
): Renderer {
  let aspect = 1,
    // A few strands drawn wide and faint, as the light they cast, then all of
    // them.
    passes: { every: number; width: number; gain: number }[] = [],
    uniforms: Record<
      (typeof uniformNames)[number],
      WebGLUniformLocation | null
    >;
  function restore() {
    const program = compile(gl);
    gl.useProgram(program);
    uniforms = Object.fromEntries(
      uniformNames.map((name) => [name, gl.getUniformLocation(program, name)]),
    ) as typeof uniforms;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, pointBytes, i * pointBytes);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
  }
  restore();
  return {
    canvas,
    step: 1,
    size(w, h, d) {
      canvas.width = Math.round(w * d);
      canvas.height = Math.round(h * d);
      gl.viewport(0, 0, canvas.width, canvas.height);
      passes = [
        { every: 6, width: (2 * Math.min(26, h * 0.075)) / h, gain: 0.05 },
        { every: 1, width: (2 * Math.max(0.74, 1.01 / d)) / h, gain: 1 },
      ];
      aspect = h / w;
    },
    draw() {
      const count = shape.visible * strands * stride;
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!count) return;
      gl.uniform3fv(uniforms.inks, shape.inks);
      gl.uniform1f(uniforms.aspect, aspect);
      // Fresh storage each frame, so the upload never waits for the GPU. A
      // spare point at each end gives the outer segments their neighbors.
      gl.bufferData(gl.ARRAY_BUFFER, (count + 2) * pointBytes, gl.STREAM_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER, pointBytes, shape.points, 0, count * 3);
      for (const { every, width, gain } of passes) {
        gl.uniform1i(uniforms.every, every);
        gl.uniform1f(uniforms.width, width);
        gl.uniform1f(uniforms.gain, gain);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count - 1);
      }
    },
    restore,
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

export function canvasRenderer(shape: Weave): Renderer {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  let line = 1;
  return {
    canvas,
    step: 2,
    size(w, h, density) {
      // The processor fills every pixel here, so spend fewer of them.
      const d = density * 0.86;
      canvas.width = w * d;
      canvas.height = h * d;
      line = 0.8 * d;
    },
    draw() {
      if (!ctx) return;
      const w = canvas.width / 2,
        h = canvas.height / 2,
        pts = shape.points;
      ctx.clearRect(0, 0, w * 2, h * 2);
      ctx.lineWidth = line;
      ctx.globalCompositeOperation = "lighter";
      for (let j = 0; j < shape.visible * strands; j++) {
        if (j % strands === 0) {
          const ch = (j / strands) * 3,
            ink = shape.inks;
          ctx.strokeStyle = `rgb(${ink[ch] * 255},${ink[ch + 1] * 255},${ink[ch + 2] * 255})`;
        }
        ctx.beginPath();
        for (let i = 0; i <= steps; i += 2) {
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
    restore() {},
    dispose() {},
  };
}

export function createRenderer(shape: Weave): Renderer {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    depth: false,
    powerPreference: "low-power",
  });
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const software =
    info &&
    /swiftshader|llvmpipe|software rasterizer/i.test(
      gl!.getParameter(info.UNMASKED_RENDERER_WEBGL),
    );
  if (gl && !software) return glRenderer(shape, canvas, gl);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return canvasRenderer(shape);
}
