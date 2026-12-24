import * as THREE from 'three';
import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import { WALL_DEFS } from '../../shared/config/walls.ts';
import type { AuthoritativeWorldSnapshot } from '../../shared/types.ts';
import {
  getEnemyAttackKey,
  getWeaponAttackKey,
  type AttackModelPool,
  type EnemyAttackKind
} from './attackModels.ts';
import { classifyFishHit, getAttackImpactStyle } from './damageFeedback.ts';
import type { InstancedPools } from './instancedPools.ts';
import type { SceneRenderer } from './sceneRenderer.ts';

export type FxManagerHost = Pick<
  SceneRenderer,
  | 'animTime'
  | 'buildingMeshes'
  | 'camera'
  | 'classifyRaidHit'
  | 'contactShadows'
  | 'damageNumbers'
  | 'fireFxNext'
  | 'haloCyanMat'
  | 'haloFireMat'
  | 'haloWarmMat'
  | 'lanternSprites'
  | 'lastLightningSeq'
  | 'lastShatterId'
  | 'lightningBolt'
  | 'lightningFlashEl'
  | 'lightningLife'
  | 'lightningLight'
  | 'lightningPillar'
  | 'npcActors'
  | 'playerActors'
  | 'pools'
  | 'prevFishHp'
  | 'prevPirateHp'
  | 'prevSelfHp'
  | 'shelterBoat'
  | 'shelterGroup'
>;

export function spawnBurstEffect(
  self: FxManagerHost,
  x: number,
  y: number,
  z: number,
  colorHex = 0xbae6fd
): void {
  self.pools.spawnBurst(x, y, z, colorHex, 8);
}

/** Local firing feedback: muzzle flash + splash/sonic ring in front of the boat. No camera shake. */
export function playWeaponFireFx(
  self: FxManagerHost,
  x: number,
  y: number,
  z: number,
  facingAngle: number,
  weaponLevel: 1 | 2 | 3
): void {
  const color = weaponLevel >= 3 ? 0xc084fc : weaponLevel === 2 ? 0xffe95a : 0x7fe7ff;
  // The muzzle is bound to the boat's geometric centre; no hand/forward offset.
  const fx = x;
  const fz = z;
  self.pools.spawnBurst(fx, y + 1.0, fz, color, 10);
  self.pools.spawnBurst(fx, y + 1.0, fz, 0xffffff, 4);
  self.pools.spawnRing(fx, 0.18, fz, color, weaponLevel === 3 ? 3.6 : 2.4, 0.5);
  self.pools.spawnRing(fx, y + 0.82, fz, 0xffffff, 1.35, 0.3);
  if (weaponLevel === 2) {
    self.pools.spawnRing(fx, 0.3, fz, 0xfff7b0, 1.7, 0.34);
  }
}

/** Spawns a transient 3D weapon muzzle projectile accent into the pooled `AttackModelPool`. */
export function emitWeaponAttackModelFx(
  attackPool: AttackModelPool | null | undefined,
  x: number,
  y: number,
  z: number,
  facingAngle: number,
  weaponLevel: 1 | 2 | 3
): void {
  if (!attackPool) return;
  attackPool.spawnEffect(getWeaponAttackKey(weaponLevel), {
    x,
    y: y + 0.9,
    z,
    yaw: facingAngle,
    scale: weaponLevel === 3 ? 1.15 : 0.85,
    endScale: weaponLevel === 3 ? 1.65 : 1.05,
    durationSec: 0.24,
    spinSpeed: weaponLevel === 2 ? 12 : 4
  });
}

/** Spawns both pooled particles and the 3D enemy attack model effect for any of the 10 attack kinds. */
export function emitEnemyAttackCue(
  pools: Pick<InstancedPools, 'spawnBurst' | 'spawnRing'>,
  attackPool: AttackModelPool | null | undefined,
  params: {
    attackKind: EnemyAttackKind;
    x: number;
    y?: number;
    z: number;
    yaw?: number;
    scale?: number;
  }
): void {
  const style = getAttackImpactStyle(params.attackKind);
  const y = params.y ?? 0.55;
  pools.spawnBurst(params.x, y, params.z, style.burstColorHex, style.burstCount);
  pools.spawnRing(params.x, 0.18, params.z, style.ringColorHex, style.ringRadius, style.ringLifeSec);
  if (!attackPool) return;

  const isVertical =
    params.attackKind === 'lightning' ||
    params.attackKind === 'waterspout' ||
    params.attackKind === 'frost' ||
    params.attackKind === 'acid';
  const baseScale = params.scale ?? (params.attackKind === 'explode' ? 1.4 : 1.0);
  attackPool.spawnEffect(getEnemyAttackKey(params.attackKind), {
    x: params.x,
    y: isVertical ? 0.15 : y + 0.15,
    z: params.z,
    yaw: params.yaw ?? 0,
    scale: baseScale,
    endScale: params.attackKind === 'explode' ? baseScale * 1.45 : baseScale * 1.12,
    durationSec: params.attackKind === 'waterspout' || params.attackKind === 'frost' ? 0.62 : 0.44,
    spinSpeed:
      params.attackKind === 'saw'
        ? 24
        : params.attackKind === 'waterspout'
          ? 14
          : 0,
    riseSpeed: params.attackKind === 'acid' || params.attackKind === 'explode' ? 0.35 : 0
  });
}

