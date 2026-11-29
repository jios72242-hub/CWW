import * as THREE from 'three';
import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { GEAR_CONFIG, SALVAGE_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import {
  isExposedBarricadeSide,
  validateBarricadePlacement,
  validateBuildingPlacement,
  validateWallPlacement,
  wallPlacementSides
} from '../../shared/sim/shelterSim.ts';
import { BARRICADE_SIDES } from '../../shared/config/barricades.ts';
import { WALL_DEFS, isWallKind, wallCollisionCenter } from '../../shared/config/walls.ts';
import type {
  AuthoritativeWorldSnapshot,
  BarricadeSide,
  BuildingKind,
  ShelterState,
  WallKind
} from '../../shared/types.ts';
import type { SnapshotInterpolator } from '../net/interpolator.ts';
import {
  createGrapplingClawModel,
  createLootBagModel,
  createPirateBoatModel,
  createPlayerRaftActor,
  createReturnBeaconModel,
  updatePlayerActorPose,
  type PlayerActorRig
} from './entityModels.ts';
import { createShelterBuildingModel } from './buildingModels.ts';
import { createRaftWallModel } from './wallModels.ts';
import { createMooredBoatModel, createShelterWorkshopModel } from './sceneryModels.ts';
import { InstancedPools } from './instancedPools.ts';
import {
  createOceanShaderMaterial,
  createSkyBackdrop,
  createSunkenCityScenery
} from './oceanShader.ts';
import { createMaterialKit, type MaterialKit } from './proceduralTextures.ts';

const BOAT_DANGER_PCT = 35;

/** Y rotation that turns the model's +Z front toward the wall's facing side. */
const WALL_SIDE_YAW: Record<BarricadeSide, number> = {
  S: 0,
  N: Math.PI,
  E: Math.PI / 2,
  W: -Math.PI / 2
};

export class SceneRenderer {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.FogExp2;
  private kit: MaterialKit;
  private pools: InstancedPools;

  private oceanMat: THREE.ShaderMaterial;
  private oceanMesh: THREE.Mesh;
  private seabedMesh: THREE.Mesh;
  private skyGroup: THREE.Group;
  private clouds: THREE.Group[] = [];

  private shelterGroup = new THREE.Group();
  private raidGroup = new THREE.Group();
  private shelterWorkshop: THREE.Group;
  private shelterBoat: THREE.Group;

  private playerActors = new Map<
    string,
    PlayerActorRig & { hookLine: THREE.Line; clawMesh: THREE.Group }
  >();
  private lastSelfSample: { x: number; z: number } | null = null;
  private lastSurgeSeq = -1;
  private tileHpLayer: HTMLElement | null = null;
  private tileHpBars = new Map<string, HTMLElement>();
  private shipHpLayer: HTMLElement | null = null;
  private shipHpBars = new Map<string, HTMLElement>();
  private shipSmoothScreen = new Map<string, { x: number; y: number }>();
  private smoothedSelfSpeed = 0;
  private prevHookState = new Map<string, { active: boolean; latched: boolean }>();
  private hookSmoothPos = new Map<string, { x: number; y: number; z: number }>();
  private lastRenderDt = 1 / 60;
  private warmupDone = false;
  private targetPixelRatio = 1.5;
  private qualityMode: 'hd' | 'smooth' = 'hd';
  private frameTimeEma = 1 / 60;
  private qualityCooldownSec = 0;
  private prevGrabFlash = new Map<string, number>();
  private cameraFollow = new THREE.Vector3();
  private cameraLook = new THREE.Vector3();
  private cameraFollowReady = false;
  private aimReticleMesh: THREE.Mesh;
  private aimMarkerGroup: THREE.Group;
  private hookCastClaw!: THREE.Group;
  private hookCastLine!: THREE.Line;
  private hookCastState = {
    active: false,
    t: 0,
    hit: false,
    from: new THREE.Vector3(),
    to: new THREE.Vector3()
  };
  private salvageReticle!: THREE.Group;
  private salvageRingMat!: THREE.MeshBasicMaterial;
  private salvageFillMat!: THREE.MeshBasicMaterial;
  private buildingMeshes = new Map<
    string,
    { sig: string; mesh: THREE.Group; demolishRing: THREE.Mesh }
  >();
  private wallMeshes = new Map<string, { sig: string; mesh: THREE.Group }>();
  private wallHitSeen = new Map<string, number>();
  private ghostWallKind: WallKind | null = null;
  private ghostWallMesh: THREE.Group | null = null;
  private ghostWallMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.45,
    depthWrite: false
  });
  private buildingFxNext = new Map<string, number>();
  private pirateMeshes = new Map<string, THREE.Group>();
  private beaconMeshes = new Map<string, THREE.Group>();
  private bagMeshes = new Map<string, THREE.Group>();

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private tmpVec = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  private animTime = 0;
  private lastDrawCalls = 0;
  private zoomFactor = 1.0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9ce3ff);
    this.fog = new THREE.FogExp2(0xc7f0ff, 0.0032);
    this.scene.fog = this.fog;

    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(w < h ? 52 : 46, w / h, 0.5, 950);

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance'
      });
      this.applyRenderPixelRatio();
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.NoToneMapping;
    } catch {
      this.renderer = null;
    }

    this.kit = createMaterialKit();
    this.pools = new InstancedPools(this.kit);
    this.tileHpLayer = document.createElement('div');
    this.tileHpLayer.className = 'tile-hp-layer';
    document.body.appendChild(this.tileHpLayer);
    this.shipHpLayer = document.createElement('div');
    this.shipHpLayer.className = 'ship-hp-layer';
    document.body.appendChild(this.shipHpLayer);
    this.shelterWorkshop = createShelterWorkshopModel(this.kit);
    this.shelterBoat = createMooredBoatModel(this.kit);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x0e7490, 1.05);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.45);
    this.sunLight.position.set(28, 48, 22);
    this.scene.add(this.hemiLight, this.sunLight);

    const sky = createSkyBackdrop();
    this.skyGroup = sky.group;
    this.clouds = sky.clouds;
    this.scene.add(this.skyGroup);

    // Refined "anime-realism" ocean is now the default; ?sea=current restores the old water,
    // ?sea=anime remains available as the brighter comparison style.
    const seaStyleParam = new URLSearchParams(window.location.search).get('sea');
    const seaStyle = seaStyleParam === 'current' ? 0 : seaStyleParam === 'anime' ? 1 : 2;
    this.oceanMat = createOceanShaderMaterial(seaStyle);
    this.oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400, 112, 112), this.oceanMat);
    this.oceanMesh.rotation.x = -Math.PI / 2;
    this.scene.add(this.oceanMesh);

    this.seabedMesh = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), this.kit.seabed);
    this.seabedMesh.rotation.x = -Math.PI / 2;
    this.seabedMesh.position.y = -40;
    this.scene.add(this.seabedMesh);

    const sunkenCity = createSunkenCityScenery(this.kit);
    this.shelterGroup.add(
      sunkenCity,
      this.pools.shelterTilesMesh,
      this.pools.shelterRailsMesh,
      this.pools.shelterBarrelsMesh,
      this.pools.shelterAmbientGroup,
      this.pools.expandHintsMesh,
      this.pools.buildHintsMesh,
      this.pools.barricadeMesh,
      this.shelterWorkshop,
      this.shelterBoat
    );

    this.aimReticleMesh = new THREE.Mesh(
      new THREE.RingGeometry(0.95, 1.32, 24),
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85
      })
    );
    this.aimReticleMesh.rotation.x = -Math.PI / 2;
    this.aimMarkerGroup = new THREE.Group();
    const markerDiamond = new THREE.Mesh(new THREE.OctahedronGeometry(0.46, 0), this.kit.glowYellow);
    markerDiamond.name = 'diamond';
    markerDiamond.position.y = 1.45;
    const markerBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.22, 2.4, 8, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.34, depthWrite: false })
    );
    markerBeam.position.y = 0.75;
    this.aimMarkerGroup.add(markerDiamond, markerBeam);
    this.aimMarkerGroup.visible = false;
    this.aimReticleMesh.visible = false;

    // Point-targeted salvage reticle: a small circle drawn on the sea under the cursor.
    this.salvageRingMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92
    });
    this.salvageFillMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.14
    });
    const salvageRing = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 48), this.salvageRingMat);
    salvageRing.rotation.x = -Math.PI / 2;
    const salvageFill = new THREE.Mesh(new THREE.CircleGeometry(1, 40), this.salvageFillMat);
    salvageFill.rotation.x = -Math.PI / 2;
    salvageFill.position.y = -0.01;
    const salvageDot = new THREE.Mesh(
      new THREE.CircleGeometry(0.08, 12),
      new THREE.MeshBasicMaterial({ color: 0xfde047, side: THREE.DoubleSide })
    );
    salvageDot.rotation.x = -Math.PI / 2;
    salvageDot.position.y = 0.01;
    this.salvageReticle = new THREE.Group();
    this.salvageReticle.add(salvageRing, salvageFill, salvageDot);
    this.salvageReticle.visible = false;
    this.salvageReticle.userData.noOutline = true;
    this.raidGroup.add(this.salvageReticle);

    this.hookCastClaw = createGrapplingClawModel(this.kit);
    this.hookCastClaw.scale.setScalar(0.8);
    this.hookCastClaw.visible = false;
    const hookLineGeo = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 14 }, () => new THREE.Vector3())
    );
    this.hookCastLine = new THREE.Line(
      hookLineGeo,
      new THREE.LineBasicMaterial({ color: 0xfff3c4, transparent: true, opacity: 0.92 })
    );
    this.hookCastLine.visible = false;
    this.raidGroup.add(this.hookCastClaw, this.hookCastLine);

    this.raidGroup.add(
      this.pools.lootNodesMesh,
      this.pools.lootIconGroup,
      this.pools.projectilesMesh,
      this.pools.projectileTrailMesh,
      this.pools.ringMesh,
      this.pools.rainMesh,
      this.aimReticleMesh,
      this.aimMarkerGroup
    );

    // Bursts are used in both modes (salvage splashes at sea, facility drips in the shelter).
    this.scene.add(this.shelterGroup, this.raidGroup, this.pools.burstMesh);
  }

  /** Switches render resolution between crisp (hd) and battery-friendly (smooth). */
  public setQuality(mode: 'hd' | 'smooth'): void {
    this.qualityMode = mode === 'smooth' ? 'smooth' : 'hd';
    this.applyRenderPixelRatio();
  }

  public getQuality(): 'hd' | 'smooth' {
    return this.qualityMode;
  }

  private applyRenderPixelRatio(): void {
    if (!this.renderer) return;
    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    // HD gives phones a visibly sharper canvas (cap 1.75 instead of the old 1.25); the
    // in-lobby quality toggle can drop to 1.0 for weak devices.
    const cap = this.qualityMode === 'smooth'
      ? (coarsePointer ? 1.0 : 1.15)
      : (coarsePointer ? 1.75 : 1.5);
    this.targetPixelRatio = Math.min(window.devicePixelRatio || 1, cap);
    this.renderer.setPixelRatio(this.targetPixelRatio);
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h, false);
  }

  public resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 52 : 46;
    this.camera.updateProjectionMatrix();
    if (this.renderer) this.applyRenderPixelRatio();
  }

  public screenToSeaPoint(clientX: number, clientY: number, planeY: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, out) ? out : null;
  }

  public worldToRaftGrid(wx: number, wz: number): { gx: number; gz: number } {
    const s = RAFT_GRID_CONFIG.tileSizeMeters;
    return {
      gx: Math.round(wx / s),
      gz: Math.round(wz / s)
    };
  }

  public spawnBurstEffect(x: number, y: number, z: number, colorHex = 0xbae6fd): void {
    this.pools.spawnBurst(x, y, z, colorHex, 8);
  }

  /** Local firing feedback: muzzle flash + splash/sonic ring in front of the boat. No camera shake. */
  public playWeaponFireFx(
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
    this.pools.spawnBurst(fx, y + 1.0, fz, color, 10);
    this.pools.spawnBurst(fx, y + 1.0, fz, 0xffffff, 4);
    this.pools.spawnRing(fx, 0.18, fz, color, weaponLevel === 3 ? 3.6 : 2.4, 0.5);
    this.pools.spawnRing(fx, y + 0.82, fz, 0xffffff, 1.35, 0.3);
    if (weaponLevel === 2) {
      this.pools.spawnRing(fx, 0.3, fz, 0xfff7b0, 1.7, 0.34);
    }
  }

  /** Shows/updates the point-targeted salvage circle (radius in world meters). */
  public setSalvageTarget(
    target: { x: number; y?: number; z: number; radius: number; valid: boolean } | null
  ): void {
    if (!target) {
      this.salvageReticle.visible = false;
      return;
    }
    this.salvageReticle.visible = true;
    this.salvageReticle.position.set(target.x, (target.y ?? 0) + 0.16, target.z);
    this.salvageReticle.scale.setScalar(Math.max(0.6, target.radius));
    const color = target.valid ? 0xfde047 : 0xef4444;
    this.salvageRingMat.color.setHex(color);
    this.salvageFillMat.color.setHex(color);
  }

  /** Projects a world point to canvas pixel coordinates (used by the aim reticle + E2E). */
  public worldToScreen(x: number, y: number, z: number): { x: number; y: number } | null {
    const p = this.tmpVec.set(x, y, z).project(this.camera);
    if (p.z < -1 || p.z > 1) return null;
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    return { x: (p.x * 0.5 + 0.5) * w, y: (-p.y * 0.5 + 0.5) * h };
  }

  public adjustZoom(delta: number): void {
    this.zoomFactor = Math.max(0.65, Math.min(1.65, this.zoomFactor + delta));
  }

  public getDiagnostics(): {
    webglActive: boolean;
    drawCalls: number;
    camera: { x: number; y: number; z: number };
  } {
    return {
      webglActive: this.renderer !== null,
      drawCalls: this.lastDrawCalls,
      camera: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z }
    };
  }

  public render(
    snap: AuthoritativeWorldSnapshot | null,
    interpolator: SnapshotInterpolator,
    dt: number,
    showBuildHints: boolean,
    demolishMode = false,
    buildPlacementKind: BuildingKind | 'barricade' | WallKind | null = null
  ): void {
    this.animTime += dt;
    this.lastRenderDt = Math.max(0.001, Math.min(0.1, dt));
    this.updateSalvageHookCast(dt);
    if (!this.warmupDone) {
      this.warmupDone = true;
      // Compile the projectile/burst/ring shaders once, after the first visible frame, so the
      // first cannon shot does not hitch while pipelines are compiled mid-combat.
      requestAnimationFrame(() => {
        try { this.renderer?.compile(this.scene, this.camera); } catch { /* best effort */ }
      });
    }

    this.oceanMat.uniforms.uTime.value = this.animTime;

    for (const c of this.clouds) {
      c.position.x += dt * 0.55;
      if (c.position.x > 220) c.position.x = -220;
    }

    if (!snap) {
      this.shelterGroup.visible = true;
      this.raidGroup.visible = false;
      this.oceanMat.uniforms.uShowRaftFoam.value = 1;
      this.cameraFollowReady = false;
      this.camera.position.set(Math.sin(this.animTime * 0.14) * 16, 19, 21);
      this.camera.lookAt(0, 0.5, 0);
      if (this.renderer) {
        this.renderer.render(this.scene, this.camera);
        this.lastDrawCalls = this.renderer.info.render.calls;
      }
      return;
    }

    const inRaid = snap.mode === 'SEA_RAID' && snap.raid !== null;
    this.shelterGroup.visible = !inRaid;
    this.raidGroup.visible = inRaid;
    this.oceanMat.uniforms.uShowRaftFoam.value = inRaid ? 0 : 1;

    const daylight = snap.raid ? snap.raid.daylight : 0.9;
    const storm = snap.raid ? snap.raid.stormIntensity : snap.shelter.weatherPhase === 'STORM_ACTIVE' ? 0.85 : 0;

    this.oceanMat.uniforms.uDaylight.value = daylight;
    this.oceanMat.uniforms.uStormFactor.value = storm;

    this.tmpColor.setRGB(
      0.16 + 0.45 * daylight * (1 - storm * 0.45),
      0.34 + 0.52 * daylight * (1 - storm * 0.4),
      0.48 + 0.5 * daylight * (1 - storm * 0.35)
    );
    (this.scene.background as THREE.Color).copy(this.tmpColor);
    this.fog.color.copy(this.tmpColor);

    const selfPos = interpolator.getPredictedSelfPos();
    this.skyGroup.position.set(selfPos.x, 0, selfPos.z);
    // Follow continuously. Snapping the ocean/seabed to a 16m grid made the whole water
    // pattern jump every ~1.5s while sailing (read as visual stutter), even though the boat
    // and camera themselves were smooth.
    this.oceanMesh.position.set(selfPos.x, 0, selfPos.z);
    this.seabedMesh.position.set(selfPos.x, -40, selfPos.z);
    if (this.lastSelfSample && dt > 0.0005) {
      const instSpeed = Math.hypot(selfPos.x - this.lastSelfSample.x, selfPos.z - this.lastSelfSample.z) / dt;
      const netSpeed = Math.hypot(snap.selfPos.vx, snap.selfPos.vz);
      this.smoothedSelfSpeed = this.smoothedSelfSpeed * 0.6 + Math.max(instSpeed, netSpeed) * 0.4;
    }
    this.lastSelfSample = { x: selfPos.x, z: selfPos.z };
    const submerged = inRaid && selfPos.y < -0.6;
    if (submerged) {
      this.fog.density = 0.017;
      this.tmpColor.setHex(0x0c7490);
      (this.scene.background as THREE.Color).copy(this.tmpColor);
      this.fog.color.copy(this.tmpColor);
    } else {
      this.fog.density = 0.002 + storm * 0.0055;
    }

    this.sunLight.intensity = 0.72 + daylight * 0.9 * (1 - storm * 0.42);
    this.hemiLight.intensity = 0.65 + daylight * 0.45;

    const alpha = interpolator.getAlpha();

    if (inRaid && snap.raid) {
      this.syncRaidScene(snap, interpolator, alpha, selfPos);
    } else {
      this.syncShelterScene(snap, interpolator, alpha, selfPos, showBuildHints, demolishMode, buildPlacementKind);
      const def = snap.shelter.defense;
      if (def) {
        this.pools.syncShelterDefense(def, dt, this.animTime);
        if (this.lastSurgeSeq === -1) {
          this.lastSurgeSeq = def.surgeSeq;
        } else if (def.surgeSeq !== this.lastSurgeSeq) {
          this.lastSurgeSeq = def.surgeSeq;
          // Rogue swell smash: big expanding water rings + spray around the raft edge.
          this.pools.spawnRing(selfPos.x, 0.18, selfPos.z, 0x7dd3fc, 16, 1.1);
          this.pools.spawnRing(selfPos.x, 0.16, selfPos.z, 0xffffff, 10, 0.8);
          for (let i = 0; i < 20; i++) {
            const a = (i / 20) * Math.PI * 2;
            const r = 9 + (i % 3) * 1.6;
            this.pools.spawnBurst(
              selfPos.x + Math.cos(a) * r,
              0.3,
              selfPos.z + Math.sin(a) * r,
              0x7dd3fc,
              7
            );
          }
        }
      }
    }

    this.pools.stepEffects(dt, selfPos.x, selfPos.z, storm);

    const isPortrait = this.camera.aspect < 0.95;
    // Blend the camera rig continuously by actual depth instead of switching rigs at y=-0.6.
    // The old hard switch made the camera height/distance jump while diving or surfacing.
    const diveT = inRaid
      ? THREE.MathUtils.smoothstep(-selfPos.y, 0.15, 3.2)
      : 0;
    const baseHeight = inRaid
      ? THREE.MathUtils.lerp(
          isPortrait ? 23.5 : 19.5,
          isPortrait ? 15.0 : 12.5,
          diveT
        )
      : isPortrait
        ? 17.2
        : 15.5;
    const baseDistZ = inRaid
      ? THREE.MathUtils.lerp(
          isPortrait ? 19.5 : 16.0,
          isPortrait ? 12.5 : 10.5,
          diveT
        )
      : isPortrait
        ? 18.5
        : 16.5;
    const lookAheadZ = inRaid ? -5.5 : -2.0;
    const lookHeight = inRaid ? 0.75 : 1.15;
    const camHeight = baseHeight * this.zoomFactor;
    const camDistZ = baseDistZ * this.zoomFactor;

    // Camera stability: follow the locally predicted boat position (continuous, full frame
    // rate) whose server-reconciliation error is bled in smoothly instead of snapping at
    // 20 Hz. A light follow filter removes residual sub-centimetre corrections.
    const camPose = interpolator.getPredictedSelfPos();
    const desiredX = camPose.x;
    const desiredY = camPose.y + camHeight;
    const desiredZ = camPose.z + camDistZ;
    const teleportDist = Math.hypot(
      desiredX - this.cameraFollow.x,
      desiredY - this.cameraFollow.y,
      desiredZ - this.cameraFollow.z
    );
    if (!this.cameraFollowReady || teleportDist > 60) {
      this.cameraFollow.set(desiredX, desiredY, desiredZ);
      this.cameraLook.set(camPose.x, camPose.y + lookHeight, camPose.z + lookAheadZ);
      this.cameraFollowReady = true;
    } else {
      // Horizontal tracking is direct: the predicted target is already smooth. Any low-pass
      // lag here made the camera keep drifting forward after release, which looked like the
      // boat moving backwards. Only the vertical component is softly filtered.
      const dyK = 1 - Math.exp(-dt * 8);
      this.cameraFollow.x = desiredX;
      this.cameraFollow.z = desiredZ;
      this.cameraFollow.y += (desiredY - this.cameraFollow.y) * dyK;
      this.cameraLook.x = camPose.x;
      this.cameraLook.z = camPose.z + lookAheadZ;
      this.cameraLook.y += (camPose.y + lookHeight - this.cameraLook.y) * dyK;
    }
    this.camera.position.copy(this.cameraFollow);
    this.camera.lookAt(this.cameraLook.x, this.cameraLook.y, this.cameraLook.z);
    this.updateTileDurabilityBars(snap, inRaid);
    this.updateShipHealthBars(snap, inRaid);

    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
      this.lastDrawCalls = this.renderer.info.render.calls;
    }
  }

  /** Local fishing-hook flight + line animation when the player casts a salvage hook. */
  public playSalvageHookCast(
    fromX: number,
    fromY: number,
    fromZ: number,
    toX: number,
    toY: number,
    toZ: number
  ): void {
    this.hookCastState.active = true;
    this.hookCastState.t = 0;
    this.hookCastState.hit = false;
    this.hookCastState.from.set(fromX, fromY + 1.0, fromZ);
    this.hookCastState.to.set(toX, Math.max(toY, -0.4), toZ);
    this.hookCastClaw.visible = true;
    this.hookCastClaw.position.copy(this.hookCastState.from);
    this.hookCastLine.visible = true;
  }

  private updateSalvageHookCast(dt: number): void {
    const state = this.hookCastState;
    if (!state.active) {
      this.hookCastClaw.visible = false;
      this.hookCastLine.visible = false;
      return;
    }
    const outDur = 0.46;
    const backDur = 0.36;
    state.t += dt;
    const hookPos = new THREE.Vector3();
    if (state.t <= outDur) {
      const p = Math.min(1, state.t / outDur);
      hookPos.lerpVectors(state.from, state.to, p);
      hookPos.y += Math.sin(p * Math.PI) * 1.35;
      if (!state.hit && p >= 0.98) {
        state.hit = true;
        this.pools.spawnBurst(state.to.x, state.to.y + 0.18, state.to.z, 0x7dd3fc, 9);
        this.pools.spawnRing(state.to.x, Math.max(0.16, state.to.y), state.to.z, 0x7dd3fc, 2.2, 0.5);
      }
    } else if (state.t <= outDur + backDur) {
      const p = (state.t - outDur) / backDur;
      hookPos.lerpVectors(state.to, state.from, p);
      hookPos.y += Math.sin(p * Math.PI) * 0.7;
    } else {
      state.active = false;
      this.hookCastClaw.visible = false;
      this.hookCastLine.visible = false;
      return;
    }
    this.hookCastClaw.position.copy(hookPos);
    this.hookCastClaw.rotation.set(0.3, this.animTime * 5.5, 0.2);
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 14; i++) {
      const u = i / 13;
      pts.push(
        new THREE.Vector3(
          state.from.x + (hookPos.x - state.from.x) * u,
          state.from.y + (hookPos.y - state.from.y) * u - Math.sin(u * Math.PI) * 0.32,
          state.from.z + (hookPos.z - state.from.z) * u
        )
      );
    }
    this.hookCastLine.geometry.setFromPoints(pts);
    (this.hookCastLine.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Floating durability bars over recently attacked edge tiles and damaged barricades. */
  /**
   * Floating hull-durability bars for the player boat and every pirate boat, projected from
   * world space each frame. Values come from the authoritative boatHp/boatMaxHp fields.
   */
  private updateShipHealthBars(snap: AuthoritativeWorldSnapshot | null, inRaid: boolean): void {
    if (!this.shipHpLayer) return;
    if (!inRaid || !snap || snap.mode !== 'SEA_RAID' || !snap.raid) {
      for (const el of this.shipHpBars.values()) el.style.display = 'none';
      return;
    }
    const active = new Set<string>();
    for (const pl of snap.raid.players) {
      if (!pl.alive || pl.extracted) continue;
      const maxHp = pl.boatMaxHp ?? 0;
      const hp = pl.boatHp ?? maxHp;
      if (maxHp <= 0) continue;
      const isSelf = pl.playerId === snap.youPlayerId;
      const key = pl.playerId;
      active.add(key);
      let el = this.shipHpBars.get(key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'ship-hp-bar';
        el.innerHTML = '<span class="ship-hp-label"></span><div class="ship-hp-track"><i></i></div><span class="ship-hp-value"></span>';
        this.shipHpLayer.appendChild(el);
        this.shipHpBars.set(key, el);
      }
      const pct = Math.max(0, Math.min(100, (hp / Math.max(1, maxHp)) * 100));
      el.style.display = 'block';
      el.classList.toggle('self', isSelf);
      el.classList.toggle('enemy', !isSelf);
      el.classList.toggle('low', pct <= BOAT_DANGER_PCT);
      if (isSelf) {
        // The player's boat bar is screen-anchored relative to the character instead of
        // being re-projected from the bobbing world every frame — no jitter or drift.
        this.shipSmoothScreen.delete(key);
        el.style.transform = 'translate3d(50vw, 56vh, 0) translate(-50%, -100%)';
      } else {
        const aboard = pl.aboardBoat !== false;
        const bx = aboard ? pl.x : (pl.boatX ?? pl.x);
        const bz = aboard ? pl.z : (pl.boatZ ?? pl.z);
        const screen = this.worldToScreen(bx, 2.9, bz);
        if (!screen || screen.x < -100 || screen.x > window.innerWidth + 100 || screen.y < -30 || screen.y > window.innerHeight + 60) {
          el.style.display = 'none';
          this.shipSmoothScreen.delete(key);
          continue;
        }
        const prev = this.shipSmoothScreen.get(key);
        let sx = screen.x;
        let sy = screen.y;
        if (prev) {
          const k = 1 - Math.exp(-Math.max(0.001, this.lastRenderDt) * 18);
          sx = prev.x + (screen.x - prev.x) * k;
          sy = prev.y + (screen.y - prev.y) * k;
        }
        this.shipSmoothScreen.set(key, { x: sx, y: sy });
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      }
      const label = el.querySelector('.ship-hp-label') as HTMLElement;
      const fill = el.querySelector('.ship-hp-track i') as HTMLElement;
      const value = el.querySelector('.ship-hp-value') as HTMLElement;
      if (label) label.textContent = isSelf ? '我方船' : (pl.isBot ? '敌船' : pl.name);
      if (value) value.textContent = `${Math.ceil(pct)}%`;
      if (fill) {
        fill.style.width = `${pct}%`;
        fill.style.background = isSelf
          ? pct > 55 ? '#22c55e' : pct > 25 ? '#f59e0b' : '#ef4444'
          : pct > 55 ? '#f97316' : pct > 25 ? '#ef4444' : '#991b1b';
      }
    }
    for (const [key, el] of this.shipHpBars) {
      if (!active.has(key)) el.style.display = 'none';
    }
  }

  private updateTileDurabilityBars(snap: AuthoritativeWorldSnapshot | null, inRaid: boolean): void {
    if (!this.tileHpLayer) return;
    if (inRaid || !snap || snap.mode !== 'SHELTER') {
      for (const el of this.tileHpBars.values()) el.style.display = 'none';
      return;
    }
    const shelter = snap.shelter;
    const def = shelter.defense;
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const entries: Array<{ key: string; x: number; y: number; z: number; label: string; pct: number; color: string }> = [];
    const seen = new Set<string>();
    if (def) {
      for (const hit of def.tileHits) {
        const tile = shelter.tiles.find((t) => t.gx === hit.gx && t.gz === hit.gz);
        if (!tile) continue;
        const key = `t:${tile.gx},${tile.gz}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const building = shelter.buildings.find((b) => b.gx === tile.gx && b.gz === tile.gz);
        const pct = Math.max(0, Math.min(100, Math.round((tile.hp / Math.max(1, tile.maxHp)) * 100)));
        entries.push({
          key,
          x: tile.gx * step,
          y: 1.25,
          z: tile.gz * step,
          label: `${building ? '🛡甲板' : '甲板'} ${pct}%`,
          pct,
          color: pct > 60 ? '#22c55e' : pct > 30 ? '#f59e0b' : '#ef4444'
        });
      }
      const showWalls = def.phase === 'WAVE' || def.surgeWarnSec > 0 || def.tileHits.length > 0;
      if (showWalls) {
        for (const w of shelter.barricades) {
          if (w.hp >= w.maxHp) continue;
          const dx = w.side === 'E' ? 1 : w.side === 'W' ? -1 : 0;
          const dz = w.side === 'N' ? -1 : w.side === 'S' ? 1 : 0;
          const pct = Math.max(0, Math.min(100, Math.round((w.hp / Math.max(1, w.maxHp)) * 100)));
          entries.push({
            key: `w:${w.uid}`,
            x: w.gx * step + dx * (step * 0.5),
            y: 1.45,
            z: w.gz * step + dz * (step * 0.5),
            label: `防护墙 ${pct}%`,
            pct,
            color: pct > 50 ? '#38bdf8' : '#f97316'
          });
        }
      }
      // Modular walls: always show a damaged wall's bar, plus any fresh hit during a wave.
      const recentWallHits = new Set((def.wallHits ?? []).map((h) => h.uid));
      for (const w of shelter.walls ?? []) {
        const damaged = w.hp < w.maxHp - 0.5;
        if (!damaged && !recentWallHits.has(w.uid)) continue;
        const blueprint = WALL_DEFS[w.kind];
        if (!blueprint) continue;
        const water = blueprint.footprint === 'water_cell';
        const pct = Math.max(0, Math.min(100, Math.round((w.hp / Math.max(1, w.maxHp)) * 100)));
        const center = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
        entries.push({
          key: `mw:${w.uid}`,
          x: center.x,
          y: blueprint.barHeight,
          z: center.z,
          label: `${blueprint.shortName} Lv${w.level} ${pct}%`,
          pct,
          color: water ? '#fb923c' : pct > 60 ? '#a3e635' : pct > 30 ? '#f59e0b' : '#ef4444'
        });
      }
    }
    const activeKeys = new Set<string>();
    for (const entry of entries.slice(0, 22)) {
      activeKeys.add(entry.key);
      let el = this.tileHpBars.get(entry.key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'tile-hp-bar';
        el.innerHTML = '<span class="tile-hp-label"></span><div class="tile-hp-track"><i></i></div>';
        this.tileHpLayer.appendChild(el);
        this.tileHpBars.set(entry.key, el);
      }
      const screen = this.worldToScreen(entry.x, entry.y, entry.z);
      if (!screen || screen.x < -80 || screen.x > window.innerWidth + 80 || screen.y < 0 || screen.y > window.innerHeight + 40) {
        el.style.display = 'none';
        continue;
      }
      el.style.display = 'block';
      el.style.left = `${screen.x}px`;
      el.style.top = `${screen.y}px`;
      const label = el.querySelector('.tile-hp-label') as HTMLElement;
      const fill = el.querySelector('.tile-hp-track i') as HTMLElement;
      if (label) label.textContent = entry.label;
      if (fill) {
        fill.style.width = `${entry.pct}%`;
        fill.style.background = entry.color;
      }
    }
    for (const [key, el] of this.tileHpBars) {
      if (!activeKeys.has(key)) el.style.display = 'none';
    }
  }

  private ensurePlayerActor(
    playerId: string,
    avatar: 'orange_diver' | 'cyan_ranger' | 'lime_tinker',
    isTeammate: boolean,
    parent: THREE.Group
  ) {
    let actor = this.playerActors.get(playerId);
    if (!actor) {
      const built = createPlayerRaftActor(this.kit, avatar, isTeammate);
      const linePts = Array.from({ length: 14 }, () => new THREE.Vector3());
      const hookGeo = new THREE.BufferGeometry().setFromPoints(linePts);
      const hookLine = new THREE.Line(hookGeo, new THREE.LineBasicMaterial({ color: 0xfde047 }));
      hookLine.visible = false;
      const clawMesh = createGrapplingClawModel(this.kit);
      clawMesh.visible = false;
      built.boatGroup.visible = false;
      this.raidGroup.add(built.boatGroup, hookLine, clawMesh);
      actor = { ...built, hookLine, clawMesh };
      this.playerActors.set(playerId, actor);
    }
    if (actor.root.parent !== parent) {
      parent.add(actor.root);
    }
    return actor;
  }

  private syncShelterScene(
    snap: AuthoritativeWorldSnapshot,
    interpolator: SnapshotInterpolator,
    alpha: number,
    selfPos: { x: number; y: number; z: number; facingAngle: number },
    showBuildHints: boolean,
    demolishMode: boolean,
    buildPlacementKind: BuildingKind | 'barricade' | WallKind | null
  ): void {
    this.aimReticleMesh.visible = false;
    this.aimMarkerGroup.visible = false;
    this.salvageReticle.visible = false;
    this.pools.syncShelterTiles(
      snap.shelter.tiles,
      showBuildHints,
      snap.shelter.buildings,
      snap.shelter.walls ?? []
    );
    this.pools.syncBarricades(snap.shelter.barricades ?? []);
    this.syncWalls(snap.shelter);
    if (buildPlacementKind === 'barricade') {
      const spots: Array<{ gx: number; gz: number }> = [];
      for (const t of snap.shelter.tiles) {
        const okSide = BARRICADE_SIDES.some(
          (side) =>
            isExposedBarricadeSide(snap.shelter, t.gx, t.gz, side) &&
            validateBarricadePlacement(snap.shelter, t.gx, t.gz, side, { checkCosts: false }).ok
        );
        if (okSide) spots.push({ gx: t.gx, gz: t.gz });
      }
      this.pools.syncBuildHints(spots);
    } else if (buildPlacementKind && isWallKind(buildPlacementKind)) {
      const spots: Array<{ gx: number; gz: number }> = [];
      const kind = buildPlacementKind;
      if (WALL_DEFS[kind].footprint === 'water_cell') {
        for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
          for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
            const sides = wallPlacementSides(snap.shelter, kind, gx, gz);
            if (sides.length === 0) continue;
            if (!validateWallPlacement(snap.shelter, kind, gx, gz, sides[0], { checkCosts: false }).ok) continue;
            spots.push({ gx, gz });
          }
        }
      } else {
        for (const t of snap.shelter.tiles) {
          const sides = wallPlacementSides(snap.shelter, kind, t.gx, t.gz);
          if (sides.length === 0) continue;
          if (!validateWallPlacement(snap.shelter, kind, t.gx, t.gz, sides[0], { checkCosts: false }).ok) continue;
          spots.push({ gx: t.gx, gz: t.gz });
        }
      }
      this.pools.syncBuildHints(spots);
    } else if (buildPlacementKind) {
      const spots: Array<{ gx: number; gz: number }> = [];
      for (const t of snap.shelter.tiles) {
        const check = validateBuildingPlacement(snap.shelter, buildPlacementKind, t.gx, t.gz, {
          checkCosts: false,
          avoidPoints: [{ x: selfPos.x, z: selfPos.z }]
        });
        if (check.ok) spots.push({ gx: t.gx, gz: t.gz });
      }
      this.pools.syncBuildHints(spots);
    } else {
      this.pools.syncBuildHints([]);
    }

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
      this.oceanMat.uniforms.uRaftBounds.value.set(
        (minGx - 0.5) * step,
        (minGz - 0.5) * step,
        (maxGx + 0.5) * step,
        (maxGz + 0.5) * step
      );
      this.shelterWorkshop.position.set((minGx + 0.25) * step, 0.27, (minGz - 1.25) * step);
      this.shelterBoat.position.set((maxGx + 1.25) * step, Math.sin(this.animTime * 1.9) * 0.07, ((minGz + maxGz) * 0.5) * step);
      this.shelterBoat.rotation.set(Math.sin(this.animTime * 1.35) * 0.018, -0.22, Math.sin(this.animTime * 1.7) * 0.025);
    }

    const activeB = new Set<string>();
    for (const b of snap.shelter.buildings) {
      activeB.add(b.uid);
      const sig = `${b.kind}:${b.level}`;
      const existing = this.buildingMeshes.get(b.uid);
      if (!existing || existing.sig !== sig) {
        if (existing) this.shelterGroup.remove(existing.mesh);
        const mesh = createShelterBuildingModel(this.kit, b.kind as BuildingKind, b.level);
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
        mesh.add(demolishRing);
        this.shelterGroup.add(mesh);
        this.buildingMeshes.set(b.uid, { sig, mesh, demolishRing });
      }
      const entry = this.buildingMeshes.get(b.uid)!;
      entry.mesh.position.set(b.gx * step, 0.29, b.gz * step);
      entry.demolishRing.visible = demolishMode;
      if (demolishMode) {
        const dScale = 1 + Math.sin(this.animTime * 8) * 0.1;
        entry.demolishRing.scale.setScalar(dScale);
      }

      const spin = entry.mesh.getObjectByName('spinner');
      if (spin) spin.rotation.z = this.animTime * 4.5;
      const pulse = entry.mesh.getObjectByName('pulse');
      if (pulse) {
        const sc = 1 + Math.sin(this.animTime * 4.5) * 0.14;
        pulse.scale.setScalar(sc);
      }
      const jaw = entry.mesh.getObjectByName('jaw');
      if (jaw) {
        const base = (jaw.userData.baseRx as number) ?? 0;
        jaw.rotation.x = base + Math.sin(this.animTime * 2.1) * 0.12;
      }
      const sway = entry.mesh.getObjectByName('sway');
      if (sway) {
        sway.rotation.z =
          Math.sin(this.animTime * 1.3 + b.gx * 0.7 + b.gz * 0.6) * 0.03;
      }
      const arc = entry.mesh.getObjectByName('arc');
      if (arc) {
        arc.rotation.y = this.animTime * 1.8;
        arc.scale.setScalar(0.85 + Math.abs(Math.sin(this.animTime * 11)) * 0.35);
      }

      // Facility micro-FX: filter drips, oxygen bubbles, beacon sparks, shredder dust.
      let fxNext = this.buildingFxNext.get(b.uid) ?? 0;
      if (this.animTime >= fxNext) {
        const bx = entry.mesh.position.x;
        const bz = entry.mesh.position.z;
        if (b.kind === 'water_purifier') {
          this.pools.spawnBurst(bx + 0.32, 0.82, bz + 0.36, 0x38bdf8, 3);
          fxNext = this.animTime + 0.85;
        } else if (b.kind === 'gear_bench') {
          this.pools.spawnBurst(bx + 0.42, 1.52, bz - 0.06, 0xbae6fd, 2);
          fxNext = this.animTime + 1.5;
        } else if (b.kind === 'respawn_beacon') {
          this.pools.spawnBurst(bx, 2.12, bz, 0x22d3ee, 2);
          fxNext = this.animTime + 1.25;
        } else if (b.kind === 'defense_turret') {
          this.pools.spawnBurst(bx, 1.36, bz + 0.42, 0xf59e0b, 1);
          fxNext = this.animTime + 2.1;
        } else {
          fxNext = this.animTime + 2.5;
        }
        this.buildingFxNext.set(b.uid, fxNext);
      }
    }
    for (const [uid, entry] of this.buildingMeshes) {
      if (!activeB.has(uid)) {
        this.shelterGroup.remove(entry.mesh);
        this.buildingMeshes.delete(uid);
        this.buildingFxNext.delete(uid);
      }
    }

    const seenPlayers = new Set<string>();
    for (const m of snap.members) {
      if (!m.online || m.mode !== 'SHELTER') continue;
      seenPlayers.add(m.playerId);
      const actor = this.ensurePlayerActor(m.playerId, m.avatar, true, this.shelterGroup);
      actor.boatGroup.visible = false;
      actor.boatMarkerRing.visible = false;
      actor.diverGroup.visible = true;
      actor.teamRing.visible = false;
      actor.hookLine.visible = false;
      actor.clawMesh.visible = false;
      if (m.playerId === snap.youPlayerId) {
        actor.root.position.set(selfPos.x, 0.51, selfPos.z);
        actor.root.scale.setScalar(1.12);
        actor.root.rotation.y = selfPos.facingAngle;
        updatePlayerActorPose(actor, {
          animTime: this.animTime,
          speed: this.smoothedSelfSpeed,
          inRaid: false,
          inBoat: false,
          submerged: false,
          weaponLevel: snap.selfGear.weaponLevel
        });
      } else {
        const matePos = interpolator.interpolateShelterMember(m, alpha);
        actor.root.position.set(matePos.x, 0.51, matePos.z);
        actor.root.rotation.y = matePos.facingAngle;
        updatePlayerActorPose(actor, {
          animTime: this.animTime,
          speed: 0,
          inRaid: false,
          inBoat: false,
          submerged: false,
          weaponLevel: m.weaponLevel
        });
      }
    }
    for (const [pid, actor] of this.playerActors) {
      actor.root.visible = seenPlayers.has(pid);
    }
  }

  /** Frees the merged geometry of a wall model (materials/textures are shared by the kit). */
  private disposeWallGroup(group: THREE.Object3D): void {
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
    });
  }

  /**
   * Modular walls: one detailed model per placed wall, oriented by its facing side.
   * Floating water obstacles bob on the swell; all walls shake and spark while being chewed.
   */
  private syncWalls(shelter: ShelterState): void {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const active = new Set<string>();
    const hitAges = new Map<string, number>();
    for (const hit of shelter.defense?.wallHits ?? []) hitAges.set(hit.uid, hit.ageSec);

    for (const w of shelter.walls ?? []) {
      active.add(w.uid);
      const sig = `${w.kind}:${w.level}`;
      let entry = this.wallMeshes.get(w.uid);
      if (!entry || entry.sig !== sig) {
        if (entry) {
          this.shelterGroup.remove(entry.mesh);
          this.disposeWallGroup(entry.mesh);
        }
        const mesh = createRaftWallModel(this.kit, w.kind, w.level);
        this.shelterGroup.add(mesh);
        entry = { sig, mesh };
        this.wallMeshes.set(w.uid, entry);
      }
      const blueprint = WALL_DEFS[w.kind];
      const water = blueprint?.footprint === 'water_cell';
      const bob = water
        ? Math.sin(this.animTime * 1.35 + w.gx * 0.8 + w.gz * 0.6) * 0.045
        : 0;
      const mesh = entry.mesh;
      mesh.position.set(w.gx * step, (water ? 0.06 : 0.51) + bob, w.gz * step);
      mesh.rotation.set(
        water ? Math.sin(this.animTime * 1.1 + w.gx) * 0.025 : 0,
        WALL_SIDE_YAW[w.side],
        water ? Math.cos(this.animTime * 0.9 + w.gz) * 0.02 : 0
      );

      const hitAge = hitAges.get(w.uid);
      if (hitAge !== undefined) {
        const prev = this.wallHitSeen.get(w.uid);
        // A fresh bite resets ageSec to ~0; refresh sparks then (not every frame).
        if (prev === undefined || hitAge + 0.06 < prev) {
          const box = wallCollisionCenter(w.kind, w.side, w.gx, w.gz, step);
          const sparkColor = blueprint?.color
            ? Number.parseInt(blueprint.color.slice(1), 16)
            : 0xf59e0b;
          this.pools.spawnBurst(box.x, water ? 0.8 : 1.15, box.z, sparkColor, 4);
        }
        this.wallHitSeen.set(w.uid, hitAge);
        const shake = Math.max(0, 1 - hitAge / 0.3);
        mesh.position.x += Math.sin(this.animTime * 62) * 0.04 * shake;
        mesh.position.z += Math.cos(this.animTime * 55) * 0.03 * shake;
      }
    }

    for (const [uid, entry] of this.wallMeshes) {
      if (active.has(uid)) continue;
      this.shelterGroup.remove(entry.mesh);
      this.disposeWallGroup(entry.mesh);
      this.wallMeshes.delete(uid);
      this.wallHitSeen.delete(uid);
    }
  }

  /**
   * Translucent placement preview for the currently selected wall: exact model, real orientation
   * and a green/red tint telling whether that rim or water cell is a legal anchor.
   */
  public setWallGhost(
    kind: WallKind | null,
    gx = 0,
    gz = 0,
    side: BarricadeSide = 'S',
    valid = true
  ): void {
    if (!kind) {
      this.ghostWallKind = null;
      if (this.ghostWallMesh) {
        this.shelterGroup.remove(this.ghostWallMesh);
        this.disposeWallGroup(this.ghostWallMesh);
        this.ghostWallMesh = null;
      }
      return;
    }
    if (this.ghostWallKind !== kind || !this.ghostWallMesh) {
      this.ghostWallKind = kind;
      if (this.ghostWallMesh) {
        this.shelterGroup.remove(this.ghostWallMesh);
        this.disposeWallGroup(this.ghostWallMesh);
      }
      const model = createRaftWallModel(this.kit, kind, 1);
      model.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (obj.userData.isOutline) {
          obj.visible = false;
          return;
        }
        obj.material = this.ghostWallMat;
      });
      model.userData.isGhost = true;
      this.ghostWallMesh = model;
      this.shelterGroup.add(model);
    }
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const water = WALL_DEFS[kind].footprint === 'water_cell';
    this.ghostWallMesh.position.set(gx * step, water ? 0.08 : 0.51, gz * step);
    this.ghostWallMesh.rotation.y = WALL_SIDE_YAW[side];
    this.ghostWallMat.color.setHex(valid ? 0x4ade80 : 0xef4444);
    this.ghostWallMat.opacity = valid ? 0.42 : 0.3;
  }

  private syncRaidScene(
    snap: AuthoritativeWorldSnapshot,
    interpolator: SnapshotInterpolator,
    alpha: number,
    selfPos: { x: number; y: number; z: number; facingAngle: number }
  ): void {
    const raid = snap.raid!;
    const latchedUids = new Set<string>();
    for (const pl of raid.players) {
      if (pl.hook.active && pl.hook.latchedNodeUid) {
        latchedUids.add(pl.hook.latchedNodeUid);
      }
    }
    this.pools.syncLootNodes(raid.lootNodes, this.animTime, latchedUids, this.camera.quaternion);
    // Smooth 20Hz projectile positions and add per-shot muzzle/impact effects.
    const smoothProjectiles = raid.projectiles.map((p) => {
      const pos = interpolator.interpolateProjectile(p, alpha);
      return { ...p, x: pos.x, y: pos.y, z: pos.z };
    });
    this.pools.syncProjectiles(smoothProjectiles, snap.selfGear.weaponLevel);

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
      this.aimReticleMesh.visible = true;
      this.aimReticleMesh.position.set(bestReticleNode.x, bestReticleNode.y + 0.15, bestReticleNode.z);
      this.aimReticleMesh.scale.setScalar(1 + Math.sin(this.animTime * 6.5) * 0.16);
      this.aimReticleMesh.rotation.z = this.animTime * 1.8;
      this.aimMarkerGroup.visible = true;
      this.aimMarkerGroup.position.set(bestReticleNode.x, bestReticleNode.y + 0.25, bestReticleNode.z);
      this.aimMarkerGroup.rotation.y = this.animTime * 1.7;
      const diamond = this.aimMarkerGroup.getObjectByName('diamond');
      if (diamond) diamond.position.y = 1.45 + Math.sin(this.animTime * 4.2) * 0.16;
    } else {
      this.aimReticleMesh.visible = false;
      this.aimMarkerGroup.visible = false;
    }

    const activeBeacons = new Set<string>();
    for (const b of raid.beacons) {
      activeBeacons.add(b.teamId);
      let bm = this.beaconMeshes.get(b.teamId);
      if (!bm) {
        bm = createReturnBeaconModel(b.color, this.kit);
        this.raidGroup.add(bm);
        this.beaconMeshes.set(b.teamId, bm);
      }
      bm.position.set(b.x, 0, b.z);
    }
    for (const [tid, bm] of this.beaconMeshes) {
      if (!activeBeacons.has(tid)) {
        this.raidGroup.remove(bm);
        this.beaconMeshes.delete(tid);
      }
    }

    const activeBags = new Set<string>();
    for (const bag of raid.lootBags) {
      activeBags.add(bag.uid);
      let bm = this.bagMeshes.get(bag.uid);
      if (!bm) {
        bm = createLootBagModel(this.kit);
        this.raidGroup.add(bm);
        this.bagMeshes.set(bag.uid, bm);
      }
      bm.position.set(bag.x, bag.y + Math.sin(this.animTime * 2.5) * 0.14, bag.z);
    }
    for (const [uid, bm] of this.bagMeshes) {
      if (!activeBags.has(uid)) {
        this.raidGroup.remove(bm);
        this.bagMeshes.delete(uid);
      }
    }

    const activePirates = new Set<string>();
    for (const pir of raid.pirates) {
      activePirates.add(pir.uid);
      let pm = this.pirateMeshes.get(pir.uid);
      if (!pm) {
        pm = createPirateBoatModel(this.kit, pir.tier);
        this.raidGroup.add(pm);
        this.pirateMeshes.set(pir.uid, pm);
      }
      const pos = interpolator.interpolatePirate(pir, alpha);
      pm.position.set(pos.x, Math.sin(this.animTime * 3 + pir.x) * 0.12, pos.z);
      pm.rotation.y = pos.facingAngle;
    }
    for (const [uid, pm] of this.pirateMeshes) {
      if (!activePirates.has(uid)) {
        this.raidGroup.remove(pm);
        this.pirateMeshes.delete(uid);
      }
    }

    const seenPlayers = new Set<string>();
    for (const pl of raid.players) {
      if (!pl.alive || pl.extracted) continue;
      seenPlayers.add(pl.playerId);
      const isTeammate = pl.teamId === snap.youTeamId;
      const actor = this.ensurePlayerActor(pl.playerId, pl.avatar, isTeammate, this.raidGroup);
      actor.root.visible = true;
      actor.teamRing.visible = true;

      const pos =
        pl.playerId === snap.youPlayerId ? selfPos : interpolator.interpolateRemotePlayer(pl, alpha);
      const aboardBoat = pl.aboardBoat !== false;
      const submerged = pos.y <= -0.6;
      const moveSpd =
        pl.playerId === snap.youPlayerId ? this.smoothedSelfSpeed : Math.hypot(pl.vx, pl.vz);

      actor.root.position.set(pos.x, pos.y, pos.z);
      actor.root.scale.setScalar(1.05);
      actor.root.rotation.y = pos.facingAngle;

      // Render salvage boat independently: follows player when aboard, parks at surface when diving
      const bx = aboardBoat ? pos.x : (pl.boatX ?? pos.x);
      const bz = aboardBoat ? pos.z : (pl.boatZ ?? pos.z);
      const bYaw = aboardBoat ? pos.facingAngle : (pl.boatFacing ?? pos.facingAngle);
      actor.boatGroup.visible = true;
      actor.boatGroup.position.set(bx, Math.sin(this.animTime * 2.4 + bx * 0.1) * 0.08, bz);
      actor.boatGroup.rotation.y = bYaw;
      actor.boatMarkerRing.visible = !aboardBoat && pl.playerId === snap.youPlayerId;
      actor.propeller.rotation.z = aboardBoat ? this.animTime * 16 : this.animTime * 2.5;

      updatePlayerActorPose(actor, {
        animTime: this.animTime,
        speed: moveSpd,
        inRaid: true,
        inBoat: aboardBoat,
        submerged,
        weaponLevel: pl.gear.weaponLevel
      });

      // Circular salvage grab flash: a soft gold/blue burst on the frame the grab resolves.
      const flash = pl.grabFlashSec ?? 0;
      const prevFlash = this.prevGrabFlash.get(pl.playerId) ?? 0;
      if (flash > 0 && flash > prevFlash) {
        this.pools.spawnBurst(pos.x, pos.y + 0.6, pos.z, 0xfde047, 14);
        this.pools.spawnBurst(pos.x, pos.y + 0.4, pos.z, 0x38bdf8, 10);
      }
      this.prevGrabFlash.set(pl.playerId, flash);

      const prevHook = this.prevHookState.get(pl.playerId) ?? { active: false, latched: false };
      let hookPos = this.hookSmoothPos.get(pl.playerId);
      if (pl.hook.active) {
        if (!hookPos) {
          hookPos = { x: pl.hook.x, y: pl.hook.y, z: pl.hook.z };
          this.hookSmoothPos.set(pl.playerId, hookPos);
        } else {
          const k = 1 - Math.exp(-this.lastRenderDt * 24);
          hookPos.x += (pl.hook.x - hookPos.x) * k;
          hookPos.y += (pl.hook.y - hookPos.y) * k;
          hookPos.z += (pl.hook.z - hookPos.z) * k;
        }
      } else {
        this.hookSmoothPos.delete(pl.playerId);
      }
      const hookX = hookPos?.x ?? pl.hook.x;
      const hookY = hookPos?.y ?? pl.hook.y;
      const hookZ = hookPos?.z ?? pl.hook.z;
      const isLatched = Boolean(pl.hook.active && pl.hook.latchedNodeUid);
      if (!prevHook.latched && isLatched) {
        this.pools.spawnBurst(pl.hook.x, pl.hook.y, pl.hook.z, 0xfacc15, 12);
        this.pools.spawnBurst(pl.hook.x, pl.hook.y, pl.hook.z, 0x38bdf8, 8);
      } else if (prevHook.active && prevHook.latched && !pl.hook.active) {
        this.pools.spawnBurst(pos.x, pos.y + 1.2, pos.z, 0xfde047, 10);
      }
      this.prevHookState.set(pl.playerId, { active: pl.hook.active, latched: isLatched });

      if (pl.hook.active) {
        actor.hookLine.visible = true;
        actor.clawMesh.visible = true;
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
            ? Math.sin(t * Math.PI) * Math.sin(this.animTime * 28 - t * 9) * 0.34
            : isLatched
              ? Math.sin(t * Math.PI) * Math.sin(this.animTime * 42 + t * 6) * 0.09
              : Math.sin(t * Math.PI) * -0.18;
          posAttr.setXYZ(s, baseX + whip * 0.45, baseY + Math.abs(whip) * 0.55, baseZ - whip * 0.45);
        }
        posAttr.needsUpdate = true;

        actor.clawMesh.position.set(hookX, hookY, hookZ);
        actor.clawMesh.lookAt(hookX + pl.hook.dirX, hookY + pl.hook.dirY, hookZ + pl.hook.dirZ);
        actor.clawMesh.rotateZ(pl.hook.returning ? this.animTime * 8 : this.animTime * 16);
        actor.clawMesh.scale.setScalar(isLatched ? 1.28 : 1.0);
        if (isLatched && Math.sin(this.animTime * 35) > 0.85) {
          this.pools.spawnBurst(hookX, hookY, hookZ, 0xbae6fd, 3);
        }
      } else {
        actor.hookLine.visible = false;
        actor.clawMesh.visible = false;
      }
    }
    for (const [pid, actor] of this.playerActors) {
      if (!seenPlayers.has(pid)) {
        actor.root.visible = false;
        actor.boatGroup.visible = false;
        actor.boatMarkerRing.visible = false;
        actor.hookLine.visible = false;
        actor.clawMesh.visible = false;
      }
    }
  }
}
