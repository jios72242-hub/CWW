import * as THREE from 'three';
import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import { WALL_DEFS } from '../../shared/config/walls.ts';
import { CAPTIVE_CONFIG } from '../../shared/config/power.ts';
import type { CaptiveState, ShelterState } from '../../shared/types.ts';
import { createCaptiveModel } from './npcModels.ts';
import { createMiniRaftModel } from './sceneryModels.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import { workSide } from '../../shared/sim/ecologyOps.ts';
import { WALL_SIDE_YAW } from './sceneConsts.ts';
import { netSide } from './shoreNet.ts';

export type CaptiveMood = 'hungry' | 'sick' | 'runaway';

/**
 * What a captive is complaining about right now. Sickness beats the urge to run, which beats
 * hunger, so the bubble always shows the most urgent problem.
 */
export function captiveMood(captive: CaptiveState): CaptiveMood | null {
  if (captive.disease) return 'sick';
  if (captive.morale <= 25) return 'runaway';
  if (captive.hunger >= 60) return 'hungry';
  return null;
}

export const CAPTIVE_MOOD_SPECS: Record<CaptiveMood, { label: string; color: string }> = {
  hungry: { label: '饿', color: '#fb923c' },
  sick: { label: '病', color: '#f87171' },
  runaway: { label: '想跑', color: '#facc15' }
};

/** Bubble over a captive that is asleep on the deck beside the dormitory. */
const REST_BUBBLE = { label: 'Zz', color: '#93c5fd' };

export interface CaptiveActor {
  group: THREE.Group;
  bubble: THREE.Sprite;
  texture: THREE.Texture | null;
  sig: string;
  placed: boolean;
}

export interface CaptiveActorsHost {
  kit: MaterialKit;
  shelterGroup: THREE.Group;
  captiveActors: Map<string, CaptiveActor>;
  /** One small raft per captive plus a few spares, moored along the front edge of the base. */
  captiveRafts: Map<string, THREE.Group>;
  animTime: number;
  disposeObject3D: (obj: THREE.Object3D) => void;
}

/** Deck height the captive figures stand on. */
const DECK_Y = 0.505;
/** The waterfront always keeps a few small rafts, even with nobody to crew them. */
const MIN_RAFTS = 4;
const MAX_SLOTS = 8;
/** Share of one salvage cycle spent walking out, rowing, working the water and coming home. */
const WALK_OUT_END = 0.18;
const ROW_OUT_END = 0.3;
const SALVAGE_END = 0.7;
const ROW_BACK_END = 0.82;
const WALK_SPEED = 1.9;
const RIDE_SPEED = 9;

/** Draws the overhead bubble: a rounded dark plate with a coloured rim and a short label. */
export function makeBubbleTexture(label: string, color: string): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new THREE.Texture();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(18, 4);
  ctx.lineTo(110, 4);
  ctx.quadraticCurveTo(124, 4, 124, 18);
  ctx.lineTo(124, 40);
  ctx.quadraticCurveTo(124, 54, 110, 54);
  ctx.lineTo(74, 54);
  ctx.lineTo(64, 68);
  ctx.lineTo(54, 54);
  ctx.lineTo(18, 54);
  ctx.quadraticCurveTo(4, 54, 4, 40);
  ctx.lineTo(4, 18);
  ctx.quadraticCurveTo(4, 4, 18, 4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 30px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 64, 30);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function tileBounds(
  shelter: ShelterState
): { minGx: number; maxGx: number; minGz: number; maxGz: number } | null {
  const tiles = shelter.tiles ?? [];
  if (tiles.length === 0) return null;
  let minGx = Number.POSITIVE_INFINITY;
  let maxGx = Number.NEGATIVE_INFINITY;
  let minGz = Number.POSITIVE_INFINITY;
  let maxGz = Number.NEGATIVE_INFINITY;
  for (const t of tiles) {
    if (t.gx < minGx) minGx = t.gx;
    if (t.gx > maxGx) maxGx = t.gx;
    if (t.gz < minGz) minGz = t.gz;
    if (t.gz > maxGz) maxGz = t.gz;
  }
  return { minGx, maxGx, minGz, maxGz };
}

