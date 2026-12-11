"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { core, prefersReducedMotion } from "@/lib/atmosphere";

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform vec2 uResolution;
uniform float uTime;
uniform vec2 uOffset;
uniform float uScale;
uniform float uOpacity;
uniform float uRing;
uniform float uSlosh;
uniform float uImpulse;
uniform float uRotX;
uniform float uRotY;
uniform float uRotZ;
uniform float uTwist;
uniform float uSpread;

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float waveVal(float x) {
  float u = clamp(abs(x) / 0.86, 0.0, 1.0);
  return -0.34 * 0.5 * (1.0 + cos(3.14159265 * u));
}

float waveSlope(float x) {
  float ax = abs(x);
  if (ax >= 0.86) return 0.0;
  float s = 0.34 * 0.5 * (3.14159265 / 0.86) * sin(3.14159265 * ax / 0.86);
  return x >= 0.0 ? s : -s;
}

// Smooth viscous liquid-metal MOPSY emblem SDF with helical per-ribbon follow-through twist
float sdLogo(vec3 p) {
  vec3 base = p;
  base.xy *= rot2(uRotZ);
  base.yz *= rot2(uRotX);

  float calm = 1.0 - uRing * 0.88;
  float d = 1e5;
  float halfW = 1.12;
  float halfH = 0.106;
  float halfZ = 0.17;
  float bevel = 0.032;

  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec3 q = base;
    q.z -= (fi - 2.0) * uSpread * calm;
    q.xz *= rot2(uRotY + (fi - 2.0) * uTwist * calm);

    float w = waveVal(q.x);
    float slope = waveSlope(q.x);
    float invSlope = inversesqrt(1.0 + slope * slope);

    float bend = uImpulse * 0.05 * cos(q.x * 1.55) * calm;
    float lag = sin(uTime * 2.2 - fi * 0.7) * (0.009 + 0.032 * uSlosh) * calm;
    float cy = (0.76 - fi * 0.365) + w + lag + bend;

    float dy = (abs(q.y - cy) * invSlope) - halfH;
    float dx = abs(q.x) - halfW;
    float dz = abs(q.z) - halfZ;
    vec3 b = vec3(dx, dy, dz);
    float di = length(max(b, 0.0)) + min(max(b.x, max(b.y, b.z)), 0.0) - bevel;
    d = min(d, di);
  }

  // 5th row clipped flat at yFloor = -0.86 into the 2 corner wedges
  vec3 q4 = base;
  q4.z -= 2.0 * uSpread * calm;
  q4.xz *= rot2(uRotY + 2.0 * uTwist * calm);

  float w4 = waveVal(q4.x);
  float slope4 = waveSlope(q4.x);
  float invSlope4 = inversesqrt(1.0 + slope4 * slope4);
  float bend4 = uImpulse * 0.05 * cos(q4.x * 1.55) * calm;
  float lag4 = sin(uTime * 2.2 - 4.0 * 0.7) * (0.009 + 0.032 * uSlosh) * calm;
  float yTop5 = (0.76 - 4.0 * 0.365) + halfH + w4 + lag4 + bend4;
  float yFloor = -0.86;
  float dyTop = (q4.y - yTop5) * invSlope4;
  float dyBot = yFloor - q4.y;
  float dyW = max(dyTop, dyBot);
  float dxW = abs(q4.x) - halfW;
  float dzW = abs(q4.z) - halfZ;
  vec3 bw = vec3(dxW, dyW, dzW);
  float dWedge = length(max(bw, 0.0)) + min(max(bw.x, max(bw.y, bw.z)), 0.0) - bevel;
  d = min(d, dWedge);

  // Subtle surface ripple so studio reflections glide across turning faces
  float ripple = sin(base.x * 3.8 + uTime * 2.2) * cos(base.y * 3.4 - uTime * 1.7) * (0.005 + 0.022 * uSlosh) * calm;
  return d + ripple;
}

float sdLockRing(vec3 p) {
  vec3 q = p;
  float tilt = mix(1.12, 1.5707963, uRing);
  q.yz *= rot2(tilt);
  q.xz *= rot2(mix(0.32, 0.0, uRing));
  float rad = mix(1.66, 1.54, uRing);
  vec2 t = vec2(length(q.xz) - rad, q.y);
  return length(t) - 0.024;
}

vec2 mapScene(vec3 p) {
  float d1 = sdLogo(p);
  if (uRing <= 0.05) return vec2(d1, 0.0);
  float d2 = sdLockRing(p);
  return d1 < d2 ? vec2(d1, 0.0) : vec2(d2, 1.0);
}

vec3 calcNormal(vec3 p) {
  const float h = 0.0022;
  const vec2 k = vec2(1.0, -1.0);
  return normalize(
    k.xyy * mapScene(p + k.xyy * h).x +
    k.yyx * mapScene(p + k.yyx * h).x +
    k.yxy * mapScene(p + k.yxy * h).x +
    k.xxx * mapScene(p + k.xxx * h).x
  );
}

