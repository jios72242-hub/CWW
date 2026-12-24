import * as THREE from 'three';
import { BUILDINGS } from '../../shared/config/buildings.ts';
import { POWER_CONFIG } from '../../shared/config/power.ts';
import { DAMAGE_ALERT_RATIO } from '../../shared/sim/baseAlerts.ts';
import type { PlacedBuilding, ShelterPowerState } from '../../shared/types.ts';

/**
 * Electric eel generator (levels 1-3). The eel laps its tank, stops in front of an electrode, coils
 * up, discharges, and the charge runs through windings, capacitors and terminals. Everything here
 * reads the snapshot and nothing is written back: how often the eel discharges is display only and
 * never counts as output. Models without `eelRevision` keep the older motion.
 */

/** Sparks across the gaps. Off in the smooth setting: the electrode plates and lamps remain. */
export const eelFx = { arcs: true };

/** Seconds from one discharge to the next at normal output. */
const CYCLE_SEC = 5.6;
const SWIM_END = 0.58;
const DISCHARGE = 0.8;
const DISCHARGE_END = 0.86;
/** The plane the eel laps in leans towards the shelter camera, so both sides of the lap show. */
const LEAN = 0.62;
const STATIONS = 25;
/** The electrode plates stand this far in front of the glass ends, with a little water to spare. */
const PLATE = 0.085;
const NEEDLE_START = 2.18;
const NEEDLE_SWEEP = 4.36;

export interface EelGridState {
  built: boolean;
  /** Power this machine adds to the island grid per second, by the rules of `stepPowerGrid`. */
  output: number;
  /** Producing, but the grid is full and not overloaded: nothing takes the power. */
  resting: boolean;
  overload: boolean;
  /** Same threshold as the damage alert in the top bar. The machine still produces. */
  worn: boolean;
}

/** What the snapshot really says about one eel generator. */
export function readEelGrid(
  b: Pick<PlacedBuilding, 'level' | 'hp' | 'maxHp' | 'constructionSec'>,
  power: Pick<ShelterPowerState, 'charge' | 'overload'> | undefined,
  adjacentPowerMult: number
): EelGridState {
  const built = b.hp > 0 && (b.constructionSec ?? 0) <= 0;
  const overload = built && !!power?.overload;
  const perSec = BUILDINGS.eel_generator.levels[b.level].powerPerSec ?? 0;
  return {
    built,
    output: built && power ? perSec * adjacentPowerMult * (overload ? POWER_CONFIG.overloadGeneratorMult : 1) : 0,
    resting: built && !overload && (power?.charge ?? 0) >= POWER_CONFIG.maxCharge - 0.01,
    overload,
    worn: b.maxHp > 0 && b.hp / b.maxHp <= DAMAGE_ALERT_RATIO
  };
}

const ease = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-rate * dt));
const smooth = THREE.MathUtils.smoothstep;
/** 0 → 1 → 0 between `a` and `b`. */
const bump = (x: number, a: number, b: number) => (x <= a || x >= b ? 0 : Math.sin(((x - a) / (b - a)) * Math.PI));

/** Private, writable copy of the straight eel: rest pose in arrays, `glow` for its light stripes. */
function ownEelGeometry(mesh: THREE.Mesh, length: number, radius: number) {
  const src = mesh.geometry;
  const pos = src.getAttribute('position');
  const nrm = src.getAttribute('normal');
  const col = src.getAttribute('color');
  const mark = src.getAttribute('uv');
  const n = pos.count;
  const rest = new Float32Array(n * 6);
  const colour = new Float32Array(n * 3);
  const along = new Float32Array(n);
  const stripe = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rest.set([pos.getX(i), pos.getY(i), pos.getZ(i), nrm.getX(i), nrm.getY(i), nrm.getZ(i)], i * 6);
    along[i] = THREE.MathUtils.clamp(-pos.getX(i) / length, -0.05, 1.05);
    if (col) colour.set([col.getX(i), col.getY(i), col.getZ(i)], i * 3);
    // The eel has no texture: its `uv` only marks which corners belong to a light stripe.
    if (mark) stripe[i] = mark.getX(i) > 0.5 ? 1 : 0;
  }
  const geo = new THREE.BufferGeometry();
  const dynamic = (size: number) => new THREE.BufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', dynamic(3));
  geo.setAttribute('normal', dynamic(3));
  geo.setAttribute('glow', dynamic(1));
  geo.setAttribute('color', new THREE.BufferAttribute(colour, 3));
  if (src.index) geo.setIndex(src.index.clone());
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius);
  mesh.geometry = geo;
  // How far the body and its fins reach sideways and up at every station, from the model itself.
  const wide = new Float32Array(STATIONS);
  const tall = new Float32Array(STATIONS);
  for (let i = 0; i < n; i++) {
    const at = THREE.MathUtils.clamp(along[i], 0, 1) * (STATIONS - 1);
    for (let k = Math.max(0, Math.floor(at) - 1); k <= Math.min(STATIONS - 1, Math.ceil(at) + 1); k++) {
      wide[k] = Math.max(wide[k], Math.abs(rest[i * 6 + 2]));
      tall[k] = Math.max(tall[k], Math.abs(rest[i * 6 + 1]));
    }
  }
  return { geo, rest, along, stripe, wide, tall };
}

