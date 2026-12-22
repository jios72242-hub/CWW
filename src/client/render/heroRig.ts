import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { markSharedGeometry } from './geometryOwnership.ts';
import type { MaterialKit } from './proceduralTextures.ts';

/**
 * Skinned protagonist (`entity:player:orange_diver`), modelled in Blender.
 *
 * The GLB holds one skeleton and two skinned primitives: `heroBody` (vertex colours, its unused
 * u coordinate stores the ink-outline weight) and `heroLens` (painted dive-mask glass). Every bone
 * rests axis-aligned (+Y up, +Z forward), so poses are plain Euler angles on the bones, the same
 * convention the six rigid pivots of the other avatars use.
 */

const HERO_BONES = [
  'bodyGroup',
  'spine',
  'headGroup',
  'blink',
  'mask',
  'satchel',
  'leftArmPivot',
  'leftForearm',
  'leftHand',
  'rightArmPivot',
  'rightForearm',
  'rightHand',
  'leftLegPivot',
  'leftShin',
  'leftFoot',
  'rightLegPivot',
  'rightShin',
  'rightFoot'
] as const;

type HeroBone = (typeof HERO_BONES)[number];

const OUTLINE_THICKNESS = 0.0075;
const THIGH_LEN = 0.35;
const SHIN_LEN = 0.33;
const LEG_REST = THIGH_LEN + SHIN_LEN;
/** Deck speed is 7.5 m/s (more when sprinting); beyond this the legs would only blur. */
const MAX_MOVE = 1.75;
/** Forehead -> eyes swing of the dive mask around the head centre. */
const MASK_DOWN_ANGLE = 0.6;

export interface HeroPoseInput {
  animTime: number;
  speed: number;
  inRaid: boolean;
  inBoat: boolean;
  submerged: boolean;
}

interface HeroWeights {
  ground: number;
  helm: number;
  tread: number;
  swim: number;
}

export interface HeroInstance {
  armature: THREE.Object3D;
  bones: Record<HeroBone, THREE.Bone>;
  hipsRestY: number;
  /** Smoothed state, advanced from `animTime` deltas so pausing the game freezes the pose. */
  lastTime: number;
  phase: number;
  move: number;
  maskDown: number;
  weights: HeroWeights;
  /** Soft disc under the feet, hidden while there is no ground to stand on. */
  contactShadow: THREE.Object3D | null;
}

export function isHeroTemplate(root: THREE.Object3D): boolean {
  const body = root.getObjectByName('heroBody');
  return !!body && (body as THREE.SkinnedMesh).isSkinnedMesh === true;
}

/** Position-only ink shell; normals are averaged across hard edges so the shell never tears. */
function buildInkGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = src.getAttribute('position');
  const nrm = src.getAttribute('normal');
  const ink = src.getAttribute('uv');
  const count = pos.count;
  const sums = new Map<string, [number, number, number]>();
  const keys: string[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const key = `${Math.round(pos.getX(i) * 4000)},${Math.round(pos.getY(i) * 4000)},${Math.round(pos.getZ(i) * 4000)}`;
    keys[i] = key;
    const acc = sums.get(key);
    if (acc) {
      acc[0] += nrm.getX(i);
      acc[1] += nrm.getY(i);
      acc[2] += nrm.getZ(i);
    } else {
      sums.set(key, [nrm.getX(i), nrm.getY(i), nrm.getZ(i)]);
    }
  }
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const n = sums.get(keys[i])!;
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    const t = (OUTLINE_THICKNESS * (ink ? ink.getX(i) : 1)) / len;
    out[i * 3] = pos.getX(i) + n[0] * t;
    out[i * 3 + 1] = pos.getY(i) + n[1] * t;
    out[i * 3 + 2] = pos.getZ(i) + n[2] * t;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
  geo.setAttribute('skinIndex', src.getAttribute('skinIndex'));
  geo.setAttribute('skinWeight', src.getAttribute('skinWeight'));
  // Eyes, badges and piping carry weight 0: leave them out of the shell altogether.
  const index = src.getIndex();
  if (index) {
    const kept: number[] = [];
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      const b = index.getX(i + 1);
      const c = index.getX(i + 2);
      if (!ink || ink.getX(a) + ink.getX(b) + ink.getX(c) > 1.5) kept.push(a, b, c);
    }
    geo.setIndex(kept);
  }
  return geo;
}

