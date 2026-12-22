import * as THREE from 'three';
import { GEAR_CONFIG, SALVAGE_CONFIG, boatTierConfig } from '../../shared/config/timeAndSurvival.ts';
import { calcBoatLoad } from '../../shared/sim/inventory.ts';
import type {
  AuthoritativeWorldSnapshot,
  ProjectileState,
  RaidPingKind,
  SeaPoiKind,
  SeaRaidSnapshot
} from '../../shared/types.ts';
import type { SnapshotInterpolator } from '../net/interpolator.ts';
import {
  createLootBagModel,
  createPirateBoatModel,
  createReturnBeaconModel,
  createSeaSharkModel,
  getHookRopeStyle,
  updateGrapplingClawLevel,
  updatePlayerActorPose
} from './entityModels.ts';
import { toonColor } from './primitiveHelpers.ts';
import { addComicOutline } from './proceduralTextures.ts';
import { classifyEnemyHit, type DamageNumberKind } from './damageFeedback.ts';
import { sampleRaidWave } from './oceanShader.ts';
import { jawAngle } from './fishSchool.ts';
import { getFishSwimStyle, swimSwayAt } from './fishSwim.ts';
import type { SceneRenderer } from './sceneRenderer.ts';

const scratchLatchedUids = new Set<string>();
const scratchActiveBeacons = new Set<string>();
const scratchActiveBags = new Set<string>();
const scratchActivePirates = new Set<string>();
const scratchSeenSharks = new Set<string>();
const scratchSeenPlayers = new Set<string>();
const scratchActivePois = new Set<string>();
const scratchActivePings = new Set<string>();
const scratchSmoothProjectiles: ProjectileState[] = [];
const projectileViewPool: ProjectileState[] = [];

/** Copies a projectile into a pooled scratch slot without leaking optional fields. */
export function fillPooledProjectile(
  pool: ProjectileState[],
  out: ProjectileState[],
  index: number,
  src: ProjectileState,
  x: number,
  y: number,
  z: number
): ProjectileState {
  let slot = pool[index];
  if (!slot) {
    slot = {
      uid: src.uid,
      ownerId: src.ownerId,
      teamId: src.teamId,
      isPirate: src.isPirate,
      faction: src.faction,
      x,
      y,
      z,
      vx: src.vx,
      vy: src.vy,
      vz: src.vz,
      damage: src.damage,
      ttlSec: src.ttlSec,
      level: src.level
    };
    pool[index] = slot;
  } else {
    slot.uid = src.uid;
    slot.ownerId = src.ownerId;
    slot.teamId = src.teamId;
    slot.isPirate = src.isPirate;
    slot.faction = src.faction;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = src.vx;
    slot.vy = src.vy;
    slot.vz = src.vz;
    slot.damage = src.damage;
    slot.ttlSec = src.ttlSec;
    slot.level = src.level;
  }
  out[index] = slot;
  return slot;
}

export type RaidRendererHost = Pick<
  SceneRenderer,
  | 'aimMarkerGroup'
  | 'attackRendering'
  | 'aimReticleMesh'
  | 'animTime'
  | 'bagMeshes'
  | 'beaconMeshes'
  | 'camera'
  | 'classifyRaidHit'
  | 'createPoiMesh'
  | 'damageNumbers'
  | 'disposeObject3D'
  | 'ensurePlayerActor'
  | 'ensureSharkActor'
  | 'hitFlash'
  | 'hitReact'
  | 'hitSample'
  | 'hookSmoothPos'
  | 'kit'
  | 'lastRenderDt'
  | 'pingMeshes'
  | 'pirateMeshes'
  | 'playerActors'
  | 'poiMeshes'
  | 'pools'
  | 'prevGrabFlash'
  | 'prevHookState'
  | 'prevSharkHp'
  | 'prevSharkState'
  | 'raidGroup'
  | 'salvageFillMat'
  | 'salvageReticle'
  | 'salvageRingMat'
  | 'sharkActors'
  | 'smoothedSelfSpeed'
  | 'sonarRingMat'
  | 'sonarRingMesh'
  | 'syncRaidPings'
  | 'syncSeaPois'
  | 'syncSonarRing'
  | 'tmpHookPos'
>;