/** Half a raft plus half the widest net mouth; the mouth reaches 0.95 m out from the deck. */
const NET_CLEARANCE_X = 1.75;
const NET_CLEARANCE_Z = 1.05;
/** Booms and coral fill their whole water cell, so a raft has to lie outside of it. */
const WALL_CLEARANCE_X = 2.3;
const WALL_CLEARANCE_Z = 2.4;

/** Mooring slot along the front (+Z) edge of the base, in the water just outside the deck. */
export function slotPosition(
  bounds: { minGx: number; maxGx: number; minGz: number; maxGz: number } | null,
  slot: number,
  nets: readonly number[] = [],
  walls: readonly number[] = []
): { x: number; z: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  if (!bounds) return { x: (slot - 3) * 1.6, z: 2.2 };
  const x0 = (bounds.minGx - 0.2) * step;
  const x1 = (bounds.maxGx + 0.2) * step;
  const t = (slot % MAX_SLOTS) / (MAX_SLOTS - 1);
  const x = x0 + (x1 - x0) * t;
  // Something is in this water already: moor the raft outside it.
  const clear = walls.some((w) => Math.abs(w - x) < WALL_CLEARANCE_X) ? WALL_CLEARANCE_Z
    : nets.some((n) => Math.abs(n - x) < NET_CLEARANCE_X) ? NET_CLEARANCE_Z : 0;
  return { x, z: (bounds.maxGz + 0.5) * step + 1.05 + clear + Math.floor(slot / MAX_SLOTS) * 1.6 };
}

/** World x of every net, crab cage, oyster rack and shrimp over the front (+Z) edge row, where the rafts are moored. */
export function frontNets(shelter: ShelterState, maxGz: number | undefined): number[] {
  const out: number[] = [];
  for (const b of shelter.buildings) {
    if (b.gz !== maxGz) continue;
    const side = b.kind === 'fishing_net' ? netSide(shelter, b)
      : workSide(shelter, b.kind, b.gx, b.gz);
    if (side && WALL_SIDE_YAW[side] === 0) out.push(b.gx * RAFT_GRID_CONFIG.tileSizeMeters);
  }
  return out;
}

/** World x of every boom and coral wall in the water in front of the front edge row. */
export function frontWalls(shelter: ShelterState, maxGz: number | undefined): number[] {
  if (maxGz === undefined) return [];
  return (shelter.walls ?? [])
    .filter((w) => w.gz === maxGz + 1 && WALL_DEFS[w.kind]?.footprint === 'water_cell')
    .map((w) => w.gx * RAFT_GRID_CONFIG.tileSizeMeters);
}

/** Where a captive stands: next to the facility it works, otherwise by the dormitory. */
export function captiveSpot(
  shelter: ShelterState,
  captive: CaptiveState,
  index: number
): { x: number; z: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  if (captive.assignmentUid) {
    const b = shelter.buildings.find((x) => x.uid === captive.assignmentUid);
    if (b) {
      const c = buildingCenter(b.gx, b.gz, b.kind, step);
      return { x: c.x + 0.62, z: c.z + 0.44 };
    }
  }
  const home =
    shelter.buildings.find((b) => b.kind === 'dormitory') ??
    shelter.buildings.find((b) => b.kind === 'camp_core');
  if (home) {
    const c = buildingCenter(home.gx, home.gz, home.kind, step);
    return { x: c.x - 0.7 + (index % 3) * 0.5, z: c.z + 0.95 };
  }
  const tile = shelter.tiles[index % Math.max(1, shelter.tiles.length)];
  return tile ? { x: tile.gx * step, z: tile.gz * step } : { x: 0, z: 0 };
}