// High-contrast molten-copper studio reflection map with deep obsidian troughs
vec3 sampleStudio(vec3 r) {
  vec3 col = vec3(0.008, 0.007, 0.009);
  // Vivid molten copper key (left)
  col += vec3(1.05, 0.48, 0.20) * pow(max(0.0, dot(r, normalize(vec3(-0.78, 0.24, 0.56)))), 6.0) * 2.15;
  // Warm amber sweep across angled front faces
  col += vec3(0.95, 0.62, 0.36) * pow(max(0.0, dot(r, normalize(vec3(-0.32, 0.36, 0.87)))), 14.0) * 1.15;
  // Cool blue rim light (right-back)
  col += vec3(0.32, 0.52, 1.0) * pow(max(0.0, dot(r, normalize(vec3(0.80, -0.16, 0.54)))), 7.0) * 1.55;
  // Crisp silver top highlight strip
  col += vec3(0.94, 0.96, 1.0) * pow(max(0.0, dot(r, normalize(vec3(0.04, 0.92, 0.38)))), 26.0) * 1.85;
  // Warm bounce from below
  col += vec3(0.82, 0.40, 0.18) * pow(max(0.0, dot(r, normalize(vec3(0.12, -0.88, 0.45)))), 5.0) * 0.72;
  return col;
}