/** Cel shading plus a thin sky rim that lifts the hero off the busy deck. */
function makeHeroMaterial(params: THREE.MeshToonMaterialParameters): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial(params);
  mat.customProgramCacheKey = () => 'cww-hero-toon-1';
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      float heroRim = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
      vec3 heroUp = inverseTransformDirection(normal, viewMatrix);
      outgoingLight += diffuseColor.rgb * vec3(0.72, 0.86, 1.0) *
        smoothstep(0.62, 0.78, heroRim) * smoothstep(-0.25, 0.55, heroUp.y) * 0.42;
      #include <opaque_fragment>`
    );
  };
  return mat;
}

/**
 * Finishes a freshly loaded hero template: swaps the export materials for cel shading, adds the
 * ink shell and flags everything as shared. Returns the materials/textures the loader now owns.
 */
export function prepareHeroTemplate(
  root: THREE.Object3D,
  kit: MaterialKit
): { materials: THREE.Material[]; textures: THREE.Texture[] } {
  const body = root.getObjectByName('heroBody') as THREE.SkinnedMesh;
  const lens = root.getObjectByName('heroLens') as THREE.SkinnedMesh | undefined;
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const bounds = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.5);

  const adopt = (mesh: THREE.SkinnedMesh, mat: THREE.Material, name: string): void => {
    mat.name = name;
    mat.userData.sharedMat = true;
    materials.push(mat);
    const old = mesh.material as THREE.Material;
    mesh.material = mat;
    if (old && old !== mat) old.dispose();
  };

  const inkGeo = buildInkGeometry(body.geometry);
  body.geometry.deleteAttribute('uv');
  adopt(body, makeHeroMaterial({ vertexColors: true, gradientMap: kit.toonGradient }), 'mat_hero_body');

  if (lens) {
    const map = (lens.material as THREE.MeshStandardMaterial).map ?? null;
    if (map) textures.push(map);
    adopt(lens, makeHeroMaterial({ map, gradientMap: kit.toonGradient }), 'mat_hero_lens');
  }

  const inkMat = new THREE.MeshBasicMaterial({ color: kit.outlineMat.color, side: THREE.BackSide });
  inkMat.name = 'mat_hero_ink';
  inkMat.userData.sharedMat = true;
  materials.push(inkMat);
  const ink = new THREE.SkinnedMesh(inkGeo, inkMat);
  ink.name = 'heroInk';
  ink.userData.isOutline = true;
  ink.bind(body.skeleton, body.bindMatrix);
  body.parent!.add(ink);

  for (const mesh of [body, lens, ink]) {
    if (!mesh) continue;
    markSharedGeometry(mesh.geometry);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.boundingSphere = bounds.clone();
  }
  return { materials, textures };
}

/** Off-screen stand-in that compiles the hero's skinned shaders during the lobby warm-up. */
export function createHeroWarmupProbe(kit: MaterialKit, map: THREE.Texture): THREE.SkinnedMesh[] {
  const geo = new THREE.PlaneGeometry(0.01, 0.01);
  const count = geo.getAttribute('position').count;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(count * 4), 4));
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) weights[i * 4] = 1;
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  const bone = new THREE.Bone();
  const skeleton = new THREE.Skeleton([bone]);
  return [
    makeHeroMaterial({ vertexColors: true, gradientMap: kit.toonGradient }),
    makeHeroMaterial({ map, gradientMap: kit.toonGradient }),
    new THREE.MeshBasicMaterial({ color: kit.outlineMat.color, side: THREE.BackSide })
  ].map((mat) => {
    const mesh = new THREE.SkinnedMesh(geo, mat);
    mesh.bind(skeleton, new THREE.Matrix4());
    mesh.frustumCulled = false;
    return mesh;
  });
}