interface RestSpotLayout {
  hc: { x: number; z: number };
  free: Array<{ gx: number; gz: number }>;
}

function buildRestSpotLayout(shelter: ShelterState): RestSpotLayout {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const home =
    shelter.buildings.find((b) => b.kind === 'dormitory') ??
    shelter.buildings.find((b) => b.kind === 'camp_core');
  const hc = home ? buildingCenter(home.gx, home.gz, home.kind, step) : { x: 0, z: 0 };
  const taken = new Set(shelter.buildings.map((b) => b.gx + ':' + b.gz));
  const free = (shelter.tiles ?? [])
    .filter((t) => !taken.has(t.gx + ':' + t.gz))
    .sort(
      (a, b) =>
        Math.hypot(a.gx * step - hc.x, a.gz * step - hc.z) -
        Math.hypot(b.gx * step - hc.x, b.gz * step - hc.z)
    );
  return { hc, free };
}

/** A free deck tile near the dormitory to sleep on, or the strip in front of it. */
function restSpot(layout: RestSpotLayout, index: number): { x: number; z: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const { hc, free } = layout;
  const tile = free[index % Math.max(1, free.length)];
  if (tile) {
    const row = Math.floor(index / Math.max(1, free.length)) % 2 === 0 ? -0.45 : 0.45;
    return { x: tile.gx * step - 0.72, z: tile.gz * step + row };
  }
  return { x: hc.x - 0.72 + (index % 2) * 0.4, z: hc.z + 1.15 };
}