export function bindEelRig(mesh: THREE.Object3D) {
  const eel = mesh.getObjectByName('pulse');
  if (mesh.userData.eelRevision !== 1 || !(eel instanceof THREE.Mesh)) return undefined;
  const data = mesh.userData;
  const radius = Number(data.tankRadius);
  const half = Number(data.tankHalf);
  const length = Number(data.eelLength);
  const node = (name: string) => mesh.getObjectByName(name);
  const body = ownEelGeometry(eel, length, Math.hypot(half, radius));
  const wide = Math.max(...body.wide);
  // Lap: two straights and two half circles that leave room for the body, its fins and the plates.
  const turn = radius * 0.47;
  const straight = Math.max(0.05, half - PLATE - turn - wide);
  const room = body.wide.map((w, i) => Math.sqrt((radius - 0.02) ** 2 - body.tall[i] ** 2) - w);
  return {
    eel,
    body,
    radius,
    half,
    length,
    wide,
    room,
    turn,
    straight,
    centre: new Float32Array(STATIONS * 3),
    needle: node('needle'),
    fan: node('turbine'),
    pump: node('pump'),
    flag: node('flag'),
    sign: node('sign'),
    flux: node('flux'),
    hot: [node('hot0'), node('hot1'), node('hot2')],
    lamps: [node('lampCap'), node('lampOut')],
    pads: [node('padL'), node('padR')],
    arc: node('arc'),
    bubbles: [node('bub0'), node('bub1'), node('bub2')].flatMap((b) => (b ? [{ node: b, y: b.position.y }] : [])),
    coilTop: Number(data.coilTop),
    coilBottom: Number(data.coilBottom),
    sparkGap: Number(data.sparkGap),
    sparkY: node('arc')?.position.y ?? 1.5,
    /** Eased display state. `live` is false until the first sync, which must not animate. */
    live: false,
    /** Half laps, counted up. The whole part says which electrode is next, so neighbours differ. */
    laps: 0,
    beat: 0,
    clock: 0,
    work: 1,
    vigour: 1,
    heat: 0,
    charge: 0,
    raised: 0,
    dropped: 0,
    /** Set on the frame a discharge starts and cleared by the next sync. */
    sparked: false
  };
}
export type EelRig = NonNullable<ReturnType<typeof bindEelRig>>;

/** Local position of the last discharge, for the spark particles. */
export function eelSparkPoint(r: EelRig, out: THREE.Vector3): THREE.Vector3 {
  return out.set(sideOf(r.laps) * r.sparkGap, r.sparkY, 0);
}

/** Even half laps end at the right electrode, odd ones at the left. */
const sideOf = (laps: number) => (Math.floor(laps) % 2 === 0 ? 1 : -1);