export function syncRaidScene(
  self: RaidRendererHost,
  snap: AuthoritativeWorldSnapshot,
  interpolator: SnapshotInterpolator,
  alpha: number,
  selfPos: { x: number; y: number; z: number; facingAngle: number }
): void {
  const raid = snap.raid!;
  const storm = raid.stormIntensity ?? 0;
  const latchedUids = scratchLatchedUids;
  latchedUids.clear();
  for (const pl of raid.players) {
    if (pl.hook.active && pl.hook.latchedNodeUid) {
      latchedUids.add(pl.hook.latchedNodeUid);
    }
  }
  self.pools.syncLootNodes(raid.lootNodes, self.animTime, latchedUids, self.camera.quaternion);
  // Smooth 20Hz projectile positions into pooled scratch objects (zero per-frame allocations).
  const smoothProjectiles = scratchSmoothProjectiles;
  smoothProjectiles.length = 0;
  for (let i = 0; i < raid.projectiles.length; i++) {
    const p = raid.projectiles[i];
    const pos = interpolator.interpolateProjectile(p, alpha);
    fillPooledProjectile(projectileViewPool, smoothProjectiles, i, p, pos.x, pos.y, pos.z);
  }
  self.pools.syncProjectiles(smoothProjectiles, snap.selfGear.weaponLevel);
  self.attackRendering.pushProjectiles(smoothProjectiles, snap.selfGear.weaponLevel, self.animTime);

  // Highlight the nearest loot node that is inside the circular salvage range.
  const hookSpec = GEAR_CONFIG.hookByLevel[snap.selfGear.hookLevel];
  let bestReticleNode: { x: number; y: number; z: number } | null = null;
  let bestReticleDist = hookSpec.range + 1;
  for (const n of raid.lootNodes) {
    if (n.collected) continue;
    const horizontal = Math.hypot(n.x - selfPos.x, n.z - selfPos.z);
    if (horizontal > hookSpec.range) continue;
    if (Math.abs(n.y - selfPos.y) > SALVAGE_CONFIG.verticalToleranceMeters) continue;
    if (horizontal < bestReticleDist) {
      bestReticleDist = horizontal;
      bestReticleNode = n;
    }
  }
  if (bestReticleNode) {
    self.aimReticleMesh.visible = true;
    self.aimReticleMesh.position.set(bestReticleNode.x, bestReticleNode.y + 0.15, bestReticleNode.z);
    self.aimReticleMesh.scale.setScalar(1 + Math.sin(self.animTime * 6.5) * 0.16);
    self.aimReticleMesh.rotation.z = self.animTime * 1.8;
    self.aimMarkerGroup.visible = true;
    self.aimMarkerGroup.position.set(bestReticleNode.x, bestReticleNode.y + 0.25, bestReticleNode.z);
    self.aimMarkerGroup.rotation.y = self.animTime * 1.7;
    let diamond = self.aimMarkerGroup.userData.diamond as THREE.Object3D | null | undefined;
    if (diamond === undefined) {
      diamond = self.aimMarkerGroup.getObjectByName('diamond') ?? null;
      self.aimMarkerGroup.userData.diamond = diamond;
    }
    if (diamond) diamond.position.y = 1.45 + Math.sin(self.animTime * 4.2) * 0.16;
  } else {
    self.aimReticleMesh.visible = false;
    self.aimMarkerGroup.visible = false;
  }

  const activeBeacons = scratchActiveBeacons;
  activeBeacons.clear();
  for (const b of raid.beacons) {
    activeBeacons.add(b.teamId);
    let bm = self.beaconMeshes.get(b.teamId);
    if (!bm) {
      bm = createReturnBeaconModel(b.color, self.kit);
      self.raidGroup.add(bm);
      self.beaconMeshes.set(b.teamId, bm);
    }
    bm.position.set(b.x, 0, b.z);
  }
  for (const [tid, bm] of self.beaconMeshes) {
    if (!activeBeacons.has(tid)) {
      self.raidGroup.remove(bm);
      self.disposeObject3D(bm);
      self.beaconMeshes.delete(tid);
    }
  }

  const activeBags = scratchActiveBags;
  activeBags.clear();
  for (const bag of raid.lootBags) {
    activeBags.add(bag.uid);
    let bm = self.bagMeshes.get(bag.uid);
    if (!bm) {
      bm = createLootBagModel(self.kit);
      self.raidGroup.add(bm);
      self.bagMeshes.set(bag.uid, bm);
    }
    bm.position.set(bag.x, bag.y + Math.sin(self.animTime * 2.5) * 0.14, bag.z);
  }
  for (const [uid, bm] of self.bagMeshes) {
    if (!activeBags.has(uid)) {
      self.raidGroup.remove(bm);
      self.disposeObject3D(bm);
      self.bagMeshes.delete(uid);
    }
  }

  self.syncSeaPois(raid);
  self.syncRaidPings(raid);
  const selfPlayer = raid.players.find((p) => p.playerId === snap.youPlayerId);
  const selfSonarActive = (selfPlayer?.sonarPulseSec ?? 0) > 0;
  self.syncSonarRing(selfPlayer, selfPos);

  const activePirates = scratchActivePirates;
  activePirates.clear();
  for (const pir of raid.pirates) {
    activePirates.add(pir.uid);
    let pm = self.pirateMeshes.get(pir.uid);
    if (!pm) {
      pm = createPirateBoatModel(self.kit, pir.tier, pir.faction);
      self.raidGroup.add(pm);
      self.pirateMeshes.set(pir.uid, pm);
    }
    const pos = interpolator.interpolatePirate(pir, alpha);
    const w = sampleRaidWave(pos.x, pos.z, self.animTime, storm);
    pm.position.set(pos.x, w.height * 0.65, pos.z);
    pm.rotation.order = 'YXZ';
    const fwdSlope = w.slopeX * Math.sin(pos.facingAngle) + w.slopeZ * Math.cos(pos.facingAngle);
    const sideSlope = w.slopeX * Math.cos(pos.facingAngle) - w.slopeZ * Math.sin(pos.facingAngle);
    pm.rotation.set(
      THREE.MathUtils.clamp(-fwdSlope * 0.42, -0.14, 0.14),
      pos.facingAngle,
      THREE.MathUtils.clamp(sideSlope * 0.42, -0.14, 0.14)
    );
    // Heavy fog hides distant pirate boats unless the team built the wok radar or pulsed sonar.
    const fogDist = Math.hypot(pir.x - snap.selfPos.x, pir.z - snap.selfPos.z);
    pm.visible = raid.radarOwned || selfSonarActive || raid.fogIntensity <= 0.5 || fogDist <= 42;
    const hs = self.hitSample;
    if (self.hitReact.sample(`pirate:${pir.uid}`, hs)) {
      pm.position.x += hs.offX;
      pm.position.z += hs.offZ;
      // Boats rock on the impact instead of squashing.
      pm.rotation.z += (hs.offX * Math.cos(pos.facingAngle) - hs.offZ * Math.sin(pos.facingAngle)) * 0.9;
    }
    self.hitFlash.set(pm, hs.flash > 0.02);
  }
  for (const [uid, pm] of self.pirateMeshes) {
    if (!activePirates.has(uid)) {
      self.hitFlash.set(pm, false);
      self.raidGroup.remove(pm);
      self.disposeObject3D(pm);
      self.pirateMeshes.delete(uid);
    }
  }

  const seenSharks = scratchSeenSharks;
  seenSharks.clear();
  for (const shark of raid.sharks ?? []) {
    seenSharks.add(shark.uid);
    const actor = self.ensureSharkActor(shark.uid);
    actor.visible = true;
    const sharkPos = interpolator.interpolateShark(shark, alpha);
    const bob = Math.sin(self.animTime * 3.1 + sharkPos.x * 0.08) * 0.05;
    actor.position.set(sharkPos.x, -0.14 + bob, sharkPos.z);
    actor.rotation.y = sharkPos.facingAngle;
    // Looked up every frame: the parts are replaced when the GLB arrives after the stand-in.
    const tailFin = actor.getObjectByName('tailFin');
    const jaw = actor.getObjectByName('jaw');
    const swim = getFishSwimStyle('entity:shark:sea');
    if (tailFin && !actor.userData.entityGlbUpgraded) {
      tailFin.rotation.y = Math.sin(self.animTime * 9 + shark.x) * 0.35;
    } else if (tailFin && swim) {
      // The body is bent in the shader; hang the tail fin on the end of that bend.
      const root = swimSwayAt(swim, tailFin.position.z, actor.position.x, actor.position.z);
      const ahead = swimSwayAt(swim, tailFin.position.z + 0.3, actor.position.x, actor.position.z);
      tailFin.position.x = root;
      tailFin.rotation.y = Math.atan2(ahead - root, 0.3) * 1.4;
    }
    if (jaw) {
      const bite = shark.state === 'FEED' ? (self.animTime * 1.6) % 1 : 0;
      jaw.rotation.x = jawAngle(bite, self.animTime * 6) + (shark.state === 'CHASE' ? 0.1 : 0);
    }
    const hs = self.hitSample;
    if (self.hitReact.sample(`shark:${shark.uid}`, hs)) {
      actor.position.x += hs.offX;
      actor.position.z += hs.offZ;
    }
    self.hitFlash.set(actor, hs.flash > 0.02);
    const prevState = self.prevSharkState.get(shark.uid);
    if (shark.state === 'FEED' && prevState !== 'FEED') {
      self.pools.spawnBurst(shark.feedX, 0.1, shark.feedZ, 0xef4444, 16);
      self.pools.spawnBurst(shark.feedX, 0.1, shark.feedZ, 0x991b1b, 10);
    }
    const prevHp = self.prevSharkHp.get(shark.uid);
    if (prevHp !== undefined && shark.hp < prevHp) {
      self.pools.spawnBurst(shark.x, 0.2, shark.z, 0xef4444, 12);
      self.pools.spawnBurst(shark.x, 0.2, shark.z, 0xffffff, 4);
      self.pools.spawnRing(shark.x, 0.08, shark.z, 0xef4444, 2.6, 0.45);
      self.damageNumbers.spawn(shark.x, 1.3, shark.z, prevHp - shark.hp, self.classifyRaidHit(raid, shark.x, shark.z));
    }
    self.prevSharkHp.set(shark.uid, shark.hp);
    self.prevSharkState.set(shark.uid, shark.state);
  }
  for (const [uid, actor] of self.sharkActors) {
    if (!seenSharks.has(uid)) {
      self.hitFlash.set(actor, false);
      self.raidGroup.remove(actor);
      self.disposeObject3D(actor);
      self.sharkActors.delete(uid);
      self.prevSharkHp.delete(uid);
      self.prevSharkState.delete(uid);
    }
  }

  const seenPlayers = scratchSeenPlayers;
  seenPlayers.clear();
  for (const pl of raid.players) {
    if (!pl.alive || pl.extracted) continue;
    seenPlayers.add(pl.playerId);
    const isTeammate = pl.teamId === snap.youTeamId;
    const actor = self.ensurePlayerActor(pl.playerId, pl.avatar, isTeammate, self.raidGroup);
    actor.root.visible = true;
    actor.teamRing.visible = true;

    const pos =
      pl.playerId === snap.youPlayerId ? selfPos : interpolator.interpolateRemotePlayer(pl, alpha);
    const aboardBoat = pl.aboardBoat !== false;
    const submerged = pos.y <= -0.6;
    const moveSpd =
      pl.playerId === snap.youPlayerId ? self.smoothedSelfSpeed : Math.hypot(pl.vx, pl.vz);

    // Render salvage boat independently: follows player when aboard, parks at surface when diving
    const bx = aboardBoat ? pos.x : (pl.boatX ?? pos.x);
    const bz = aboardBoat ? pos.z : (pl.boatZ ?? pos.z);
    const bYaw = aboardBoat ? pos.facingAngle : (pl.boatFacing ?? pos.facingAngle);
    const isSelfPlayer = pl.playerId === snap.youPlayerId;
    const draftMeters =
      isSelfPlayer && aboardBoat ? calcBoatLoad(snap.selfInventory).draftMeters : 0;
    const bw = sampleRaidWave(bx, bz, self.animTime, storm);
    const waveLift = bw.height * 0.65;

    actor.root.position.set(
      pos.x,
      aboardBoat && !submerged ? pos.y + waveLift - draftMeters * 0.85 : pos.y,
      pos.z
    );
    actor.root.scale.setScalar(1.05);
    actor.root.rotation.y = pos.facingAngle;

    actor.boatGroup.visible = true;
    actor.boatGroup.position.set(bx, waveLift - draftMeters, bz);
    actor.boatGroup.rotation.order = 'YXZ';
    const bFwdSlope = bw.slopeX * Math.sin(bYaw) + bw.slopeZ * Math.cos(bYaw);
    const bSideSlope = bw.slopeX * Math.cos(bYaw) - bw.slopeZ * Math.sin(bYaw);
    actor.boatGroup.rotation.set(
      THREE.MathUtils.clamp(-bFwdSlope * 0.40, -0.13, 0.13),
      bYaw,
      THREE.MathUtils.clamp(bSideSlope * 0.40, -0.13, 0.13)
    );
    const boatLv = (pl.gear.boatLevel ?? 1) as 1 | 2 | 3 | 4;
    for (const t of [1, 2, 3, 4] as const) {
      actor.boatTierMeshes[t].visible = t === boatLv;
    }
    actor.propeller.position.z =
      boatLv === 4 ? -2.95 : boatLv === 3 ? -2.65 : boatLv === 2 ? -2.25 : -2.05;
    actor.boatBoostFlame.position.z =
      boatLv === 4 ? -3.35 : boatLv === 3 ? -3.05 : boatLv === 2 ? -2.75 : -2.55;
    const activeTierMesh = actor.boatTierMeshes[boatLv];
    let boatRadar = activeTierMesh.userData.boatRadar as THREE.Object3D | null | undefined;
    if (boatRadar === undefined) {
      boatRadar = activeTierMesh.getObjectByName('boatRadar') ?? null;
      activeTierMesh.userData.boatRadar = boatRadar;
    }
    if (boatRadar) boatRadar.rotation.y = self.animTime * 1.65;
    let boatFlags = activeTierMesh.userData.boatFlags as THREE.Object3D | null | undefined;
    if (boatFlags === undefined) {
      boatFlags = activeTierMesh.getObjectByName('boatFlags') ?? null;
      activeTierMesh.userData.boatFlags = boatFlags;
    }
    if (boatFlags) boatFlags.rotation.y = Math.sin(self.animTime * 5.5 + bx * 0.2) * 0.08;
    const boosting = aboardBoat && (pl.boatBoostSec ?? 0) > 0;
    actor.boatBoostFlame.visible = boosting;
    if (boosting) {
      const pulse = 0.85 + Math.sin(self.animTime * 34) * 0.25;
      actor.boatBoostFlame.scale.set(pulse, 0.9 + Math.sin(self.animTime * 28) * 0.28, pulse);
    }
    actor.boatMarkerRing.visible = !aboardBoat && pl.playerId === snap.youPlayerId;
    actor.propeller.rotation.z = aboardBoat ? self.animTime * 16 : self.animTime * 2.5;

    updatePlayerActorPose(actor, {
      animTime: self.animTime,
      speed: moveSpd,
      inRaid: true,
      inBoat: aboardBoat,
      submerged,
      weaponLevel: pl.gear.weaponLevel,
      boatLevel: boatLv
    });

    // Circular salvage grab flash: a soft gold/blue burst on the frame the grab resolves.
    const flash = pl.grabFlashSec ?? 0;
    const prevFlash = self.prevGrabFlash.get(pl.playerId) ?? 0;
    if (flash > 0 && flash > prevFlash) {
      self.pools.spawnBurst(pos.x, pos.y + 0.6, pos.z, 0xfde047, 14);
      self.pools.spawnBurst(pos.x, pos.y + 0.4, pos.z, 0x38bdf8, 10);
    }
    self.prevGrabFlash.set(pl.playerId, flash);

    const prevHook = self.prevHookState.get(pl.playerId) ?? { active: false, latched: false };
    let hookPos = self.hookSmoothPos.get(pl.playerId);
    if (pl.hook.active) {
      if (!hookPos) {
        hookPos = { x: pl.hook.x, y: pl.hook.y, z: pl.hook.z };
        self.hookSmoothPos.set(pl.playerId, hookPos);
      } else {
        const k = 1 - Math.exp(-self.lastRenderDt * 24);
        hookPos.x += (pl.hook.x - hookPos.x) * k;
        hookPos.y += (pl.hook.y - hookPos.y) * k;
        hookPos.z += (pl.hook.z - hookPos.z) * k;
      }
    } else {
      self.hookSmoothPos.delete(pl.playerId);
    }
    const hookX = hookPos?.x ?? pl.hook.x;
    const hookY = hookPos?.y ?? pl.hook.y;
    const hookZ = hookPos?.z ?? pl.hook.z;
    const isLatched = Boolean(pl.hook.active && pl.hook.latchedNodeUid);
    if (!prevHook.latched && isLatched) {
      self.pools.spawnBurst(pl.hook.x, pl.hook.y, pl.hook.z, 0xfacc15, 12);
      self.pools.spawnBurst(pl.hook.x, pl.hook.y, pl.hook.z, 0x38bdf8, 8);
    } else if (prevHook.active && prevHook.latched && !pl.hook.active) {
      self.pools.spawnBurst(pos.x, pos.y + 1.2, pos.z, 0xfde047, 10);
    }
    self.prevHookState.set(pl.playerId, { active: pl.hook.active, latched: isLatched });

    if (pl.hook.active) {
      actor.hookLine.visible = true;
      actor.clawMesh.visible = true;
      // Claw model and rope colour follow that player's hook level (Lv1 rope / Lv2 / Lv3 steel).
      const hookLevel = pl.gear?.hookLevel ?? 1;
      if (actor.clawMesh.userData.hookLevel !== hookLevel || !actor.clawMesh.userData.clawUpgraded) {
        updateGrapplingClawLevel(actor.clawMesh, self.kit, hookLevel);
        (actor.hookLine.material as THREE.LineBasicMaterial).color.setHex(getHookRopeStyle(hookLevel).colorHex);
      }
      const startX = pos.x;
      const startY = pos.y + 0.72;
      const startZ = pos.z;
      const posAttr = actor.hookLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      const segCount = posAttr.count - 1;
      for (let s = 0; s <= segCount; s++) {
        const t = s / segCount;
        const baseX = startX + (hookX - startX) * t;
        const baseY = startY + (hookY - startY) * t;
        const baseZ = startZ + (hookZ - startZ) * t;
        const whip = !pl.hook.returning
          ? Math.sin(t * Math.PI) * Math.sin(self.animTime * 28 - t * 9) * 0.34
          : isLatched
            ? Math.sin(t * Math.PI) * Math.sin(self.animTime * 42 + t * 6) * 0.09
            : Math.sin(t * Math.PI) * -0.18;
        posAttr.setXYZ(s, baseX + whip * 0.45, baseY + Math.abs(whip) * 0.55, baseZ - whip * 0.45);
      }
      posAttr.needsUpdate = true;

      actor.clawMesh.position.set(hookX, hookY, hookZ);
      actor.clawMesh.lookAt(hookX + pl.hook.dirX, hookY + pl.hook.dirY, hookZ + pl.hook.dirZ);
      actor.clawMesh.rotateZ(pl.hook.returning ? self.animTime * 8 : self.animTime * 16);
      actor.clawMesh.scale.setScalar((isLatched ? 1.28 : 1.0) * getHookRopeStyle(pl.gear?.hookLevel ?? 1).clawScale);
      if (isLatched && Math.sin(self.animTime * 35) > 0.85) {
        self.pools.spawnBurst(hookX, hookY, hookZ, 0xbae6fd, 3);
      }
    } else {
      actor.hookLine.visible = false;
      actor.clawMesh.visible = false;
    }
  }
  for (const [pid, actor] of self.playerActors) {
    if (!seenPlayers.has(pid)) {
      actor.root.visible = false;
      actor.boatGroup.visible = false;
      actor.boatMarkerRing.visible = false;
      actor.hookLine.visible = false;
      actor.clawMesh.visible = false;
    }
  }
}

