import { sailFlag } from './lodgeSurface.ts';
import * as THREE from 'three';
import { lampClock, lampNight, syncJellyLamp, type LampSignals } from './jellyLamp.ts';
import { bindBuildingAnim, carryBuildingAnim, syncFacilityMotion, type RaftSignals } from './facilityMotion.ts';
import { eelFx, eelSparkPoint } from './eelRig.ts';
import { lanternStrength } from './fxManager.ts';
import { netFx, netPoint, netShadowTurn } from './netRig.ts';
import { CORAL_CHIP_COLORS, coralTurn, createCoralPose, stepCoralPose, type CoralPose } from './coralRig.ts';
import { ecologySplash, syncEcologyRig, type EcologySignals } from './ecologyMotion.ts';
import { hammerPoint, syncGuardRig } from './guardMotion.ts';
import { netSide } from './shoreNet.ts';
import { BUILDINGS, RAFT_GRID_CONFIG, buildingCenter, buildingCells, buildingStockCap } from '../../shared/config/buildings.ts';
import { SHELTER_DEFENSE_CONFIG } from '../../shared/config/shelterDefense.ts';
import {
  canLinkBuildings,
  getBuildingUtilityPorts,
  getFacilityLinkBonuses
} from '../../shared/sim/shelterSim.ts';
import { ecologyHalt, workSide } from '../../shared/sim/ecologyOps.ts';
import { computePlacementSpotsCached } from './placementCache.ts';
import { createPooledMicroWeatherGroup } from './microWeatherPool.ts';
import { computeAdjacency, previewAdjacency, type AdjacencySnapshot } from '../../shared/config/adjacency.ts';
import { WALL_DEFS, isWallKind, wallCollisionCenter } from '../../shared/config/walls.ts';
import { isHostileFishKind } from '../../shared/config/hostileFish.ts';
import { previewFarmFishSpecies } from '../../shared/config/fishCatalog.ts';
import { findNpcEvent } from '../../shared/config/npcEvents.ts';
import type {
  AuthoritativeWorldSnapshot,
  BarricadeSide,
  BuildingKind,
  NpcId,
  PlacedBuilding,
  RaftWallState,
  ShelterState,
  WallKind
} from '../../shared/types.ts';
import type { SnapshotInterpolator } from '../net/interpolator.ts';
import {
  createGrapplingClawModel,
  createPlayerRaftActor,
  updatePlayerActorPose
} from './entityModels.ts';
import { box } from './primitiveHelpers.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import {
  TURRET_ARM_COCKED,
  TURRET_ARM_RELEASE,
  turretArmAngle,
  turretAttackKind,
  turretBlowerSpinBoost,
  turretStoneScale,
  turretTeslaDischarge
} from './turretThrow.ts';
import { createMooredBoatModel } from './sceneryModels.ts';
import type { AdjacencyCandidate } from './adjacencyPreview.ts';
import { createNpcModel } from './npcModels.ts';
import { animateAdjacencyFx, syncAdjacencyFx } from './adjacencyFx.ts';
import { syncCaptiveActors } from './captiveActors.ts';
import { createHostileFishModel } from './fishModels.ts';
import { getFishSwimStyle, swimSwayAt } from './fishSwim.ts';
import { disposeObject3D as disposeModelTree } from './geometryOwnership.ts';
import {
  attachFishFarmSpeciesVisuals,
  getBuildingAssetKey,
  getWallAssetKey
} from './modelLoader.ts';
import { NPC_POS, WALL_SIDE_YAW } from './sceneConsts.ts';
import type { SceneRenderer } from './sceneRenderer.ts';
import { describeUtilityReach, planUtilityReach } from '../../shared/sim/utilityReach.ts';

let cachedAdjSig = '';
let cachedAdjSnap: AdjacencySnapshot | null = null;

/**
 * Memoizes `computeAdjacency` behind a compact structural signature so `syncShelterScene`
 * and `worldOverlay.updateWorldLabels` share one evaluation across static frames.
 */
export function getCachedAdjacency(buildings: readonly PlacedBuilding[]): AdjacencySnapshot {
  let sig = `${buildings.length}|`;
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    sig += `${b.uid}:${b.kind}:${b.gx},${b.gz}:${b.level}:${b.hp > 0 ? 1 : 0}`;
    // A sponge filter helps only once it is finished, and not while its settling box is full.
    if ((b.constructionSec ?? 0) > 0) sig += ':c';
    if (b.kind === 'sponge_filter' && b.readyQty >= buildingStockCap(b.kind, b.level)) sig += ':f';
    sig += ';';
  }
  if (cachedAdjSnap && sig === cachedAdjSig) return cachedAdjSnap;
  cachedAdjSig = sig;
  cachedAdjSnap = computeAdjacency(buildings);
  return cachedAdjSnap;
}

/** How far the busiest finished purifier beside a sponge filter has got with its next pouch. */
function purifierProgressBeside(buildings: readonly PlacedBuilding[], sponge: PlacedBuilding): number {
  let best = 0;
  for (const p of buildings) {
    if ((p.kind !== 'water_purifier' && p.kind !== 'sea_purifier') || p.hp <= 0 || (p.constructionSec ?? 0) > 0) continue;
    if (Math.abs(p.gx - sponge.gx) + Math.abs(p.gz - sponge.gz) !== 1) continue;
    best = Math.max(best, p.progressSec / (BUILDINGS[p.kind].levels[p.level].productionIntervalSec ?? 1));
  }
  return Math.min(1, best);
}

const npcWalkGridCache = new WeakMap<
  object,
  {
    sig: string;
    tileKeys: Set<string>;
    buildingCellOccupancy: Set<string>;
    blockedCells: Set<string>;
  }
>();

export type ShelterRendererHost = Pick<
  SceneRenderer,
  | 'adjacencyFx'
  | 'adjacencyHitsByCell'
  | 'adjacencyHover'
  | 'adjacencyPreview'
  | 'adjacencyPreviewSig'
  | 'aimMarkerGroup'
  | 'aimReticleMesh'
  | 'animTime'
  | 'attackRangeGroup'
  | 'buildingFxNext'
  | 'buildingMeshes'
  | 'oxygenFocus'
  | 'pondSchool'
  | 'raftEvents'
  | 'daylight'
  | 'smoothedStorm'
  | 'farView'
  | 'captiveActors'
  | 'captiveRafts'
  | 'focusMarker'
  | 'clearAdjacencyPreview'
  | 'clearBuildingAttackRange'
  | 'createConstructionFrame'
  | 'disposeObject3D'
  | 'disposeWallGroup'
  | 'ensurePlayerActor'
  | 'ghostWallKind'
  | 'ghostWallMat'
  | 'ghostWallMesh'
  | 'hitFlash'
  | 'hitReact'
  | 'hitSample'
  | 'hostileFishActors'
  | 'hostileFishFxAt'
  | 'hostileFishLastPos'
  | 'isDisposed'
  | 'kit'
  | 'kitMaterials'
  | 'lastRenderDt'
  | 'lastWireLinkSig'
  | 'lastWirePortSig'
  | 'microWeatherActors'
  | 'modelLoader'
  | 'npcActors'
  | 'npcWander'
  | 'oceanMat'
  | 'playerActors'
  | 'playerVisual'
  | 'pools'
  | 'powerCableMat'
  | 'raidGroup'
  | 'salvageReticle'
  | 'scaffoldMat'
  | 'shelterBoat'
  | 'shelterBoatLevel'
  | 'shelterBoatPopSec'
  | 'shelterGroup'
  | 'shelterWorkshop'
  | 'smoothedSelfSpeed'
  | 'syncAdjacencyPreview'
  | 'syncNpcActors'
  | 'syncUtilityLinks'
  | 'syncWalls'
  | 'turretThrow'
  | 'utilityPreview'
  | 'utilityPreviewSig'
  | 'utilityReachHint'
  | 'wallHitSeen'
  | 'wallMeshes'
  | 'waterPipeMat'
  | 'wireLinksGroup'
  | 'wirePortsGroup'
>;

function createBuildingPlaceholder(kit: MaterialKit, kind: BuildingKind): THREE.Group {
  const g = new THREE.Group();
  g.userData.isPlaceholder = true;
  g.userData.isGlbAsset = false;
  const span = kind === 'camp_core' ? 2.8 : 1.35;
  const height = kind === 'camp_core' ? 1.15 : 0.72;
  const pallet = new THREE.Mesh(box(span + 0.12, 0.18, span + 0.12), kit.woodDeck);
  pallet.position.y = 0.25;
  const body = new THREE.Mesh(box(span * 0.68, height, span * 0.68), kit.woodTrim);
  body.position.y = 0.34 + height * 0.5;
  g.add(pallet, body);
  return g;
}

function createWallPlaceholder(kit: MaterialKit, kind: WallKind): THREE.Group {
  const g = new THREE.Group();
  g.userData.isPlaceholder = true;
  g.userData.isGlbAsset = false;
  const water = WALL_DEFS[kind]?.footprint === 'water_cell';
  const beam = new THREE.Mesh(
    box(2.4, water ? 0.42 : 0.72, water ? 0.55 : 0.28),
    water ? kit.woodTrim : kit.rustIron
  );
  beam.position.set(0, water ? 0.22 : 0.36, water ? 0 : 1.05);
  g.add(beam);
  return g;
}

function applyGhostWallMaterial(model: THREE.Group, ghostMat: THREE.Material): void {
  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.isOutline) {
      obj.visible = false;
      return;
    }
    obj.material = ghostMat;
    obj.castShadow = obj.receiveShadow = false;
  });
  model.userData.isGhost = true;
}

const scratchActiveBuildings = new Set<string>();
const scratchSpark = new THREE.Vector3();
const raftSignals: RaftSignals = {
  away: 0, homeAge: Infinity, charge: 0, night: 0, work: null, workAge: Infinity, gauge: 1
};
const lampSignals: LampSignals = { wind: 0, near: true, on: true };
const ecologySignals: EcologySignals = { halt: null, yaw: 0, clean: 0, swell: 0 };
const scratchSeenPlayers = new Set<string>();
const scratchWallHitAges = new Map<string, number>();
const scratchActiveWallUids = new Set<string>();
const scratchWallGroupsBySig = new Map<string, RaftWallState[]>();
const scratchWallGroupListPool: RaftWallState[][] = [];
const scratchSeenHostileFish = new Set<string>();
const scratchSeenMicroWeather = new Set<string>();