/** New posable hero sharing the template's geometry and materials; all meshes use one skeleton. */
export function instantiateHero(template: THREE.Object3D): HeroInstance | null {
  const root = cloneSkinned(template);
  const armature = root.getObjectByName('heroRig') ?? root;
  const body = root.getObjectByName('heroBody') as THREE.SkinnedMesh | undefined;
  if (!body?.isSkinnedMesh) return null;
  const bones = {} as Record<HeroBone, THREE.Bone>;
  for (const name of HERO_BONES) {
    const bone = body.skeleton.getBoneByName(name);
    if (!bone) return null;
    bones[name] = bone;
  }
  root.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh && mesh !== body) mesh.bind(body.skeleton, mesh.bindMatrix);
  });
  bones.blink.scale.y = 0.001;
  armature.removeFromParent();
  return {
    armature,
    bones,
    hipsRestY: bones.bodyGroup.position.y,
    lastTime: Number.NaN,
    phase: 0,
    move: 0,
    maskDown: 0,
    weights: { ground: 1, helm: 0, tread: 0, swim: 0 },
    contactShadow: null
  };
}

/** Moves a runtime attachment onto a bone while keeping its rest-pose placement. */
export function mountOnBone(
  hero: HeroInstance,
  bone: HeroBone,
  attachment: THREE.Object3D,
  x: number,
  y: number,
  z: number
): void {
  hero.bones[bone].add(attachment);
  attachment.position.set(x, y, z);
}

// ---------------------------------------------------------------- posing

type Pose = Float32Array;
const IDX = Object.fromEntries(HERO_BONES.map((n, i) => [n, i * 3])) as Record<HeroBone, number>;
const ROOT = HERO_BONES.length * 3;
/** Bone Euler angles, then the group's x/y/z offset and x/y/z rotation. */
const POSE_LEN = ROOT + 6;
const scratch: Pose = new Float32Array(POSE_LEN);
const blended: Pose = new Float32Array(POSE_LEN);

function set(p: Pose, bone: HeroBone, x: number, y = 0, z = 0): void {
  const i = IDX[bone];
  p[i] = x;
  p[i + 1] = y;
  p[i + 2] = z;
}

function setRoot(p: Pose, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
  p[ROOT] = x;
  p[ROOT + 1] = y;
  p[ROOT + 2] = z;
  p[ROOT + 3] = rx;
  p[ROOT + 4] = ry;
  p[ROOT + 5] = rz;
}

/** How far a leg reaches below the hip joint, including the pitched foot. */
function legReach(thigh: number, knee: number, foot: number): number {
  const pitch = thigh + knee + foot;
  return (
    THIGH_LEN * Math.cos(thigh) +
    SHIN_LEN * Math.cos(thigh + knee) +
    Math.max(0, Math.sin(pitch)) * 0.15 +
    Math.max(0, -Math.sin(pitch)) * 0.08
  );
}