export function createPoiMesh(
  self: RaidRendererHost,
  kind: SeaPoiKind
): { group: THREE.Group; ring: THREE.Mesh; beam: THREE.Mesh } {
  const group = new THREE.Group();
  const whiteMat = toonColor(self.kit, 0xf8fafc);
  const tealMat = toonColor(self.kit, 0x0ea5e9);
  const amberMat = toonColor(self.kit, 0xf59e0b);
  if (kind === 'sunken_store') {
    // Flooded convenience store roof + striped awning + neon sign + floating cooler
    const slabMat = toonColor(self.kit, 0x94a3b8);
    const base = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.45, 2.5), slabMat);
    base.position.y = 0.08;
    base.rotation.z = 0.1;
    const counter = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 0.7), whiteMat);
    counter.position.set(-0.5, 0.48, -0.35);
    counter.rotation.z = 0.1;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.36, 2.85), self.kit.hullRed);
    roof.position.set(0, 1.02, 0);
    roof.rotation.z = 0.13;
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(3.84, 0.18, 0.22), whiteMat);
    fascia.position.set(0, 0.94, 1.38);
    fascia.rotation.z = 0.13;
    for (const px of [-1.45, 1.45]) {
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 1.05, 6), self.kit.rustIron);
      pillar.position.set(px, 0.52, 1.05);
      pillar.rotation.z = 0.11;
      group.add(pillar);
    }
    const signPost = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.7, 6), self.kit.rustIron);
    signPost.position.set(0.15, 1.35, 0.72);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.85, 0.22), self.kit.barrelYellow);
    sign.position.set(0.15, 1.82, 0.72);
    sign.rotation.z = -0.08;
    const signBand = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.24, 0.26), tealMat);
    signBand.position.set(0.15, 1.82, 0.72);
    signBand.rotation.z = -0.08;
    const cooler = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.55, 0.72), self.kit.barrelBlue);
    cooler.position.set(1.45, 0.22, 0.65);
    cooler.rotation.y = 0.4;
    group.add(base, counter, roof, fascia, signPost, sign, signBand, cooler);
  } else if (kind === 'cargo_barge') {
    // Industrial cargo barge with deck planking, ribbed containers, tilted crane boom & life ring
    const hull = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.72, 2.75), self.kit.rustIron);
    hull.position.y = 0.18;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(4.15, 0.14, 2.4), self.kit.woodDeck);
    deck.position.y = 0.56;
    const prow = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.72, 2.6, 6), amberMat);
    prow.rotation.x = Math.PI / 2;
    prow.position.set(2.25, 0.24, 0);
    const c1 = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.12, 1.36), self.kit.barrelBlue);
    c1.position.set(-1.05, 1.18, -0.15);
    const c2 = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.12, 1.32), self.kit.barrelYellow);
    c2.position.set(0.95, 1.18, 0.22);
    c2.rotation.y = 0.12;
    for (let i = -2; i <= 2; i++) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.06, 1.42), tealMat);
      rib.position.set(-1.05 + i * 0.34, 1.18, -0.15);
      group.add(rib);
    }
    const craneMast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 2.35, 6), amberMat);
    craneMast.position.set(-1.75, 1.72, 0.85);

    const craneBoom = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 2.4), amberMat);
    craneBoom.position.set(-1.2, 2.75, 0.15);
    craneBoom.rotation.set(-0.35, 0.45, 0);
    const lifering = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.08, 6, 12), self.kit.hullRed);
    lifering.position.set(-2.22, 0.55, 0);
    lifering.rotation.y = Math.PI / 2;
    group.add(hull, deck, prow, c1, c2, craneMast, craneBoom, lifering);
  } else {
    // Pirated wooden wreck with sculpted hull, stern cabin, tall leaning mast & tattered sail
    const hull = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.48, 4.1, 8), self.kit.woodDeck);
    hull.rotation.z = Math.PI / 2;
    hull.rotation.y = 0.28;
    hull.position.y = 0.24;
    const bow = new THREE.Mesh(new THREE.ConeGeometry(1.02, 1.45, 8), self.kit.woodTrim);
    bow.rotation.z = -Math.PI / 2;
    bow.rotation.y = 0.28;
    bow.position.set(2.55, 0.34, -0.72);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.95, 1.65), self.kit.woodTrim);
    cabin.position.set(-1.15, 0.88, 0.32);
    cabin.rotation.y = 0.28;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 3.25, 6), self.kit.woodTrim);
    mast.position.set(0.25, 1.58, -0.06);
    mast.rotation.z = 0.24;
    const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 2.1, 6), self.kit.woodTrim);
    yard.position.set(0.45, 2.35, -0.06);
    yard.rotation.x = Math.PI / 2;
    yard.rotation.y = 0.28;
    const sail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.25, 1.85), whiteMat);
    sail.position.set(0.48, 1.75, -0.06);
    sail.rotation.set(0, 0.28, 0.24);
    const flag = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.52, 0.08), self.kit.hullRed);
    flag.position.set(0.88, 2.95, -0.18);
    group.add(hull, bow, cabin, mast, yard, sail, flag);
  }
  addComicOutline(group, self.kit.outlineMat, 1.045);

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.16, 0.55, 8.5, 10, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  beam.position.y = 4.3;
  beam.userData.noOutline = true;

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(8.8, 9.5, 40),
    new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45,
      depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.12;
  ring.userData.noOutline = true;
  group.add(beam, ring);
  return { group, ring, beam };
}