export function syncShelterScene(
  self: ShelterRendererHost,
  snap: AuthoritativeWorldSnapshot,
  interpolator: SnapshotInterpolator,
  alpha: number,
  selfPos: { x: number; y: number; z: number; facingAngle: number },
  dt: number,
  showBuildHints: boolean,
  demolishMode: boolean,
  buildPlacementKind: BuildingKind | 'barricade' | WallKind | null,
  deckPlacement: boolean,
  wireMode = false,
  wireSourceUid: string | null = null,
  relocateUid: string | null = null
): void {
  self.syncNpcActors(snap.shelter.npcEvents?.activeEventId ?? null, dt, snap.shelter);
  self.syncUtilityLinks(snap.shelter, wireMode, wireSourceUid);
  const buildingAdjacency = getCachedAdjacency(snap.shelter.buildings);
  self.aimReticleMesh.visible = false;
  self.aimMarkerGroup.visible = false;
  self.salvageReticle.visible = false;
  self.pools.syncShelterTiles(
    snap.shelter.tiles,
    showBuildHints,
    snap.shelter.buildings,
    snap.shelter.walls ?? []
  );
  self.pools.syncBarricades(snap.shelter.barricades ?? []);
  self.syncWalls(snap.shelter, dt);
  // Facility placement / relocation is the only session that can trigger adjacency combos.
  const { spots: placementSpots, adjacencySession } = computePlacementSpotsCached(snap.shelter, {
    relocateUid,
    deckPlacement,
    buildPlacementKind,
    selfX: selfPos.x,
    selfZ: selfPos.z
  });
  self.pools.syncBuildHints(placementSpots);
  if (adjacencySession) {
    self.syncAdjacencyPreview(
      snap,
      adjacencySession.spots,
      adjacencySession.kind,
      adjacencySession.level,
      adjacencySession.ignoreUid
    );
  } else {
    self.clearAdjacencyPreview();
  }
  syncUtilityReachPreview(self, snap, adjacencySession);

  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  if (snap.shelter.tiles.length > 0) {
    let minGx = Number.POSITIVE_INFINITY;
    let maxGx = Number.NEGATIVE_INFINITY;
    let minGz = Number.POSITIVE_INFINITY;
    let maxGz = Number.NEGATIVE_INFINITY;
    for (const t of snap.shelter.tiles) {
      if (t.gx < minGx) minGx = t.gx;
      if (t.gx > maxGx) maxGx = t.gx;
      if (t.gz < minGz) minGz = t.gz;
      if (t.gz > maxGz) maxGz = t.gz;
    }
    self.oceanMat.uniforms.uRaftBounds.value.set(
      (minGx - 0.5) * step,
      (minGz - 0.5) * step,
      (maxGx + 0.5) * step,
      (maxGz + 0.5) * step
    );
    self.shelterWorkshop.position.set((minGx + 0.25) * step, 0.27, (minGz - 1.25) * step);
    self.shelterWorkshop.visible = false;
    const curBoatLv = (snap.selfGear.boatLevel ?? 1) as 1 | 2 | 3 | 4;
    const dockX = (maxGx + 1.35) * step;
    const dockZ = (minGz + maxGz) * 0.5 * step;
    if (curBoatLv !== self.shelterBoatLevel) {
      self.shelterGroup.remove(self.shelterBoat);
      self.disposeObject3D(self.shelterBoat);
      self.shelterBoat = createMooredBoatModel(self.kit, curBoatLv);
      self.shelterGroup.add(self.shelterBoat);
      self.shelterBoatLevel = curBoatLv;
      self.shelterBoatPopSec = 0.65;
      self.pools.spawnBurst(dockX, 0.85, dockZ, 0xfde047, 14);
      self.pools.spawnBurst(dockX, 1.05, dockZ, 0x22d3ee, 14);
    }
    self.shelterBoat.position.set(dockX, Math.sin(self.animTime * 1.9) * 0.07, dockZ);
    self.shelterBoat.rotation.set(
      Math.sin(self.animTime * 1.35) * 0.018,
      -0.22,
      Math.sin(self.animTime * 1.7) * 0.025
    );
    if (self.shelterBoatPopSec > 0) {
      self.shelterBoatPopSec = Math.max(0, self.shelterBoatPopSec - dt);
      const s = 1 + Math.sin((self.shelterBoatPopSec / 0.65) * Math.PI) * 0.16;
      self.shelterBoat.scale.setScalar(s);
    } else {
      self.shelterBoat.scale.setScalar(1);
    }
    let mooredRadar = self.shelterBoat.userData.mooredRadar as THREE.Object3D | null | undefined;
    if (mooredRadar === undefined) {
      mooredRadar = self.shelterBoat.getObjectByName('boatRadar') ?? null;
      self.shelterBoat.userData.mooredRadar = mooredRadar;
    }
    if (mooredRadar) mooredRadar.rotation.y = self.animTime * 1.6;
    let mooredFlags = self.shelterBoat.userData.mooredFlags as THREE.Object3D | null | undefined;
    if (mooredFlags === undefined) {
      mooredFlags = self.shelterBoat.getObjectByName('boatFlags') ?? null;
      self.shelterBoat.userData.mooredFlags = mooredFlags;
    }
    if (mooredFlags) mooredFlags.rotation.y = Math.sin(self.animTime * 5.2) * 0.08;
  }

  const activeB = scratchActiveBuildings;
  activeB.clear();
  self.pondSchool?.begin();
  const events = self.raftEvents;
  raftSignals.away = events?.away ?? 0;
  raftSignals.homeAge = events?.homeAge ?? Infinity;
  raftSignals.charge = events?.charge ?? 0;
  raftSignals.night = 1 - self.daylight;
  raftSignals.workAge = events?.workAge ?? Infinity;
  raftSignals.gauge = snap.selfGear.durability / Math.max(1, snap.selfGear.maxDurability);
  lampClock.value = self.animTime;
  lampNight.value = lanternStrength(self.daylight, self.smoothedStorm);
  const playingBench = events?.work ? events.benchFor(snap.shelter.buildings, selfPos) : null;
  for (const b of snap.shelter.buildings) {
    activeB.add(b.uid);
    const worker =
      b.kind === 'pedal_generator' &&
      (snap.shelter.captives ?? []).some(
        (c) => c.assignmentUid === b.uid && c.workKind === 'pedal_generator'
      );
    const fishSpecies =
      b.kind === 'fish_farm'
        ? previewFarmFishSpecies({
            storm: snap.shelter.weatherPhase === 'STORM_ACTIVE',
            oxygen: (buildingAdjacency.glowChance.get(b.uid) ?? 0) > 0,
            golden: (buildingAdjacency.koiChance.get(b.uid) ?? 0) > 0
          })
        : undefined;
    const campStage = (
      b.kind === 'camp_core'
        ? Math.max(1, Math.min(5, Math.max(b.level, snap.shelter.progression?.campLevel ?? 1)))
        : b.level
    ) as 1 | 2 | 3 | 4 | 5;
    const visualLevel = Math.min(3, campStage) as 1 | 2 | 3;
    const existing = self.buildingMeshes.get(b.uid);
    const plainSig = `${b.kind}:${campStage}:${worker ? 'worker' : 'idle'}:${b.lampVariety ?? ''}`;
    // Revised farms swap their fish in place, so a passing storm no longer rebuilds the building.
    const sig = existing?.anim.pond ? plainSig : `${plainSig}${fishSpecies ?? ''}`;
    if (!existing || existing.sig !== sig) {
      const isUpgrade = Boolean(existing);
      if (existing) {
        self.shelterGroup.remove(existing.mesh);
        self.disposeObject3D(existing.mesh);
      }
      const assetKey = getBuildingAssetKey(b.kind as BuildingKind, visualLevel, {
        worker,
        campStage
      });
      let createdEntry: NonNullable<ReturnType<typeof self.buildingMeshes.get>>;
      const mesh = self.modelLoader.loadOrFallback(
        assetKey,
        () => createBuildingPlaceholder(self.kit, b.kind as BuildingKind),
        self.kit,
        (glbClone) => {
          if (
            self.isDisposed ||
            self.buildingMeshes.get(b.uid) !== createdEntry ||
            createdEntry.sig !== sig
          ) {
            self.disposeObject3D(glbClone);
            return;
          }
          const oldMesh = createdEntry.mesh;
          glbClone.position.copy(oldMesh.position);
          if (b.kind === 'defense_turret') glbClone.rotation.order = 'YXZ';
          glbClone.rotation.copy(oldMesh.rotation);
          glbClone.scale.copy(oldMesh.scale);
          glbClone.add(createdEntry.demolishRing, createdEntry.constructionFrame);
          if (b.kind === 'fish_farm') {
            attachFishFarmSpeciesVisuals(glbClone, self.kit, visualLevel, fishSpecies);
          }
          createdEntry.anim = bindBuildingAnim(b.kind as BuildingKind, glbClone, b.lampVariety);
          if (createdEntry.anim.pond) createdEntry.sig = plainSig;
          self.shelterGroup.remove(oldMesh);
          self.shelterGroup.add(glbClone);
          createdEntry.mesh = glbClone;
          self.disposeObject3D(oldMesh);
        }
      );
      if (b.kind === 'fish_farm' && mesh.userData?.isGlbAsset) {
        attachFishFarmSpeciesVisuals(mesh, self.kit, visualLevel, fishSpecies);
      }
      // Turrets turn like a turntable and kick back on release: yaw first, then local pitch.
      if (b.kind === 'defense_turret') mesh.rotation.order = 'YXZ';
      const demolishRing = new THREE.Mesh(
        new THREE.RingGeometry(0.72, 1.02, 20),
        new THREE.MeshBasicMaterial({
          color: 0xef4444,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.85
        })
      );
      demolishRing.userData.noOutline = true;
      demolishRing.rotation.x = -Math.PI / 2;
      demolishRing.position.y = 0.49;
      demolishRing.visible = false;
      const constructionFrame = self.createConstructionFrame(b.kind as BuildingKind);
      constructionFrame.visible = false;
      mesh.add(demolishRing, constructionFrame);
      self.shelterGroup.add(mesh);
      const bcSpawn = buildingCenter(b.gx, b.gz, b.kind, step);
      if (isUpgrade) {
        const burstCount = b.kind === 'camp_core' ? 12 : 6;
        self.pools.spawnBurst(bcSpawn.x, 1.4, bcSpawn.z, 0xfde047, burstCount);
        self.pools.spawnBurst(bcSpawn.x, 1.6, bcSpawn.z, 0x22d3ee, burstCount);
      }
      createdEntry = {
        sig,
        mesh,
        demolishRing,
        constructionFrame,
        upgradePopSec: isUpgrade ? 0.65 : 0,
        anim: bindBuildingAnim(b.kind as BuildingKind, mesh, b.lampVariety)
      };
      if (createdEntry.anim.pond) createdEntry.sig = plainSig;
      self.buildingMeshes.set(b.uid, createdEntry);
    }
    const entry = self.buildingMeshes.get(b.uid)!;
    if (b.kind === 'puffer_oxygen' && entry.mesh.userData.oxygenRevision === 2) {
      const closeup = self.oxygenFocus === b.uid;
      if (closeup !== entry.mesh.userData.closeup) {
        const next = self.modelLoader.oxygenVariant(visualLevel, closeup, self.kit);
        if (next) {
          const old = entry.mesh;
          next.rotation.copy(old.rotation);
          next.add(entry.demolishRing, entry.constructionFrame);
          const previous = entry.anim;
          entry.anim = bindBuildingAnim(b.kind, next);
          carryBuildingAnim(previous, entry.anim);
          self.shelterGroup.remove(old);
          self.shelterGroup.add(next);
          entry.mesh = next;
          self.disposeObject3D(old);
        }
      }
    }
    const bc = buildingCenter(b.gx, b.gz, b.kind, step);
    const lodge = entry.mesh.userData.lodge === 'shell';
    entry.mesh.position.set(bc.x, lodge ? 0.513 : 0.29, bc.z);
    if (lodge) sailFlag(entry.mesh, self.animTime);
    const remBuild = b.constructionSec ?? 0;
    if (remBuild > 0) {
      const total = Math.max(1, b.constructionTotalSec ?? 6);
      const frac = Math.max(0.12, Math.min(1, 1 - remBuild / total));
      const sy = 0.42 + frac * 0.58;
      entry.mesh.scale.set(1, sy, 1);
      entry.constructionFrame.visible = true;
      entry.constructionFrame.scale.set(1, 1 / sy, 1);
    } else {
      entry.constructionFrame.visible = false;
      if (entry.upgradePopSec > 0) {
        entry.upgradePopSec = Math.max(0, entry.upgradePopSec - dt);
        const s = 1 + Math.sin((entry.upgradePopSec / 0.65) * Math.PI) * 0.14;
        entry.mesh.scale.set(s, s, s);
      } else {
        entry.mesh.scale.setScalar(1);
      }
    }
    entry.demolishRing.visible = demolishMode;
    if (demolishMode) {
      const dScale = 1 + Math.sin(self.animTime * 8) * 0.1;
      entry.demolishRing.scale.setScalar(b.kind === 'camp_core' ? dScale * 3.1 : dScale);
    }

    const { pulse, arc, turbine, throwArm, throwStone } = entry.anim;
    const { net, pond, lamp } = entry.anim;
    const side = b.kind === 'fishing_net' ? netSide(snap.shelter, b) : null;
    if (pond && self.animTime >= pond.nextLinkPoll) {
      pond.nextLinkPoll = self.animTime + 0.25;
      const links = getFacilityLinkBonuses(snap.shelter, b.uid);
      pond.links.powered = links.powered;
      pond.links.watered = links.watered;
      pond.links.oxygen = (buildingAdjacency.fishGrowthMult.get(b.uid) ?? 1) > 1;
    }
    raftSignals.work = b.uid === playingBench ? events.work : null;
    const { ecology, guard } = entry.anim;
    if (ecology) {
      const water = workSide(snap.shelter, b.kind, b.gx, b.gz);
      ecologySignals.halt = ecologyHalt(snap.shelter, b, buildingAdjacency);
      // Closed in on every side it keeps looking the way it did.
      ecologySignals.yaw = water ? WALL_SIDE_YAW[water] : entry.mesh.rotation.y;
      ecologySignals.clean = ecology.sponge ? purifierProgressBeside(snap.shelter.buildings, b) : 0;
      ecologySignals.swell = self.smoothedStorm;
    }
    const running = ecology ? syncEcologyRig(ecology, b, ecologySignals, dt)
      : guard ? syncGuardRig(guard, snap.shelter, b, dt) : syncFacilityMotion(
      entry.anim, b, snap.shelter.power, self.animTime, dt, buildingAdjacency.powerMult.get(b.uid),
      side ? WALL_SIDE_YAW[side] : null, raftSignals
    );
    if (lamp) {
      lampSignals.wind = self.smoothedStorm;
      lampSignals.near = !self.farView;
      lampSignals.on = running;
      syncJellyLamp(lamp, lampSignals, bc.x, bc.z, dt);
    } else if (ecology) {
      const drops = netFx.splash ? ecologySplash(ecology, scratchSpark) : 0;
      if (drops) self.pools.spawnBurst(scratchSpark.x, scratchSpark.y, scratchSpark.z, 0xe4f8ff, drops, 0.2);
    } else if (guard) {
      if (netFx.splash && hammerPoint(guard, scratchSpark)) {
        self.pools.spawnBurst(scratchSpark.x, scratchSpark.y + 0.05, scratchSpark.z, 0xffe0a3, 3, 0.16);
      }
    } else if (net) {
      entry.mesh.userData.shadowTurn = netShadowTurn(net, side ? WALL_SIDE_YAW[side] : null);
      if (net.splash > 0 && netFx.splash) {
        const at = netPoint(net, scratchSpark).add(entry.mesh.position);
        self.pools.spawnBurst(at.x, at.y, at.z, 0xe4f8ff, net.splash, 0.2);
      }
    } else if (pond) {
      if (running && fishSpecies) {
        self.pondSchool?.sync(b.uid, pond.layout, visualLevel, fishSpecies, entry.mesh.position,
          pond.progress, 1 - self.daylight, pond.collected, self.farView, dt);
      }
    } else if (entry.anim.shoreNet) {
      entry.anim.shoreNet.visible = running && !!side;
      if (side) entry.anim.shoreNet.rotation.y = WALL_SIDE_YAW[side];
    }
    if (b.kind === 'defense_turret') {
      let throwState = self.turretThrow.get(b.uid);
      if (!throwState) {
        throwState = { shotId: 0, fireAgeSec: 99, aimYaw: entry.mesh.rotation.y };
        self.turretThrow.set(b.uid, throwState);
      }
      throwState.fireAgeSec += dt;
      // A stone that was not in the air last frame is the release frame of a new throw.
      let newest = 0;
      let aimX = 0;
      let aimZ = 0;
      for (const shot of snap.shelter.defense?.shots ?? []) {
        if (shot.hostile || shot.fromUid !== b.uid || shot.id <= newest) continue;
        newest = shot.id;
        aimX = shot.toX;
        aimZ = shot.toZ;
      }
      const attack = turretAttackKind(b.level);
      if (newest > throwState.shotId) {
        throwState.shotId = newest;
        throwState.fireAgeSec = 0;
        const dx = aimX - bc.x;
        const dz = aimZ - bc.z;
        if (dx * dx + dz * dz > 0.01) throwState.aimYaw = Math.atan2(dx, dz);
        // Muzzle cue at the module that actually fired.
        const muzzleX = bc.x + Math.sin(throwState.aimYaw) * 0.5;
        const muzzleZ = bc.z + Math.cos(throwState.aimYaw) * 0.5;
        if (attack === 'catapult') {
          self.pools.spawnBurst(bc.x, 0.62, bc.z, 0xe7e5e4, 4);
        } else if (attack === 'blower') {
          self.pools.spawnBurst(muzzleX, 0.29 + 1.28, muzzleZ, 0x7dd3fc, 6);
        } else {
          self.pools.spawnBurst(bc.x, 0.29 + 2.98, bc.z, 0x22d3ee, 8);
          self.pools.spawnBurst(bc.x, 0.29 + 2.98, bc.z, 0xfde047, 5);
        }
      }
      let yawDiff =
        ((throwState.aimYaw - entry.mesh.rotation.y + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      entry.mesh.rotation.y += yawDiff * (1 - Math.exp(-Math.max(0.001, dt) * 14));
      if (entry.anim.base) entry.anim.base.rotation.y = -entry.mesh.rotation.y;
      if (attack === 'catapult') {
        if (throwArm) {
          throwArm.rotation.x = turretArmAngle(
            throwState.fireAgeSec,
            self.animTime + b.gx * 0.7 + b.gz * 0.5,
            (throwArm.userData.cocked as number) ?? TURRET_ARM_COCKED,
            (throwArm.userData.release as number) ?? TURRET_ARM_RELEASE
          );
        }
        if (throwStone) {
          const loaded = turretStoneScale(throwState.fireAgeSec);
          throwStone.visible = loaded > 0;
          if (loaded > 0) throwStone.scale.setScalar(loaded);
        }
        // Whole-body kick while the arm slams into the crossbar.
        const kick =
          throwState.fireAgeSec < 0.3 ? Math.sin((throwState.fireAgeSec / 0.3) * Math.PI) : 0;
        entry.mesh.rotation.x = -kick * 0.05;
      } else if (attack === 'blower') {
        // The turbine keeps its idle spin and whips up to full speed after every gust.
        if (turbine) {
          turbine.rotation.z =
            -(self.animTime * 4.6 + turretBlowerSpinBoost(throwState.fireAgeSec));
        }
        const recoil =
          throwState.fireAgeSec < 0.3 ? Math.sin((throwState.fireAgeSec / 0.3) * Math.PI) : 0;
        entry.mesh.rotation.x = -recoil * 0.035;
      } else {
        // The coil discharges on the release frame: the arcs flare and the eel lights up.
        const discharge = turretTeslaDischarge(throwState.fireAgeSec);
        if (arc) {
          arc.rotation.y = self.animTime * (1.8 + discharge * 9);
          arc.scale.setScalar(
            0.85 + Math.abs(Math.sin(self.animTime * 11)) * 0.35 + discharge * 1.25
          );
        }
        if (pulse) {
          pulse.scale.setScalar(1 + Math.sin(self.animTime * 4.5) * 0.14 + discharge * 0.5);
        }
        entry.mesh.rotation.x = 0;
      }
    }

    // Facility micro-FX: filter drips, oxygen bubbles, beacon sparks, shredder dust.
    let fxNext = self.buildingFxNext.get(b.uid) ?? 0;
    if (running && self.animTime >= fxNext) {
      const bx = entry.mesh.position.x;
      const bz = entry.mesh.position.z;
      // 锚点按模型局部坐标书写；spawnBurst 收世界坐标，所以要加上网格自身的 y。
      const by = entry.mesh.position.y;
      if (b.kind === 'water_purifier') {
        self.pools.spawnBurst(bx + 0.294, by + 0.504, bz + 0.383, 0x79daf0, 1, 0.18);
        fxNext = self.animTime + 0.85;
      } else if (b.kind === 'sea_purifier') {
        self.pools.spawnBurst(bx + 0.08, by + 0.56, bz + 0.52, 0x38bdf8, 3, 0.18);
        fxNext = self.animTime + 0.85;
      } else if (b.kind === 'eel_generator') {
        const rig = entry.anim.eel;
        if (!rig) {
          self.pools.spawnBurst(bx - 0.24, by + 1.35, bz, 0xfde047, 2, 0.18);
          fxNext = self.animTime + 0.9;
        } else if (rig.sparked && eelFx.arcs) {
          const at = eelSparkPoint(rig, scratchSpark);
          self.pools.spawnBurst(bx + at.x, by + at.y, bz + at.z, 0xfde047, 2, 0.18);
        } else if (rig.heat > 0.6) {
          // Overloaded windings steam a little; whether anything burns stays with the simulation.
          self.pools.spawnBurst(bx - 0.1, by + rig.coilTop, bz - 0.5, 0xe6f1f2, 2, 0.3);
          fxNext = self.animTime + 0.7;
        }
      } else if (entry.anim.bench) {
        const rig = entry.anim.bench;
        if (rig.sparks) {
          const at = rig.workAt;
          self.pools.spawnBurst(bx + at.x, by + at.y, bz + at.z, 0xffd27a, 4, 0.16);
        }
        if (rig.steam) {
          const at = rig.vent;
          self.pools.spawnBurst(bx + at.x, by + at.y, bz + at.z, 0xd9e8ea, 5, 0.2);
        }
      } else if (b.kind === 'gear_bench') {
        self.pools.spawnBurst(bx + 0.42, by + 1.52, bz - 0.06, 0xbae6fd, 2, 0.18);
        fxNext = self.animTime + 1.5;
      } else if (entry.anim.beacon) {
        fxNext = self.animTime + 1.25;
      } else if (b.kind === 'respawn_beacon') {
        self.pools.spawnBurst(bx, by + 2.12, bz, 0x22d3ee, 2, 0.18);
        fxNext = self.animTime + 1.25;
      } else if (b.kind === 'defense_turret') {
        // The idle spark belongs to the front of the frame, so follow the turret yaw.
        const yaw = entry.mesh.rotation.y;
        self.pools.spawnBurst(
          bx + Math.sin(yaw) * 0.42,
          by + 1.36,
          bz + Math.cos(yaw) * 0.42,
          0xf59e0b,
          1
        );
        fxNext = self.animTime + 2.1;
      } else if (b.kind === 'puffer_oxygen') {
        self.pools.spawnBurst(bx + 0.34, by + 1.22, bz + 0.3, 0x67e8f9, 2, 0.18);
        fxNext = self.animTime + 1.4;
      } else if (entry.anim.pond) {
        // Bubbles belong to the aeration heads and only run on a real oxygen link (pondRig.ts).
        fxNext = self.animTime + 2.2;
      } else if (b.kind === 'fish_farm') {
        // Lv2 起模型自带铜曝气管，气泡接在曝气柱上；Lv1 落在池心水面上。
        if (b.level >= 2) {
          self.pools.spawnBurst(bx + 0.36, by + 1.04, bz - 0.3, 0x38bdf8, 2, 0.18);
        } else {
          self.pools.spawnBurst(bx, by + 1.06, bz - 0.1, 0x38bdf8, 2, 0.18);
        }
        fxNext = self.animTime + 2.2;
      } else if (b.kind === 'golden_toilet') {
        self.pools.spawnBurst(bx + 0.1, by + 1.5, bz - 0.2, 0xfde047, 1, 0.18);
        fxNext = self.animTime + 2.8;
      } else if (b.kind === 'megaphone') {
        self.pools.spawnBurst(bx + 0.3, by + 1.92, bz + 0.2, 0xf472b6, 2, 0.18);
        fxNext = self.animTime + 1.9;
      } else if (b.kind === 'pedal_generator') {
        self.pools.spawnBurst(bx + 0.32, by + 0.85, bz + 0.26, 0xfde047, 1, 0.18);
        fxNext = self.animTime + 1.6;
      } else if (b.kind === 'camp_core') {
        const coreLv = Math.max(1, Math.min(5, Math.max(b.level, snap.shelter.progression?.campLevel ?? 1)));
        if (coreLv === 1) {
          self.pools.spawnBurst(bx + 0.82, by + 2.48, bz - 0.7, 0xfde047, 2, 0.18);
        } else if (coreLv === 2) {
          self.pools.spawnBurst(bx + 0.82, by + 3.92, bz - 0.7, 0xe2e8f0, 2, 0.18);
        } else if (coreLv === 3) {
          self.pools.spawnBurst(bx + 0.35, by + 5.2, bz + 0.5, 0xfde047, 2, 0.18);
        } else if (coreLv === 4) {
          self.pools.spawnBurst(bx + 1.55, by + 1.65, bz + 1.2, 0x22d3ee, 2, 0.18);
        } else {
          self.pools.spawnBurst(bx, by + 4.1, bz, 0x22d3ee, 2, 0.18);
          self.pools.spawnBurst(bx, by + 7.2, bz, 0xfde047, 1, 0.18);
        }
        fxNext = self.animTime + 1.5;
      } else {
        fxNext = self.animTime + 2.5;
      }
      self.buildingFxNext.set(b.uid, fxNext);
    }
  }
  for (const [uid, entry] of self.buildingMeshes) {
    if (!activeB.has(uid)) {
      self.shelterGroup.remove(entry.mesh);
      self.disposeObject3D(entry.mesh);
      self.buildingMeshes.delete(uid);
      self.buildingFxNext.delete(uid);
      self.turretThrow.delete(uid);
    }
  }

  self.pondSchool?.end();

  const seenPlayers = scratchSeenPlayers;
  seenPlayers.clear();
  for (const m of snap.members) {
    if (!m.online || m.mode !== 'SHELTER') continue;
    seenPlayers.add(m.playerId);
    const actor = self.ensurePlayerActor(m.playerId, m.avatar, true, self.shelterGroup);
    actor.boatGroup.visible = false;
    actor.boatMarkerRing.visible = false;
    actor.diverGroup.visible = true;
    actor.teamRing.visible = false;
    actor.hookLine.visible = false;
    actor.clawMesh.visible = false;
    if (m.playerId === snap.youPlayerId) {
      if (!Number.isFinite(self.playerVisual.x) || Math.hypot(selfPos.x - self.playerVisual.x, selfPos.z - self.playerVisual.z) > 1.8) {
        self.playerVisual.set(selfPos.x, 0, selfPos.z);
      } else {
        const k = 1 - Math.exp(-Math.min(0.1, self.lastRenderDt) * 24);
        self.playerVisual.x += (selfPos.x - self.playerVisual.x) * k;
        self.playerVisual.z += (selfPos.z - self.playerVisual.z) * k;
      }
      actor.root.position.set(self.playerVisual.x, 0.51, self.playerVisual.z);
      actor.root.scale.setScalar(1.12);
      actor.root.rotation.y = selfPos.facingAngle;
      updatePlayerActorPose(actor, {
        animTime: self.animTime,
        speed: self.smoothedSelfSpeed,
        inRaid: false,
        inBoat: false,
        submerged: false,
        weaponLevel: snap.selfGear.weaponLevel
      });
      actor.root.visible = !snap.sleepingInCamp;
    } else {
      const matePos = interpolator.interpolateShelterMember(m, alpha);
      actor.root.position.set(matePos.x, 0.51, matePos.z);
      actor.root.rotation.y = matePos.facingAngle;
      updatePlayerActorPose(actor, {
        animTime: self.animTime,
        speed: 0,
        inRaid: false,
        inBoat: false,
        submerged: false,
        weaponLevel: m.weaponLevel
      });
    }
  }
  for (const [pid, actor] of self.playerActors) {
    if (!seenPlayers.has(pid)) actor.root.visible = false;
    else if (pid !== snap.youPlayerId) actor.root.visible = true;
  }
  // Absurd-adjacency combos and captive mood bubbles are visible performances, not numbers.
  syncAdjacencyFx(self, buildingAdjacency.bonuses, snap.shelter.buildings);
  animateAdjacencyFx(self);
  syncCaptiveActors(self, snap.shelter, dt);

  syncFocusMarker(self, snap.shelter.defense);
}

/**
 * Focus-fire marker: a spinning arrow over the marked fish plus a pulsing ring on the water.
 * Created on first use and kept on the shelter group until the renderer is disposed.
 */
function ensureFocusMarker(self: ShelterRendererHost): THREE.Group {
  if (self.focusMarker) return self.focusMarker;
  const group = new THREE.Group();
  group.name = 'focus-fire-marker';
  const arrow = new THREE.Mesh(
    new THREE.ConeGeometry(0.32, 0.7, 4),
    new THREE.MeshBasicMaterial({ color: 0xff4d2e })
  );
  arrow.rotation.x = Math.PI;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.82, 1.0, 28),
    new THREE.MeshBasicMaterial({
      color: 0xffb020,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.22;
  group.add(arrow, ring);
  group.visible = false;
  self.shelterGroup.add(group);
  self.focusMarker = group;
  return group;
}

/** Hovers the focus-fire marker over the marked fish, or hides it once the mark is gone. */
export function syncFocusMarker(
  self: ShelterRendererHost,
  def: ShelterState['defense']
): void {
  const focus = def.focusUid ? def.fish.find((f) => f.uid === def.focusUid) : null;
  if (!focus) {
    if (self.focusMarker) self.focusMarker.visible = false;
    return;
  }
  const marker = ensureFocusMarker(self);
  marker.visible = true;
  marker.position.set(focus.x, 0, focus.z);
  const arrow = marker.children[0];
  const ring = marker.children[1];
  arrow.position.y = 1.9 + (focus.scale ?? 1) * 0.55 + Math.sin(self.animTime * 6) * 0.14;
  arrow.rotation.y = self.animTime * 3;
  const pulse = 1 + Math.sin(self.animTime * 7) * 0.12;
  ring.scale.setScalar(Math.max(0.9, (focus.collisionRadius ?? 0.8) * 1.45) * pulse);
}

/** Frees the merged geometry of a wall model (materials/textures are shared by the kit). */
export function disposeWallGroup(self: ShelterRendererHost, group: THREE.Object3D): void {
  disposeModelTree(group, self.kitMaterials);
}

interface WallBatchLayer {
  inst: THREE.InstancedMesh;
  localMatrix: THREE.Matrix4;
  /** A coral colony moves about its foot: which one, where the foot is and the mesh relative to it. */
  colony?: { group: number; foot: THREE.Vector3; fromFoot: THREE.Matrix4 };
}

interface WallBatch {
  sig: string;
  proto: THREE.Group;
  layers: WallBatchLayer[];
  capacity: number;
  lastStaticSig: string;
  hadActiveHit: boolean;
  lastTransforms: THREE.Matrix4[];
}

const wallBatchesByHost = new WeakMap<object, Map<string, WallBatch>>();
const wallDummy = new THREE.Object3D();
const wallFinalMat = new THREE.Matrix4();
const coralPosesByHost = new WeakMap<object, Map<string, CoralPose>>();
const colonyMat = new THREE.Matrix4();
const colonyTurn = new THREE.Quaternion();
const colonyScale = new THREE.Vector3();

/** The coral colony a mesh belongs to (nodes `grow0..2` of the model), if any. */
function colonyOf(obj: THREE.Object3D, invProto: THREE.Matrix4): WallBatchLayer['colony'] {
  for (let o: THREE.Object3D | null = obj; o; o = o.parent) {
    const name = /^grow(\d)$/.exec(o.name);
    if (!name) continue;
    return {
      group: Number(name[1]),
      foot: new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(invProto),
      fromFoot: o.matrixWorld.clone().invert().multiply(obj.matrixWorld)
    };
  }
  return undefined;
}

/** Steps the colonies of one coral wall and throws chips where one snapped off. */
function stepCoralWall(
  self: ShelterRendererHost,
  poses: Map<string, CoralPose>,
  w: RaftWallState,
  dt: number
): CoralPose {
  let pose = poses.get(w.uid);
  if (!pose) poses.set(w.uid, (pose = createCoralPose()));
  stepCoralPose(pose, w.hp / Math.max(1, w.maxHp), dt);
  const yaw = WALL_SIDE_YAW[w.side];
  for (const group of pose.broke) {
    const along = (group - 1) * 0.88;
    self.pools.spawnBurst(
      w.gx * RAFT_GRID_CONFIG.tileSizeMeters + Math.cos(yaw) * along,
      0.6,
      w.gz * RAFT_GRID_CONFIG.tileSizeMeters - Math.sin(yaw) * along,
      CORAL_CHIP_COLORS[group],
      9,
      0.5
    );
  }
  return pose;
}

function extractWallLayers(proto: THREE.Group, capacity: number): WallBatchLayer[] {
  proto.updateMatrixWorld(true);
  const invProto = proto.matrixWorld.clone().invert();
  const layers: WallBatchLayer[] = [];
  proto.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (!mat) return;
    const inst = new THREE.InstancedMesh(obj.geometry, mat, capacity);
    inst.count = 0;
    inst.frustumCulled = false;
    if (obj.userData.isOutline) inst.userData.isOutline = true;
    const localMatrix = new THREE.Matrix4().multiplyMatrices(invProto, obj.matrixWorld);
    layers.push({ inst, localMatrix, colony: colonyOf(obj, invProto) });
  });
  return layers;
}

function disposeBatchLayers(self: ShelterRendererHost, batch: WallBatch): void {
  for (const layer of batch.layers) {
    self.shelterGroup.remove(layer.inst);
    layer.inst.dispose();
  }
  batch.layers.length = 0;
}

/** Disposes all instanced wall batches and prototypes owned by `self`. */
export function disposeWallBatches(self: ShelterRendererHost): void {
  const batches = wallBatchesByHost.get(self);
  if (!batches) return;
  for (const batch of batches.values()) {
    disposeBatchLayers(self, batch);
    self.disposeWallGroup(batch.proto);
  }
  batches.clear();
  wallBatchesByHost.delete(self);
  coralPosesByHost.delete(self);
}

/**
 * Modular walls: instanced per `(kind, level)` variant, oriented per placed side.
 * Floating water obstacles bob on the swell; all walls shake and spark while being chewed.
 * Coral stands on rocks: it does not bob, its colonies break and grow instead.
 */
export function syncWalls(self: ShelterRendererHost, shelter: ShelterState, dt = 0): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const walls = shelter.walls ?? [];
  const wallHits = shelter.defense?.wallHits;
  let hitAges: Map<string, number> | null = null;
  if (wallHits && wallHits.length > 0) {
    hitAges = scratchWallHitAges;
    hitAges.clear();
    for (const hit of wallHits) hitAges.set(hit.uid, hit.ageSec);
  }

  let batches = wallBatchesByHost.get(self);
  if (!batches) {
    batches = new Map<string, WallBatch>();
    wallBatchesByHost.set(self, batches);
  }

  let poses = coralPosesByHost.get(self);
  if (!poses) coralPosesByHost.set(self, (poses = new Map()));

  const activeUids = scratchActiveWallUids;
  activeUids.clear();
  const groupsBySig = scratchWallGroupsBySig;
  for (const prevList of groupsBySig.values()) {
    prevList.length = 0;
    scratchWallGroupListPool.push(prevList);
  }
  groupsBySig.clear();
  for (const w of walls) {
    activeUids.add(w.uid);
    const sig = `${w.kind}:${w.level}`;
    let list = groupsBySig.get(sig);
    if (!list) {
      list = scratchWallGroupListPool.pop() ?? [];
      groupsBySig.set(sig, list);
    }
    list.push(w);
  }

  for (const [sig, batch] of batches) {
    if (groupsBySig.has(sig)) continue;
    disposeBatchLayers(self, batch);
    self.disposeWallGroup(batch.proto);
    batches.delete(sig);
  }
  for (const uid of self.wallHitSeen.keys()) {
    if (!activeUids.has(uid)) self.wallHitSeen.delete(uid);
  }
  for (const uid of poses.keys()) if (!activeUids.has(uid)) poses.delete(uid);

  for (const [sig, wallsInGroup] of groupsBySig) {
    const w0 = wallsInGroup[0];
    const blueprint = WALL_DEFS[w0.kind];
    const water = blueprint?.footprint === 'water_cell';
    const floats = water && !blueprint?.living;

    let batch = batches.get(sig);
    if (!batch) {
      const capacity = Math.max(16, wallsInGroup.length * 2);
      const assetKey = getWallAssetKey(w0.kind, w0.level);
      let createdBatch!: WallBatch;
      const proto = self.modelLoader.loadOrFallback(
        assetKey,
        () => createWallPlaceholder(self.kit, w0.kind),
        self.kit,
        (glbClone) => {
          if (self.isDisposed || batches!.get(sig) !== createdBatch) {
            self.disposeWallGroup(glbClone);
            return;
          }
          disposeBatchLayers(self, createdBatch);
          self.disposeWallGroup(createdBatch.proto);
          createdBatch.proto = glbClone;
          createdBatch.layers = extractWallLayers(glbClone, createdBatch.capacity);
          for (const layer of createdBatch.layers) {
            self.shelterGroup.add(layer.inst);
          }
          if (createdBatch.lastTransforms.length > 0) {
            const count = createdBatch.lastTransforms.length;
            for (const layer of createdBatch.layers) {
              for (let i = 0; i < count; i++) {
                wallFinalMat.multiplyMatrices(createdBatch.lastTransforms[i], layer.localMatrix);
                layer.inst.setMatrixAt(i, wallFinalMat);
              }
              layer.inst.count = count;
              layer.inst.instanceMatrix.needsUpdate = true;
            }
          }
          createdBatch.lastStaticSig = '';
        }
      );
      const layers = extractWallLayers(proto, capacity);
      for (const layer of layers) {
        self.shelterGroup.add(layer.inst);
      }
      createdBatch = {
        sig,
        proto,
        layers,
        capacity,
        lastStaticSig: '',
        hadActiveHit: false,
        lastTransforms: []
      };
      batch = createdBatch;
      batches.set(sig, batch);
    } else if (wallsInGroup.length > batch.capacity) {
      batch.capacity = Math.max(16, wallsInGroup.length * 2);
      disposeBatchLayers(self, batch);
      batch.layers = extractWallLayers(batch.proto, batch.capacity);
      for (const layer of batch.layers) {
        self.shelterGroup.add(layer.inst);
      }
      batch.lastStaticSig = '';
    }

    let hasHit = false;
    let staticSig = `${wallsInGroup.length}|`;
    for (let i = 0; i < wallsInGroup.length; i++) {
      const w = wallsInGroup[i];
      staticSig += `${w.uid}:${w.gx},${w.gz}:${w.side};`;
      const hitAge = hitAges?.get(w.uid);
      if (hitAge !== undefined) {
        hasHit = true;
        const prev = self.wallHitSeen.get(w.uid);
        // A fresh bite resets ageSec to ~0; refresh sparks then (not every frame).
        if (prev === undefined || hitAge + 0.06 < prev) {
          const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
          const sparkColor = blueprint?.color
            ? Number.parseInt(blueprint.color.slice(1), 16)
            : 0xf59e0b;
          self.pools.spawnBurst(box.x, water ? 0.8 : 1.15, box.z, sparkColor, 4);
        }
        self.wallHitSeen.set(w.uid, hitAge);
      }
    }

    if (!water && !hasHit && !batch.hadActiveHit && staticSig === batch.lastStaticSig) {
      continue;
    }

    for (let i = 0; i < wallsInGroup.length; i++) {
      const w = wallsInGroup[i];
      const pose = blueprint?.living ? stepCoralWall(self, poses, w, dt) : null;
      const bob = floats
        ? Math.sin(self.animTime * 1.35 + w.gx * 0.8 + w.gz * 0.6) * 0.045
        : 0;
      wallDummy.position.set(w.gx * step, (water ? 0.06 : 0.51) + bob, w.gz * step);
      wallDummy.rotation.set(
        floats ? Math.sin(self.animTime * 1.1 + w.gx) * 0.025 : 0,
        WALL_SIDE_YAW[w.side],
        floats ? Math.cos(self.animTime * 0.9 + w.gz) * 0.02 : 0
      );
      const hitAge = hitAges?.get(w.uid);
      if (hitAge !== undefined) {
        const shake = Math.max(0, 1 - hitAge / 0.3);
        wallDummy.position.x += Math.sin(self.animTime * 62) * 0.04 * shake;
        wallDummy.position.z += Math.cos(self.animTime * 55) * 0.03 * shake;
      }
      wallDummy.updateMatrix();
      let cachedMat = batch.lastTransforms[i];
      if (!cachedMat) {
        cachedMat = new THREE.Matrix4();
        batch.lastTransforms[i] = cachedMat;
      }
      cachedMat.copy(wallDummy.matrix);
      for (const layer of batch.layers) {
        if (pose && layer.colony) {
          // A wave that has just struck pushes the branches inboard for a moment.
          const struck = hitAge !== undefined && hitAge < 0.7 ? Math.sin((hitAge / 0.7) * Math.PI) : 0;
          const swell = Math.min(1, self.smoothedStorm * 0.4 + struck);
          coralTurn(pose, layer.colony.group, w.hp / Math.max(1, w.maxHp), swell, colonyTurn, colonyScale);
          colonyMat.compose(layer.colony.foot, colonyTurn, colonyScale).multiply(layer.colony.fromFoot);
          wallFinalMat.multiplyMatrices(wallDummy.matrix, colonyMat);
        } else {
          wallFinalMat.multiplyMatrices(wallDummy.matrix, layer.localMatrix);
        }
        layer.inst.setMatrixAt(i, wallFinalMat);
      }
    }
    batch.lastTransforms.length = wallsInGroup.length;
    for (const layer of batch.layers) {
      layer.inst.count = wallsInGroup.length;
      layer.inst.instanceMatrix.needsUpdate = true;
    }
    batch.lastStaticSig = staticSig;
    batch.hadActiveHit = hasHit;
  }
}

