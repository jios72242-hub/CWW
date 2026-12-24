import * as THREE from 'three';
import { LAMP_VARIETIES, type LampVariety } from '../../shared/config/lamps.ts';

/**
 * Glowing jellyfish lamp, five varieties out of one GLB. Everything soft moves on the GPU: the bell
 * squeezes, the tentacles follow later the further down they hang, bubbles rise and the light
 * breathes with the squeeze. Lamps of one variety share their materials and buffers, and no lamp
 * owns a real light: the glow is a sheet behind the float and a tint on the deck below.
 *
 * Looks only: which varieties can be built is up to the shared lamp config.
 */
export { LAMP_VARIETIES, type LampVariety };

interface LampStyle {
  /** Body of the jellyfish, its heart and strands, and the light it throws. */
  body: number;
  heart: number;
  light: number;
  /** Strength of the glow at night. */
  glow: number;
  /** Seconds per squeeze. */
  period: number;
  /** Stretch of float and creature: sideways, upwards. */
  vessel: readonly [number, number];
  /** Marks on the bell: four-leaf heart, radial lines, spots. */
  marks: readonly [number, number, number];
  /** Opacity of the translucent shade, if it has one. */
  veil: number;
  /** Halo width and height in metres. */
  halo: readonly [number, number];
}

export const LAMP_STYLES: Readonly<Record<LampVariety, LampStyle>> = {
  moon: { body: 0xcfe4f7, heart: 0xffffff, light: 0xdce9ff, glow: 1, period: 4.2, vessel: [1, 1], marks: [1, 0.35, 0], veil: 0.3, halo: [1.25, 1.15] },
  aurora: { body: 0x4fe0c4, heart: 0xb6ffe6, light: 0x52f0d0, glow: 0.95, period: 3.6, vessel: [1, 1], marks: [0.25, 1, 0], veil: 0, halo: [1.3, 1.2] },
  nebula: { body: 0x7d74f2, heart: 0xe2c8ff, light: 0x8f83ff, glow: 0.95, period: 4.8, vessel: [0.94, 0.94], marks: [0.2, 0.25, 1], veil: 0, halo: [1.25, 1.2] },
  sun: { body: 0xffb347, heart: 0xfff0bd, light: 0xffb85a, glow: 1, period: 3.9, vessel: [0.94, 0.92], marks: [0.6, 0.7, 0], veil: 0.52, halo: [1.7, 1.0] },
  abyss: { body: 0xb3202c, heart: 0xff7a5c, light: 0xe0362f, glow: 0.8, period: 5.6, vessel: [0.76, 1.28], marks: [0, 0.9, 0.35], veil: 0, halo: [0.9, 1.3] }
};

/** Shared by every lamp; the scene that shows them advances both once per frame. */
export const lampClock = { value: 0 };
export const lampNight = { value: 0 };
/** Off in the smooth quality: only outline, creature and glow stay. */
export const lampFx = { detail: true };

/** Neighbours do not breathe in unison. Small enough that the swing never shows in the rhythm. */
const PHASE_PER_METRE = 0.21;
/** Metres of deck a lamp lights around its foot. */
const POOL_RADIUS = 1.9;
/** How long the tip of a tentacle trails behind the bell, in squeezes. */
const TRAIL = 0.24;

/** 0 relaxed .. 1 squeezed: a quick pull and a slow release. `t` counts squeezes. */
export function lampBeat(t: number): number {
  const f = t - Math.floor(t);
  const ease = (a: number, b: number) => {
    const x = Math.min(1, Math.max(0, (f - a) / (b - a)));
    return x * x * (3 - 2 * x);
  };
  return ease(0, 0.2) * (1 - ease(0.2, 0.92));
}

/** Squeezes since the clock started, for a lamp at this place. */
export function lampPhase(variety: LampVariety, worldX: number, worldZ: number): number {
  return lampClock.value / LAMP_STYLES[variety].period + (worldX + worldZ) * PHASE_PER_METRE;
}

const GLSL = `
  uniform float lampTime, lampDark;
  float lampBeat(float t) { t = fract(t); return smoothstep(0.0, 0.2, t) * (1.0 - smoothstep(0.2, 0.92, t)); }
`;
const VERTEX = `
  uniform float lampRate;
  varying float vBeat;
  varying vec2 vLampUv;
  varying vec3 vLampN, vLampV;
  float lampSqueeze() {
    #ifdef USE_INSTANCING
      vec4 at = modelMatrix * instanceMatrix[3];
    #else
      vec4 at = modelMatrix[3];
    #endif
    return lampTime * lampRate + (at.x + at.z) * ${PHASE_PER_METRE};
  }
`;

type Part = 'globe' | 'bell' | 'fringe' | 'bubble' | 'shell' | 'line' | 'halo' | 'pool';