/** Burning-facility sparks and overload arcs, throttled per facility. */
export function emitPowerFx(self: FxManagerHost, snap: AuthoritativeWorldSnapshot): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  for (const fire of snap.shelter.power?.fires ?? []) {
    const b = snap.shelter.buildings.find((it) => it.uid === fire.uid);
    if (!b) continue;
    const bc = buildingCenter(b.gx, b.gz, b.kind, step);
    const next = self.fireFxNext.get(fire.uid) ?? 0;
    if (self.animTime < next) continue;
    self.fireFxNext.set(fire.uid, self.animTime + 0.22);
    self.pools.spawnBurst(bc.x, 0.95, bc.z, 0xff7a1a, 4);
    if (Math.random() < 0.35) {
      self.pools.spawnRing(bc.x, 0.5, bc.z, 0xff9a3c, 1.6, 0.45);
    }
  }
  if (snap.shelter.power?.overload) {
    for (const b of snap.shelter.buildings) {
      if ((b.kind !== 'pedal_generator' && b.kind !== 'eel_generator') || b.hp <= 0) continue;
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      const key = `arc:${b.uid}`;
      const next = self.fireFxNext.get(key) ?? 0;
      if (self.animTime < next) continue;
      self.fireFxNext.set(key, self.animTime + 0.4);
      // The eel swims in the middle of its machine: there the sparks belong to the windings behind.
      if (b.kind === 'eel_generator') self.pools.spawnBurst(bc.x - 0.1, 1.6, bc.z - 0.5, 0xfde047, 2, 0.18);
      else self.pools.spawnBurst(bc.x, 1.15, bc.z, 0xfde047, 2);
    }
  }
}

export function updateShatterFx(self: FxManagerHost, snap: AuthoritativeWorldSnapshot): void {
  const shatters = snap.shelter.defense?.shatters ?? [];
  if (self.lastShatterId < 0) {
    self.lastShatterId = shatters.reduce((max, s) => Math.max(max, s.id), 0);
  }
  for (const shatter of shatters) {
    if (shatter.id <= self.lastShatterId) continue;
    self.lastShatterId = shatter.id;
    const color = new THREE.Color(shatter.color || '#b45309');
    const pieceCount = shatter.kind === 'tile' ? 10 : 8;
    // Splinters come from the preallocated instance pool: no per-shatter geometry/material churn.
    self.pools.spawnShatterDebris(shatter.x, 0.55, shatter.z, color.getHex(), pieceCount);
    self.pools.spawnBurst(shatter.x, 0.55, shatter.z, 0xfef3c7, 20);
    self.pools.spawnBurst(shatter.x, 0.4, shatter.z, color.getHex(), 24);
    self.pools.spawnRing(shatter.x, 0.18, shatter.z, 0x7dd3fc, 2.2, 0.45);
  }
}