/**
 * Combo preview for the current placement session: a ring on every legal cell that would
 * trigger a rule, plus beams / partner rings for the hovered cell. The per-cell evaluation is
 * cached behind a signature so a static base costs nothing per frame.
 */
export function syncAdjacencyPreview(
  self: ShelterRendererHost,
  snap: AuthoritativeWorldSnapshot,
  spots: ReadonlyArray<{ gx: number; gz: number }>,
  kind: BuildingKind,
  level: 1 | 2 | 3,
  ignoreUid: string | null
): void {
  const buildings = snap.shelter.buildings;
  let sig = `${kind}:${level}:${ignoreUid ?? ''}|`;
  for (const s of spots) sig += `${s.gx},${s.gz};`;
  sig += '|';
  for (const b of buildings) sig += `${b.uid}:${b.gx},${b.gz}:${b.level}:${b.hp > 0 ? 1 : 0};`;
  if (sig !== self.adjacencyPreviewSig) {
    self.adjacencyPreviewSig = sig;
    const candidates: AdjacencyCandidate[] = [];
    self.adjacencyHitsByCell.clear();
    for (const s of spots) {
      const hits = previewAdjacency(buildings, kind, level, s.gx, s.gz, { ignoreUid });
      if (hits.length === 0) continue;
      self.adjacencyHitsByCell.set(`${s.gx},${s.gz}`, hits);
      const lead = hits.find((h) => !h.needsLevel) ?? hits[0];
      candidates.push({ gx: s.gx, gz: s.gz, color: lead.rule.color });
    }
    self.adjacencyPreview.setCandidates(candidates);
  }
  const hover = self.adjacencyHover;
  const hoverHits = hover ? self.adjacencyHitsByCell.get(`${hover.gx},${hover.gz}`) : undefined;
  if (hover && hoverHits) self.adjacencyPreview.setHover(hover.gx, hover.gz, hoverHits);
  else self.adjacencyPreview.clearHover();
}