export function syncSeaPois(self: RaidRendererHost, raid: SeaRaidSnapshot): void {
  const active = scratchActivePois;
  active.clear();
  for (const poi of raid.pois ?? []) {
    active.add(poi.uid);
    let entry = self.poiMeshes.get(poi.uid);
    if (!entry) {
      entry = self.createPoiMesh(poi.kind);
      self.raidGroup.add(entry.group);
      self.poiMeshes.set(poi.uid, entry);
    }
    entry.group.position.set(poi.x, Math.sin(self.animTime * 1.8 + poi.x) * 0.1, poi.z);
    entry.beam.visible = !poi.looted;
    entry.ring.visible = !poi.looted;
    const progress = Math.max(0, Math.min(1, poi.progressSec / Math.max(0.1, poi.channelRequiredSec)));
    (entry.ring.material as THREE.MeshBasicMaterial).color.setHex(progress > 0 ? 0x4ade80 : 0xfacc15);
    entry.ring.scale.setScalar(progress > 0 ? 1 - progress * 0.35 : 1);
    if (poi.looted) entry.group.scale.setScalar(0.86);
  }
  for (const [uid, entry] of self.poiMeshes) {
    if (!active.has(uid)) {
      self.raidGroup.remove(entry.group);
      self.disposeObject3D(entry.group);
      self.poiMeshes.delete(uid);
    }
  }
}

