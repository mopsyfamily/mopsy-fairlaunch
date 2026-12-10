"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { core, prefersReducedMotion } from "@/lib/atmosphere";

// 3D simplex noise (Ashima / Stefan Gustavson, MIT), used to grow the molten surface on the GPU.
const NOISE = /* glsl */ `
vec4 permute(vec4 x){ return mod(((x*34.0)+1.0)*x, 289.0); }
vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + 2.0 * C.xxx;
  vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;
  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
// Molten body: a slow low-frequency swell plus finer folds, like metal cooling while it turns.
float field(vec3 p, float t) {
  return snoise(p * 0.85 + vec3(0.0, t * 0.12, 0.0)) * 0.3
       + snoise(p * 1.9 - vec3(t * 0.16, 0.0, t * 0.06)) * 0.05;
}
vec3 displaced(vec3 p, float t) { return p + normalize(p) * field(p, t); }
`;

/** Environment light: a dark room with copper, blue and silver panels, baked once into a PMREM map. */
function StudioEnvironment() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const { gl, scene } = get();
    const room = new THREE.Scene();
    room.background = new THREE.Color("#030304");
    const panel = (color: string, intensity: number, w: number, h: number, pos: [number, number, number]) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }),
      );
      m.position.set(...pos);
      m.lookAt(0, 0, 0);
      room.add(m);
    };
    panel("#ff8a45", 5, 6, 3, [-6, 1.5, 2]); // molten copper key
    panel("#4f7dff", 3.2, 5, 4, [6, -1, -2]); // cold blue rim
    panel("#e8ecf2", 2.2, 10, 0.5, [0, 6, 0]); // silver top strip, the long highlight
    panel("#c26a3a", 1.2, 8, 2, [0, -6, 3]); // warm bounce from below
    const pmrem = new THREE.PMREMGenerator(gl);
    const env = pmrem.fromScene(room, 0.035).texture;
    scene.environment = env;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [get]);
  return null;
}

function Core({ detail, still }: { detail: number; still: boolean }) {
  const group = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const { viewport } = useThree();
  const uniforms = useRef({ uTime: { value: 0 } });
  const mat = useRef<THREE.MeshPhysicalMaterial>(null);
  const ringMatRef = useRef<THREE.MeshPhysicalMaterial>(null);

  const material = useMemo(() => {
    const m = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color("#9c6a48"),
      metalness: 1,
      roughness: 0.3,
      clearcoat: 0.6,
      clearcoatRoughness: 0.18,
      transparent: true,
    });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uniforms.current.uTime;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\nuniform float uTime;\n${NOISE}`)
        .replace(
          "#include <beginnormal_vertex>",
          /* glsl */ `
          // Normal from finite differences on the displaced surface, so lighting follows the folds.
          vec3 p0 = displaced(position, uTime);
          vec3 tng = normalize(cross(normal, abs(normal.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
          vec3 btn = cross(normal, tng);
          float e = 0.01;
          vec3 pT = displaced(position + tng * e, uTime);
          vec3 pB = displaced(position + btn * e, uTime);
          vec3 objectNormal = normalize(cross(pT - p0, pB - p0));
          #ifdef USE_TANGENT
            vec3 objectTangent = vec3(tangent.xyz);
          #endif`,
        )
        .replace("#include <begin_vertex>", "vec3 transformed = p0;");
    };
    return m;
  }, []);

  const geometry = useMemo(() => new THREE.IcosahedronGeometry(1, detail), [detail]);
  const ringGeo = useMemo(() => new THREE.TorusGeometry(1.62, 0.011, 12, 240), []);
  const ringMat = useMemo(
    () => new THREE.MeshPhysicalMaterial({ color: "#c9ced6", metalness: 1, roughness: 0.18, transparent: true }),
    [],
  );

  useEffect(
    () => () => {
      geometry.dispose();
      ringGeo.dispose();
      material.dispose();
      ringMat.dispose();
    },
    [geometry, ringGeo, material, ringMat],
  );

  useFrame((state, dt) => {
    const g = group.current;
    if (!g || !ring.current || !mat.current || !ringMatRef.current) return;
    const t = state.clock.elapsedTime;
    if (!still) uniforms.current.uTime.value = t;
    // Frame-rate independent easing toward the scroll-driven targets; under reduced motion, straight there.
    const k = still ? 1 : 1 - Math.pow(0.0015, dt);
    const tx = core.x * (viewport.width / 2);
    const ty = core.y * (viewport.height / 2);
    g.position.x += (tx - g.position.x) * k;
    g.position.y += (ty - g.position.y) * k;
    const s = core.scale * Math.min(1, viewport.width / 9);
    g.scale.setScalar(g.scale.x + (s - g.scale.x) * k);
    if (!still) {
      g.rotation.y += dt * 0.12;
      g.rotation.x = Math.sin(t * 0.21) * 0.12;
    }
    // The ring: an open tilted orbit that closes flat around the core as liquidity locks.
    const r = core.ring;
    ring.current.rotation.x = THREE.MathUtils.lerp(1.15, Math.PI / 2, r) + (still ? 0 : Math.sin(t * 0.3) * 0.05 * (1 - r));
    ring.current.rotation.y = THREE.MathUtils.lerp(0.35, 0, r);
    ring.current.scale.setScalar(THREE.MathUtils.lerp(1.08, 0.86, r));
    mat.current.opacity = core.opacity;
    ringMatRef.current.opacity = core.opacity;
    g.visible = core.opacity > 0.01;
  });

  return (
    <group ref={group}>
      <mesh geometry={geometry}>
        <primitive object={material} ref={mat} attach="material" />
      </mesh>
      <mesh ref={ring} geometry={ringGeo}>
        <primitive object={ringMat} ref={ringMatRef} attach="material" />
      </mesh>
    </group>
  );
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children; // no WebGL: the atmosphere still carries the page
  }
}