/**
 * Water/power reach preview for the facility being placed or relocated: cables to the nearest
 * partners from the hovered deck cell (or, while relocating with no hover, from where the
 * building stands now). Rebuilt only when the cell, the base or its links change.
 */
export function syncUtilityReachPreview(
  self: ShelterRendererHost,
  snap: AuthoritativeWorldSnapshot,
  session: { kind: BuildingKind; ignoreUid: string | null } | null
): void {
  if (!session) {
    if (self.utilityPreviewSig !== '') {
      self.utilityPreviewSig = '';
      self.utilityPreview.clear();
      self.utilityReachHint = '';
    }
    return;
  }
  const shelter = snap.shelter;
  const hover = self.adjacencyHover;
  let cell: { gx: number; gz: number } | null =
    hover && shelter.tiles.some((t) => t.gx === hover.gx && t.gz === hover.gz) ? hover : null;
  if (!cell && session.ignoreUid) {
    const b = shelter.buildings.find((x) => x.uid === session.ignoreUid);
    if (b) cell = { gx: b.gx, gz: b.gz };
  }
  if (!cell) {
    if (self.utilityPreviewSig !== 'none') {
      self.utilityPreviewSig = 'none';
      self.utilityPreview.clear();
      self.utilityReachHint = '';
    }
    return;
  }
  let sig = `${session.kind}:${session.ignoreUid ?? ''}:${cell.gx},${cell.gz}|`;
  for (const b of shelter.buildings) sig += `${b.uid}:${b.gx},${b.gz}:${b.hp > 0 ? 1 : 0}:${(b.constructionSec ?? 0) > 0 ? 1 : 0};`;
  sig += '|';
  for (const l of shelter.links ?? []) sig += `${l.id};`;
  if (sig === self.utilityPreviewSig) return;
  self.utilityPreviewSig = sig;
  const plan = planUtilityReach(shelter, session.kind, cell.gx, cell.gz, { ignoreUid: session.ignoreUid });
  const hint = describeUtilityReach(session.kind, plan, session.ignoreUid !== null);
  self.utilityReachHint = hint;
  // Facilities without any water/power port get no preview at all.
  self.utilityPreview.setPlan(hint ? plan : null, sig);
}