/** Deck idle blending into a grounded walk and sprint. */
function poseGround(p: Pose, h: HeroInstance, t: number): void {
  const go = Math.min(1, h.move * 1.6);
  const run = THREE.MathUtils.smoothstep(h.move, 0.55, 1.15);
  const idle = 1 - go;
  const ph = h.phase;
  const s = Math.sin(ph);
  const amp = (0.46 + 0.27 * run) * go;

  // Idle: breathing, slow weight shifts and an occasional look around.
  const breathe = Math.sin(t * 1.9) * idle;
  const shift = Math.sin(t * 0.55) * idle;
  const glance = Math.sin(t * 0.43) * Math.sin(t * 0.17 + 1.1);
  const look = Math.sign(glance) * THREE.MathUtils.smoothstep(Math.abs(glance), 0.25, 0.7) * 0.42 * idle;

  const lean = (0.05 + 0.13 * run) * go;
  const legs = [
    ['leftLegPivot', 'leftShin', 'leftFoot', ph, -1],
    ['rightLegPivot', 'rightShin', 'rightFoot', ph + Math.PI, 1]
  ] as const;
  let reach = 0;
  for (const [thighB, shinB, footB, phase, side] of legs) {
    const sn = Math.sin(phase);
    const thigh = -amp * sn - (0.08 + 0.12 * run) * go - lean;
    const swing = Math.pow(Math.max(0, Math.cos(phase + 0.35)), 1.3);
    const knee = (0.10 + 0.08 * run) * go + (0.75 + 0.62 * run) * swing * go + 0.03 * idle;
    // Sole stays flat in stance, peels off behind and lifts its toes before the heel strike.
    const foot = -(thigh + knee + lean) * (1 - swing) * 0.72 * go + 0.34 * Math.max(0, -sn) * go * (0.6 + 0.4 * run) - 0.16 * swing * go - 0.03 * idle;
    set(p, thighB, thigh, 0, side * (0.035 * idle + 0.01) - shift * 0.035);
    set(p, shinB, knee);
    set(p, footB, foot, 0, -side * 0.035 * idle + shift * 0.02);
    reach = Math.max(reach, legReach(thigh + lean, knee, foot));
  }
  const flight = 0.05 * run * go * Math.max(0, -Math.cos(2 * ph + 0.5));

  set(p, 'bodyGroup', lean, 0.10 * s * go, shift * 0.035);
  set(p, 'spine', 0.05 * go + breathe * 0.014, -0.20 * s * go, -shift * 0.055);
  set(p, 'headGroup', -lean * 0.85 - breathe * 0.012, 0.10 * s * go + look, shift * 0.02 + look * -0.12);
  for (const side of [-1, 1] as const) {
    const sw = side < 0 ? s : -s;
    const bend = 0.16 * idle + (0.42 + 0.98 * run) * go;
    set(
      p,
      side < 0 ? 'leftArmPivot' : 'rightArmPivot',
      sw * (0.50 + 0.28 * run) * go + 0.10 * run * go + breathe * 0.012,
      0,
      side * (0.075 + breathe * 0.012 + 0.06 * run * go)
    );
    set(p, side < 0 ? 'leftForearm' : 'rightForearm', -bend + Math.min(0, sw) * 0.35 * go, -side * 0.30 * run * go, 0);
    set(p, side < 0 ? 'leftHand' : 'rightHand', -0.06 * idle, 0, 0);
  }
  set(p, 'satchel', 0.22 * Math.sin(ph * 2 + 0.6) * go - lean, 0, -0.10 * Math.abs(Math.cos(ph)) * go);
  // Walking keeps a sole on the deck; a sprint is airborne between strides instead of sinking.
  const drop = reach - LEG_REST;
  setRoot(p, shift * 0.012, THREE.MathUtils.lerp(drop, Math.max(drop, -0.035), run) + flight, 0);
}

/** Braced on the boat: knees soft, one hand steadying, weapon hand forward. */
function poseHelm(p: Pose, _h: HeroInstance, t: number): void {
  const sway = Math.sin(t * 3.0);
  const slow = Math.sin(t * 1.4);
  const knee = 0.42 + sway * 0.05;
  const thigh = -0.24 - sway * 0.02;
  for (const side of [-1, 1] as const) {
    set(p, side < 0 ? 'leftLegPivot' : 'rightLegPivot', thigh, side * 0.16, side * 0.17);
    set(p, side < 0 ? 'leftShin' : 'rightShin', knee);
    set(p, side < 0 ? 'leftFoot' : 'rightFoot', -(thigh + knee), 0, -side * 0.15);
  }
  set(p, 'bodyGroup', 0, 0, sway * 0.03);
  set(p, 'spine', 0.12, -0.10, -sway * 0.045);
  set(p, 'headGroup', -0.10, slow * 0.16 + 0.06, sway * 0.02);
  set(p, 'leftArmPivot', -0.62 + sway * 0.04, 0, -0.34);
  set(p, 'leftForearm', -0.72, 0.35, 0);
  set(p, 'leftHand', -0.2);
  set(p, 'rightArmPivot', -0.42 + sway * 0.03, 0, 0.16);
  set(p, 'rightForearm', -0.95, 0, 0);
  set(p, 'rightHand', 0);
  set(p, 'satchel', sway * 0.10, 0, sway * 0.06);
  setRoot(p, 0, legReach(thigh, knee, -(thigh + knee)) - LEG_REST, 0, 0, 0, sway * 0.03);
}