/** Stable per machine, so a row of generators never flashes in step. */
export function eelOffset(uid: string): number {
  let h = 2166136261;
  for (let i = 0; i < uid.length; i++) h = Math.imul(h ^ uid.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (((h ^ (h >>> 13)) >>> 0) % 997) / 997 * 2;
}

/** Point of the lap at distance `s`; s = 0 is the start of the front straight, heading right. */
function lapPoint(r: EelRig, s: number, out: { x: number; q: number }): void {
  const { straight: h, turn } = r;
  const bend = Math.PI * turn;
  const lap = 4 * h + 2 * bend;
  let d = ((s % lap) + lap) % lap;
  if (d < 2 * h) {
    out.x = -h + d;
    out.q = turn;
  } else if ((d -= 2 * h) < bend) {
    out.x = h + Math.sin(d / turn) * turn;
    out.q = Math.cos(d / turn) * turn;
  } else if ((d -= bend) < 2 * h) {
    out.x = h - d;
    out.q = -turn;
  } else {
    d -= 2 * h;
    out.x = -h - Math.sin(d / turn) * turn;
    out.q = -Math.cos(d / turn) * turn;
  }
}

const point = { x: 0, q: 0 };
const T = new THREE.Vector3();
const U = new THREE.Vector3();
const W = new THREE.Vector3();
const LEAN_Y = Math.cos(LEAN);
const LEAN_Z = Math.sin(LEAN);

/** Bends the straight model along the lap. Head first: the tail reaches every turn later. */
function poseEel(r: EelRig, coil: number, lunge: number, light: (u: number) => number): void {
  const { centre, body, length, straight, turn, half, room } = r;
  const halfLap = 2 * straight + Math.PI * turn;
  // Distance of the nose along the lap. A half lap ends with the nose at the end of a straight.
  const whole = Math.floor(r.laps);
  const u = r.laps - whole;
  const travelled = whole + THREE.MathUtils.lerp(u, smooth(u, 0, SWIM_END), r.work);
  const nose = travelled * halfLap + 2 * straight - halfLap;
  const side = sideOf(r.laps);
  let reach = -Infinity;
  for (let i = 0; i < STATIONS; i++) {
    const t = i / (STATIONS - 1);
    lapPoint(r, nose - t * length, point);
    // Swimming: a wave that starts small at the head and runs to the tail. Coiled: a tight S.
    const swim = (0.006 + 0.034 * t) * (0.35 + 0.65 * r.vigour) * Math.sin(t * 7.2 - r.beat);
    const tight = 0.062 * Math.sin(Math.PI * Math.min(1, t * 1.5)) * Math.sin(t * 15 - r.beat * 0.35);
    const q = THREE.MathUtils.clamp(point.q + swim * (1 - coil * 0.7) + tight * coil, -room[i], room[i]);
    centre[i * 3] = point.x;
    // The lap plane leans: its near straight is the lower one.
    centre[i * 3 + 1] = -q * LEAN_Z;
    centre[i * 3 + 2] = q * LEAN_Y;
    reach = Math.max(reach, point.x * side);
  }
  // Creep up to the electrode, as far as the glass end allows for every part of the body.
  const shift = side * Math.max(0, Math.min(lunge, half - PLATE - r.wide - reach));
  const pos = body.geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = body.geo.getAttribute('normal') as THREE.BufferAttribute;
  const glow = body.geo.getAttribute('glow') as THREE.BufferAttribute;
  const P = pos.array as Float32Array;
  const N = nrm.array as Float32Array;
  const G = glow.array as Float32Array;
  const { rest, along, stripe } = body;
  for (let i = 0; i < along.length; i++) {
    const f = THREE.MathUtils.clamp(along[i], 0, 1) * (STATIONS - 1);
    const k = Math.min(STATIONS - 2, Math.floor(f));
    const w = f - k;
    const a = k * 3;
    const b = a + 3;
    // Forward runs from the tail to the nose. Blend the neighbouring spans so sections stay smooth.
    const p = Math.max(0, k - 1) * 3;
    const n = Math.min(STATIONS - 1, k + 2) * 3;
    T.set(
      (centre[p] - centre[b]) * (1 - w) + (centre[a] - centre[n]) * w,
      (centre[p + 1] - centre[b + 1]) * (1 - w) + (centre[a + 1] - centre[n + 1]) * w,
      (centre[p + 2] - centre[b + 2]) * (1 - w) + (centre[a + 2] - centre[n + 2]) * w
    ).normalize();
    // The back leans out of the lap plane towards the camera.
    U.set(0, LEAN_Y, LEAN_Z);
    W.crossVectors(T, U).normalize();
    U.crossVectors(W, T);
    const o = i * 6;
    const over = (along[i] - f / (STATIONS - 1)) * -length;
    const y = rest[o + 1];
    const z = rest[o + 2];
    const j = i * 3;
    P[j] = centre[a] + (centre[b] - centre[a]) * w + shift + T.x * over + U.x * y + W.x * z;
    P[j + 1] = centre[a + 1] + (centre[b + 1] - centre[a + 1]) * w + T.y * over + U.y * y + W.y * z;
    P[j + 2] = centre[a + 2] + (centre[b + 2] - centre[a + 2]) * w + T.z * over + U.z * y + W.z * z;
    const nx = rest[o + 3];
    const ny = rest[o + 4];
    const nz = rest[o + 5];
    N[j] = T.x * nx + U.x * ny + W.x * nz;
    N[j + 1] = T.y * nx + U.y * ny + W.y * nz;
    N[j + 2] = T.z * nx + U.z * ny + W.z * nz;
    G[i] = stripe[i] ? light(along[i]) : 0;
  }
  pos.needsUpdate = true;
  nrm.needsUpdate = true;
  glow.needsUpdate = true;
}

function lamp(node: THREE.Object3D | undefined, on: number): void {
  if (!node) return;
  node.visible = on > 0.02;
  node.scale.setScalar(Math.max(0.02, on));
}

/** @returns whether the machine is feeding the grid right now, for the running effects */
export function syncEelRig(
  r: EelRig,
  b: PlacedBuilding,
  power: Pick<ShelterPowerState, 'charge' | 'overload'> | undefined,
  dt: number,
  adjacentPowerMult: number
): boolean {
  const grid = readEelGrid(b, power, adjacentPowerMult);
  const step = Math.max(0, dt);
  const charge = THREE.MathUtils.clamp((power?.charge ?? 0) / POWER_CONFIG.maxCharge, 0, 1);
  const feeding = grid.output > 0 && !grid.resting;
  const to = {
    work: feeding ? 1 : 0,
    vigour: grid.built ? (grid.overload ? 1.25 : 1) : 0.25,
    heat: grid.overload ? 1 : 0,
    raised: grid.overload ? 1 : 0,
    // Under construction there is nothing to repair yet; the scaffold already says so.
    dropped: b.hp <= 0 || (grid.built && grid.worn) ? 1 : 0
  };
  if (!r.live) {
    r.live = true;
    r.laps = eelOffset(b.uid ?? '');
    r.charge = charge;
    Object.assign(r, to);
  }
  // Quick to pick up a load, slow to settle: a turret sipping from a full grid must not flicker.
  r.work = ease(r.work, to.work, to.work > r.work ? 2.4 : 0.9, step);
  r.vigour = ease(r.vigour, to.vigour, 1.6, step);
  r.heat = ease(r.heat, to.heat, to.heat > r.heat ? 0.8 : 0.45, step);
  r.raised = ease(r.raised, to.raised, 5, step);
  r.dropped = ease(r.dropped, to.dropped, 6, step);
  r.charge = ease(r.charge, charge, 6, step);

  const pace = (0.3 + 0.7 * r.work) * r.vigour;
  const before = r.laps;
  r.laps += (step / CYCLE_SEC) * pace * (grid.built ? adjacentPowerMult : 1);
  r.beat += step * (2.2 + 4.2 * r.work) * (0.4 + 0.6 * r.vigour);
  r.clock += step;
  const u = r.laps - Math.floor(r.laps);
  const u0 = before - Math.floor(before);
  const strong = r.work > 0.6 ? r.work : 0;
  r.sparked = strong > 0 && u0 < DISCHARGE && u >= DISCHARGE;

  // -- eel: swim, coil up with the stripes lighting from the tail, discharge, relax -------------
  const coil = smooth(u, SWIM_END - 0.04, 0.72) * (1 - smooth(u, DISCHARGE_END, 0.97)) * r.work;
  const lit = smooth(u, SWIM_END, DISCHARGE) * 1.25;
  const fade = 1 - smooth(u, DISCHARGE_END, 0.98);
  // Unlit stripes are darker than their paint, so the charge running forward shows by contrast.
  const idle = -0.62 + 0.22 * r.work * Math.min(1, r.vigour) + 0.05 * Math.sin(r.clock * 1.7);
  poseEel(r, coil, 0.17 * coil, (t) => idle + (1.1 - idle) * r.work * fade * smooth(lit, 1 - t, 1.25 - t));

  // -- discharge at the electrode the eel is facing ----------------------------------------------
  const side = sideOf(r.laps);
  const flash = strong * bump(u, DISCHARGE - 0.012, DISCHARGE_END + 0.02);
  lamp(r.pads[0], side < 0 ? flash : 0);
  lamp(r.pads[1], side > 0 ? flash : 0);
  if (r.arc) {
    r.arc.visible = eelFx.arcs && flash > 0.25;
    r.arc.position.x = side * r.sparkGap;
    // The spark wanders but keeps its brightness: no strobing.
    r.arc.scale.set(side, 1 + 0.35 * Math.sin(r.clock * 23), 1);
    r.arc.rotation.x = Math.sin(r.clock * 17) * 0.8;
  }
  // -- then windings, capacitors and terminals answer one after another ---------------------------
  const wave = bump(u, DISCHARGE, 0.91) * strong;
  lamp(r.flux, wave > 0 ? 1 : 0);
  if (r.flux) r.flux.position.y = THREE.MathUtils.lerp(r.coilBottom + 0.06, r.coilTop - 0.06, smooth(u, DISCHARGE, 0.905));
  lamp(r.lamps[0], bump(u, 0.86, 0.96) * strong);
  lamp(r.lamps[1], bump(u, 0.91, 1) * strong);
  for (let i = 0; i < r.hot.length; i++) {
    // Overloaded windings heat up from the bottom and breathe slowly.
    lamp(r.hot[i], 0);
    const glow = smooth(r.heat, 0.18 + i * 0.26, 0.4 + i * 0.26);
    const hot = r.hot[i];
    if (hot && glow > 0.02) {
      hot.visible = true;
      hot.scale.set(1, glow * (0.92 + 0.08 * Math.sin(r.clock * 2.4 + i)), 1);
    }
  }

  // -- gauges and signs: readable with every light above switched off ----------------------------
  if (r.needle) r.needle.rotation.z = NEEDLE_START - NEEDLE_SWEEP * r.charge;
  if (r.fan) r.fan.rotation.z -= step * r.work * (2.4 + grid.output * 0.32);
  if (r.pump) r.pump.rotation.z -= step * (grid.built ? 1.6 : 0);
  if (r.flag) {
    r.flag.visible = r.raised > 0.02;
    r.flag.rotation.x = -1.75 * (1 - r.raised);
  }
  if (r.sign) {
    r.sign.visible = r.dropped > 0.02;
    r.sign.rotation.x = -1.5 * (1 - r.dropped);
    r.sign.rotation.z = r.dropped * Math.sin(r.clock * 1.4) * 0.05;
  }
  for (let i = 0; i < r.bubbles.length; i++) {
    const rise = (r.clock * (grid.built ? 0.4 : 0.16) + i * 0.37) % 1;
    const bubble = r.bubbles[i];
    bubble.node.position.y = bubble.y + rise * r.radius * 1.25;
    bubble.node.scale.setScalar(Math.min(1, rise * 6, (1 - rise) * 8));
  }
  return feeding;
}

/** Eel hide: the oxygen machine's paint finish without metal, plus light from the `glow` stripes. */
export function finishEelSkin(mat: THREE.MeshStandardMaterial): void {
  mat.customProgramCacheKey = () => 'eel-skin-1';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float glow;\nvarying float vEelGlow;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n vEelGlow = glow;'
    );
    shader.fragmentShader = 'varying float vEelGlow;\n' + shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 eelEye = normalize(vViewPosition);
      float eelEdge = pow(1.0 - clamp(dot(normal, eelEye), 0.0, 1.0), 3.0);
      outgoingLight += diffuseColor.rgb * 0.16 + vec3(0.30, 0.52, 0.58) * eelEdge * 0.22;
      // The glow is signed: below zero it holds the painted stripe back, above it lights up.
      outgoingLight = max(vec3(0.0), outgoingLight * (1.0 + min(vEelGlow, 0.0)) + vec3(1.0, 0.78, 0.12) * max(vEelGlow, 0.0));
      #include <opaque_fragment>`);
  };
}