export function clearAdjacencyPreview(self: ShelterRendererHost): void {
  if (self.adjacencyPreviewSig === '') return;
  self.adjacencyPreviewSig = '';
  self.adjacencyHitsByCell.clear();
  self.adjacencyPreview.setCandidates([]);
  self.adjacencyPreview.clearHover();
}

/**
 * Translucent placement preview for the currently selected wall: exact model, real orientation
 * and a green/red tint telling whether that rim or water cell is a legal anchor.
 */
export function setWallGhost(
  self: ShelterRendererHost,
  kind: WallKind | null,
  gx = 0,
  gz = 0,
  side: BarricadeSide = 'S',
  valid = true
): void {
  if (!kind) {
    self.ghostWallKind = null;
    if (self.ghostWallMesh) {
      self.shelterGroup.remove(self.ghostWallMesh);
      self.disposeWallGroup(self.ghostWallMesh);
      self.ghostWallMesh = null;
    }
    return;
  }
  if (self.ghostWallKind !== kind || !self.ghostWallMesh) {
    self.ghostWallKind = kind;
    if (self.ghostWallMesh) {
      self.shelterGroup.remove(self.ghostWallMesh);
      self.disposeWallGroup(self.ghostWallMesh);
    }
    const assetKey = getWallAssetKey(kind, 1);
    const model = self.modelLoader.loadOrFallback(
      assetKey,
      () => createWallPlaceholder(self.kit, kind),
      self.kit,
      (glbClone) => {
        if (self.isDisposed || self.ghostWallKind !== kind || self.ghostWallMesh !== model) {
          self.disposeWallGroup(glbClone);
          return;
        }
        applyGhostWallMaterial(glbClone, self.ghostWallMat);
        glbClone.position.copy(model.position);
        glbClone.rotation.copy(model.rotation);
        glbClone.scale.copy(model.scale);
        self.shelterGroup.remove(model);
        self.shelterGroup.add(glbClone);
        self.ghostWallMesh = glbClone;
        self.disposeWallGroup(model);
      }
    );
    applyGhostWallMaterial(model, self.ghostWallMat);
    self.ghostWallMesh = model;
    self.shelterGroup.add(model);
  }
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const water = WALL_DEFS[kind].footprint === 'water_cell';
  self.ghostWallMesh.position.set(gx * step, water ? 0.08 : 0.51, gz * step);
  self.ghostWallMesh.rotation.y = WALL_SIDE_YAW[side];
  self.ghostWallMat.color.setHex(valid ? 0x4ade80 : 0xef4444);
  self.ghostWallMat.opacity = valid ? 0.42 : 0.3;
}