export function syncSonarRing(
  self: RaidRendererHost,
  selfPlayer: SeaRaidSnapshot['players'][number] | undefined,
  selfPos: { x: number; y: number; z: number }
): void {
  const pulse = selfPlayer?.sonarPulseSec ?? 0;
  if (!selfPlayer || pulse <= 0) {
    self.sonarRingMesh.visible = false;
    return;
  }
  const cfg = boatTierConfig(selfPlayer.gear.boatLevel);
  const t = 1 - Math.max(0, Math.min(1, pulse / Math.max(0.1, cfg.sonarDurationSec)));
  const wave = (t * 2.4) % 1;
  self.sonarRingMesh.visible = true;
  self.sonarRingMesh.position.set(selfPos.x, 0.16, selfPos.z);
  self.sonarRingMesh.scale.setScalar(Math.max(4, wave * cfg.sonarRadius));
  self.sonarRingMat.opacity = (1 - wave) * 0.68;
}

export function syncRaidPings(self: RaidRendererHost, raid: SeaRaidSnapshot): void {
  const colorMap: Record<RaidPingKind, number> = {
    loot: 0xfacc15,
    danger: 0xef4444,
    extract: 0x22c55e,
    help: 0x38bdf8
  };
  const active = scratchActivePings;
  active.clear();
  for (const ping of raid.pings ?? []) {
    active.add(ping.uid);
    let entry = self.pingMeshes.get(ping.uid);
    if (!entry) {
      const group = new THREE.Group();
      const hex = colorMap[ping.kind] ?? 0xfacc15;
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.36, 9, 10, 1, true),
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.42,
          side: THREE.DoubleSide,
          depthWrite: false
        })
      );
      beam.position.y = 4.5;
      const diamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.65, 0),
        new THREE.MeshBasicMaterial({ color: hex })
      );
      diamond.position.y = 2.8;
      group.add(beam, diamond);
      group.userData.noOutline = true;
      self.raidGroup.add(group);
      entry = { group, diamond };
      self.pingMeshes.set(ping.uid, entry);
    }
    entry.group.position.set(ping.x, 0, ping.z);
    entry.diamond.rotation.y = self.animTime * 3.2;
    entry.diamond.position.y = 2.8 + Math.sin(self.animTime * 4) * 0.35;
  }
  for (const [uid, entry] of self.pingMeshes) {
    if (!active.has(uid)) {
      self.raidGroup.remove(entry.group);
      self.disposeObject3D(entry.group);
      self.pingMeshes.delete(uid);
    }
  }
}