function easeInOut(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function ensureRaft(
  self: CaptiveActorsHost,
  key: string,
  bounds: { minGx: number; maxGx: number; minGz: number; maxGz: number } | null,
  nets: readonly number[],
  walls: readonly number[]
): THREE.Group {
  const existing = self.captiveRafts.get(key);
  if (existing) return existing;
  const raft = createMiniRaftModel(self.kit);
  const used = new Set<number>();
  for (const r of self.captiveRafts.values()) used.add((r.userData.slot as number) ?? 0);
  let slot = 0;
  while (used.has(slot)) slot++;
  raft.userData.slot = slot;
  const at = slotPosition(bounds, slot, nets, walls);
  raft.position.set(at.x, 0, at.z);
  self.shelterGroup.add(raft);
  self.captiveRafts.set(key, raft);
  return raft;
}

function removeRaft(self: CaptiveActorsHost, key: string): void {
  const raft = self.captiveRafts.get(key);
  if (!raft) return;
  self.shelterGroup.remove(raft);
  self.disposeObject3D(raft);
  self.captiveRafts.delete(key);
}

/** Drifts the raft toward a point on the water and keeps it bobbing. */
function floatRaft(
  raft: THREE.Group,
  x: number,
  z: number,
  animTime: number,
  phase: number,
  dt: number
): void {
  const k = 1 - Math.exp(-Math.max(0.001, dt) * 8);
  raft.position.x += (x - raft.position.x) * k;
  raft.position.z += (z - raft.position.z) * k;
  raft.position.y = Math.sin(animTime * 1.9 + phase) * 0.05;
  raft.rotation.set(
    Math.sin(animTime * 1.4 + phase) * 0.03,
    0,
    Math.sin(animTime * 1.7 + phase) * 0.04
  );
}

/** The contact shadow disc only makes sense while the figure is standing. */
function setGroundShadow(group: THREE.Group, visible: boolean): void {
  for (const child of group.children) {
    if (child instanceof THREE.Mesh && child.geometry instanceof THREE.CircleGeometry) {
      child.visible = visible;
    }
  }
}

/**
 * Keeps one on-deck figure per captive and shows what it is doing: working its post, rowing
 * out on its own small raft to salvage, or asleep on the deck beside the dormitory. Idle
 * captives never stand around.
 */
export function syncCaptiveActors(
  self: CaptiveActorsHost,
  shelter: ShelterState,
  dt: number
): void {
  const captives = shelter.captives ?? [];
  const active = new Set<string>();
  const step = Math.max(0.001, dt);
  const bounds = tileBounds(shelter);
  const nets = frontNets(shelter, bounds?.maxGz);
  const walls = frontWalls(shelter, bounds?.maxGz);
  let cachedRestLayout: RestSpotLayout | null = null;

  captives.forEach((captive, index) => {
    active.add(captive.uid);
    let actor = self.captiveActors.get(captive.uid);
    if (!actor) {
      const group = createCaptiveModel(self.kit, captive.tier);
      group.rotation.order = 'YXZ';
      const bubble = new THREE.Sprite(
        new THREE.SpriteMaterial({ transparent: true, depthTest: false })
      );
      bubble.scale.set(0.95, 0.54, 1);
      bubble.position.set(0, 1.9, 0);
      bubble.renderOrder = 10;
      bubble.visible = false;
      group.add(bubble);
      self.shelterGroup.add(group);
      actor = { group, bubble, texture: null, sig: '', placed: false };
      self.captiveActors.set(captive.uid, actor);
    }

    const raft = ensureRaft(self, 'cap:' + captive.uid, bounds, nets, walls);
    const dock = slotPosition(bounds, (raft.userData.slot as number) ?? 0, nets, walls);
    const salvaging = captive.workKind === 'salvage';
    const hasPost = Boolean(captive.assignmentUid) && !salvaging;
    const idle = !salvaging && !hasPost;

    let tx = 0;
    let tz = 0;
    let ty = DECK_Y;
    let riding = false;
    let cargo = false;
    let atSea = false;
    if (salvaging) {
      const p = Math.min(1, (captive.salvageProgressSec ?? 0) / CAPTIVE_CONFIG.salvageIntervalSec);
      const sea = { x: dock.x + ((index % 3) - 1) * 1.4, z: dock.z + 6.5 + (index % 2) * 1.2 };
      if (p < WALK_OUT_END) {
        floatRaft(raft, dock.x, dock.z, self.animTime, index, dt);
        tx = dock.x;
        tz = dock.z - 0.8;
      } else if (p < ROW_OUT_END) {
        const t = easeInOut((p - WALK_OUT_END) / (ROW_OUT_END - WALK_OUT_END));
        floatRaft(
          raft,
          dock.x + (sea.x - dock.x) * t,
          dock.z + (sea.z - dock.z) * t,
          self.animTime,
          index,
          dt
        );
        riding = true;
      } else if (p < SALVAGE_END) {
        floatRaft(raft, sea.x, sea.z, self.animTime, index, dt);
        riding = true;
        atSea = true;
      } else if (p < ROW_BACK_END) {
        const t = easeInOut((p - SALVAGE_END) / (ROW_BACK_END - SALVAGE_END));
        floatRaft(
          raft,
          sea.x + (dock.x - sea.x) * t,
          sea.z + (dock.z - sea.z) * t,
          self.animTime,
          index,
          dt
        );
        riding = true;
        cargo = true;
      } else {
        floatRaft(raft, dock.x, dock.z, self.animTime, index, dt);
        const camp = captiveSpot(shelter, captive, index);
        tx = camp.x;
        tz = camp.z;
        cargo = p < 0.93;
      }
      if (riding) {
        tx = raft.position.x;
        tz = raft.position.z - 0.1;
        ty = raft.position.y + 0.2;
      }
    } else if (hasPost) {
      floatRaft(raft, dock.x, dock.z, self.animTime, index, dt);
      const post = captiveSpot(shelter, captive, index);
      tx = post.x;
      tz = post.z;
    } else {
      floatRaft(raft, dock.x, dock.z, self.animTime, index, dt);
      if (!cachedRestLayout) cachedRestLayout = buildRestSpotLayout(shelter);
      const bed = restSpot(cachedRestLayout, index);
      tx = bed.x;
      tz = bed.z;
    }
    let cargoGroup = raft.userData.cargoGroup as THREE.Object3D | null | undefined;
    if (cargoGroup === undefined) {
      cargoGroup = raft.getObjectByName('cargo') ?? null;
      raft.userData.cargoGroup = cargoGroup;
    }
    if (cargoGroup) cargoGroup.visible = cargo;

    if (!actor.placed) {
      actor.group.position.set(tx, ty, tz);
      actor.placed = true;
    } else {
      const dx = tx - actor.group.position.x;
      const dz = tz - actor.group.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.02) {
        const move = Math.min(dist, step * (riding ? RIDE_SPEED : WALK_SPEED));
        actor.group.position.x += (dx / dist) * move;
        actor.group.position.z += (dz / dist) * move;
        actor.group.rotation.y = Math.atan2(dx, dz);
      }
    }
    const arrived = Math.hypot(tx - actor.group.position.x, tz - actor.group.position.z) <= 0.06;
    const lying = idle && arrived;
    // Lying on the back with the head toward +X; at sea the figure faces the open water.
    if (lying) actor.group.rotation.y = -Math.PI / 2;
    else if (atSea && arrived) actor.group.rotation.y = 0;
    const lean = atSea ? Math.max(0, Math.sin(self.animTime * 2.2 + index * 1.7)) * 0.32 : 0;
    const pitchTarget = lying ? -Math.PI / 2 : lean;
    actor.group.rotation.x += (pitchTarget - actor.group.rotation.x) * Math.min(1, step * 7);
    const bob = lying ? 0 : Math.sin(self.animTime * 4 + index) * 0.012;
    actor.group.position.y = ty + (lying ? 0.16 : 0) + bob;
    setGroundShadow(actor.group, !lying);

    // Bubble: the most urgent complaint, otherwise "Zz" while asleep.
    const mood = captiveMood(captive);
    const spec = mood ? CAPTIVE_MOOD_SPECS[mood] : lying ? REST_BUBBLE : null;
    const sig = `${captive.tier}:${mood ?? (lying ? 'rest' : 'ok')}`;
    if (actor.sig !== sig) {
      actor.sig = sig;
      actor.texture?.dispose();
      actor.texture = null;
      const material = actor.bubble.material as THREE.SpriteMaterial;
      if (spec) {
        actor.texture = makeBubbleTexture(spec.label, spec.color);
        material.map = actor.texture;
        material.needsUpdate = true;
        actor.bubble.visible = true;
      } else {
        material.map = null;
        material.needsUpdate = true;
        actor.bubble.visible = false;
      }
    }
    if (lying) actor.bubble.position.set(0, 1.0, 0.75);
    else actor.bubble.position.set(0, 1.9 + Math.sin(self.animTime * 3 + index) * 0.04, 0);
  });

  // Spare rafts keep the waterfront furnished even with nobody to crew them.
  const spares = Math.max(0, MIN_RAFTS - captives.length);
  for (let i = 0; i < spares; i++) {
    const raft = ensureRaft(self, 'spare:' + i, bounds, nets, walls);
    const dock = slotPosition(bounds, (raft.userData.slot as number) ?? 0, nets, walls);
    floatRaft(raft, dock.x, dock.z, self.animTime, i + 7, dt);
  }

  for (const [uid, actor] of [...self.captiveActors]) {
    if (active.has(uid)) continue;
    self.shelterGroup.remove(actor.group);
    actor.texture?.dispose();
    (actor.bubble.material as THREE.SpriteMaterial).dispose();
    self.disposeObject3D(actor.group);
    self.captiveActors.delete(uid);
    removeRaft(self, 'cap:' + uid);
  }
  for (const key of [...self.captiveRafts.keys()]) {
    if (!key.startsWith('spare:')) continue;
    if (Number(key.slice('spare:'.length)) >= spares) removeRaft(self, key);
  }
}