export function createConstructionFrame(
  self: ShelterRendererHost,
  kind: BuildingKind
): THREE.Group {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const span = kind === 'camp_core' ? 2 : 1;
  const hw = span * step * 0.44;
  const hd = span * step * 0.44;
  if (!self.scaffoldMat) {
    self.scaffoldMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
  }
  const g = new THREE.Group();
  g.userData.noOutline = true;
  const postGeo = new THREE.CylinderGeometry(0.04, 0.048, 1.38, 6);
  for (const sx of [-hw, hw]) {
    for (const sz of [-hd, hd]) {
      const post = new THREE.Mesh(postGeo, self.scaffoldMat);
      post.position.set(sx, 0.92, sz);
      post.userData.sharedMat = true;
      g.add(post);
    }
  }
  const barX = new THREE.BoxGeometry(hw * 2 + 0.08, 0.065, 0.065);
  const barZ = new THREE.BoxGeometry(0.065, 0.065, hd * 2 + 0.08);
  for (const sz of [-hd, hd]) {
    const top = new THREE.Mesh(barX, self.scaffoldMat);
    top.position.set(0, 1.56, sz);
    top.userData.sharedMat = true;
    g.add(top);
  }
  for (const sx of [-hw, hw]) {
    const top = new THREE.Mesh(barZ, self.scaffoldMat);
    top.position.set(sx, 1.56, 0);
    top.userData.sharedMat = true;
    g.add(top);
  }
  return g;
}