/** Upright at the surface: egg-beater legs, sculling arms. */
function poseTread(p: Pose, h: HeroInstance, t: number): void {
  const k = Math.sin(t * 6.4);
  const kc = Math.cos(t * 6.4);
  const scull = Math.sin(t * 4.0);
  const go = Math.min(1, h.move);
  set(p, 'leftLegPivot', -0.42 + k * 0.38, 0, -0.16);
  set(p, 'leftShin', 0.72 + kc * 0.42);
  set(p, 'leftFoot', 0.45);
  set(p, 'rightLegPivot', -0.42 - k * 0.38, 0, 0.16);
  set(p, 'rightShin', 0.72 - kc * 0.42);
  set(p, 'rightFoot', 0.45);
  set(p, 'bodyGroup', 0, k * 0.06, 0);
  set(p, 'spine', 0.06, -k * 0.08, 0);
  set(p, 'headGroup', -0.12 - 0.14 * go, Math.sin(t * 0.9) * 0.18, 0);
  set(p, 'leftArmPivot', -0.55, 0, -0.85 - scull * 0.22);
  set(p, 'leftForearm', -0.55 - scull * 0.18, 0.5, 0);
  set(p, 'leftHand', 0, 0, scull * 0.25);
  set(p, 'rightArmPivot', -0.62, 0, 0.30 + scull * 0.10);
  set(p, 'rightForearm', -0.85, 0, 0);
  set(p, 'rightHand', 0);
  set(p, 'satchel', scull * 0.2, 0, -0.3);
  setRoot(p, 0, -0.58 + Math.sin(t * 3.8) * 0.07, 0, 0.24 * go, 0, 0);
}

/** Freediving: hovering upright-ish when still, streamlined flutter kick when moving. */
function poseSwim(p: Pose, h: HeroInstance, t: number): void {
  const go = Math.min(1, h.move * 1.3);
  const w = 5.2 + 4.6 * go;
  // The phase integrates cadence so changing speed never makes the kick jump.
  const ph = h.phase * 0.9 + t * 5.2 * (1 - go * 0.4);
  const k = Math.sin(ph);
  const lag = Math.sin(ph - 0.9);
  const amp = 0.24 + 0.20 * go;
  const stroke = Math.sin(t * (w * 0.32));
  set(p, 'leftLegPivot', k * amp + 0.04, 0, -0.05);
  set(p, 'leftShin', 0.26 + Math.max(0, lag) * 0.50);
  set(p, 'leftFoot', 0.62 + lag * 0.22);
  set(p, 'rightLegPivot', -k * amp + 0.04, 0, 0.05);
  set(p, 'rightShin', 0.26 + Math.max(0, -lag) * 0.50);
  set(p, 'rightFoot', 0.62 - lag * 0.22);
  set(p, 'bodyGroup', 0, k * 0.07, 0);
  set(p, 'spine', -0.08, -k * 0.09, 0);
  set(p, 'headGroup', -0.42 - 0.22 * go, 0, 0);
  set(p, 'leftArmPivot', -1.15 + stroke * 0.85, 0, -0.42 - Math.max(0, stroke) * 0.35);
  set(p, 'leftForearm', -0.42 + stroke * 0.25, 0, 0);
  set(p, 'leftHand', 0.15, 0, 0);
  // Weapon arm reaches ahead so the muzzle stays level whatever the body pitch.
  set(p, 'rightArmPivot', -1.05 - 0.62 * go, 0, 0.14);
  set(p, 'rightForearm', -0.86, 0, 0);
  set(p, 'rightHand', 0);
  set(p, 'satchel', -0.55 - 0.25 * go + k * 0.12, 0, -0.18);
  const pitch = 0.62 + 0.62 * go;
  // Pitch around the hips rather than the feet so the diver stays centred on the player.
  setRoot(p, 0, 0.5 * (1 - Math.cos(pitch)) + Math.sin(t * 2.6) * 0.06, -0.7 * Math.sin(pitch), pitch, 0, Math.sin(t * 1.3) * 0.05);
}

