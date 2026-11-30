"use client";

import { useEffect, useRef } from "react";
import { atmosphere, prefersReducedMotion } from "@/lib/atmosphere";

// Liquid-light ribbons over deep black: each ribbon is a bright soft core inside a wide halo, undulating slowly.
// Palette (copper → silver → blue) and drift come from the shared atmosphere state, so it flows across sections.
const FRAG = /* glsl */ `
precision highp float;
uniform vec2 uRes;
uniform float uTime, uPal, uIntensity, uDrift;

vec3 palette(float p) {
  vec3 copper = vec3(1.00, 0.50, 0.22);
  vec3 silver = vec3(0.70, 0.74, 0.82);
  vec3 blue   = vec3(0.26, 0.48, 1.00);
  p = mod(p, 3.0);
  if (p < 1.0) return mix(copper, silver, smoothstep(0.0, 1.0, p));
  if (p < 2.0) return mix(silver, blue, smoothstep(0.0, 1.0, p - 1.0));
  return mix(blue, copper, smoothstep(0.0, 1.0, p - 2.0));
}

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// One ribbon in its own rotated frame: y = sum of two slow sines. Distance is slope-corrected so width stays even.
float ribbon(vec2 uv, float ang, float seed, float amp, float freq, float off, float t) {
  float c = cos(ang), s = sin(ang);
  vec2 q = mat2(c, -s, s, c) * uv;
  float a = q.x * freq + t * 0.22 + seed;
  float b = q.x * freq * 1.73 - t * 0.17 + seed * 2.1;
  float y = off + amp * sin(a) + amp * 0.45 * sin(b);
  float dy = amp * freq * cos(a) + amp * 0.45 * freq * 1.73 * cos(b);
  float d = abs(q.y - y) / sqrt(1.0 + dy * dy);
  float core = exp(-d * d * 2600.0);          // thin bright filament
  float body = exp(-d * d * 140.0) * 0.55;    // the tube
  float halo = exp(-d * 7.5) * 0.32;          // wide light bleeding into the dark
  return core * 0.9 + body + halo;
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = (frag - 0.5 * uRes) / uRes.y;    // aspect-correct, y up
  float t = uTime;
  uv.y += uDrift * 0.35;

  float r = 0.0;
  r += ribbon(uv, -0.35, 0.0, 0.22, 2.1,  0.10, t);
  r += ribbon(uv,  1.15, 1.7, 0.18, 2.6, -0.30, t * 0.8) * 0.75;
  r += ribbon(uv,  0.25, 3.9, 0.26, 1.5, -0.62, t * 0.6) * 0.55;

  vec3 tint = palette(uPal);
  vec3 col = tint * r * uIntensity;
  // hot cores bloom toward white, as real light does
  col += vec3(1.0, 0.92, 0.85) * pow(max(r - 0.9, 0.0), 2.0) * 0.35 * uIntensity;

  // dust: sparse, soft round specks at a random spot in each cell, twinkling slowly, drifting with the page
  vec2 g = (frag + vec2(0.0, uDrift * 140.0)) / 14.0;
  vec2 cell = floor(g);
  float h = hash(cell);
  vec2 at = vec2(hash(cell + 7.3), hash(cell + 19.1)) * 0.8 + 0.1;
  float dist = length(fract(g) - at) * 14.0;          // distance in canvas pixels
  float speck = smoothstep(1.4, 0.0, dist) * step(0.93, h);
  float twinkle = 0.55 + 0.45 * sin(t * (0.6 + h * 1.8) + h * 40.0);
  col += vec3(0.86, 0.87, 0.92) * speck * twinkle * 0.7;

  // vignette and tone map; dither kills banding in the dark gradients
  vec2 vq = frag / uRes - 0.5;
  col *= 1.0 - dot(vq, vq) * 1.1;
  col = 1.0 - exp(-col * 1.25);
  col += (hash(frag + fract(t)) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;

export default function Atmosphere() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    // Creating the first WebGL context starts the GPU process and can block for hundreds of ms: do it after the first
    // frame is painted, so it never delays first paint.
    let cleanup = () => {};
    let t = 0;
    const f = requestAnimationFrame(() => {
      t = window.setTimeout(() => (cleanup = start(ref.current!)));
    });
    return () => {
      cancelAnimationFrame(f);
      clearTimeout(t);
      cleanup();
    };
  }, []);

  return (
    <div aria-hidden className="atmosphere">
      <canvas ref={ref} className="atmosphere-canvas" />
    </div>
  );
}

/** Starts the light field on `canvas`; returns its cleanup. */
function start(canvas: HTMLCanvasElement): () => void {
  delete canvas.dataset.fallback;
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl || gl.isContextLost()) {
    canvas.dataset.fallback = "1"; // CSS gradient fallback takes over
    return () => {};
  }
  // Compiling this shader can take ~0.7 s on some GPUs. Queue the compile and link without asking for their status
  // (asking forces the browser to wait), then start once the driver is done: with KHR_parallel_shader_compile
  // that happens off the main thread, otherwise on the next frame, after first paint. Until then the page shows
  // its plain background.
  const vs = gl.createShader(gl.VERTEX_SHADER)!;
  const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
  const prog = gl.createProgram()!;
  gl.shaderSource(vs, VERT);
  gl.shaderSource(fs, FRAG);
  gl.compileShader(vs);
  gl.compileShader(fs);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  const parallel = gl.getExtension("KHR_parallel_shader_compile");

  let raf = 0;
  let buf: WebGLBuffer | null = null;
  let stop = () => {};

  const begin = () => {
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      canvas.dataset.fallback = "1";
      return;
    }
    gl.useProgram(prog);
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = u("uRes"), uTime = u("uTime"), uPal = u("uPal"), uInt = u("uIntensity"), uDrift = u("uDrift");

    // The glow is soft by nature: render at reduced resolution and let the browser upscale.
    const mobile = window.matchMedia("(max-width: 767px)").matches;
    const scale = Math.min(window.devicePixelRatio, 2) * (mobile ? 0.45 : 0.6);
    let last = ""; // under reduced motion the frame only changes with the palette or size: skip identical redraws
    const resize = () => {
      last = "";
      canvas.width = Math.round(window.innerWidth * scale);
      canvas.height = Math.round(window.innerHeight * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uRes, canvas.width, canvas.height);
    };
    resize();
    window.addEventListener("resize", resize);

    const still = prefersReducedMotion();
    const start = performance.now();
    const frame = () => {
      raf = requestAnimationFrame(frame);
      if (still) {
        const key = `${atmosphere.palette},${atmosphere.intensity},${atmosphere.drift}`;
        if (key === last) return;
        last = key;
      }
      gl.uniform1f(uTime, still ? 12.0 : (performance.now() - start) / 1000);
      gl.uniform1f(uPal, atmosphere.palette);
      gl.uniform1f(uInt, atmosphere.intensity);
      gl.uniform1f(uDrift, atmosphere.drift);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const onVis = () => {
      cancelAnimationFrame(raf);
      if (document.visibilityState === "visible") raf = requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", onVis);
    raf = requestAnimationFrame(frame);
    canvas.dataset.ready = "1";
    stop = () => {
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVis);
    };
  };

  const wait = () => {
    if (parallel && !gl.getProgramParameter(prog, parallel.COMPLETION_STATUS_KHR)) raf = requestAnimationFrame(wait);
    else begin();
  };
  raf = requestAnimationFrame(wait);

  return () => {
    // Don't force-lose the context: effects can re-run on the same canvas (React dev Strict Mode),
    // and a lost context would leave a dead canvas over the page. The browser frees it with the canvas.
    cancelAnimationFrame(raf);
    stop();
    if (buf) gl.deleteBuffer(buf);
    gl.deleteProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  };
}