export function syncUtilityLinks(
  self: ShelterRendererHost,
  shelter: ShelterState,
  wireMode: boolean,
  selectedSourceUid: string | null
): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const links = shelter.links ?? [];

  let linkSig = '';
  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    const a = shelter.buildings.find((b) => b.uid === l.fromUid && b.hp > 0);
    const b = shelter.buildings.find((it) => it.uid === l.toUid && it.hp > 0);
    if (a && b) linkSig += `${l.id}:${l.kind}:${a.gx},${a.gz}->${b.gx},${b.gz};`;
  }
  if (linkSig !== self.lastWireLinkSig) {
    self.lastWireLinkSig = linkSig;
    while (self.wireLinksGroup.children.length > 0) {
      const ch = self.wireLinksGroup.children[0];
      self.wireLinksGroup.remove(ch);
      if (ch instanceof THREE.Mesh) ch.geometry.dispose();
    }
    for (const l of links) {
      const a = shelter.buildings.find((b) => b.uid === l.fromUid && b.hp > 0);
      const b = shelter.buildings.find((it) => it.uid === l.toUid && it.hp > 0);
      if (!a || !b) continue;
      const ac = buildingCenter(a.gx, a.gz, a.kind, step);
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      const power = l.kind === 'power';
      // Match the service couplings baked by scripts/marine/shipwright.mjs.
      const terminal = (b: PlacedBuilding, c: { x: number; z: number }) => {
        const camp = b.kind === 'camp_core';
        return new THREE.Vector3(
          c.x + (power ? 1 : -1) * (camp ? 1.15 : 0.37),
          camp ? 0.65 : 0.66,
          c.z + (camp ? 2.4 : 0.89)
        );
      };
      const start = terminal(a, ac), end = terminal(b, bc);
      const height = power ? 0.645 : 0.59;
      const points = [start, new THREE.Vector3(start.x, height, start.z + 0.23)];
      // Route across the gap between tiles instead of threading the hose through a pump.
      if (Math.abs(start.z - end.z) > step * 0.45) {
        const laneX = Math.max(ac.x + (a.kind === 'camp_core' ? 2.71 : 1.22),
          bc.x + (b.kind === 'camp_core' ? 2.71 : 1.22)) + (power ? 0.095 : -0.065);
        points.push(new THREE.Vector3(laneX, height, start.z + 0.26),
          new THREE.Vector3(laneX, height, end.z + 0.26));
      }
      points.push(new THREE.Vector3(end.x, height, end.z + 0.23), end);
      const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.11);
      const radius = power ? 0.032 : 0.043;
      const tubeGeo = new THREE.TubeGeometry(curve, points.length * 5, radius, 6, false);
      const mat = (l.kind === 'power' ? self.powerCableMat : self.waterPipeMat)!;
      const tube = new THREE.Mesh(tubeGeo, mat);
      self.wireLinksGroup.add(tube);
    }
  }

  let portSig = wireMode ? `1|${selectedSourceUid ?? ''}|` : '0';
  if (wireMode) {
    for (const b of shelter.buildings) {
      portSig += `${b.uid}:${b.gx},${b.gz}:${b.hp > 0 ? 1 : 0};`;
    }
  }
  if (portSig !== self.lastWirePortSig) {
    self.lastWirePortSig = portSig;
    while (self.wirePortsGroup.children.length > 0) {
      const ch = self.wirePortsGroup.children[0];
      self.wirePortsGroup.remove(ch);
      if (ch instanceof THREE.Mesh) {
        ch.geometry.dispose();
        if (!Array.isArray(ch.material)) ch.material.dispose();
      }
    }
    if (wireMode) {
      for (const b of shelter.buildings) {
        if (b.hp <= 0) continue;
        const ports = getBuildingUtilityPorts(b.kind);
        const hasAnyPort =
          ports.powerSource || ports.powerConsumer || ports.waterSource || ports.waterConsumer;
        if (!hasAnyPort) continue;

        let colorHex = 0x94a3b8;
        let ringScale = 1.0;
        if (selectedSourceUid) {
          if (b.uid === selectedSourceUid) {
            colorHex = 0x4ade80;
            ringScale = 1.18;
          } else {
            const check = canLinkBuildings(shelter, selectedSourceUid, b.uid);
            if (!check.ok) continue;
            colorHex = check.kind === 'power' ? 0xfacc15 : 0x38bdf8;
            ringScale = 1.14;
          }
        } else {
          colorHex =
            ports.powerSource || ports.powerConsumer
              ? ports.waterSource || ports.waterConsumer
                ? 0xe879f9
                : 0xfacc15
              : 0x38bdf8;
        }

        const footprintScale = b.kind === 'camp_core' ? 2.15 : 1;
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.85, 1.08, 24),
          new THREE.MeshBasicMaterial({
            color: colorHex,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.9,
            depthWrite: false
          })
        );
        ring.rotation.x = -Math.PI / 2;
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        ring.position.set(bc.x, 0.56, bc.z);
        ring.userData.baseScale = ringScale * footprintScale;
        ring.scale.setScalar(ringScale * footprintScale);
        self.wirePortsGroup.add(ring);
      }
    }
  }
  if (wireMode && self.wirePortsGroup.children.length > 0) {
    const pulse = 1 + Math.sin(self.animTime * 6) * 0.08;
    for (const ch of self.wirePortsGroup.children) {
      const base = (ch.userData.baseScale as number) ?? 1;
      ch.scale.setScalar(base * pulse);
    }
  }
}

export function syncNpcActors(
  self: ShelterRendererHost,
  activeEventId: string | null,
  dt: number,
  shelter: ShelterState
): void {
  const activeNpc = findNpcEvent(activeEventId)?.npc ?? null;
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const walls = shelter.walls ?? [];
  let gridSig = `${shelter.tiles.length}|`;
  for (const t of shelter.tiles) gridSig += `${t.gx},${t.gz};`;
  gridSig += '|';
  for (const b of shelter.buildings) {
    gridSig += `${b.kind}:${b.gx},${b.gz};`;
  }
  gridSig += '|';
  for (const w of walls) {
    if (WALL_DEFS[w.kind]?.footprint !== 'water_cell') gridSig += `${w.gx},${w.gz};`;
  }
  let cachedGrid = npcWalkGridCache.get(self);
  if (!cachedGrid || cachedGrid.sig !== gridSig) {
    const tileKeys = new Set(shelter.tiles.map((t) => `${t.gx},${t.gz}`));
    const buildingCellOccupancy = new Set<string>();
    for (const b of shelter.buildings) {
      // The lodge now has solid exterior walls. Keep wandering NPCs on the open deck.
      for (const cell of buildingCells(b.gx, b.gz, b.kind)) {
        buildingCellOccupancy.add(`${cell.gx},${cell.gz}`);
      }
    }
    const blockedCells = new Set<string>();
    for (const w of walls) {
      if (WALL_DEFS[w.kind]?.footprint !== 'water_cell') blockedCells.add(`${w.gx},${w.gz}`);
    }
    cachedGrid = { sig: gridSig, tileKeys, buildingCellOccupancy, blockedCells };
    npcWalkGridCache.set(self, cachedGrid);
  }
  const { tileKeys, buildingCellOccupancy, blockedCells } = cachedGrid;
  const freeCell = (gx: number, gz: number): boolean =>
    tileKeys.has(`${gx},${gz}`) &&
    !buildingCellOccupancy.has(`${gx},${gz}`) &&
    !blockedCells.has(`${gx},${gz}`);
  const cellCenter = (gx: number, gz: number): { x: number; z: number } => ({
    x: gx * step,
    z: gz * step
  });
  const neighbors: Array<[number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ];
  for (const id of Object.keys(NPC_POS) as NpcId[]) {
    let actor = self.npcActors.get(id);
    if (!actor) {
      actor = createNpcModel(self.kit, id);
      self.shelterGroup.add(actor);
      self.npcActors.set(id, actor);
    }
    let wander = self.npcWander.get(id);
    if (!wander) {
      const home = NPC_POS[id];
      wander = { x: home.x, z: home.z, tx: home.x, tz: home.z, timer: 0.3 };
      self.npcWander.set(id, wander);
    }
    // Snap a legacy/overlapping spawn to the nearest walkable tile centre.
    let curGx = Math.round(wander.x / step);
    let curGz = Math.round(wander.z / step);
    if (!freeCell(curGx, curGz)) {
      let best = Number.POSITIVE_INFINITY;
      let bestGx = curGx;
      let bestGz = curGz;
      for (const t of shelter.tiles) {
        if (!freeCell(t.gx, t.gz)) continue;
        const d = Math.hypot(t.gx * step - wander.x, t.gz * step - wander.z);
        if (d < best) {
          best = d;
          bestGx = t.gx;
          bestGz = t.gz;
        }
      }
      const c = cellCenter(bestGx, bestGz);
      wander.x = c.x;
      wander.z = c.z;
      wander.tx = c.x;
      wander.tz = c.z;
      curGx = bestGx;
      curGz = bestGz;
    }
    wander.timer -= dt;
    const dist = Math.hypot(wander.tx - wander.x, wander.tz - wander.z);
    if (dist < 0.06 && wander.timer <= 0) {
      const options = neighbors
        .map(([dx, dz]) => [curGx + dx, curGz + dz] as [number, number])
        .filter(([gx, gz]) => freeCell(gx, gz));
      if (options.length > 0) {
        const [gx, gz] = options[Math.floor(Math.random() * options.length)];
        const c = cellCenter(gx, gz);
        wander.tx = c.x;
        wander.tz = c.z;
      }
      wander.timer = 2.0 + Math.random() * 3.5;
    }
    // A new structure can land on a wander target before the next step.
    if (!freeCell(Math.round(wander.tx / step), Math.round(wander.tz / step))) {
      wander.tx = wander.x;
      wander.tz = wander.z;
    }
    const dx = wander.tx - wander.x;
    const dz = wander.tz - wander.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.02) {
      const move = Math.min(d, dt * 0.9);
      wander.x += (dx / d) * move;
      wander.z += (dz / d) * move;
      actor.rotation.y = Math.atan2(dx, dz);
    }
    // Hard guarantee: no NPC may leave the laid deck.
    const finalGx = Math.round(wander.x / step);
    const finalGz = Math.round(wander.z / step);
    if (!tileKeys.has(`${finalGx},${finalGz}`)) {
      const c = cellCenter(curGx, curGz);
      wander.x = c.x;
      wander.z = c.z;
    }
    actor.position.set(
      wander.x,
      0.505 + Math.sin(self.animTime * 4.2 + wander.x * 0.7) * 0.014,
      wander.z
    );
    actor.scale.setScalar(id === activeNpc ? 1.12 : 1.02);
  }
}

export function getNpcPosition(self: ShelterRendererHost, id: NpcId): { x: number; z: number } {
  return self.npcWander.get(id) ?? NPC_POS[id];
}