function blinkAmount(t: number): number {
  // Irregular blinks from two incommensurate cycles; each takes about 0.16 s.
  const a = t % 3.7;
  const b = (t + 1.9) % 9.1;
  const pulse = (x: number): number => (x < 0.16 ? Math.sin((x / 0.16) * Math.PI) : 0);
  return Math.max(pulse(a), pulse(b));
}

/**
 * Poses the hero and writes the group offset/rotation. `deck` is where the feet stand while
 * steering the current boat tier.
 */
export function updateHeroPose(
  hero: HeroInstance,
  group: THREE.Group,
  input: HeroPoseInput,
  deck: readonly [number, number, number]
): void {
  const t = input.animTime;
  const first = !Number.isFinite(hero.lastTime);
  const dt = first ? 0 : THREE.MathUtils.clamp(t - hero.lastTime, 0, 0.1);
  hero.lastTime = t;

  const target = input.submerged ? 'swim' : input.inRaid ? (input.inBoat ? 'helm' : 'tread') : 'ground';
  const settle = first ? 1 : 1 - Math.exp(-dt * 9);
  const w = hero.weights;
  let total = 0;
  for (const key of ['ground', 'helm', 'tread', 'swim'] as const) {
    w[key] += ((key === target ? 1 : 0) - w[key]) * settle;
    if (w[key] < 0.004 && key !== target) w[key] = 0;
    total += w[key];
  }
  hero.move += (Math.min(MAX_MOVE, input.speed / 3.8) - hero.move) * (first ? 1 : 1 - Math.exp(-dt * 11));
  if (hero.move < 0.01) hero.move = 0;
  // Cadence follows ground speed so the planted foot does not slide.
  hero.phase = (hero.phase + dt * (4.4 + 6.2 * hero.move)) % (Math.PI * 200);

  blended.fill(0);
  let deckW = 0;
  for (const key of ['ground', 'helm', 'tread', 'swim'] as const) {
    if (w[key] === 0) continue;
    const share = w[key] / total;
    if (key === 'ground') poseGround(scratch, hero, t);
    else if (key === 'helm') {
      poseHelm(scratch, hero, t);
      deckW = share;
    } else if (key === 'tread') poseTread(scratch, hero, t);
    else poseSwim(scratch, hero, t);
    for (let i = 0; i < POSE_LEN; i++) blended[i] += scratch[i] * share;
  }

  const bones = hero.bones;
  for (const name of HERO_BONES) {
    if (name === 'blink' || name === 'mask') continue;
    const i = IDX[name];
    bones[name].rotation.set(blended[i], blended[i + 1], blended[i + 2]);
  }
  group.position.set(
    blended[ROOT] + deck[0] * deckW,
    blended[ROOT + 1] + deck[1] * deckW,
    blended[ROOT + 2] + deck[2] * deckW
  );
  group.rotation.set(blended[ROOT + 3], blended[ROOT + 4], blended[ROOT + 5]);

  if (hero.contactShadow) hero.contactShadow.visible = target === 'ground' || target === 'helm';

  // The mask lives on the forehead and is pulled over the eyes for anything in the water.
  const wantMask = target === 'swim' || target === 'tread' ? 1 : 0;
  hero.maskDown += (wantMask - hero.maskDown) * (first ? 1 : 1 - Math.exp(-dt * 7));
  bones.mask.rotation.x = hero.maskDown * MASK_DOWN_ANGLE;
  bones.blink.scale.y = Math.max(0.001, blinkAmount(t));
}