/** Crit when a boat ram just landed next to the victim, otherwise a normal hit. */
export function classifyRaidHit(
  self: RaidRendererHost,
  raid: { players: ReadonlyArray<{ x: number; z: number; boatRamCooldownSec?: number }> },
  x: number,
  z: number
): DamageNumberKind {
  for (const pl of raid.players) {
    const dist = Math.hypot(pl.x - x, pl.z - z);
    if (classifyEnemyHit({ ramCooldownSec: pl.boatRamCooldownSec, distanceToRammer: dist }) === 'crit') {
      return 'crit';
    }
  }
  return 'hit';
}

/** Shows/updates the point-targeted salvage circle (radius in world meters). */
export function setSalvageTarget(
  self: RaidRendererHost,
  target: { x: number; y?: number; z: number; radius: number; valid: boolean } | null
): void {
  if (!target) {
    self.salvageReticle.visible = false;
    return;
  }
  self.salvageReticle.visible = true;
  self.salvageReticle.position.set(target.x, (target.y ?? 0) + 0.16, target.z);
  self.salvageReticle.scale.setScalar(Math.max(0.6, target.radius));
  const color = target.valid ? 0xfde047 : 0xef4444;
  self.salvageRingMat.color.setHex(color);
  self.salvageFillMat.color.setHex(color);
}

export function ensureSharkActor(self: RaidRendererHost, uid: string): THREE.Group {
  const existing = self.sharkActors.get(uid);
  if (existing) return existing;
  const group = createSeaSharkModel(self.kit);
  self.raidGroup.add(group);
  self.sharkActors.set(uid, group);
  return group;
}