export function updateLightningFx(
  self: FxManagerHost,
  snap: AuthoritativeWorldSnapshot,
  dt: number
): void {
  const power = snap.shelter.power;
  if (power && self.lastLightningSeq < 0) {
    // A reloaded save may carry an old strike counter; do not flash on load.
    self.lastLightningSeq = power.lightningSeq;
  } else if (power && power.lightningSeq !== self.lastLightningSeq) {
    self.lastLightningSeq = power.lightningSeq;
    self.lightningLife = 1.0;
    self.lightningFlashEl.classList.add('on');
    window.setTimeout(() => self.lightningFlashEl.classList.remove('on'), 280);
    self.lightningPillar.position.set(power.lightningX, 8.5, power.lightningZ);
    self.lightningPillar.visible = true;
    // Reuse the fixed 9-vertex bolt: write the new strike in place instead of rebuilding it.
    const boltPos = self.lightningBolt.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const jitter = i === 0 || i === 8 ? 0 : (Math.random() - 0.5) * 1.1;
      boltPos.setXYZ(i, power.lightningX + jitter, 17 * (1 - t), power.lightningZ + jitter * 0.5);
    }
    boltPos.needsUpdate = true;
    self.lightningBolt.geometry.computeBoundingSphere();
    self.lightningBolt.visible = true;
    self.lightningLight.position.set(power.lightningX, 6, power.lightningZ);
    self.pools.spawnBurst(power.lightningX, 0.6, power.lightningZ, 0xe0f2fe, 24);
    self.pools.spawnBurst(power.lightningX, 0.6, power.lightningZ, 0xfde047, 12);
  }
  if (self.lightningLife > 0) {
    self.lightningLife = Math.max(0, self.lightningLife - dt);
    const k = self.lightningLife / 1.0;
    (self.lightningBolt.material as THREE.LineBasicMaterial).opacity = k;
    (self.lightningPillar.material as THREE.MeshBasicMaterial).opacity = k * 0.8;
    self.lightningLight.intensity = 14 * k;
    if (self.lightningLife <= 0) {
      self.lightningBolt.visible = false;
      self.lightningPillar.visible = false;
      self.lightningLight.intensity = 0;
    }
  }
}

/** Pooled damage numbers, driven by the HP deltas between two snapshots. */
export function updateDamageNumbers(self: FxManagerHost, snap: AuthoritativeWorldSnapshot): void {
  if (snap.mode === 'SEA_RAID' && snap.raid) {
    const raid = snap.raid;
    const seen = new Set<string>();
    for (const pirate of raid.pirates) {
      seen.add(pirate.uid);
      const prev = self.prevPirateHp.get(pirate.uid);
      if (prev !== undefined && pirate.hp < prev) {
        self.damageNumbers.spawn(
          pirate.x,
          1.9,
          pirate.z,
          prev - pirate.hp,
          self.classifyRaidHit(raid, pirate.x, pirate.z)
        );
      }
      self.prevPirateHp.set(pirate.uid, pirate.hp);
    }
    for (const uid of [...self.prevPirateHp.keys()]) {
      if (!seen.has(uid)) self.prevPirateHp.delete(uid);
    }
    return;
  }

  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const defense = snap.shelter.defense;
  if (defense) {
    const hitAges = new Map<string, number>();
    for (const hit of defense.wallHits ?? []) hitAges.set(hit.uid, hit.ageSec);
    const walls = snap.shelter.walls ?? [];
    const seen = new Set<string>();
    for (const fish of defense.fish) {
      seen.add(fish.uid);
      const prev = self.prevFishHp.get(fish.uid);
      if (prev !== undefined && fish.hp < prev) {
        let nearest = Number.POSITIVE_INFINITY;
        let age: number | null = null;
        for (const w of walls) {
          const a = hitAges.get(w.uid);
          if (a === undefined) continue;
          const d = Math.hypot(w.gx * step - fish.x, w.gz * step - fish.z);
          if (d < nearest) {
            nearest = d;
            age = a;
          }
        }
        const kind = classifyFishHit({ nearestWallHitAgeSec: age, nearestWallDistance: nearest });
        self.damageNumbers.spawn(fish.x, 1.25, fish.z, prev - fish.hp, kind);
      }
      self.prevFishHp.set(fish.uid, fish.hp);
    }
    for (const uid of [...self.prevFishHp.keys()]) {
      if (!seen.has(uid)) self.prevFishHp.delete(uid);
    }
  }

  // In the base the thing that bites the survivor is the red-crab prank of a sealed crate.
  const hp = snap.selfVitals?.hp;
  if (typeof hp === 'number') {
    if (self.prevSelfHp !== null && hp < self.prevSelfHp) {
      self.damageNumbers.spawn(snap.selfPos.x, 2.2, snap.selfPos.z, self.prevSelfHp - hp, 'crab');
    }
    self.prevSelfHp = hp;
  }
}