// Lengths below are metres in the vessel frame of the GLB, which exports the same numbers; a test compares them.
export const RIM = -0.388;
export const BELL_TOP = -0.183;

const MOVE: Record<Part, string> = {
  globe: '', shell: '', line: '', pool: '', halo: '',
  bell: `
    float k = clamp((${BELL_TOP} - position.y) / ${(BELL_TOP - RIM).toFixed(3)}, 0.0, 1.2);
    transformed.xz *= 1.0 + (0.07 - 0.34 * vBeat) * k * k;
    transformed.y += 0.045 * lampBeat(at - 0.10) - 0.028 * vBeat * k;`,
  fringe: `
    float late = lampBeat(at - vLampUv.y * ${TRAIL});
    float d = vLampUv.y, side = vLampUv.x * 40.0;
    float rim = step(vLampUv.x, 0.5);
    transformed.xz *= 1.0 + mix(0.05, 0.07, rim) - mix(0.10, 0.34, rim) * late * (1.0 - 0.35 * d);
    transformed.xz += vec2(sin(at * 5.0 - d * 4.2 + side), cos(at * 4.1 - d * 3.7 + side * 1.7)) * 0.022 * d;
    transformed.y += 0.045 * lampBeat(at - 0.10 - d * 0.18) - 0.024 * vBeat * rim * (1.0 - d) + d * 0.035 * lampBeat(at - 0.3 - d * 0.2);`,
  bubble: `
    float id = vLampUv.x, run = fract(lampTime * (0.10 + 0.05 * fract(id * 7.3)) + id * 3.7);
    float turn = id * 31.4 + run * 2.4, wide = (0.10 + 0.16 * fract(id * 5.1)) * sin(3.14159 * min(1.0, run * 0.8 + 0.12));
    transformed *= smoothstep(0.0, 0.12, run) * (1.0 - smoothstep(0.86, 1.0, run)) * (0.7 + 0.5 * run);
    transformed += vec3(sin(turn) * wide, -0.70 + 0.63 * run, cos(turn) * wide);`
};

const PAINT: Record<Part, string> = {
  // Thin at the middle, a bright edge, a faint fill of the creature's own light.
  globe: `
    float edge = pow(1.0 - abs(dot(normalize(vLampN), normalize(vLampV))), 2.6);
    float spark = smoothstep(0.93, 0.985, dot(normalize(vLampN), normalize(vec3(-0.45, 0.62, 0.64))));
    vec3 c = mix(mix(vec3(0.80, 0.93, 0.95), lampBody, 0.35), lampLight, lampDark * 0.75);
    diffuseColor = vec4(c + spark * 0.5, 0.07 + 0.62 * edge + 0.55 * spark * (1.0 - 0.5 * lampDark) + lampDark * 0.26 * breath);`,
  bell: `
    float v = vLampUv.y, a = vLampUv.x * 6.28318;
    float inner = step(1.03, v), edge = pow(1.0 - abs(dot(normalize(vLampN), normalize(vLampV))), 1.6);
    float petal = mod(a + 0.7854, 1.5708) - 0.7854;
    float leaf = smoothstep(0.05, 0.022, abs(length(vec2(v * cos(petal) - 0.31, v * sin(petal))) - 0.125));
    float lines = pow(abs(cos(a * 6.0)), 18.0) * smoothstep(0.25, 0.95, v);
    float spots = smoothstep(0.30, 0.12, length(fract(vec2(a * 2.55, v * 4.4 + 0.5 * floor(mod(a * 2.55, 2.0)))) - 0.5));
    float mark = clamp(leaf * lampMarks.x + lines * lampMarks.y + spots * lampMarks.z, 0.0, 1.0) * (1.0 - inner);
    float rim = smoothstep(0.86, 1.0, v) * (1.0 - smoothstep(1.02, 1.12, v));
    vec3 c = mix(lampBody, lampHeart, clamp(mark * 0.9 + rim * 0.55 + edge * 0.35 + inner * 0.25, 0.0, 1.0));
    diffuseColor = vec4(mix(c, lampHeart, 0.30 * lampDark) * (0.86 + (0.20 + 0.60 * lampDark) * breath), clamp(0.40 + 0.40 * edge + 0.45 * mark + 0.40 * rim - 0.16 * inner, 0.0, 0.96));`,
  fringe: `
    float d = vLampUv.y, arm = step(0.5, vLampUv.x);
    vec3 c = mix(lampHeart, lampBody, 0.25 + 0.55 * d);
    diffuseColor = vec4(c * (0.88 + (0.15 + 0.45 * lampDark) * breath), mix(0.85, 0.62, arm) * (1.0 - 0.55 * d));`,
  bubble: `
    float edge = pow(1.0 - abs(dot(normalize(vLampN), normalize(vLampV))), 1.2);
    diffuseColor = vec4(mix(vec3(0.92, 1.0, 1.0), lampLight, 0.35 * lampDark), 0.30 + 0.60 * edge);`,
  shell: `
    float edge = pow(1.0 - abs(dot(normalize(vLampN), normalize(vLampV))), 1.5);
    vec3 day = mix(vec3(0.97, 0.94, 0.86), lampBody, 0.22);
    diffuseColor = vec4(mix(day, lampLight * (0.72 + 0.38 * breath), lampDark * 0.85), lampVeil + 0.34 * edge);`,
  line: `
    diffuseColor = vec4(mix(mix(lampBody, lampHeart, 0.45) * 0.9, mix(lampLight, lampHeart, 0.55) * (0.82 + 0.34 * breath), lampDark), 1.0);`,
  // Both sheets only add light, so by day they are simply not drawn.
  halo: `
    float r = length(vLampUv * 2.0 - 1.0);
    float fall = pow(max(0.0, 1.0 - r), 3.0);
    fall /= 1.0 + 2.6 * fall;   // level in the middle, or it would wash out the creature in front
    diffuseColor = vec4(lampLight * fall * 0.95 * lampGlow * lampDark * (0.70 + 0.45 * breath), 1.0);`,
  pool: `
    float r = length(vLampUv * 2.0 - 1.0);
    float fall = pow(max(0.0, 1.0 - r * r), 3.0);
    diffuseColor = vec4(lampLight * fall * 0.75 * lampGlow * lampDark * (0.72 + 0.42 * breath), 1.0);`
};