void main() {
  if (uOpacity <= 0.01) discard;

  vec2 ndc = vUv * 2.0 - 1.0;
  float aspect = uResolution.x / max(1.0, uResolution.y);
  float tanHalfFov = 0.3152988; // tan(35 deg / 2)

  vec3 ro = vec3(0.0, 0.0, 6.0);
  vec3 rd = normalize(vec3(ndc.x * aspect * tanHalfFov, ndc.y * tanHalfFov, -1.0));

  float invScale = 1.0 / max(0.1, uScale);

  // Bounding sphere around the emblem and its ring (local radius 1.8): pixels whose ray misses it end here, so the
  // march runs only on the few percent of the screen the Core covers, and starts and stops at the sphere.
  vec3 oc = ro - vec3(uOffset, 0.0);
  float rad = 1.8 * uScale;
  float bq = dot(oc, rd);
  float disc = bq * bq - (dot(oc, oc) - rad * rad);
  if (disc <= 0.0) discard;
  float sq = sqrt(disc);
  float t = max(0.0, -bq - sq);
  float tEnd = -bq + sq;

  float matId = -1.0;
  bool hit = false;

  for (int i = 0; i < 64; i++) {
    vec3 worldPos = ro + rd * t;
    vec3 localPos = (worldPos - vec3(uOffset, 0.0)) * invScale;
    vec2 res = mapScene(localPos);
    float d = res.x * uScale;
    if (d < 0.0022) {
      hit = true;
      matId = res.y;
      break;
    }
    t += d * 0.82;
    if (t > tEnd) break;
  }

  if (!hit) discard;

  vec3 worldHit = ro + rd * t;
  vec3 localHit = (worldHit - vec3(uOffset, 0.0)) * invScale;
  vec3 n = calcNormal(localHit);
  vec3 v = -rd;
  vec3 r = reflect(-v, n);

  vec3 env = sampleStudio(r);
  float fresnel = pow(1.0 - max(0.0, dot(n, v)), 4.0);

  vec3 col;
  float alpha = uOpacity;

  if (matId < 0.5) {
    // Rich molten copper-bronze with gleaming bevel highlights
    vec3 baseTint = vec3(0.92, 0.56, 0.34);
    col = env * mix(baseTint, vec3(1.0), fresnel * 0.52);
    float spec = pow(max(0.0, dot(r, normalize(vec3(-0.42, 0.62, 0.66)))), 42.0);
    col += vec3(1.0, 0.88, 0.76) * spec * 0.85;
  } else {
    vec3 silverTint = vec3(0.79, 0.82, 0.86);
    col = env * silverTint;
    alpha *= clamp((uRing - 0.15) / 0.85, 0.0, 1.0);
  }

  col = col / (col + vec3(0.62));
  col = pow(col, vec3(1.0 / 2.2));
  gl_FragColor = vec4(col, alpha);
}
`;

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function LiquidLogoStage({ still, onReady }: { still: boolean; onReady: () => void }) {
  const matRef = useRef<THREE.ShaderMaterial>(null);
  const meshRef = useRef<THREE.Mesh>(null);
  const { viewport, size } = useThree();
  const stateRef = useRef({
    x: core.x * (viewport.width / 2),
    y: core.y * (viewport.height / 2),
    scale: core.scale * Math.min(1, viewport.width / 9),
    lastY: typeof window !== "undefined" ? window.scrollY : 0,
    spinY: 0.32,
    spinVel: 0,
    sloshPos: 0,
    sloshVel: 0,
    energy: 0,
    opacity: 0,
  });

  const uniforms = useMemo(
    () => ({
      uResolution: { value: new THREE.Vector2(size.width, size.height) },
      uTime: { value: 0 },
      uOffset: { value: new THREE.Vector2(0, 0) },
      uScale: { value: 1 },
      uOpacity: { value: 0 },
      uRing: { value: 0 },
      uSlosh: { value: 0 },
      uImpulse: { value: 0 },
      uRotX: { value: 0 },
      uRotY: { value: 0.32 },
      uRotZ: { value: 0 },
      uTwist: { value: 0 },
      uSpread: { value: 0 },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    onReady();
  }, [onReady]);

  useFrame((state, rawDt) => {
    const mat = matRef.current;
    if (!mat) return;
    const dt = Math.min(rawDt, 0.033);
    const t = state.clock.elapsedTime;
    const s = stateRef.current;
    const r = core.ring;

    const k = still ? 1 : 1 - Math.pow(0.0015, rawDt);
    const tx = core.x * (viewport.width / 2);
    const ty = core.y * (viewport.height / 2);
    const ts = core.scale * Math.min(1, viewport.width / 9);
    s.x += (tx - s.x) * k;
    s.y += (ty - s.y) * k;
    s.scale += (ts - s.scale) * k;
    s.opacity += (core.opacity - s.opacity) * (still ? 1 : 1 - Math.pow(0.002, rawDt));

    if (!still) {
      const curY = window.scrollY;
      const dy = curY - s.lastY;
      s.lastY = curY;

      // Scroll-coupled kinetic spin momentum + continuous smooth turntable rotation
      const scrollTorque = THREE.MathUtils.clamp(dy * 0.0055, -0.35, 0.35);
      s.spinVel += scrollTorque * 8.0 * dt;
      s.spinVel *= Math.exp(-3.2 * dt);
      const baseSpinRate = 0.42 * (1 - r * 0.65);
      s.spinY += (baseSpinRate + s.spinVel) * dt;

      // Heavily damped viscous spring for ribbon inertia & helical follow-through twist
      const impulse = THREE.MathUtils.clamp(dy / 80, -0.9, 0.9);
      s.sloshVel += impulse * 1.6;
      const accel = -18 * s.sloshPos - 6.2 * s.sloshVel;
      s.sloshVel += accel * dt;
      s.sloshPos += s.sloshVel * dt;

      const targetEnergy = THREE.MathUtils.clamp(
        Math.abs(dy) / 34 + Math.abs(s.sloshPos) * 0.6 + Math.abs(s.spinVel) * 0.28,
        0,
        0.55,
      );
      s.energy += (targetEnergy - s.energy) * Math.min(1, dt * 7);
    }

    // Fully faded out (most of the page): skip the draw call entirely.
    if (meshRef.current) meshRef.current.visible = s.opacity > 0.01;

    mat.uniforms.uResolution.value.set(size.width, size.height);
    mat.uniforms.uTime.value = still ? 0 : t;
    mat.uniforms.uOffset.value.set(s.x, s.y);
    mat.uniforms.uScale.value = s.scale;
    mat.uniforms.uOpacity.value = s.opacity;
    mat.uniforms.uRing.value = r;
    mat.uniforms.uSlosh.value = still ? 0 : s.energy;
    mat.uniforms.uImpulse.value = still ? 0 : THREE.MathUtils.clamp(s.sloshPos, -0.45, 0.45);
    mat.uniforms.uRotY.value = still ? 0.32 : s.spinY;
    mat.uniforms.uRotX.value = still ? -0.08 : (Math.sin(t * 0.55) * 0.24 - s.sloshPos * 0.2) * (1 - r * 0.7);
    mat.uniforms.uRotZ.value = still ? 0.04 : (Math.cos(t * 0.42) * 0.1 + s.sloshPos * 0.14) * (1 - r * 0.7);
    mat.uniforms.uTwist.value = still ? 0 : (s.sloshPos * 0.18 + Math.sin(t * 1.1) * 0.035 + s.spinVel * 0.06) * (1 - r);
    mat.uniforms.uSpread.value = still ? 0 : (0.012 + s.energy * 0.085) * (1 - r);
  });

  return (
    <mesh ref={meshRef} frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial ref={matRef} vertexShader={VERT} fragmentShader={FRAG} uniforms={uniforms} transparent depthWrite={false} />
    </mesh>
  );
}

export default function MopsyCore() {
  const mobile = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
  const still = prefersReducedMotion();
  const [ready, setReady] = useState(false);
  const [compiled, setCompiled] = useState(false);
  const onReady = useCallback(() => setCompiled(true), []);

  useEffect(() => {
    const ric = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 300));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const id = ric(() => setReady(true), { timeout: 1500 });
    return () => cancel(id);
  }, []);

  if (!ready) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10">
      <Boundary>
        <Canvas
          style={{ pointerEvents: "none" }}
          frameloop={!compiled ? "never" : still ? "demand" : "always"}
          dpr={mobile ? 1 : [1, 1.5]}
          camera={{ position: [0, 0, 6], fov: 35 }}
          gl={{ antialias: false, alpha: true, powerPreference: "high-performance" }}
        >
          <LiquidLogoStage still={still} onReady={onReady} />
        </Canvas>
      </Boundary>
    </div>
  );
}