/** Soft contact shadows under everything that stands on (or floats beside) the raft. */
export function updateContactShadows(self: FxManagerHost, snap: AuthoritativeWorldSnapshot): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const deckY = 0.53;
  const shadows = self.contactShadows;
  shadows.begin();
  for (const b of snap.shelter.buildings) {
    if (b.hp <= 0) continue;
    const c = buildingCenter(b.gx, b.gz, b.kind, step);
    if (b.kind === 'jellyfish_lamp') {
      // Only its barrel stands on the deck, at the back of the tile.
      shadows.add(c.x, deckY, c.z - 0.4, 0.62);
      continue;
    }
    shadows.add(c.x, deckY, c.z, b.kind === 'camp_core' ? 1.85 : 1.08);
  }
  for (const w of snap.shelter.walls ?? []) {
    if (WALL_DEFS[w.kind]?.footprint === 'water_cell') continue;
    shadows.add(w.gx * step, deckY, w.gz * step, 1.3);
  }
  const boat = self.shelterBoat;
  shadows.add(boat.position.x, 0.05, boat.position.z, 2.5, 1.6, boat.rotation.y);
  for (const [, actor] of self.playerActors) {
    if (actor.root.parent !== self.shelterGroup || !actor.root.visible) continue;
    shadows.add(actor.root.position.x, deckY, actor.root.position.z, 0.62);
  }
  for (const [, npc] of self.npcActors) {
    if (!npc.visible) continue;
    shadows.add(npc.position.x, deckY, npc.position.z, 0.62);
  }
  shadows.end();
}

/** 0 by day .. 1 at night: how far the lights of the raft are up. A storm turns them on early. */
export function lanternStrength(daylight: number, storm: number): number {
  return Math.max(
    THREE.MathUtils.clamp((0.68 - daylight) / 0.45, 0, 1),
    THREE.MathUtils.clamp(storm * 0.9, 0, 0.9)
  );
}

export function syncLanternHalos(
  self: FxManagerHost,
  snap: AuthoritativeWorldSnapshot,
  daylight: number,
  storm: number
): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const duskStrength = lanternStrength(daylight, storm);
  self.haloWarmMat.opacity = 0.12 + duskStrength * 0.52;
  self.haloCyanMat.opacity = 0.18 + duskStrength * 0.56;
  self.haloFireMat.opacity = 0.65 + Math.sin(self.animTime * 15) * 0.18;

  const active = new Set<string>();
  const fireUids = new Set((snap.shelter.power?.fires ?? []).map((f) => f.uid));

  for (const b of snap.shelter.buildings) {
    if (b.hp <= 0 || (b.constructionSec ?? 0) > 0) continue;
    const isFire = fireUids.has(b.uid);
    const campStage = b.kind === 'camp_core'
      ? Math.max(1, Math.min(5, Math.max(b.level, snap.shelter.progression?.campLevel ?? 1)))
      : b.level;
    const isCyan =
      b.kind === 'eel_generator' ||
      b.kind === 'respawn_beacon' ||
      b.kind === 'puffer_oxygen' ||
      (b.kind === 'camp_core' && campStage >= 4);
    const isWarm = (b.kind === 'camp_core' && campStage < 4) || b.kind === 'dormitory';
    if (!isFire && !isCyan && !isWarm) continue;
    const key = `${b.uid}:${isFire ? 'fire' : isCyan ? 'cyan' : 'warm'}`;
    active.add(key);
    let sp = self.lanternSprites.get(key);
    if (!sp) {
      const mat = isFire ? self.haloFireMat : isCyan ? self.haloCyanMat : self.haloWarmMat;
      sp = new THREE.Sprite(mat);
      sp.userData.sharedMat = true;
      self.shelterGroup.add(sp);
      self.lanternSprites.set(key, sp);
    }
    const bc = buildingCenter(b.gx, b.gz, b.kind, step);
    const y = b.kind === 'camp_core' ? 2.0 + campStage * 0.65 : isFire ? 1.55 : 1.35;
    const scale = b.kind === 'camp_core' ? 5.2 + campStage * 0.85 : isFire ? 3.8 : 3.4;
    sp.position.set(bc.x, y, bc.z);
    const beacon = b.kind === 'respawn_beacon' && !isFire ? self.buildingMeshes.get(b.uid)?.anim.beacon : undefined;
    if (beacon) {
      sp.position.y = 0.29 + beacon.lampY;
      sp.position.z += beacon.axisZ;
    }
    if ((b.kind === 'eel_generator' || beacon) && !isFire) {
      // Kept on the far side from the camera, which may orbit, the halo is a backlight. In front of
      // the machine it would bleach the tank and the windings.
      const dx = self.camera.position.x - bc.x;
      const dz = self.camera.position.z - bc.z;
      const away = 0.95 / Math.max(0.001, Math.hypot(dx, dz));
      sp.position.x -= dx * away;
      sp.position.z -= dz * away;
    }
    const width = beacon ? 2.6 : scale;
    sp.scale.set(width, width, 1);
  }

  for (const [key, sp] of self.lanternSprites) {
    if (!active.has(key)) {
      self.shelterGroup.remove(sp);
      self.lanternSprites.delete(key);
    }
  }
}

export function createHaloTexture(self: FxManagerHost): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  grad.addColorStop(0.38, 'rgba(255, 255, 255, 0.45)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}