function makePart(part: Part, variety: LampVariety): THREE.MeshBasicMaterial {
  const style = LAMP_STYLES[variety];
  const adds = part === 'halo' || part === 'pool';
  const mat = new THREE.MeshBasicMaterial({
    name: `mat_lamp_${part}`, transparent: part !== 'line', depthWrite: part === 'line', fog: !adds,
    side: part === 'fringe' || part === 'shell' || part === 'bell' ? THREE.DoubleSide : THREE.FrontSide
  });
  // Three would draw glass twice, back then front. These sheets are thin enough to go without.
  mat.forceSinglePass = true;
  if (adds) {
    // Halo: plain addition. Pool: the deck brightens by its own colour, like a lit surface. Neither touches the canvas alpha.
    mat.blending = THREE.CustomBlending;
    mat.blendSrc = part === 'pool' ? THREE.DstColorFactor : THREE.OneFactor;
    mat.blendDst = THREE.OneFactor;
    mat.blendSrcAlpha = THREE.ZeroFactor;
    mat.blendDstAlpha = THREE.OneFactor;
  }
  mat.userData.sharedMat = true;
  mat.userData.noOutline = true;
  // Drawn through the part batcher: the shader reads its place from the instance matrix.
  mat.userData.batchable = true;
  const uniforms = {
    lampTime: lampClock, lampDark: lampNight,
    lampRate: { value: 1 / style.period }, lampGlow: { value: style.glow },
    lampBody: { value: new THREE.Color(style.body) }, lampHeart: { value: new THREE.Color(style.heart) }, lampLight: { value: new THREE.Color(style.light) },
    lampVeil: { value: style.veil }, lampMarks: { value: new THREE.Vector3(...style.marks) }, lampHalo: { value: new THREE.Vector2(...style.halo) }
  };
  mat.customProgramCacheKey = () => `jelly-lamp-${part}-2`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'uniform vec2 lampHalo;\n' + GLSL + VERTEX + shader.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float at = lampSqueeze();
        vBeat = lampBeat(at);
        vLampUv = uv;
        ${MOVE[part]}`)
      .replace('#include <project_vertex>', part === 'halo'
        // Faces the camera and stays behind the float, so it outlines the lamp instead of veiling it.
        ? `mat4 toView = modelViewMatrix;
          #ifdef USE_INSTANCING
            toView = toView * instanceMatrix;
          #endif
          vec4 mvPosition = toView * vec4(0.0, 0.0, 0.0, 1.0);
          float size = length(toView[0].xyz);
          mvPosition.xy += position.xy * lampHalo * size;
          mvPosition.z -= 0.45 * size;
          gl_Position = projectionMatrix * mvPosition;`
        : `#include <project_vertex>
          vLampN = normal;
          #ifdef USE_INSTANCING
            vLampN = mat3(instanceMatrix) * vLampN;
          #endif
          vLampN = normalMatrix * vLampN;
          vLampV = -mvPosition.xyz;`);
    shader.fragmentShader = `
      uniform vec3 lampBody, lampHeart, lampLight, lampMarks;
      uniform float lampGlow, lampVeil;
      varying float vBeat;
      varying vec2 vLampUv;
      varying vec3 vLampN, vLampV;
    ` + GLSL + shader.fragmentShader.replace('#include <color_fragment>', `
      float breath = 1.0 - 0.55 * vBeat;
      ${PAINT[part]}`);
  };
  return mat;
}

const materials = new Map<string, THREE.MeshBasicMaterial>();
/** One material per part and variety, however many lamps there are. */
export function lampMaterial(part: Part, variety: LampVariety): THREE.MeshBasicMaterial {
  const key = `${part}:${variety}`;
  let mat = materials.get(key);
  if (!mat) materials.set(key, (mat = makePart(part, variety)));
  return mat;
}

/** Back to front, for sheets that share one centre and cannot be sorted by distance. */
const ORDER: Partial<Record<Part, number>> = { pool: 1, halo: 1, fringe: 2, bell: 3, bubble: 4, globe: 5, shell: 6 };

/** Radius that really gets drawn around the origin of a part, in its own units. */
const REACH: Partial<Record<Part, number>> = { halo: 2.4, bubble: 0.85 };

/** Turns a clone of the shared GLB into one variety: other shades go, its own materials come in. */
export function bindJellyLamp(mesh: THREE.Object3D, variety: LampVariety) {
  if (mesh.userData.lampRevision !== 1) return undefined;
  const others: THREE.Object3D[] = [];
  mesh.traverse((o) => {
    const kind = /^(?:shade|shell|line)_(\w+)$/.exec(o.name)?.[1];
    if ((kind && kind !== variety) || (o.name === 'tassel' && variety !== 'nebula')) others.push(o);
  });
  for (const o of others) o.removeFromParent();
  mesh.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const name = (o.material as THREE.Material).name;
    if (!name.startsWith('mat_lamp_')) return;
    const part = (name === 'mat_lamp_glass' ? 'globe' : name.slice(9)) as Part;
    o.material = lampMaterial(part, variety);
    o.renderOrder = ORDER[part] ?? 0;
    o.castShadow = o.receiveShadow = false;
    // The shader moves these beyond their stored bounds.
    const reach = REACH[part];
    if (reach) o.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), reach);
  });
  const node = (name: string) => mesh.getObjectByName(name);
  const swing = node('swing');
  const vessel = node('vessel');
  const pool = node('pool');
  if (!swing || !vessel || !pool) return undefined;
  const [wide, tall] = LAMP_STYLES[variety].vessel;
  vessel.scale.set(wide, tall, wide);
  // Stored small so the file keeps to its tile; the light itself reaches further.
  pool.scale.setScalar(POOL_RADIUS);
  return { variety, swing, vessel, tassel: node('tassel'), fringe: node('fringe'), bubbles: node('bubbles'), halo: node('halo'), pool, sway: 0, trail: { x: 0, z: 0 } };
}

export type JellyLampRig = NonNullable<ReturnType<typeof bindJellyLamp>>;

export interface LampSignals {
  /** 0 calm .. 1 storm. */
  wind: number;
  /** Close enough for tentacles and bubbles. */
  near: boolean;
  /** False while it is under construction: no light yet. */
  on?: boolean;
}

/** Per lamp and frame: the float swings on its rope, the tassel follows. Everything else runs on the GPU. */
export function syncJellyLamp(rig: JellyLampRig, s: LampSignals, worldX: number, worldZ: number, dt: number): void {
  const p = (worldX * 1.7 + worldZ * 2.3) % 6.283;
  const reach = 0.028 + 0.105 * s.wind;
  // Added up per frame, so a change of wind changes the pace and never the position.
  rig.sway += dt * (1 + 0.5 * s.wind);
  const t = rig.sway;
  // Mostly sideways: the post stands behind the lamp. The Blender script checks that no shade reaches it.
  const x = reach * 0.55 * Math.sin(t * 1.02 + p * 1.6 + 1);
  const z = reach * (Math.sin(t * 1.25 + p) + 0.35 * Math.sin(t * 2.1 + p * 2)) + 0.04 * s.wind;
  rig.swing.rotation.set(x, 0, z);
  if (rig.tassel) {
    const k = 1 - Math.exp(-2.6 * dt);
    rig.trail.x += (x - rig.trail.x) * k;
    rig.trail.z += (z - rig.trail.z) * k;
    // Hangs towards the vertical, late.
    rig.tassel.rotation.set(-x + (rig.trail.x - x) * 1.6, 0, -z + (rig.trail.z - z) * 1.6);
  }
  const fine = lampFx.detail && s.near;
  if (rig.fringe) rig.fringe.visible = fine;
  if (rig.bubbles) rig.bubbles.visible = fine;
  const lit = lampNight.value > 0.02 && s.on !== false;
  if (rig.halo) rig.halo.visible = lit;
  rig.pool.visible = lit;
}
