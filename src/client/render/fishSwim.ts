import * as THREE from 'three';
import { finishSurface } from './marineMaterials.ts';

/**
 * Swimming for fish GLBs, bent on the GPU: a wave runs from the shoulders to the tail, so the
 * models need no bones and every fish of a species can share its buffers and materials.
 * Lengths are in model units (nose along +Z), before the fish is scaled.
 */
export interface FishSwimStyle {
  /** Sideways sweep of the tail. */
  sway: number;
  /** Up-and-down sweep of the tail (whales). */
  heave: number;
  /** Wing beat, growing towards the tips (rays). */
  wing: number;
  /** Radians of wave per unit of body length. */
  wave: number;
  /** Beats, in radians per second. */
  rate: number;
  /** Where the bend starts, and how far behind that it reaches full strength. */
  from: number;
  reach: number;
}

const STANDARD: FishSwimStyle = { sway: 0.17, heave: 0, wing: 0, wave: 2.1, rate: 8.5, from: 0.25, reach: 1.45 };

const SWIM_STYLES: Readonly<Record<string, FishSwimStyle>> = {
  'entity:fish:darter': { ...STANDARD, rate: 11 },
  'entity:fish:mutant': STANDARD,
  // Round, stiff bodies: only the tail end wags.
  'entity:fish:puffer': { ...STANDARD, sway: 0.13, from: -0.35, reach: 0.8, rate: 12 },
  'entity:fish:mine_puffer': { ...STANDARD, sway: 0.13, from: -0.5, reach: 0.65, rate: 11 },
  // The can does not bend; the tuna's tail sticks out behind it.
  'entity:fish:armor': { ...STANDARD, sway: 0.2, from: -0.4, reach: 1, rate: 10 },
  'entity:fish:shark': { ...STANDARD, sway: 0.2, rate: 7 },
  'entity:fish:storm_eel': { ...STANDARD, sway: 0.27, wave: 3.2, from: 0.9, reach: 2.2, rate: 6.5 },
  'entity:fish:fog_angler': { ...STANDARD, sway: 0.16, from: -0.1, reach: 1.2, rate: 6.5 },
  'entity:fish:chainsaw_sawfish': { ...STANDARD, sway: 0.24, reach: 1.9, rate: 6.5 },
  'entity:fish:acid_archerfish': { ...STANDARD, rate: 9 },
  'entity:fish:storm_manta': { sway: 0.16, heave: 0.05, wing: 0.15, wave: 1.5, rate: 3.1, from: -0.4, reach: 1.8 },
  'entity:fish:vortex_swordfish': { ...STANDARD, sway: 0.1, reach: 1.7, rate: 9 },
  'entity:fish:frost_hail_whale': { sway: 0, heave: 0.24, wing: 0, wave: 1.1, rate: 2.4, from: -0.2, reach: 1.7 },
  'entity:shark:sea': { ...STANDARD, sway: 0.24, wave: 1.5, reach: 2.2, rate: 6.5 }
};

/** Phase shift per metre of world position, so neighbours do not beat in unison. */
const PHASE_PER_METRE = 0.35;

/** Seconds, shared by every swimming material; the scene renderer advances it once per frame. */
export const swimClock = { value: 0 };

export function getFishSwimStyle(assetKey: string | undefined): FishSwimStyle | null {
  return (assetKey && SWIM_STYLES[assetKey]) || null;
}

/** Sideways offset the shader gives a cloned (not instanced) fish at model depth `z`. */
export function swimSwayAt(style: FishSwimStyle, z: number, worldX: number, worldZ: number): number {
  const run = Math.min(1.3, Math.max(0, (style.from - z) / style.reach));
  const phase = swimClock.value * style.rate + (worldX + worldZ) * PHASE_PER_METRE;
  return Math.sin(phase + z * style.wave) * run * run * style.sway;
}

/**
 * Adds the swim bend to a finished entity material. Instanced fish carry their own beat and hit
 * flash in the `fishAnim` attribute; cloned ones run on the shared clock.
 */
export function addSwim(mat: THREE.Material, style: FishSwimStyle): void {
  const finish = mat.onBeforeCompile.bind(mat);
  const baseKey = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => baseKey + '|cww-swim-1';
  mat.onBeforeCompile = (shader, renderer) => {
    finish(shader, renderer);
    shader.uniforms.swimClock = swimClock;
    shader.uniforms.swimAmp = { value: new THREE.Vector4(style.sway, style.heave, style.wing, style.wave) };
    shader.uniforms.swimRun = { value: new THREE.Vector3(style.from, 1 / style.reach, style.rate) };
    shader.vertexShader = `
      uniform float swimClock;
      uniform vec4 swimAmp;
      uniform vec3 swimRun;
      varying float vFishFlash;
      #ifdef USE_INSTANCING
        attribute vec2 fishAnim;
      #endif
    ` + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      #ifdef USE_INSTANCING
        float swimPhase = fishAnim.x;
        vFishFlash = fishAnim.y;
      #else
        float swimPhase = swimClock * swimRun.z + (modelMatrix[3].x + modelMatrix[3].z) * ${PHASE_PER_METRE};
        vFishFlash = 0.0;
      #endif
      float swimBend = clamp((swimRun.x - position.z) * swimRun.y, 0.0, 1.3);
      float swimBeat = sin(swimPhase + position.z * swimAmp.w) * swimBend * swimBend;
      float swimSpan = abs(position.x);
      transformed.x += swimBeat * swimAmp.x;
      transformed.y += swimBeat * swimAmp.y + sin(swimPhase - swimSpan * 1.3) * swimSpan * sqrt(swimSpan) * swimAmp.z;
    `);
    shader.fragmentShader = 'varying float vFishFlash;\n' + shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0), vFishFlash);`
    );
  };
}

/**
 * Tiny stand-ins that make the renderer compile the fish shaders in the lobby instead of on the
 * frame the first fish shows up: instanced for the raid schools, plain for the cloned elites.
 */
export function createFishWarmupProbes(noise: THREE.Texture): THREE.Mesh[] {
  const plain = new THREE.PlaneGeometry(0.01, 0.01);
  plain.setAttribute('fishAnim', new THREE.InstancedBufferAttribute(new Float32Array(2), 2));
  const coloured = plain.clone();
  coloured.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(16).fill(1), 4));
  // Same switches as the exports (RGBA vertex colours, two-sided except glass), or the program
  // compiled here is not the one the fish use.
  const painted = { map: noise, vertexColors: true, side: THREE.DoubleSide };
  const variants: Array<[THREE.BufferGeometry, THREE.MeshStandardMaterialParameters, 'skin' | 'hull' | 'glass' | null]> = [
    [coloured, painted, 'skin'],
    [coloured, painted, 'hull'],
    [plain, { transparent: true, depthWrite: false }, 'glass'],
    [plain, { emissive: 0xffffff, side: THREE.DoubleSide }, null]
  ];
  const probes: THREE.Mesh[] = [];
  for (const [geo, params, finish] of variants) {
    for (const instanced of [true, false]) {
      const mat = new THREE.MeshStandardMaterial(params);
      if (finish) finishSurface(mat, noise, finish);
      addSwim(mat, STANDARD);
      const mesh = instanced ? new THREE.InstancedMesh(geo, mat, 1) : new THREE.Mesh(geo, mat);
      if (mesh instanceof THREE.InstancedMesh) mesh.setMatrixAt(0, new THREE.Matrix4());
      mesh.frustumCulled = false;
      probes.push(mesh);
    }
  }
  return probes;
}