export function syncHostileFishModels(
  self: ShelterRendererHost,
  def: ShelterState['defense'],
  dt: number
): void {
  const seen = scratchSeenHostileFish;
  seen.clear();
  for (const fish of def.fish) {
    if (!isHostileFishKind(fish.kind)) continue;
    seen.add(fish.uid);
    let actor = self.hostileFishActors.get(fish.uid);
    if (!actor || actor.kind !== fish.kind) {
      if (actor) {
        self.hitFlash.set(actor.group, false);
        self.shelterGroup.remove(actor.group);
      }

      const group = createHostileFishModel(self.kit, fish.kind);
      self.shelterGroup.add(group);
      actor = { group, kind: fish.kind };
      self.hostileFishActors.set(fish.uid, actor);
    }
    const bob = Math.sin(self.animTime * 2.6 + fish.x * 0.13) * 0.06;
    const telegraph = (fish.chargeSec ?? 0) > 0;
    const pulse = telegraph ? 1 + Math.sin(self.animTime * 10) * 0.08 : 1;
    const attackT = Math.max(0, Math.min(1, (fish.attackAnimSec ?? 0) / 0.5));
    const attackPulse = 1 + Math.sin(attackT * Math.PI) * 0.07;
    const lungeAmp =
      fish.attackKind === 'ram'
        ? 0.3
        : fish.attackKind === 'lunge'
          ? 0.3
          : fish.attackKind === 'bite'
            ? 0.16
            : fish.attackKind === 'saw'
              ? 0.2
              : fish.attackKind === 'explode'
                ? 0.15
                : 0;
    const lunge = Math.sin((1 - attackT) * Math.PI) * lungeAmp;
    actor.group.visible = true;
    actor.group.position.set(
      fish.x + Math.sin(fish.angle) * lunge,
      0.42 + bob,
      fish.z + Math.cos(fish.angle) * lunge
    );
    const prevHeading = Number(actor.group.userData.prevHeading ?? fish.angle);
    let headingDelta = fish.angle - prevHeading;
    while (headingDelta > Math.PI) headingDelta -= Math.PI * 2;
    while (headingDelta < -Math.PI) headingDelta += Math.PI * 2;
    actor.group.userData.prevHeading = fish.angle;
    const seed = Math.abs(Math.sin(fish.x * 4.1 + fish.z * 2.7));
    const targetBank = Math.max(-0.38, Math.min(0.38, headingDelta * 7))
      + Math.sin(self.animTime * 3.2 + seed * 6.28) * 0.035;
    const currentBank = Number(actor.group.userData.bank ?? 0);
    const bank = currentBank + (targetBank - currentBank) * Math.min(1, dt * 10);
    actor.group.userData.bank = bank;
    actor.group.rotation.y = fish.angle;
    // Blown back by a gust: roll over sideways until the shove runs out.
    const tumble = (fish.shove?.sec ?? 0) > 0 ? Math.sin(self.animTime * 24) * 0.45 : 0;
    actor.group.rotation.z = bank + tumble;
    const chomp =
      fish.attackKind === 'bite' && attackT > 0
        ? Math.sin((1 - attackT) * Math.PI * 3) * 0.16
        : 0;
    const ramDip =
      fish.attackKind === 'ram' && attackT > 0
        ? Math.sin((1 - attackT) * Math.PI) * 0.14
        : 0;
    actor.group.rotation.x =
      Math.sin(self.animTime * 2.1 + seed * 6.28) * 0.025 + chomp + ramDip;
    actor.group.scale.setScalar(fish.scale * 0.45 * pulse * attackPulse);
    // Hit reaction: white flash + small shove away from the turret that landed the blow.
    const hs = self.hitSample;
    if (self.hitReact.sample(`fish:${fish.uid}`, hs)) {
      actor.group.position.x += hs.offX;
      actor.group.position.z += hs.offZ;
      actor.group.scale.multiplyScalar(1 + hs.punch);
    }
    self.hitFlash.set(actor.group, hs.flash > 0.02);
    if (fish.kind === 'vortex_swordfish') {
      // The ducted screw spins, riding along with the bend of the tail it sits on.
      const screw = actor.group.getObjectByName('screw');
      const style = getFishSwimStyle('entity:fish:vortex_swordfish');
      if (screw && style) {
        const at = actor.group.position;
        screw.rotation.z = self.animTime * (attackT > 0 || telegraph ? 30 : 12);
        screw.position.x = swimSwayAt(style, screw.position.z, at.x, at.z);
      }
    }
    self.hostileFishLastPos.set(fish.uid, { x: fish.x, z: fish.z, kind: fish.kind });

    const attackAnim = fish.attackAnimSec ?? 0;
    if (attackAnim > 0.22) {
      const lastFx = self.hostileFishFxAt.get(fish.uid) ?? -99;
      if (self.animTime - lastFx > 0.26) {
        self.hostileFishFxAt.set(fish.uid, self.animTime);
        const fxColor =
          fish.kind === 'acid_archerfish'
            ? 0x9be15d
            : fish.kind === 'storm_manta'
              ? 0xa5b4fc
              : fish.kind === 'vortex_swordfish'
                ? 0x67e8f9
                : fish.kind === 'frost_hail_whale'
                  ? 0xbfe9ff
                  : fish.kind === 'mine_puffer'
                    ? 0xff7a45
                    : 0xffb066;
        const fxX = fish.x + Math.sin(fish.angle) * 0.45;
        const fxZ = fish.z + Math.cos(fish.angle) * 0.45;
        self.pools.spawnBurst(fxX, 0.75, fxZ, fxColor, fish.kind === 'storm_manta' ? 10 : 5);
        self.pools.spawnRing(fxX, 0.18, fxZ, fxColor, 1.2, 0.32);
      }
    }
  }
  for (const [uid, actor] of self.hostileFishActors) {
    if (!seen.has(uid)) {
      self.hitFlash.set(actor.group, false);
      self.shelterGroup.remove(actor.group);
      self.hostileFishActors.delete(uid);
      self.hostileFishFxAt.delete(uid);
      const last = self.hostileFishLastPos.get(uid);
      self.hostileFishLastPos.delete(uid);
      if (last && last.kind === 'mine_puffer') {
        // The mine puffer vanished in a blast: show a bigger shockwave than a normal hit.
        self.pools.spawnBurst(last.x, 0.8, last.z, 0xff7a45, 22);
        self.pools.spawnRing(last.x, 0.18, last.z, 0xffb066, 4.6, 0.55);
        self.pools.spawnRing(last.x, 0.16, last.z, 0xffffff, 2.8, 0.4);
      }
    }
  }
}

export function syncMicroWeather(
  self: ShelterRendererHost,
  def: ShelterState['defense']
): void {
  const seen = scratchSeenMicroWeather;
  seen.clear();
  for (const zone of def.microWeather ?? []) {
    seen.add(zone.id);
    let group = self.microWeatherActors.get(zone.id);
    if (!group) {
      group = createPooledMicroWeatherGroup(self.kit, zone);
      self.shelterGroup.add(group);
      self.microWeatherActors.set(zone.id, group);
    }
    if (zone.type === 'local_thundercloud') {
      group.position.x = zone.x;
      group.position.z = zone.z;
      group.rotation.y = self.animTime * 0.25;
    } else if (zone.type === 'waterspout') {
      group.position.x = zone.x;
      group.position.z = zone.z;
      group.rotation.y = self.animTime * 3.2;
    } else {
      group.rotation.y = self.animTime * 0.15;
    }
    const nextFx = Number(group.userData.nextFx ?? 0);
    if (self.animTime > nextFx) {
      if (zone.type === 'local_thundercloud') {
        group.userData.nextFx = self.animTime + 4;
        self.pools.spawnBurst(zone.x, 1.2, zone.z, 0xfde047, 16);
        self.pools.spawnRing(zone.x, 0.2, zone.z, 0xfef08a, 3.8, 0.45);
      } else if (zone.type === 'waterspout') {
        group.userData.nextFx = self.animTime + 0.7;
        self.pools.spawnRing(zone.x, 0.2, zone.z, 0x67e8f9, 2.4, 0.4);
        self.pools.spawnBurst(zone.x, 0.5, zone.z, 0x7dd3fc, 5);
      } else {
        group.userData.nextFx = self.animTime + 2.2;
        self.pools.spawnBurst(zone.x, 0.7, zone.z, 0xbfe9ff, 8);
        self.pools.spawnRing(zone.x, 0.2, zone.z, 0xbae6fd, 2.8, 0.6);
      }
    }
  }
  for (const [id, group] of self.microWeatherActors) {
    if (!seen.has(id)) {
      self.shelterGroup.remove(group);
      disposeModelTree(group, self.kitMaterials);
      self.microWeatherActors.delete(id);
    }
  }
}

/** Shows the circular attack range of a selected defence facility. */
export function showBuildingAttackRange(
  self: ShelterRendererHost,
  kind: string,
  level: number,
  gx: number,
  gz: number
): void {
  self.clearBuildingAttackRange();
  if (kind !== 'defense_turret') return;
  const lv = level === 3 ? 3 : level === 2 ? 2 : 1;
  const radius =
    SHELTER_DEFENSE_CONFIG.turretRangeBase +
    (lv - 1) * SHELTER_DEFENSE_CONFIG.turretRangePerLevel;
  const group = new THREE.Group();
  group.name = 'turret-range-preview';
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(Math.max(0.2, radius - 0.14), radius, 72),
    new THREE.MeshBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.12;
  ring.renderOrder = 8;
  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 72),
    new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.075,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  fill.rotation.x = -Math.PI / 2;
  fill.position.y = 0.1;
  fill.renderOrder = 7;
  group.add(fill, ring);
  group.position.set(gx * RAFT_GRID_CONFIG.tileSizeMeters, 0, gz * RAFT_GRID_CONFIG.tileSizeMeters);
  self.shelterGroup.add(group);
  self.attackRangeGroup = group;
}

export function clearBuildingAttackRange(self: ShelterRendererHost): void {
  if (!self.attackRangeGroup) return;
  self.shelterGroup.remove(self.attackRangeGroup);
  self.attackRangeGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
  });
  self.attackRangeGroup = null;
}

export function ensurePlayerActor(
  self: ShelterRendererHost,
  playerId: string,
  avatar: 'orange_diver' | 'cyan_ranger' | 'lime_tinker',
  isTeammate: boolean,
  parent: THREE.Group
) {
  let actor = self.playerActors.get(playerId);
  if (!actor) {
    const built = createPlayerRaftActor(self.kit, avatar, isTeammate);
    const linePts = Array.from({ length: 14 }, () => new THREE.Vector3());
    const hookGeo = new THREE.BufferGeometry().setFromPoints(linePts);
    const hookLine = new THREE.Line(hookGeo, new THREE.LineBasicMaterial({ color: 0xfde047 }));
    hookLine.visible = false;
    const clawMesh = createGrapplingClawModel(self.kit);
    clawMesh.visible = false;
    built.boatGroup.visible = false;
    self.raidGroup.add(built.boatGroup, hookLine, clawMesh);
    actor = { ...built, hookLine, clawMesh };
    self.playerActors.set(playerId, actor);
  }
  if (actor.root.parent !== parent) {
    parent.add(actor.root);
  }
  return actor;
}