/** Fixed full-viewport stage for the Core on the landing page. Pointer events pass through. */
/** Compiles every shader in the scene off the main thread (KHR_parallel_shader_compile) before the first frame,
 * so the Core never stalls scrolling or input with a synchronous compile. */
function Warm({ onReady }: { onReady: () => void }) {
  const { gl, scene, camera, invalidate } = useThree();
  useEffect(() => {
    let on = true;
    const done = () => {
      if (!on) return;
      onReady();
      invalidate();
    };
    gl.compileAsync(scene, camera).then(done, done);
    return () => {
      on = false;
    };
  }, [gl, scene, camera, invalidate, onReady]);
  return null;
}

export default function MopsyCore() {
  const mobile = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
  const still = prefersReducedMotion();
  // Building the geometry and compiling the shaders takes a few hundred ms of main thread: start it once the
  // page is idle, after first paint and the intro, so it never blocks loading or the first interactions.
  const [ready, setReady] = useState(false);
  const [compiled, setCompiled] = useState(false);
  const onCompiled = useCallback(() => setCompiled(true), []);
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
          // R3F sets pointer-events: auto on its own container, which would override the wrapper's none and make the
          // full-viewport stage swallow clicks meant for the footer; the Core takes no pointer input.
          style={{ pointerEvents: "none" }}
          // Reduced motion: the scene is static, so render only when R3F is told something changed (mount, resize).
          frameloop={!compiled ? "never" : still ? "demand" : "always"}
          dpr={mobile ? [1, 1.25] : [1, 1.75]}
          camera={{ position: [0, 0, 6], fov: 35 }}
          gl={{ antialias: !mobile, alpha: true, powerPreference: "high-performance" }}
          onCreated={({ gl }) => {
            gl.toneMapping = THREE.ACESFilmicToneMapping;
            gl.toneMappingExposure = 1.05;
          }}
        >
          <StudioEnvironment />
          {/* Icosphere detail n has 60·n² vertices, each running 6 noise evaluations: 40 ≈ 98k on desktop, 28 on phones. */}
          <Core detail={mobile ? 28 : 40} still={still} />
          <Warm onReady={onCompiled} />
        </Canvas>
      </Boundary>
    </div>
  );
}
