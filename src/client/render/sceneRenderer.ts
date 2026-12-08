import * as THREE from 'three';
import { RAFT_GRID_CONFIG, BUILDINGS, buildingCenter, buildingCells } from '../../shared/config/buildings.ts';
import { SHELTER_DEFENSE_CONFIG } from '../../shared/config/shelterDefense.ts';
import { GEAR_CONFIG, SALVAGE_CONFIG, boatTierConfig } from '../../shared/config/timeAndSurvival.ts';
import {
  canLinkBuildings,
  getBuildingUtilityPorts,
  isAdjacentToRaft,
  isExposedBarricadeSide,
  relocateBuilding,
  validateBarricadePlacement,
  validateBuildingPlacement,
  validateWallPlacement,
  wallPlacementSides
} from '../../shared/sim/shelterSim.ts';
import { BARRICADE_SIDES } from '../../shared/config/barricades.ts';
import { computeAdjacency } from '../../shared/config/adjacency.ts';
import { WALL_DEFS, isWallKind, wallCollisionCenter } from '../../shared/config/walls.ts';
import type {
  AuthoritativeWorldSnapshot,
  BarricadeSide,
  BuildingKind,
  NpcId,
  RaidPingKind,
  SeaPoiKind,
  SeaRaidSnapshot,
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
  createSeaSharkModel,
  updatePlayerActorPose,
  type PlayerActorRig
} from './entityModels.ts';
import { createShelterBuildingModel, toonColor } from './buildingModels.ts';
import { createRaftWallModel } from './wallModels.ts';
import { createMooredBoatModel, createShelterWorkshopModel } from './sceneryModels.ts';
import { InstancedPools } from './instancedPools.ts';
import {
  createOceanShaderMaterial,
  createSkyBackdrop,
  createSunkenCityScenery
} from './oceanShader.ts';
import { addComicOutline, createMaterialKit, type MaterialKit } from './proceduralTextures.ts';
import { calcBoatLoad } from '../../shared/sim/inventory.ts';
import { createNpcModel } from './npcModels.ts';
import { createHostileFishModel } from './fishModels.ts';
import { createFloodDebris } from './floodDebris.ts';
import { createUnderwaterRuins } from './underwaterRuins.ts';
import { isHostileFishKind, HOSTILE_FISH } from '../../shared/config/hostileFish.ts';
import { previewFarmFishSpecies } from '../../shared/config/fishCatalog.ts';
import { PIRATE_FACTIONS } from '../../shared/config/threatsAndWeather.ts';
import { NPC_DEFS, findNpcEvent } from '../../shared/config/npcEvents.ts';

const BOAT_DANGER_PCT = 35;

/** Unity-style critically damped spring used to absorb frame hitches in the camera follow. */
function hashNoise(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function smoothDamp(
  current: number,
  target: number,
  velocity: { value: number },
  smoothTime: number,
  dt: number
): number {
  const omega = 2 / Math.max(0.0001, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity.value + omega * change) * dt;
  velocity.value = (velocity.value - omega * temp) * exp;
  return target + (change + temp) * exp;
}

const NPC_POS: Record<NpcId, { x: number; z: number }> = {
  lao_sui: { x: -4.2, z: -1.05 },
  tao_shen: { x: 1.75, z: -1.05 },
  cen_jie: { x: -4.2, z: 1.05 },
  a_wei: { x: 1.75, z: 1.05 }
};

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
  private shelterSeaStyle = 4;
  private seabedMesh: THREE.Mesh;
  private skyGroup: THREE.Group;
  private clouds: THREE.Group[] = [];

  private shelterGroup = new THREE.Group();
  private raidGroup = new THREE.Group();
  private floodDebris: THREE.Group | null = null;
  private underwaterRuins: THREE.Group | null = null;
  private attackRangeGroup: THREE.Group | null = null;
  private shelterWorkshop: THREE.Group;
  private shelterBoat: THREE.Group;
  private shelterBoatLevel: 1 | 2 | 3 | 4 = 1;
  private shelterBoatPopSec = 0;
  private lastCanvasW = 0;
  private lastCanvasH = 0;

  private playerActors = new Map<
    string,
    PlayerActorRig & { hookLine: THREE.Line; clawMesh: THREE.Group }
  >();
  private sharkActors = new Map<string, THREE.Group>();
  private prevSharkState = new Map<string, string>();
  private prevSharkHp = new Map<string, number>();
  private npcActors = new Map<NpcId, THREE.Group>();
  private npcWander = new Map<NpcId, { x: number; z: number; tx: number; tz: number; timer: number }>();
  private hostileFishActors = new Map<string, { group: THREE.Group; kind: string }>();
  private hostileFishFxAt = new Map<string, number>();
  private hostileFishLastPos = new Map<string, { x: number; z: number; kind: string }>();
  private microWeatherActors = new Map<string, THREE.Group>();
  private lastShatterId = -1;
  private shatterDebris: Array<{
    mesh: THREE.Mesh;
    vx: number;
    vy: number;
    vz: number;
    spinX: number;
    spinY: number;
    spinZ: number;
    life: number;
    maxLife: number;
  }> = [];
  private lightningBolt: THREE.Line;
  private lightningLight: THREE.PointLight;
  private lightningPillar: THREE.Mesh;
  private lightningFlashEl: HTMLDivElement;
  private underwaterOverlay: HTMLElement | null = null;
  private skyRainEl: HTMLElement | null = null;
  private marineSnow: THREE.Points | null = null;
  private rainSplashTimer = 0;
  private lightningLife = 0;
  private lastLightningSeq = -1;
  private lastSelfSample: { x: number; z: number } | null = null;
  private lastSurgeSeq = -1;
  private tileHpLayer: HTMLElement | null = null;
  private tileHpBars = new Map<string, HTMLElement>();
  private durabilityRevealUntilMs = 0;
  /** Projected labels for adjacency combos, burning facilities and hook-capturable pirates. */
  private floatingLabelLayer: HTMLElement | null = null;
  private floatingLabels = new Map<string, HTMLElement>();
  private fireFxNext = new Map<string, number>();
  private shipHpLayer: HTMLElement | null = null;
  private shipHpBars = new Map<
    string,
    {
      el: HTMLElement;
      labelEl: HTMLElement;
      fillEl: HTMLElement;
      valueEl: HTMLElement;
      lastLabel: string;
      lastValue: string;
      lastWidth: string;
      lastBg: string;
    }
  >();
  private shipSmoothScreen = new Map<string, { x: number; y: number }>();
  private lastUnderwaterOpacity = '';
  private lastSkyRainOpacity = '';
  private kitMaterials = new Set<THREE.Material>();
  private tmpSeaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private tmpHookPos = new THREE.Vector3();
  private smoothedSelfSpeed = 0;
  private prevHookState = new Map<string, { active: boolean; latched: boolean }>();
  private hookSmoothPos = new Map<string, { x: number; y: number; z: number }>();
  private lastRenderDt = 1 / 60;
  private warmupDone = false;
  private targetPixelRatio = 1.5;
  private qualityMode: 'hd' | 'smooth' = 'hd';
  private frameTimeEma = 1 / 60;
  private qualityCooldownSec = 0;
  private dynamicDprScale = 1;
  private resizeObserver: ResizeObserver | null = null;
  private shatterBoxGeo: THREE.BoxGeometry | null = null;
  private prevGrabFlash = new Map<string, number>();
  private cameraFollow = new THREE.Vector3();
  private cameraLook = new THREE.Vector3();
  private playerVisual = new THREE.Vector3(Number.NaN, 0, Number.NaN);
  private cameraVelX = { value: 0 };
  private cameraVelY = { value: 0 };
  private cameraVelZ = { value: 0 };
  private cameraLookVelX = { value: 0 };
  private cameraLookVelY = { value: 0 };
  private cameraLookVelZ = { value: 0 };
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
  private poiMeshes = new Map<string, { group: THREE.Group; ring: THREE.Mesh; beam: THREE.Mesh }>();
  private pingMeshes = new Map<string, { group: THREE.Group; diamond: THREE.Mesh }>();
  private sonarRingMesh!: THREE.Mesh;
  private sonarRingMat!: THREE.MeshBasicMaterial;
  private haloTexture: THREE.CanvasTexture | null = null;
  private haloWarmMat!: THREE.SpriteMaterial;
  private haloCyanMat!: THREE.SpriteMaterial;
  private haloFireMat!: THREE.SpriteMaterial;
  private lanternSprites = new Map<string, THREE.Sprite>();
  private scaffoldMat: THREE.MeshBasicMaterial | null = null;
  private buildingMeshes = new Map<
    string,
    {
      sig: string;
      mesh: THREE.Group;
      demolishRing: THREE.Mesh;
      constructionFrame: THREE.Group;
      upgradePopSec: number;
      anim: {
        spin: THREE.Object3D | undefined;
        pulse: THREE.Object3D | undefined;
        jaw: THREE.Object3D | undefined;
        sway: THREE.Object3D | undefined;
        arc: THREE.Object3D | undefined;
        turbine: THREE.Object3D | undefined;
        radar: THREE.Object3D | undefined;
        pedalWheel: THREE.Object3D | undefined;
        pedalWheelR: THREE.Object3D | undefined;
        rider: THREE.Object3D | undefined;
        swims: THREE.Object3D[];
      };
    }
  >();
  private wireLinksGroup = new THREE.Group();
  private wirePortsGroup = new THREE.Group();
  private lastWireLinkSig = '';
  private lastWirePortSig = '';
  private powerCableMat: THREE.MeshToonMaterial | null = null;
  private waterPipeMat: THREE.MeshToonMaterial | null = null;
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
    this.lastCanvasW = w;
    this.lastCanvasH = h;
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
    for (const val of Object.values(this.kit)) {
      if (val instanceof THREE.Material) this.kitMaterials.add(val);
    }
    this.pools = new InstancedPools(this.kit);
    this.tileHpLayer = document.createElement('div');
    this.tileHpLayer.className = 'tile-hp-layer';
    document.body.appendChild(this.tileHpLayer);
    this.floatingLabelLayer = document.createElement('div');
    this.floatingLabelLayer.className = 'floating-label-layer';
    document.body.appendChild(this.floatingLabelLayer);
    this.shipHpLayer = document.createElement('div');
    this.shipHpLayer.className = 'ship-hp-layer';
    document.body.appendChild(this.shipHpLayer);
    this.shelterWorkshop = createShelterWorkshopModel(this.kit);
    this.shelterBoat = createMooredBoatModel(this.kit);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x0e7490, 1.05);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.45);
    this.sunLight.position.set(28, 48, 22);
    const rimLight = new THREE.DirectionalLight(0x8fe3ff, 0.32);
    rimLight.position.set(-30, 16, -26);
    this.scene.add(this.hemiLight, this.sunLight, rimLight);
    const boltGeo = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 9 }, () => new THREE.Vector3())
    );
    this.lightningBolt = new THREE.Line(
      boltGeo,
      new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0 })
    );
    this.lightningBolt.visible = false;
    this.lightningLight = new THREE.PointLight(0xbfdbfe, 0, 45, 1.6);
    this.lightningPillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.16, 17, 6, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    this.lightningPillar.visible = false;
    this.scene.add(this.lightningBolt, this.lightningLight, this.lightningPillar);
    this.lightningFlashEl = document.createElement('div');
    this.lightningFlashEl.id = 'lightning-flash';
    document.body.appendChild(this.lightningFlashEl);

    this.underwaterOverlay = document.createElement('div');
    this.underwaterOverlay.id = 'underwater-overlay';
    this.underwaterOverlay.innerHTML =
      '<div class="underwater-caustic caustic-a"></div><div class="underwater-caustic caustic-b"></div><div class="underwater-vignette"></div>';
    document.body.appendChild(this.underwaterOverlay);

    const skyRain = document.createElement('div');
    skyRain.id = 'sky-rain';
    skyRain.innerHTML = '<span></span><span></span>';
    // The old fixed CSS rain was screen-anchored and perfectly periodic. The 3D rain pool is
    // now the only rain layer so drops stay fixed to the raft when the camera moves.
    skyRain.style.display = 'none';
    document.body.appendChild(skyRain);
    this.skyRainEl = skyRain;

    const snowGeo = new THREE.BufferGeometry();
    const snowPositions = new Float32Array(260 * 3);
    for (let i = 0; i < 260; i++) {
      snowPositions[i * 3] = (hashNoise(i * 3.1) - 0.5) * 34;
      snowPositions[i * 3 + 1] = (hashNoise(i * 5.7) - 0.5) * 18;
      snowPositions[i * 3 + 2] = (hashNoise(i * 7.3) - 0.5) * 34;
    }
    snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3));
    this.marineSnow = new THREE.Points(
      snowGeo,
      new THREE.PointsMaterial({
        color: 0xc7e9ee,
        size: 0.09,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        sizeAttenuation: true
      })
    );
    this.marineSnow.frustumCulled = false;
    this.marineSnow.visible = false;
    this.scene.add(this.marineSnow);

    const sky = createSkyBackdrop();
    this.skyGroup = sky.group;
    this.clouds = sky.clouds;
    this.scene.add(this.skyGroup);

    // Flood-apocalypse cel water is now the default; ?sea=current / anime / cinematic keep
    // the earlier comparisons available for debugging.
    const seaStyleParam = new URLSearchParams(window.location.search).get('sea');
    const seaStyle =
      seaStyleParam === 'current'
        ? 0
        : seaStyleParam === 'anime'
          ? 1
          : seaStyleParam === 'cinematic'
            ? 2
            : 4;
    this.shelterSeaStyle = seaStyle;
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

    this.sonarRingMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.5,
      depthWrite: false
    });
    this.sonarRingMesh = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48), this.sonarRingMat);
    this.sonarRingMesh.rotation.x = -Math.PI / 2;
    this.sonarRingMesh.position.y = 0.14;
    this.sonarRingMesh.visible = false;
    this.sonarRingMesh.userData.noOutline = true;
    this.raidGroup.add(this.sonarRingMesh);

    const haloTex = this.createHaloTexture();
    this.haloTexture = haloTex;
    this.haloWarmMat = new THREE.SpriteMaterial({
      map: haloTex ?? undefined,
      color: 0xffd166,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.haloCyanMat = new THREE.SpriteMaterial({
      map: haloTex ?? undefined,
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.haloFireMat = new THREE.SpriteMaterial({
      map: haloTex ?? undefined,
      color: 0xf97316,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.haloWarmMat.userData.sharedMat = true;
    this.haloCyanMat.userData.sharedMat = true;
    this.haloFireMat.userData.sharedMat = true;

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
    this.floodDebris = createFloodDebris(this.kit);
    this.shelterGroup.add(this.floodDebris);
    this.powerCableMat = new THREE.MeshToonMaterial({
      color: 0xfacc15,
      gradientMap: this.kit.toonGradient
    });
    this.waterPipeMat = new THREE.MeshToonMaterial({
      color: 0x38bdf8,
      gradientMap: this.kit.toonGradient
    });
    this.shelterGroup.add(this.wireLinksGroup, this.wirePortsGroup);
    this.underwaterRuins = createUnderwaterRuins(this.kit);
    this.scene.add(this.underwaterRuins);
    this.scene.add(this.shelterGroup, this.raidGroup, this.pools.burstMesh);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect) return;
        const cw = Math.max(1, Math.round(rect.width));
        const ch = Math.max(1, Math.round(rect.height));
        if (cw !== this.lastCanvasW || ch !== this.lastCanvasH) {
          this.resize();
        }
      });
      this.resizeObserver.observe(this.canvas);
    }
  }

  /** Switches render resolution between crisp (hd) and battery-friendly (smooth). */
  public setQuality(mode: 'hd' | 'smooth'): void {
    this.qualityMode = mode === 'smooth' ? 'smooth' : 'hd';
    this.dynamicDprScale = 1;
    this.qualityCooldownSec = 2;
    this.applyRenderPixelRatio();
  }

  public getQuality(): 'hd' | 'smooth' {
    return this.qualityMode;
  }

  private applyRenderPixelRatio(): void {
    if (!this.renderer) return;
    const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    // HD gives phones a visibly sharper canvas (cap 1.95); smooth drops lower for weak devices.
    const cap = this.qualityMode === 'smooth'
      ? (coarsePointer ? 1.15 : 1.3)
      : (coarsePointer ? 1.95 : 2.0);
    const baseDpr = Math.min(window.devicePixelRatio || 1, cap);
    const floorDpr = Math.min(baseDpr, 1.0);
    this.targetPixelRatio = Math.max(floorDpr, Math.min(baseDpr, baseDpr * this.dynamicDprScale));
    this.renderer.setPixelRatio(this.targetPixelRatio);
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.lastCanvasW = w;
    this.lastCanvasH = h;
  }

  public resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.lastCanvasW = w;
    this.lastCanvasH = h;
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 52 : 46;
    this.camera.updateProjectionMatrix();
    if (this.renderer) this.applyRenderPixelRatio();
  }

  private disposeObject3D(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && !mesh.userData?.sharedGeo && !mesh.geometry.userData?.sharedGeo) {
        mesh.geometry.dispose();
      }
      const mat = mesh.material;
      if (mat && !mesh.userData?.sharedMat) {
        if (Array.isArray(mat)) {
          for (const m of mat) {
            if (!this.kitMaterials.has(m) && !m.userData?.sharedMat) m.dispose();
          }
        } else if (!this.kitMaterials.has(mat) && !mat.userData?.sharedMat) {
          mat.dispose();
        }
      }
    });
  }

  public screenToSeaPoint(clientX: number, clientY: number, planeY: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    this.tmpSeaPlane.constant = -planeY;
    const out = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.tmpSeaPlane, out) ? out : null;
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
    const w = this.lastCanvasW || window.innerWidth;
    const h = this.lastCanvasH || window.innerHeight;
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
    buildPlacementKind: BuildingKind | 'barricade' | WallKind | null = null,
    deckPlacement = false,
    wireMode = false,
    wireSourceUid: string | null = null,
    relocateUid: string | null = null
  ): void {
    if (this.renderer && !this.resizeObserver) {
      const cw = Math.max(1, this.canvas.clientWidth || window.innerWidth);
      const ch = Math.max(1, this.canvas.clientHeight || window.innerHeight);
      if (cw !== this.lastCanvasW || ch !== this.lastCanvasH) {
        this.resize();
      }
    }
    this.animTime += dt;
    this.lastRenderDt = Math.max(0.001, Math.min(0.1, dt));
    if (this.renderer && dt > 0.001 && dt < 0.12) {
      this.frameTimeEma = this.frameTimeEma * 0.92 + dt * 0.08;
      if (this.qualityCooldownSec > 0) {
        this.qualityCooldownSec = Math.max(0, this.qualityCooldownSec - dt);
      } else if (this.frameTimeEma > 0.028 && this.dynamicDprScale > 0.65) {
        this.dynamicDprScale = Math.max(0.65, Number((this.dynamicDprScale - 0.15).toFixed(2)));
        this.qualityCooldownSec = 2.5;
        this.applyRenderPixelRatio();
      } else if (this.frameTimeEma < 0.0185 && this.dynamicDprScale < 1) {
        this.dynamicDprScale = Math.min(1, Number((this.dynamicDprScale + 0.1).toFixed(2)));
        this.qualityCooldownSec = 6.0;
        this.applyRenderPixelRatio();
      }
    }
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
    if (this.floodDebris) {
      this.floodDebris.position.y = Math.sin(this.animTime * 0.45) * 0.025;
      this.floodDebris.rotation.z = Math.sin(this.animTime * 0.18) * 0.006;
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
    if (inRaid) {
      this.lightningBolt.visible = false;
      this.lightningPillar.visible = false;
      this.lightningLight.intensity = 0;
    } else {
      this.updateShatterFx(snap, dt);
      this.updateLightningFx(snap, dt);
    }
    this.oceanMat.uniforms.uShowRaftFoam.value = inRaid ? 0 : 1;
    // The flood-cel water is tuned for the visible base sea. Keep the older, more legible
    // water while sailing/diving so underwater loot and seabed silhouettes stay readable.
    this.oceanMat.uniforms.uStyle.value = inRaid ? 1 : this.shelterSeaStyle;

    const daylight = snap.raid ? snap.raid.daylight : 0.9;
    const storm = snap.raid ? snap.raid.stormIntensity : snap.shelter.weatherPhase === 'STORM_ACTIVE' ? 0.85 : 0;

    this.oceanMat.uniforms.uDaylight.value = daylight;
    this.oceanMat.uniforms.uStormFactor.value = storm;

    this.tmpColor.setRGB(
      0.40 + 0.14 * daylight * (1 - storm * 0.28),
      0.50 + 0.15 * daylight * (1 - storm * 0.26),
      0.52 + 0.13 * daylight * (1 - storm * 0.24)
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
      this.fog.density = 0.018;
      this.tmpColor.setHex(0x0a4554);
      (this.scene.background as THREE.Color).copy(this.tmpColor);
      this.fog.color.copy(this.tmpColor);
    } else {
      this.fog.density =
        0.0032 +
        storm * 0.006 +
        (inRaid ? (snap.raid?.fogIntensity ?? 0) * 0.013 : 0);
    }
    if (this.marineSnow) {
      this.marineSnow.visible = submerged;
      if (submerged) {
        this.marineSnow.position.set(selfPos.x, selfPos.y, selfPos.z);
        this.marineSnow.rotation.y += dt * 0.035;
      }
    }
    if (this.underwaterRuins) {
      this.underwaterRuins.visible = inRaid && submerged;
      if (submerged) {
        // Ruins follow horizontally with the diver; this keeps the merged asset field
        // dense around the camera without tiling the whole raid map.
        this.underwaterRuins.position.set(selfPos.x, 0, selfPos.z);
        this.underwaterRuins.rotation.y = Math.sin(this.animTime * 0.03) * 0.04;
      }
    }
    if (this.underwaterOverlay) {
      const depthFactor = inRaid
        ? THREE.MathUtils.smoothstep(-selfPos.y, 0.2, 6)
        : 0;
      const op = depthFactor.toFixed(3);
      if (op !== this.lastUnderwaterOpacity) {
        this.lastUnderwaterOpacity = op;
        this.underwaterOverlay.style.opacity = op;
      }
    }
    if (this.skyRainEl) {
      const op = submerged
        ? '0'
        : (0.32 + Math.min(0.12, storm * 0.12)).toFixed(3);
      if (op !== this.lastSkyRainOpacity) {
        this.lastSkyRainOpacity = op;
        this.skyRainEl.style.opacity = op;
      }
    }
    if (!submerged) {
      this.rainSplashTimer -= dt;
      if (this.rainSplashTimer <= 0) {
        this.rainSplashTimer = 0.09 + Math.random() * 0.08;
        const ang = Math.random() * Math.PI * 2;
        const r = 3 + Math.random() * 14;
        this.pools.spawnRing(
          selfPos.x + Math.cos(ang) * r,
          0.035,
          selfPos.z + Math.sin(ang) * r,
          0x9fbfbd,
          0.25 + Math.random() * 0.22,
          0.22 + Math.random() * 0.12
        );
      }
    }

    this.sunLight.intensity = 0.72 + daylight * 0.66 * (1 - storm * 0.4);
    this.hemiLight.intensity = 0.62 + daylight * 0.36;

    const alpha = interpolator.getAlpha();

    if (inRaid && snap.raid) {
      this.syncRaidScene(snap, interpolator, alpha, selfPos);
    } else {
      this.syncShelterScene(
        snap,
        interpolator,
        alpha,
        selfPos,
        dt,
        showBuildHints,
        demolishMode,
        buildPlacementKind,
        deckPlacement,
        wireMode,
        wireSourceUid,
        relocateUid
      );
      this.syncLanternHalos(snap, daylight, storm);
      const def = snap.shelter.defense;
      if (def) {
        this.pools.syncShelterDefense(def, dt, this.animTime);
        this.syncHostileFishModels(def, dt);
        this.syncMicroWeather(def);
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

    // Rain is anchored to the raft/buildings, not the camera screen. At sea it follows the
    // boat because there is no fixed structure to anchor to.
    this.pools.stepEffects(
      dt,
      inRaid ? selfPos.x : 0,
      inRaid ? selfPos.z : 0,
      inRaid ? Math.max(storm, 0.34) : Math.max(storm, 0.8),
      inRaid
    );

    const isPortrait = this.camera.aspect < 0.95;
    // Blend the camera rig continuously by actual depth instead of switching rigs at y=-0.6.
    // The old hard switch made the camera height/distance jump while diving or surfacing.
    const diveT = inRaid
      ? THREE.MathUtils.smoothstep(-selfPos.y, 0.15, 3.2)
      : 0;
    const baseHeight = inRaid
      ? THREE.MathUtils.lerp(
          isPortrait ? 17.8 : 12.5,
          isPortrait ? 5.8 : 4.6,
          diveT
        )
      : isPortrait
        ? 15.2
        : 10.3;
    const baseDistZ = inRaid
      ? THREE.MathUtils.lerp(
          isPortrait ? 23.2 : 20.4,
          isPortrait ? 13.0 : 11.2,
          diveT
        )
      : isPortrait
        ? 24.4
        : 21.2;
    const lookAheadZ = inRaid ? THREE.MathUtils.lerp(-4.0, -2.2, diveT) : -2.3;
    const lookHeight = inRaid ? THREE.MathUtils.lerp(1.25, 0.55, diveT) : 1.45;
    const camHeight = baseHeight * this.zoomFactor;
    const camDistZ = baseDistZ * this.zoomFactor;
    // Three-quarter key-art camera: lower pitch plus a lateral offset so the raft reads as a
    // chunky isometric diorama instead of a straight top-down board. When diving, the rig
    // tucks in behind the diver so the underwater layer fills the frame.
    const camOffsetX =
      (isPortrait ? 5.8 : 6.8) * this.zoomFactor * THREE.MathUtils.lerp(1, 0.42, diveT);
    const targetFov = (isPortrait ? 52 : 46) + diveT * 9;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    // Camera stability: follow the locally predicted boat position (continuous, full frame
    // rate) whose server-reconciliation error is bled in smoothly instead of snapping at
    // 20 Hz. A light follow filter removes residual sub-centimetre corrections.
    const camPose = interpolator.getPredictedSelfPos();
    const desiredX = camPose.x + camOffsetX;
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
      this.cameraVelX.value = 0;
      this.cameraVelY.value = 0;
      this.cameraVelZ.value = 0;
      this.cameraLookVelX.value = 0;
      this.cameraLookVelY.value = 0;
      this.cameraLookVelZ.value = 0;
      this.cameraFollowReady = true;
    } else {
      // Critically damped follow absorbs a 100ms frame hitch instead of teleporting the view.
      // The boat position itself is predicted at display rate; this only filters camera motion.
      this.cameraFollow.x = smoothDamp(this.cameraFollow.x, desiredX, this.cameraVelX, 0.11, dt);
      this.cameraFollow.y = smoothDamp(this.cameraFollow.y, desiredY, this.cameraVelY, 0.14, dt);
      this.cameraFollow.z = smoothDamp(this.cameraFollow.z, desiredZ, this.cameraVelZ, 0.11, dt);
      this.cameraLook.x = smoothDamp(this.cameraLook.x, camPose.x, this.cameraLookVelX, 0.06, dt);
      this.cameraLook.z = smoothDamp(
        this.cameraLook.z,
        camPose.z + lookAheadZ,
        this.cameraLookVelZ,
        0.06,
        dt
      );
      this.cameraLook.y = smoothDamp(
        this.cameraLook.y,
        camPose.y + lookHeight,
        this.cameraLookVelY,
        0.1,
        dt
      );
    }
    this.camera.position.copy(this.cameraFollow);
    this.camera.lookAt(this.cameraLook.x, this.cameraLook.y, this.cameraLook.z);
    this.updateTileDurabilityBars(snap, inRaid);
    this.updateShipHealthBars(snap, inRaid);
    this.updateWorldLabels(snap, inRaid);
    if (!inRaid) this.emitPowerFx(snap);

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
    const hookPos = this.tmpHookPos;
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
    const posAttr = this.hookCastLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    if (posAttr && posAttr.count >= 14) {
      for (let i = 0; i < 14; i++) {
        const u = i / 13;
        posAttr.setXYZ(
          i,
          state.from.x + (hookPos.x - state.from.x) * u,
          state.from.y + (hookPos.y - state.from.y) * u - Math.sin(u * Math.PI) * 0.32,
          state.from.z + (hookPos.z - state.from.z) * u
        );
      }
      posAttr.needsUpdate = true;
    }
  }

  /** Floating durability bars over recently attacked edge tiles and damaged barricades. */
  /**
   * Floating hull-durability bars for the player boat and every pirate boat, projected from
   * world space each frame. Values come from the authoritative boatHp/boatMaxHp fields.
   */
  private updateShipHealthBars(snap: AuthoritativeWorldSnapshot | null, inRaid: boolean): void {
    if (!this.shipHpLayer) return;
    if (!inRaid || !snap || snap.mode !== 'SEA_RAID' || !snap.raid) {
      if (this.shipHpBars.size > 0) {
        for (const bar of this.shipHpBars.values()) bar.el.remove();
        this.shipHpBars.clear();
        this.shipSmoothScreen.clear();
      }
      return;
    }
    const active = new Set<string>();
    const viewW = this.lastCanvasW || window.innerWidth;
    const viewH = this.lastCanvasH || window.innerHeight;
    for (const pl of snap.raid.players) {
      if (!pl.alive || pl.extracted) continue;
      const maxHp = pl.boatMaxHp ?? 0;
      const hp = pl.boatHp ?? maxHp;
      if (maxHp <= 0) continue;
      const isSelf = pl.playerId === snap.youPlayerId;
      const key = pl.playerId;
      active.add(key);
      let bar = this.shipHpBars.get(key);
      if (!bar) {
        const el = document.createElement('div');
        el.className = 'ship-hp-bar';
        el.innerHTML = '<span class="ship-hp-label"></span><div class="ship-hp-track"><i></i></div><span class="ship-hp-value"></span>';
        this.shipHpLayer.appendChild(el);
        bar = {
          el,
          labelEl: el.querySelector('.ship-hp-label') as HTMLElement,
          fillEl: el.querySelector('.ship-hp-track i') as HTMLElement,
          valueEl: el.querySelector('.ship-hp-value') as HTMLElement,
          lastLabel: '',
          lastValue: '',
          lastWidth: '',
          lastBg: ''
        };
        this.shipHpBars.set(key, bar);
      }
      const { el, labelEl, fillEl, valueEl } = bar;
      const pct = Math.max(0, Math.min(100, (hp / Math.max(1, maxHp)) * 100));
      el.style.display = 'block';
      el.classList.toggle('self', isSelf);
      el.classList.toggle('enemy', !isSelf);
      el.classList.toggle('low', pct <= BOAT_DANGER_PCT);
      if (isSelf) {
        this.shipSmoothScreen.delete(key);
        el.style.transform = 'translate3d(50vw, 56vh, 0) translate(-50%, -100%)';
      } else {
        const aboard = pl.aboardBoat !== false;
        const bx = aboard ? pl.x : (pl.boatX ?? pl.x);
        const bz = aboard ? pl.z : (pl.boatZ ?? pl.z);
        const screen = this.worldToScreen(bx, 2.9, bz);
        if (!screen || screen.x < -100 || screen.x > viewW + 100 || screen.y < -30 || screen.y > viewH + 60) {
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
      const labelText = isSelf ? '我方船' : (pl.isBot ? '敌船' : pl.name);
      if (labelText !== bar.lastLabel) {
        bar.lastLabel = labelText;
        labelEl.textContent = labelText;
      }
      const valText = `${Math.ceil(pct)}%`;
      if (valText !== bar.lastValue) {
        bar.lastValue = valText;
        valueEl.textContent = valText;
      }
      const widthStr = `${pct.toFixed(1)}%`;
      if (widthStr !== bar.lastWidth) {
        bar.lastWidth = widthStr;
        fillEl.style.width = widthStr;
      }
      const bg = isSelf
        ? pct > 55 ? '#22c55e' : pct > 25 ? '#f59e0b' : '#ef4444'
        : pct > 55 ? '#f97316' : pct > 25 ? '#ef4444' : '#991b1b';
      if (bg !== bar.lastBg) {
        bar.lastBg = bg;
        fillEl.style.background = bg;
      }
    }
    for (const [key, bar] of this.shipHpBars) {
      if (!active.has(key)) {
        bar.el.remove();
        this.shipHpBars.delete(key);
        this.shipSmoothScreen.delete(key);
      }
    }
  }

  private updateTileDurabilityBars(_snap: AuthoritativeWorldSnapshot | null, _inRaid: boolean): void {
    if (!this.tileHpLayer) return;
    // Decks no longer expose a durability bar; they visibly shatter and vanish instead.
    for (const el of this.tileHpBars.values()) el.style.display = 'none';
  }

  /** Hides projected world labels while a HUD drawer would cover them. */
  public setFloatingLabelsVisible(visible: boolean): void {
    if (this.floatingLabelLayer) {
      this.floatingLabelLayer.style.display = visible ? 'block' : 'none';
    }
  }

  /** Shows compact deck/wall durability bars for a few seconds after a double-click/tap. */
  public revealDurabilityBars(seconds = 5): void {
    this.durabilityRevealUntilMs = performance.now() + Math.max(1, seconds) * 1000;
  }

  /** Double-click/tap toggles the compact durability inspector. */
  /** Shows the circular attack range of a selected defence facility. */
  public showBuildingAttackRange(kind: string, level: number, gx: number, gz: number): void {
    this.clearBuildingAttackRange();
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
    this.shelterGroup.add(group);
    this.attackRangeGroup = group;
  }

  public projectWorld(x: number, y: number, z: number): { x: number; y: number } | null {
    const width = this.lastCanvasW || this.canvas.clientWidth;
    const height = this.lastCanvasH || this.canvas.clientHeight;
    if (!width || !height) return null;
    const v = this.tmpVec.set(x, y, z).project(this.camera);
    if (v.z < -1 || v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * width, y: (-v.y * 0.5 + 0.5) * height };
  }

  public clearBuildingAttackRange(): void {
    if (!this.attackRangeGroup) return;
    this.shelterGroup.remove(this.attackRangeGroup);
    this.attackRangeGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      }
    });
    this.attackRangeGroup = null;
  }

  public toggleDurabilityBars(seconds = 6): boolean {
    const now = performance.now();
    if (this.durabilityRevealUntilMs > now) {
      this.durabilityRevealUntilMs = 0;
      return false;
    }
    this.durabilityRevealUntilMs = now + Math.max(1, seconds) * 1000;
    return true;
  }

  private comboEffectText(rule: string, bonus: number): string {
    const pct = Math.round(bonus * 100);
    switch (rule) {
      case 'crop_growth':
        return `菜圃生长 +${pct}%`;
      case 'glow_fish':
        return `鱼获 ${pct}% 霓虹变异`;
      case 'koi_mutation':
        return `鱼获 ${pct}% 锦鲤变异`;
      case 'salt_speed':
        return `晒盐 +${pct}%`;
      case 'power':
        return `发电 +${pct}%`;
      case 'dorm_rest':
        return `休整恢复 +${pct}%`;
      case 'crop_bonus':
        return `菜圃增速 +${pct}%`;
      case 'lightning_salt':
        return `晒盐 +${pct}% · 接雷暴产`;
      default:
        return `+${pct}%`;
    }
  }

  /** Projected world labels: adjacency combos, burning facilities, capturable pirates. */
  private updateWorldLabels(snap: AuthoritativeWorldSnapshot, inRaid: boolean): void {
    if (!this.floatingLabelLayer) return;
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const entries: Array<{ key: string; text: string; x: number; y: number; z: number; cls: string }> = [];

    if (inRaid && snap.raid) {
      for (const poi of snap.raid.pois ?? []) {
        if (poi.looted) continue;
        const d = Math.hypot(poi.x - snap.selfPos.x, poi.z - snap.selfPos.z);
        const selfSim = snap.raid.players.find((p) => p.playerId === snap.youPlayerId);
        const sonarBoost = (selfSim?.sonarPulseSec ?? 0) > 0;
        if (d <= 125 || sonarBoost) {
          const pct = Math.round((poi.progressSec / Math.max(0.1, poi.channelRequiredSec)) * 100);
          entries.push({
            key: `poi:${poi.uid}`,
            text: pct > 0 ? `📦 ${poi.name} 撬锁 ${pct}%` : `📦 ${poi.name} (${Math.round(d)}m)`,
            x: poi.x,
            y: 3.1,
            z: poi.z,
            cls: 'floating-combo'
          });
        }
      }
      for (const ping of snap.raid.pings ?? []) {
        entries.push({
          key: `ping:${ping.uid}`,
          text: `${ping.label} · ${ping.playerName}`,
          x: ping.x,
          y: 3.6,
          z: ping.z,
          cls: ping.kind === 'danger' ? 'floating-fire' : 'floating-npc'
        });
      }
      for (const shark of snap.raid.sharks ?? []) {
        if (shark.hp >= shark.maxHp) continue;
        entries.push({
          key: `shark:${shark.uid}`,
          text: `🦈 鲨鱼 ${Math.max(0, Math.ceil((shark.hp / Math.max(1, shark.maxHp)) * 100))}% · 可炮击`,
          x: shark.x,
          y: 1.8,
          z: shark.z,
          cls: 'floating-shark'
        });
      }
      for (const pirate of snap.raid.pirates) {
        if (pirate.aiState !== 'STUNNED') {
          const d = Math.hypot(pirate.x - snap.selfPos.x, pirate.z - snap.selfPos.z);
          if (d <= 38) {
            entries.push({
              key: `faction:${pirate.uid}`,
              text: `⚑ ${PIRATE_FACTIONS[pirate.faction ?? 'salt_crew'].shortName} · ${pirate.name.split('·').at(-1) ?? pirate.name}`,
              x: pirate.x,
              y: 2.7,
              z: pirate.z,
              cls: pirate.faction === 'rust_fleet' ? 'floating-faction rust' : 'floating-faction salt'
            });
          }
          continue;
        }
        entries.push({
          key: `cap:${pirate.uid}`,
          text: `🪝 落水海盗 · 可钩捕 ${Math.ceil(pirate.stunSec ?? 0)}s`,
          x: pirate.x,
          y: 1.8,
          z: pirate.z,
          cls: 'floating-capture'
        });
      }
    } else {
      const adjacency = computeAdjacency(snap.shelter.buildings);
      adjacency.bonuses.forEach((bonus, idx) => {
        entries.push({
          key: `combo:${bonus.rule.id}:${bonus.targetUid}`,
          text: `【${bonus.rule.name}】${this.comboEffectText(bonus.rule.effect, bonus.rule.bonus)}`,
          x: bonus.gx * step,
          y: 1.55 + (idx % 3) * 0.2,
          z: bonus.gz * step,
          cls: 'floating-combo'
        });
      });
      if (snap.sleepingInCamp) {
        const camp = snap.shelter.buildings.find((b) => b.kind === 'camp_core' && b.hp > 0);
        if (camp) {
          const bc = buildingCenter(camp.gx, camp.gz, camp.kind, step);
          entries.push({
            key: 'camp-sleep',
            text: `💤 屋内休息中 · 体力 ${Math.round(snap.selfVitals.stamina)}%`,
            x: bc.x,
            y: 3.45,
            z: bc.z,
            cls: 'floating-npc'
          });
        }
      }
      for (const b of snap.shelter.buildings) {
        if (b.hp <= 0 || (b.constructionSec ?? 0) <= 0) continue;
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        entries.push({
          key: `build:${b.uid}`,
          text: `🔨 建造中 ${Math.ceil(b.constructionSec ?? 0)}s`,
          x: bc.x,
          y: 2.05,
          z: bc.z,
          cls: 'floating-npc'
        });
      }
      for (const fire of snap.shelter.power?.fires ?? []) {
        const b = snap.shelter.buildings.find((it) => it.uid === fire.uid);
        if (!b) continue;
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        entries.push({
          key: `fire:${fire.uid}`,
          text: `🔥 起火 ${Math.ceil(fire.ageSec)}s · 点击抢修`,
          x: bc.x,
          y: 1.95,
          z: bc.z,
          cls: 'floating-fire'
        });
      }
      const npcEvent = findNpcEvent(snap.shelter.npcEvents?.activeEventId);
      if (npcEvent) {
        const def = NPC_DEFS[npcEvent.npc];
        const p = this.getNpcPosition(npcEvent.npc);
        entries.push({
          key: 'npc-active',
          text: `💬 ${def.name} · ${def.title}`,
          x: p.x,
          y: 2.0,
          z: p.z,
          cls: 'floating-npc'
        });
      }
      for (const fish of snap.shelter.defense?.fish ?? []) {
        if (!isHostileFishKind(fish.kind)) continue;
        const def = HOSTILE_FISH[fish.kind];
        if (!def.boss) continue;
        entries.push({
          key: `hostile:${fish.uid}`,
          text: `⚠ ${def.name} ${Math.max(0, Math.ceil((fish.hp / Math.max(1, fish.maxHp)) * 100))}%`,
          x: fish.x,
          y: 2.35,
          z: fish.z,
          cls: 'floating-boss'
        });
      }
      for (const fish of snap.shelter.defense?.fish ?? []) {
        if ((fish.chargeSec ?? 0) <= 0) continue;
        if (fish.kind === 'mine_puffer') {
          entries.push({
            key: `fuse:${fish.uid}`,
            text: `💣 水雷引爆 ${Math.ceil(fish.chargeSec ?? 0)}s`,
            x: fish.x,
            y: 1.7,
            z: fish.z,
            cls: 'floating-fire'
          });
        } else if (fish.kind === 'vortex_swordfish') {
          entries.push({
            key: `vortex:${fish.uid}`,
            text: `🌪 龙卷蓄力 ${Math.ceil(fish.chargeSec ?? 0)}s`,
            x: fish.x,
            y: 1.7,
            z: fish.z,
            cls: 'floating-fire'
          });
        }
      }
    }

    const active = new Set<string>();
    for (const entry of entries.slice(0, 32)) {
      active.add(entry.key);
      let el = this.floatingLabels.get(entry.key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'floating-label';
        this.floatingLabelLayer.appendChild(el);
        this.floatingLabels.set(entry.key, el);
      }
      if (el.className !== `floating-label ${entry.cls}`) {
        el.className = `floating-label ${entry.cls}`;
      }
      el.textContent = entry.text;
      const screen = this.worldToScreen(entry.x, entry.y, entry.z);
      if (
        !screen ||
        screen.x < -100 ||
        screen.x > window.innerWidth + 100 ||
        screen.y < 0 ||
        screen.y > window.innerHeight + 40
      ) {
        el.style.display = 'none';
        continue;
      }
      el.style.display = 'block';
      el.style.left = `${screen.x}px`;
      el.style.top = `${screen.y}px`;
    }
    for (const [key, el] of this.floatingLabels) {
      if (!active.has(key)) {
        el.remove();
        this.floatingLabels.delete(key);
      }
    }
  }

  /** Burning-facility sparks and overload arcs, throttled per facility. */
  private emitPowerFx(snap: AuthoritativeWorldSnapshot): void {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    for (const fire of snap.shelter.power?.fires ?? []) {
      const b = snap.shelter.buildings.find((it) => it.uid === fire.uid);
      if (!b) continue;
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      const next = this.fireFxNext.get(fire.uid) ?? 0;
      if (this.animTime < next) continue;
      this.fireFxNext.set(fire.uid, this.animTime + 0.22);
      this.pools.spawnBurst(bc.x, 0.95, bc.z, 0xff7a1a, 4);
      if (Math.random() < 0.35) {
        this.pools.spawnRing(bc.x, 0.5, bc.z, 0xff9a3c, 1.6, 0.45);
      }
    }
    if (snap.shelter.power?.overload) {
      for (const b of snap.shelter.buildings) {
        if ((b.kind !== 'pedal_generator' && b.kind !== 'eel_generator') || b.hp <= 0) continue;
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        const key = `arc:${b.uid}`;
        const next = this.fireFxNext.get(key) ?? 0;
        if (this.animTime < next) continue;
        this.fireFxNext.set(key, this.animTime + 0.4);
        this.pools.spawnBurst(bc.x, 1.15, bc.z, 0xfde047, 2);
      }
    }
  }

  private updateShatterFx(snap: AuthoritativeWorldSnapshot, dt: number): void {
    const shatters = snap.shelter.defense?.shatters ?? [];
    if (this.lastShatterId < 0) {
      this.lastShatterId = shatters.reduce((max, s) => Math.max(max, s.id), 0);
    }
    for (const shatter of shatters) {
      if (shatter.id <= this.lastShatterId) continue;
      this.lastShatterId = shatter.id;
      const color = new THREE.Color(shatter.color || '#b45309');
      const pieceCount = shatter.kind === 'tile' ? 10 : 8;
      if (!this.shatterBoxGeo) {
        this.shatterBoxGeo = new THREE.BoxGeometry(1, 1, 1);
        this.shatterBoxGeo.userData.sharedGeo = true;
      }
      for (let i = 0; i < pieceCount; i++) {
        const size = 0.12 + Math.random() * 0.22;
        const mat = new THREE.MeshToonMaterial({
          color,
          gradientMap: this.kit.toonGradient,
          transparent: true,
          opacity: 1
        });
        const mesh = new THREE.Mesh(this.shatterBoxGeo, mat);
        mesh.scale.set(size, size * 0.55, size * 0.8);
        mesh.position.set(shatter.x + (Math.random() - 0.5) * 0.9, 0.55, shatter.z + (Math.random() - 0.5) * 0.9);
        mesh.rotation.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
        this.shelterGroup.add(mesh);
        this.shatterDebris.push({
          mesh,
          vx: (Math.random() - 0.5) * 5,
          vy: 2.4 + Math.random() * 3.2,
          vz: (Math.random() - 0.5) * 5,
          spinX: (Math.random() - 0.5) * 12,
          spinY: (Math.random() - 0.5) * 12,
          spinZ: (Math.random() - 0.5) * 12,
          life: 1.25 + Math.random() * 0.45,
          maxLife: 1.7
        });
      }
      this.pools.spawnBurst(shatter.x, 0.55, shatter.z, 0xfef3c7, 20);
      this.pools.spawnBurst(shatter.x, 0.4, shatter.z, color.getHex(), 24);
      this.pools.spawnRing(shatter.x, 0.18, shatter.z, 0x7dd3fc, 2.2, 0.45);
    }

    for (let i = this.shatterDebris.length - 1; i >= 0; i--) {
      const d = this.shatterDebris[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.shelterGroup.remove(d.mesh);
        (d.mesh.material as THREE.Material).dispose();
        this.shatterDebris.splice(i, 1);
        continue;
      }
      d.vy -= 10 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y = Math.max(0.15, d.mesh.position.y + d.vy * dt);
      d.mesh.position.z += d.vz * dt;
      d.mesh.rotation.x += d.spinX * dt;
      d.mesh.rotation.y += d.spinY * dt;
      d.mesh.rotation.z += d.spinZ * dt;
      (d.mesh.material as THREE.MeshToonMaterial).opacity = Math.min(1, d.life / 0.4);
    }
  }

  private updateLightningFx(snap: AuthoritativeWorldSnapshot, dt: number): void {
    const power = snap.shelter.power;
    if (power && this.lastLightningSeq < 0) {
      // A reloaded save may carry an old strike counter; do not flash on load.
      this.lastLightningSeq = power.lightningSeq;
    } else if (power && power.lightningSeq !== this.lastLightningSeq) {
      this.lastLightningSeq = power.lightningSeq;
      this.lightningLife = 1.0;
      this.lightningFlashEl.classList.add('on');
      window.setTimeout(() => this.lightningFlashEl.classList.remove('on'), 280);
      this.lightningPillar.position.set(power.lightningX, 8.5, power.lightningZ);
      this.lightningPillar.visible = true;
      const posAttr = this.lightningBolt.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const jitter = i === 0 || i === 8 ? 0 : (Math.random() - 0.5) * 1.1;
        posAttr.setXYZ(i, power.lightningX + jitter, 17 * (1 - t), power.lightningZ + jitter * 0.5);
      }
      posAttr.needsUpdate = true;
      this.lightningBolt.geometry.computeBoundingSphere();
      this.lightningBolt.visible = true;
      this.lightningLight.position.set(power.lightningX, 6, power.lightningZ);
      this.pools.spawnBurst(power.lightningX, 0.6, power.lightningZ, 0xe0f2fe, 24);
      this.pools.spawnBurst(power.lightningX, 0.6, power.lightningZ, 0xfde047, 12);
    }
    if (this.lightningLife > 0) {
      this.lightningLife = Math.max(0, this.lightningLife - dt);
      const k = this.lightningLife / 1.0;
      (this.lightningBolt.material as THREE.LineBasicMaterial).opacity = k;
      (this.lightningPillar.material as THREE.MeshBasicMaterial).opacity = k * 0.8;
      this.lightningLight.intensity = 14 * k;
      if (this.lightningLife <= 0) {
        this.lightningBolt.visible = false;
        this.lightningPillar.visible = false;
        this.lightningLight.intensity = 0;
      }
    }
  }

  private ensureSharkActor(uid: string): THREE.Group {
    const existing = this.sharkActors.get(uid);
    if (existing) return existing;
    const group = createSeaSharkModel(this.kit);
    this.raidGroup.add(group);
    this.sharkActors.set(uid, group);
    return group;
  }

  private ensurePlayerActor(    playerId: string,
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

  private syncHostileFishModels(def: ShelterState['defense'], dt: number): void {
    const seen = new Set<string>();
    for (const fish of def.fish) {
      if (!isHostileFishKind(fish.kind)) continue;
      seen.add(fish.uid);
      let actor = this.hostileFishActors.get(fish.uid);
      if (!actor || actor.kind !== fish.kind) {
        if (actor) this.shelterGroup.remove(actor.group);
        const group = createHostileFishModel(this.kit, fish.kind);
        this.shelterGroup.add(group);
        actor = { group, kind: fish.kind };
        this.hostileFishActors.set(fish.uid, actor);
      }
      const bob = Math.sin(this.animTime * 2.6 + fish.x * 0.13) * 0.06;
      const telegraph = (fish.chargeSec ?? 0) > 0;
      const pulse = telegraph ? 1 + Math.sin(this.animTime * 10) * 0.08 : 1;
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
        + Math.sin(this.animTime * 3.2 + seed * 6.28) * 0.035;
      const currentBank = Number(actor.group.userData.bank ?? 0);
      const bank = currentBank + (targetBank - currentBank) * Math.min(1, dt * 10);
      actor.group.userData.bank = bank;
      actor.group.rotation.y = fish.angle;
      actor.group.rotation.z = bank;
      const chomp =
        fish.attackKind === 'bite' && attackT > 0
          ? Math.sin((1 - attackT) * Math.PI * 3) * 0.16
          : 0;
      const ramDip =
        fish.attackKind === 'ram' && attackT > 0
          ? Math.sin((1 - attackT) * Math.PI) * 0.14
          : 0;
      actor.group.rotation.x =
        Math.sin(this.animTime * 2.1 + seed * 6.28) * 0.025 + chomp + ramDip;
      actor.group.scale.setScalar(fish.scale * 0.45 * pulse * attackPulse);
      this.hostileFishLastPos.set(fish.uid, { x: fish.x, z: fish.z, kind: fish.kind });

      const attackAnim = fish.attackAnimSec ?? 0;
      if (attackAnim > 0.22) {
        const lastFx = this.hostileFishFxAt.get(fish.uid) ?? -99;
        if (this.animTime - lastFx > 0.26) {
          this.hostileFishFxAt.set(fish.uid, this.animTime);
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
          this.pools.spawnBurst(fxX, 0.75, fxZ, fxColor, fish.kind === 'storm_manta' ? 10 : 5);
          this.pools.spawnRing(fxX, 0.18, fxZ, fxColor, 1.2, 0.32);
        }
      }
    }
    for (const [uid, actor] of this.hostileFishActors) {
      if (!seen.has(uid)) {
        this.shelterGroup.remove(actor.group);
        this.hostileFishActors.delete(uid);
        this.hostileFishFxAt.delete(uid);
        const last = this.hostileFishLastPos.get(uid);
        this.hostileFishLastPos.delete(uid);
        if (last && last.kind === 'mine_puffer') {
          // The mine puffer vanished in a blast: show a bigger shockwave than a normal hit.
          this.pools.spawnBurst(last.x, 0.8, last.z, 0xff7a45, 22);
          this.pools.spawnRing(last.x, 0.18, last.z, 0xffb066, 4.6, 0.55);
          this.pools.spawnRing(last.x, 0.16, last.z, 0xffffff, 2.8, 0.4);
        }
      }
    }
  }

  private syncMicroWeather(def: ShelterState['defense']): void {
    const seen = new Set<string>();
    for (const zone of def.microWeather ?? []) {
      seen.add(zone.id);
      let group = this.microWeatherActors.get(zone.id);
      if (!group) {
        group = new THREE.Group();
        if (zone.type === 'local_thundercloud') {
          const mat = new THREE.MeshBasicMaterial({
            color: 0x312e81,
            transparent: true,
            opacity: 0.5
          });
          for (let i = 0; i < 5; i++) {
            const puff = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 6), mat);
            puff.position.set((i - 2) * 0.36, Math.sin(i * 1.7) * 0.1, (i % 2) * 0.24);
            puff.scale.set(1.5, 0.8, 1.1);
            group.add(puff);
          }
          const bolt = new THREE.Mesh(
            new THREE.ConeGeometry(0.14, 1.2, 4),
            new THREE.MeshBasicMaterial({ color: 0xfde047 })
          );
          bolt.position.set(0, -0.72, 0);
          group.add(bolt);
          group.position.set(zone.x, 5.7, zone.z);
        } else if (zone.type === 'waterspout') {
          const mat = new THREE.MeshBasicMaterial({
            color: 0x7dd3fc,
            transparent: true,
            opacity: 0.34,
            side: THREE.DoubleSide,
            depthWrite: false
          });
          const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 1.25, 4.4, 10, 1, true), mat);
          funnel.position.y = 2.2;
          group.add(funnel);
          for (let i = 0; i < 4; i++) {
            const ring = new THREE.Mesh(new THREE.TorusGeometry(0.36 + i * 0.22, 0.045, 4, 16), mat);
            ring.rotation.x = Math.PI / 2;
            ring.position.y = 0.55 + i * 1.0;
            group.add(ring);
          }
          group.position.set(zone.x, 0, zone.z);
          group.scale.setScalar(0.62);
        } else {
          const mat = new THREE.MeshBasicMaterial({
            color: 0xe0f2fe,
            transparent: true,
            opacity: 0.14,
            depthWrite: false
          });
          const fog = new THREE.Mesh(new THREE.SphereGeometry(zone.radius * 0.72, 10, 8), mat);
          fog.scale.set(1, 0.4, 1);
          fog.position.y = 0.8;
          group.add(fog);
          const iceMat = new THREE.MeshBasicMaterial({ color: 0xbae6fd });
          for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2;
            const shard = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.4, 4), iceMat);
            shard.position.set(Math.cos(a) * zone.radius * 0.8, 0.8, Math.sin(a) * zone.radius * 0.8);
            group.add(shard);
          }
          group.position.set(zone.x, 0, zone.z);
        }
        this.shelterGroup.add(group);
        this.microWeatherActors.set(zone.id, group);
      }
      if (zone.type === 'local_thundercloud') {
        group.position.x = zone.x;
        group.position.z = zone.z;
        group.rotation.y = this.animTime * 0.25;
      } else if (zone.type === 'waterspout') {
        group.position.x = zone.x;
        group.position.z = zone.z;
        group.rotation.y = this.animTime * 3.2;
      } else {
        group.rotation.y = this.animTime * 0.15;
      }
      const nextFx = Number(group.userData.nextFx ?? 0);
      if (this.animTime > nextFx) {
        if (zone.type === 'local_thundercloud') {
          group.userData.nextFx = this.animTime + 4;
          this.pools.spawnBurst(zone.x, 1.2, zone.z, 0xfde047, 16);
          this.pools.spawnRing(zone.x, 0.2, zone.z, 0xfef08a, 3.8, 0.45);
        } else if (zone.type === 'waterspout') {
          group.userData.nextFx = this.animTime + 0.7;
          this.pools.spawnRing(zone.x, 0.2, zone.z, 0x67e8f9, 2.4, 0.4);
          this.pools.spawnBurst(zone.x, 0.5, zone.z, 0x7dd3fc, 5);
        } else {
          group.userData.nextFx = this.animTime + 2.2;
          this.pools.spawnBurst(zone.x, 0.7, zone.z, 0xbfe9ff, 8);
          this.pools.spawnRing(zone.x, 0.2, zone.z, 0xbae6fd, 2.8, 0.6);
        }
      }
    }
    for (const [id, group] of this.microWeatherActors) {
      if (!seen.has(id)) {
        this.shelterGroup.remove(group);
        this.disposeObject3D(group);
        this.microWeatherActors.delete(id);
      }
    }
  }

  private syncNpcActors(activeEventId: string | null, dt: number, shelter: ShelterState): void {
    const activeNpc = findNpcEvent(activeEventId)?.npc ?? null;
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const tileKeys = new Set(shelter.tiles.map((t) => `${t.gx},${t.gz}`));
    const buildingCellOccupancy = new Set<string>();
    for (const b of shelter.buildings) {
      // NPCs may wander into the camp's 2x2 interior; all other facilities block them.
      if (b.kind === 'camp_core') continue;
      for (const cell of buildingCells(b.gx, b.gz, b.kind)) {
        buildingCellOccupancy.add(`${cell.gx},${cell.gz}`);
      }
    }
    const blockedCells = new Set<string>();
    for (const w of shelter.walls ?? []) {
      if (WALL_DEFS[w.kind]?.footprint !== 'water_cell') blockedCells.add(`${w.gx},${w.gz}`);
    }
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
      let actor = this.npcActors.get(id);
      if (!actor) {
        actor = createNpcModel(this.kit, id);
        this.shelterGroup.add(actor);
        this.npcActors.set(id, actor);
      }
      let wander = this.npcWander.get(id);
      if (!wander) {
        const home = NPC_POS[id];
        wander = { x: home.x, z: home.z, tx: home.x, tz: home.z, timer: 0.3 };
        this.npcWander.set(id, wander);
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
        0.505 + Math.sin(this.animTime * 4.2 + wander.x * 0.7) * 0.014,
        wander.z
      );
      actor.scale.setScalar(id === activeNpc ? 1.12 : 1.02);
    }
  }

  public getNpcPosition(id: NpcId): { x: number; z: number } {
    return this.npcWander.get(id) ?? NPC_POS[id];
  }

  private syncUtilityLinks(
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
    if (linkSig !== this.lastWireLinkSig) {
      this.lastWireLinkSig = linkSig;
      while (this.wireLinksGroup.children.length > 0) {
        const ch = this.wireLinksGroup.children[0];
        this.wireLinksGroup.remove(ch);
        if (ch instanceof THREE.Mesh) ch.geometry.dispose();
      }
      for (const l of links) {
        const a = shelter.buildings.find((b) => b.uid === l.fromUid && b.hp > 0);
        const b = shelter.buildings.find((it) => it.uid === l.toUid && it.hp > 0);
        if (!a || !b) continue;
        const ac = buildingCenter(a.gx, a.gz, a.kind, step);
        const bc = buildingCenter(b.gx, b.gz, b.kind, step);
        const midX = (ac.x + bc.x) * 0.5;
        const midZ = (ac.z + bc.z) * 0.5;
        const baseY = l.kind === 'power' ? 1.24 : 0.88;
        const sagY = l.kind === 'power' ? 0.72 : 0.52;
        const curve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(ac.x, baseY, ac.z),
          new THREE.Vector3(midX, sagY, midZ),
          new THREE.Vector3(bc.x, baseY, bc.z)
        ]);
        const radius = l.kind === 'power' ? 0.042 : 0.055;
        const tubeGeo = new THREE.TubeGeometry(curve, 14, radius, 6, false);
        const mat = (l.kind === 'power' ? this.powerCableMat : this.waterPipeMat)!;
        const tube = new THREE.Mesh(tubeGeo, mat);
        this.wireLinksGroup.add(tube);
      }
    }

    let portSig = wireMode ? `1|${selectedSourceUid ?? ''}|` : '0';
    if (wireMode) {
      for (const b of shelter.buildings) {
        portSig += `${b.uid}:${b.gx},${b.gz}:${b.hp > 0 ? 1 : 0};`;
      }
    }
    if (portSig !== this.lastWirePortSig) {
      this.lastWirePortSig = portSig;
      while (this.wirePortsGroup.children.length > 0) {
        const ch = this.wirePortsGroup.children[0];
        this.wirePortsGroup.remove(ch);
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
          this.wirePortsGroup.add(ring);
        }
      }
    }
    if (wireMode && this.wirePortsGroup.children.length > 0) {
      const pulse = 1 + Math.sin(this.animTime * 6) * 0.08;
      for (const ch of this.wirePortsGroup.children) {
        const base = (ch.userData.baseScale as number) ?? 1;
        ch.scale.setScalar(base * pulse);
      }
    }
  }

  private syncShelterScene(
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
    this.syncNpcActors(snap.shelter.npcEvents?.activeEventId ?? null, dt, snap.shelter);
    this.syncUtilityLinks(snap.shelter, wireMode, wireSourceUid);
    const buildingAdjacency = computeAdjacency(snap.shelter.buildings);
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
    if (relocateUid) {
      const targetB = snap.shelter.buildings.find((x) => x.uid === relocateUid);
      const spots: Array<{ gx: number; gz: number }> = [];
      if (targetB && (targetB.constructionSec ?? 0) <= 0) {
        for (const t of snap.shelter.tiles) {
          if (t.gx === targetB.gx && t.gz === targetB.gz) continue;
          const tempShelter: ShelterState = {
            ...snap.shelter,
            buildings: snap.shelter.buildings.map((x) => ({ ...x })),
            links: [...(snap.shelter.links ?? [])]
          };
          const check = relocateBuilding(tempShelter, relocateUid, t.gx, t.gz, [
            { x: selfPos.x, z: selfPos.z }
          ]);
          if (check.ok) spots.push({ gx: t.gx, gz: t.gz });
        }
      }
      this.pools.syncBuildHints(spots);
    } else if (deckPlacement) {
      const spots: Array<{ gx: number; gz: number }> = [];
      for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
        for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
          if (!isAdjacentToRaft(snap.shelter, gx, gz)) continue;
          const blocked = (snap.shelter.walls ?? []).some(
            (w) => WALL_DEFS[w.kind]?.footprint === 'water_cell' && w.gx === gx && w.gz === gz
          );
          if (!blocked) spots.push({ gx, gz });
        }
      }
      this.pools.syncBuildHints(spots);
    } else if (buildPlacementKind === 'barricade') {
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
      for (let gx = RAFT_GRID_CONFIG.minCoord; gx <= RAFT_GRID_CONFIG.maxCoord; gx++) {
        for (let gz = RAFT_GRID_CONFIG.minCoord; gz <= RAFT_GRID_CONFIG.maxCoord; gz++) {
          const sides = wallPlacementSides(snap.shelter, kind, gx, gz);
          if (sides.length === 0) continue;
          if (!validateWallPlacement(snap.shelter, kind, gx, gz, sides[0], { checkCosts: false }).ok) continue;
          spots.push({ gx, gz });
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
      this.shelterWorkshop.visible = false;
      const curBoatLv = (snap.selfGear.boatLevel ?? 1) as 1 | 2 | 3 | 4;
      const dockX = (maxGx + 1.35) * step;
      const dockZ = (minGz + maxGz) * 0.5 * step;
      if (curBoatLv !== this.shelterBoatLevel) {
        this.shelterGroup.remove(this.shelterBoat);
        this.disposeObject3D(this.shelterBoat);
        this.shelterBoat = createMooredBoatModel(this.kit, curBoatLv);
        this.shelterGroup.add(this.shelterBoat);
        this.shelterBoatLevel = curBoatLv;
        this.shelterBoatPopSec = 0.65;
        this.pools.spawnBurst(dockX, 0.85, dockZ, 0xfde047, 14);
        this.pools.spawnBurst(dockX, 1.05, dockZ, 0x22d3ee, 14);
      }
      this.shelterBoat.position.set(dockX, Math.sin(this.animTime * 1.9) * 0.07, dockZ);
      this.shelterBoat.rotation.set(
        Math.sin(this.animTime * 1.35) * 0.018,
        -0.22,
        Math.sin(this.animTime * 1.7) * 0.025
      );
      if (this.shelterBoatPopSec > 0) {
        this.shelterBoatPopSec = Math.max(0, this.shelterBoatPopSec - dt);
        const s = 1 + Math.sin((this.shelterBoatPopSec / 0.65) * Math.PI) * 0.16;
        this.shelterBoat.scale.setScalar(s);
      } else {
        this.shelterBoat.scale.setScalar(1);
      }
      const mooredRadar = this.shelterBoat.getObjectByName('boatRadar');
      if (mooredRadar) mooredRadar.rotation.y = this.animTime * 1.6;
      const mooredFlags = this.shelterBoat.getObjectByName('boatFlags');
      if (mooredFlags) mooredFlags.rotation.y = Math.sin(this.animTime * 5.2) * 0.08;
    }

    const activeB = new Set<string>();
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
      const sig = `${b.kind}:${campStage}:${worker ? 'worker' : 'idle'}:${fishSpecies ?? ''}`;
      const existing = this.buildingMeshes.get(b.uid);
      if (!existing || existing.sig !== sig) {
        const isUpgrade = Boolean(existing);
        if (existing) {
          this.shelterGroup.remove(existing.mesh);
          this.disposeObject3D(existing.mesh);
        }
        const mesh = createShelterBuildingModel(this.kit, b.kind as BuildingKind, visualLevel, {
          worker,
          fishSpecies,
          campStage
        });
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
        const constructionFrame = this.createConstructionFrame(b.kind as BuildingKind);
        constructionFrame.visible = false;
        mesh.add(demolishRing, constructionFrame);
        this.shelterGroup.add(mesh);
        const swims = b.kind === 'fish_farm' ? mesh.children.filter((c) => c.name === 'swim') : [];
        const bcSpawn = buildingCenter(b.gx, b.gz, b.kind, step);
        if (isUpgrade) {
          const burstCount = b.kind === 'camp_core' ? 12 : 6;
          this.pools.spawnBurst(bcSpawn.x, 1.4, bcSpawn.z, 0xfde047, burstCount);
          this.pools.spawnBurst(bcSpawn.x, 1.6, bcSpawn.z, 0x22d3ee, burstCount);
        }
        this.buildingMeshes.set(b.uid, {
          sig,
          mesh,
          demolishRing,
          constructionFrame,
          upgradePopSec: isUpgrade ? 0.65 : 0,
          anim: {
            spin: mesh.getObjectByName('spinner'),
            pulse: mesh.getObjectByName('pulse'),
            jaw: mesh.getObjectByName('jaw'),
            sway: mesh.getObjectByName('sway'),
            arc: mesh.getObjectByName('arc'),
            turbine: mesh.getObjectByName('turbine'),
            radar: mesh.getObjectByName('radar'),
            pedalWheel: mesh.getObjectByName('pedalWheel'),
            pedalWheelR: mesh.getObjectByName('pedalWheelR'),
            rider: mesh.getObjectByName('rider'),
            swims
          }
        });
      }
      const entry = this.buildingMeshes.get(b.uid)!;
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      entry.mesh.position.set(bc.x, 0.29, bc.z);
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
        const dScale = 1 + Math.sin(this.animTime * 8) * 0.1;
        entry.demolishRing.scale.setScalar(b.kind === 'camp_core' ? dScale * 3.1 : dScale);
      }

      const { spin, pulse, jaw, sway, arc, turbine, radar, pedalWheel, pedalWheelR, rider, swims } =
        entry.anim;
      // The filter drum is a horizontal cylinder: spin it around its own long axis (local Y),
      // not around Z (which made it wobble like a coin).
      if (spin) spin.rotation.y = this.animTime * 4.5;
      if (pulse) {
        const sc = 1 + Math.sin(this.animTime * 4.5) * 0.14;
        pulse.scale.setScalar(sc);
      }
      if (jaw) {
        const base = (jaw.userData.baseRx as number) ?? 0;
        jaw.rotation.x = base + Math.sin(this.animTime * 2.1) * 0.12;
      }
      if (sway) {
        sway.rotation.z =
          Math.sin(this.animTime * 1.3 + b.gx * 0.7 + b.gz * 0.6) * 0.03;
      }
      if (arc) {
        arc.rotation.y = this.animTime * 1.8;
        arc.scale.setScalar(0.85 + Math.abs(Math.sin(this.animTime * 11)) * 0.35);
      }
      if (turbine) {
        turbine.rotation.z = -this.animTime * 4.6;
      }
      if (radar) {
        radar.rotation.y = this.animTime * 1.45;
      }
      // Bike wheels lie in the XY plane; their axle is Z. Spin both around Z in the same
      // direction so the bicycle reads as rolling forward.
      if (pedalWheel) pedalWheel.rotation.z = -this.animTime * 7;
      if (pedalWheelR) pedalWheelR.rotation.z = -this.animTime * 7;
      if (rider) {
        rider.position.y = Math.sin(this.animTime * 7 + b.gx) * 0.015;
        rider.rotation.z = Math.sin(this.animTime * 3.5) * 0.02;
      }
      if (swims.length > 0) {
        for (const child of swims) {
          const phase = (child.userData.phase as number) ?? 0;
          if (child.userData.baseX === undefined) {
            child.userData.baseX = child.position.x;
            child.userData.baseZ = child.position.z;
          }
          child.position.x =
            (child.userData.baseX as number) + Math.sin(this.animTime * 0.8 + phase) * 0.16;
          child.position.z =
            (child.userData.baseZ as number) + Math.cos(this.animTime * 0.62 + phase) * 0.11;
          child.rotation.y = Math.sin(this.animTime * 1.1 + phase) * 0.4;
        }
      }

      // Facility micro-FX: filter drips, oxygen bubbles, beacon sparks, shredder dust.
      let fxNext = this.buildingFxNext.get(b.uid) ?? 0;
      if (this.animTime >= fxNext) {
        const bx = entry.mesh.position.x;
        const bz = entry.mesh.position.z;
        if (b.kind === 'water_purifier' || b.kind === 'sea_purifier') {
          this.pools.spawnBurst(bx + 0.32, 0.82, bz + 0.36, 0x38bdf8, 3);
          fxNext = this.animTime + 0.85;
        } else if (b.kind === 'eel_generator') {
          this.pools.spawnBurst(bx - 0.24, 1.35, bz, 0xfde047, 2);
          fxNext = this.animTime + 0.9;
        } else if (b.kind === 'gear_bench') {
          this.pools.spawnBurst(bx + 0.42, 1.52, bz - 0.06, 0xbae6fd, 2);
          fxNext = this.animTime + 1.5;
        } else if (b.kind === 'respawn_beacon') {
          this.pools.spawnBurst(bx, 2.12, bz, 0x22d3ee, 2);
          fxNext = this.animTime + 1.25;
        } else if (b.kind === 'defense_turret') {
          this.pools.spawnBurst(bx, 1.36, bz + 0.42, 0xf59e0b, 1);
          fxNext = this.animTime + 2.1;
        } else if (b.kind === 'puffer_oxygen') {
          this.pools.spawnBurst(bx + 0.34, 1.22, bz + 0.3, 0x67e8f9, 2);
          fxNext = this.animTime + 1.4;
        } else if (b.kind === 'fish_farm') {
          this.pools.spawnBurst(bx, 1.0, bz, 0x38bdf8, 2);
          fxNext = this.animTime + 2.2;
        } else if (b.kind === 'golden_toilet') {
          this.pools.spawnBurst(bx + 0.1, 1.5, bz - 0.2, 0xfde047, 1);
          fxNext = this.animTime + 2.8;
        } else if (b.kind === 'megaphone') {
          this.pools.spawnBurst(bx + 0.44, 1.7, bz + 0.5, 0xf472b6, 2);
          fxNext = this.animTime + 1.9;
        } else if (b.kind === 'pedal_generator') {
          this.pools.spawnBurst(bx + 0.5, 0.8, bz - 0.3, 0xfde047, 1);
          fxNext = this.animTime + 1.6;
        } else if (b.kind === 'camp_core') {
          const coreLv = Math.max(1, Math.min(5, Math.max(b.level, snap.shelter.progression?.campLevel ?? 1)));
          if (coreLv === 1) {
            this.pools.spawnBurst(bx + 0.85, 2.5, bz - 0.65, 0xfde047, 2);
          } else if (coreLv === 2) {
            this.pools.spawnBurst(bx + 0.72, 3.9, bz - 0.6, 0xe2e8f0, 2);
          } else if (coreLv === 3) {
            this.pools.spawnBurst(bx + 0.35, 5.2, bz + 0.5, 0xfde047, 2);
          } else if (coreLv === 4) {
            this.pools.spawnBurst(bx + 1.55, 1.65, bz + 1.2, 0x22d3ee, 2);
          } else {
            this.pools.spawnBurst(bx, 4.1, bz, 0x22d3ee, 2);
            this.pools.spawnBurst(bx, 7.2, bz, 0xfde047, 1);
          }
          fxNext = this.animTime + 1.5;
        } else {
          fxNext = this.animTime + 2.5;
        }
        this.buildingFxNext.set(b.uid, fxNext);
      }
    }
    for (const [uid, entry] of this.buildingMeshes) {
      if (!activeB.has(uid)) {
        this.shelterGroup.remove(entry.mesh);
        this.disposeObject3D(entry.mesh);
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
        if (!Number.isFinite(this.playerVisual.x) || Math.hypot(selfPos.x - this.playerVisual.x, selfPos.z - this.playerVisual.z) > 1.8) {
          this.playerVisual.set(selfPos.x, 0, selfPos.z);
        } else {
          const k = 1 - Math.exp(-Math.min(0.1, this.lastRenderDt) * 24);
          this.playerVisual.x += (selfPos.x - this.playerVisual.x) * k;
          this.playerVisual.z += (selfPos.z - this.playerVisual.z) * k;
        }
        actor.root.position.set(this.playerVisual.x, 0.51, this.playerVisual.z);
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
        actor.root.visible = !snap.sleepingInCamp;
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
      if (!seenPlayers.has(pid)) actor.root.visible = false;
      else if (pid !== snap.youPlayerId) actor.root.visible = true;
    }
  }

  /** Frees the merged geometry of a wall model (materials/textures are shared by the kit). */
  private disposeWallGroup(group: THREE.Object3D): void {
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && !obj.geometry.userData?.sharedGeo) {
        obj.geometry.dispose();
      }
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
        this.disposeObject3D(bm);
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
        this.disposeObject3D(bm);
        this.bagMeshes.delete(uid);
      }
    }

    this.syncSeaPois(raid);
    this.syncRaidPings(raid);
    const selfPlayer = raid.players.find((p) => p.playerId === snap.youPlayerId);
    const selfSonarActive = (selfPlayer?.sonarPulseSec ?? 0) > 0;
    this.syncSonarRing(selfPlayer, selfPos);

    const activePirates = new Set<string>();
    for (const pir of raid.pirates) {
      activePirates.add(pir.uid);
      let pm = this.pirateMeshes.get(pir.uid);
      if (!pm) {
        pm = createPirateBoatModel(this.kit, pir.tier, pir.faction);
        this.raidGroup.add(pm);
        this.pirateMeshes.set(pir.uid, pm);
      }
      const pos = interpolator.interpolatePirate(pir, alpha);
      pm.position.set(pos.x, Math.sin(this.animTime * 3 + pir.x) * 0.12, pos.z);
      pm.rotation.y = pos.facingAngle;
      // Heavy fog hides distant pirate boats unless the team built the wok radar or pulsed sonar.
      const fogDist = Math.hypot(pir.x - snap.selfPos.x, pir.z - snap.selfPos.z);
      pm.visible = raid.radarOwned || selfSonarActive || raid.fogIntensity <= 0.5 || fogDist <= 42;
    }
    for (const [uid, pm] of this.pirateMeshes) {
      if (!activePirates.has(uid)) {
        this.raidGroup.remove(pm);
        this.disposeObject3D(pm);
        this.pirateMeshes.delete(uid);
      }
    }

    const seenSharks = new Set<string>();
    for (const shark of raid.sharks ?? []) {
      seenSharks.add(shark.uid);
      const actor = this.ensureSharkActor(shark.uid);
      actor.visible = true;
      const bob = Math.sin(this.animTime * 3.1 + shark.x * 0.08) * 0.05;
      actor.position.set(shark.x, -0.14 + bob, shark.z);
      actor.rotation.y = shark.angle;
      const tailFin = actor.getObjectByName('tailFin');
      if (tailFin) tailFin.rotation.y = Math.sin(this.animTime * 9 + shark.x) * 0.35;
      const prevState = this.prevSharkState.get(shark.uid);
      if (shark.state === 'FEED' && prevState !== 'FEED') {
        this.pools.spawnBurst(shark.feedX, 0.1, shark.feedZ, 0xef4444, 16);
        this.pools.spawnBurst(shark.feedX, 0.1, shark.feedZ, 0x991b1b, 10);
      }
      const prevHp = this.prevSharkHp.get(shark.uid);
      if (prevHp !== undefined && shark.hp < prevHp) {
        this.pools.spawnBurst(shark.x, 0.2, shark.z, 0xef4444, 12);
        this.pools.spawnBurst(shark.x, 0.2, shark.z, 0xffffff, 4);
        this.pools.spawnRing(shark.x, 0.08, shark.z, 0xef4444, 2.6, 0.45);
      }
      this.prevSharkHp.set(shark.uid, shark.hp);
      this.prevSharkState.set(shark.uid, shark.state);
    }
    for (const [uid, actor] of this.sharkActors) {
      if (!seenSharks.has(uid)) {
        this.raidGroup.remove(actor);
        this.disposeObject3D(actor);
        this.sharkActors.delete(uid);
        this.prevSharkHp.delete(uid);
        this.prevSharkState.delete(uid);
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
      const isSelfPlayer = pl.playerId === snap.youPlayerId;
      const draftMeters =
        isSelfPlayer && aboardBoat ? calcBoatLoad(snap.selfInventory).draftMeters : 0;
      actor.boatGroup.visible = true;
      actor.boatGroup.position.set(
        bx,
        Math.sin(this.animTime * 2.4 + bx * 0.1) * 0.08 - draftMeters,
        bz
      );
      actor.boatGroup.rotation.y = bYaw;
      const boatLv = (pl.gear.boatLevel ?? 1) as 1 | 2 | 3 | 4;
      for (const t of [1, 2, 3, 4] as const) {
        actor.boatTierMeshes[t].visible = t === boatLv;
      }
      actor.propeller.position.z =
        boatLv === 4 ? -2.95 : boatLv === 3 ? -2.65 : boatLv === 2 ? -2.25 : -2.05;
      actor.boatBoostFlame.position.z =
        boatLv === 4 ? -3.35 : boatLv === 3 ? -3.05 : boatLv === 2 ? -2.75 : -2.55;
      const activeTierMesh = actor.boatTierMeshes[boatLv];
      const boatRadar = activeTierMesh.getObjectByName('boatRadar');
      if (boatRadar) boatRadar.rotation.y = this.animTime * 1.65;
      const boatFlags = activeTierMesh.getObjectByName('boatFlags');
      if (boatFlags) boatFlags.rotation.y = Math.sin(this.animTime * 5.5 + bx * 0.2) * 0.08;
      const boosting = aboardBoat && (pl.boatBoostSec ?? 0) > 0;
      actor.boatBoostFlame.visible = boosting;
      if (boosting) {
        const pulse = 0.85 + Math.sin(this.animTime * 34) * 0.25;
        actor.boatBoostFlame.scale.set(pulse, 0.9 + Math.sin(this.animTime * 28) * 0.28, pulse);
      }
      actor.boatMarkerRing.visible = !aboardBoat && pl.playerId === snap.youPlayerId;
      actor.propeller.rotation.z = aboardBoat ? this.animTime * 16 : this.animTime * 2.5;

      updatePlayerActorPose(actor, {
        animTime: this.animTime,
        speed: moveSpd,
        inRaid: true,
        inBoat: aboardBoat,
        submerged,
        weaponLevel: pl.gear.weaponLevel,
        boatLevel: boatLv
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

  private createHaloTexture(): THREE.CanvasTexture | null {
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

  private syncLanternHalos(snap: AuthoritativeWorldSnapshot, daylight: number, storm: number): void {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const duskStrength = Math.max(
      THREE.MathUtils.clamp((0.68 - daylight) / 0.45, 0, 1),
      THREE.MathUtils.clamp(storm * 0.9, 0, 0.9)
    );
    this.haloWarmMat.opacity = 0.12 + duskStrength * 0.52;
    this.haloCyanMat.opacity = 0.18 + duskStrength * 0.56;
    this.haloFireMat.opacity = 0.65 + Math.sin(this.animTime * 15) * 0.18;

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
      let sp = this.lanternSprites.get(key);
      if (!sp) {
        const mat = isFire ? this.haloFireMat : isCyan ? this.haloCyanMat : this.haloWarmMat;
        sp = new THREE.Sprite(mat);
        sp.userData.sharedMat = true;
        this.shelterGroup.add(sp);
        this.lanternSprites.set(key, sp);
      }
      const bc = buildingCenter(b.gx, b.gz, b.kind, step);
      const y = b.kind === 'camp_core' ? 2.0 + campStage * 0.65 : isFire ? 1.55 : 1.35;
      const scale = b.kind === 'camp_core' ? 5.2 + campStage * 0.85 : isFire ? 3.8 : 3.4;
      sp.position.set(bc.x, y, bc.z);
      sp.scale.set(scale, scale, 1);
    }

    for (const [key, sp] of this.lanternSprites) {
      if (!active.has(key)) {
        this.shelterGroup.remove(sp);
        this.lanternSprites.delete(key);
      }
    }
  }

  private createConstructionFrame(kind: BuildingKind): THREE.Group {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const span = kind === 'camp_core' ? 2 : 1;
    const hw = span * step * 0.44;
    const hd = span * step * 0.44;
    if (!this.scaffoldMat) {
      this.scaffoldMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24 });
    }
    const g = new THREE.Group();
    g.userData.noOutline = true;
    const postGeo = new THREE.CylinderGeometry(0.04, 0.048, 1.38, 6);
    for (const sx of [-hw, hw]) {
      for (const sz of [-hd, hd]) {
        const post = new THREE.Mesh(postGeo, this.scaffoldMat);
        post.position.set(sx, 0.92, sz);
        post.userData.sharedMat = true;
        g.add(post);
      }
    }
    const barX = new THREE.BoxGeometry(hw * 2 + 0.08, 0.065, 0.065);
    const barZ = new THREE.BoxGeometry(0.065, 0.065, hd * 2 + 0.08);
    for (const sz of [-hd, hd]) {
      const top = new THREE.Mesh(barX, this.scaffoldMat);
      top.position.set(0, 1.56, sz);
      top.userData.sharedMat = true;
      g.add(top);
    }
    for (const sx of [-hw, hw]) {
      const top = new THREE.Mesh(barZ, this.scaffoldMat);
      top.position.set(sx, 1.56, 0);
      top.userData.sharedMat = true;
      g.add(top);
    }
    return g;
  }

  private createPoiMesh(kind: SeaPoiKind): { group: THREE.Group; ring: THREE.Mesh; beam: THREE.Mesh } {
    const group = new THREE.Group();
    const whiteMat = toonColor(this.kit, 0xf8fafc);
    const tealMat = toonColor(this.kit, 0x0ea5e9);
    const amberMat = toonColor(this.kit, 0xf59e0b);
    if (kind === 'sunken_store') {
      // Flooded convenience store roof + striped awning + neon sign + floating cooler
      const slabMat = toonColor(this.kit, 0x94a3b8);
      const base = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.45, 2.5), slabMat);
      base.position.y = 0.08;
      base.rotation.z = 0.1;
      const counter = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 0.7), whiteMat);
      counter.position.set(-0.5, 0.48, -0.35);
      counter.rotation.z = 0.1;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.36, 2.85), this.kit.hullRed);
      roof.position.set(0, 1.02, 0);
      roof.rotation.z = 0.13;
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(3.84, 0.18, 0.22), whiteMat);
      fascia.position.set(0, 0.94, 1.38);
      fascia.rotation.z = 0.13;
      for (const px of [-1.45, 1.45]) {
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 1.05, 6), this.kit.rustIron);
        pillar.position.set(px, 0.52, 1.05);
        pillar.rotation.z = 0.11;
        group.add(pillar);
      }
      const signPost = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.7, 6), this.kit.rustIron);
      signPost.position.set(0.15, 1.35, 0.72);
      const sign = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.85, 0.22), this.kit.barrelYellow);
      sign.position.set(0.15, 1.82, 0.72);
      sign.rotation.z = -0.08;
      const signBand = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.24, 0.26), tealMat);
      signBand.position.set(0.15, 1.82, 0.72);
      signBand.rotation.z = -0.08;
      const cooler = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.55, 0.72), this.kit.barrelBlue);
      cooler.position.set(1.45, 0.22, 0.65);
      cooler.rotation.y = 0.4;
      group.add(base, counter, roof, fascia, signPost, sign, signBand, cooler);
    } else if (kind === 'cargo_barge') {
      // Industrial cargo barge with deck planking, ribbed containers, tilted crane boom & life ring
      const hull = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.72, 2.75), this.kit.rustIron);
      hull.position.y = 0.18;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(4.15, 0.14, 2.4), this.kit.woodDeck);
      deck.position.y = 0.56;
      const prow = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.72, 2.6, 6), amberMat);
      prow.rotation.x = Math.PI / 2;
      prow.position.set(2.25, 0.24, 0);
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.12, 1.36), this.kit.barrelBlue);
      c1.position.set(-1.05, 1.18, -0.15);
      const c2 = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.12, 1.32), this.kit.barrelYellow);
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
      const lifering = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.08, 6, 12), this.kit.hullRed);
      lifering.position.set(-2.22, 0.55, 0);
      lifering.rotation.y = Math.PI / 2;
      group.add(hull, deck, prow, c1, c2, craneMast, craneBoom, lifering);
    } else {
      // Pirated wooden wreck with sculpted hull, stern cabin, tall leaning mast & tattered sail
      const hull = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.48, 4.1, 8), this.kit.woodDeck);
      hull.rotation.z = Math.PI / 2;
      hull.rotation.y = 0.28;
      hull.position.y = 0.24;
      const bow = new THREE.Mesh(new THREE.ConeGeometry(1.02, 1.45, 8), this.kit.woodTrim);
      bow.rotation.z = -Math.PI / 2;
      bow.rotation.y = 0.28;
      bow.position.set(2.55, 0.34, -0.72);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.95, 1.65), this.kit.woodTrim);
      cabin.position.set(-1.15, 0.88, 0.32);
      cabin.rotation.y = 0.28;
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.14, 3.25, 6), this.kit.woodTrim);
      mast.position.set(0.25, 1.58, -0.06);
      mast.rotation.z = 0.24;
      const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 2.1, 6), this.kit.woodTrim);
      yard.position.set(0.45, 2.35, -0.06);
      yard.rotation.x = Math.PI / 2;
      yard.rotation.y = 0.28;
      const sail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.25, 1.85), whiteMat);
      sail.position.set(0.48, 1.75, -0.06);
      sail.rotation.set(0, 0.28, 0.24);
      const flag = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.52, 0.08), this.kit.hullRed);
      flag.position.set(0.88, 2.95, -0.18);
      group.add(hull, bow, cabin, mast, yard, sail, flag);
    }
    addComicOutline(group, this.kit.outlineMat, 1.045);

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

  private syncSeaPois(raid: SeaRaidSnapshot): void {
    const active = new Set<string>();
    for (const poi of raid.pois ?? []) {
      active.add(poi.uid);
      let entry = this.poiMeshes.get(poi.uid);
      if (!entry) {
        entry = this.createPoiMesh(poi.kind);
        this.raidGroup.add(entry.group);
        this.poiMeshes.set(poi.uid, entry);
      }
      entry.group.position.set(poi.x, Math.sin(this.animTime * 1.8 + poi.x) * 0.1, poi.z);
      entry.beam.visible = !poi.looted;
      entry.ring.visible = !poi.looted;
      const progress = Math.max(0, Math.min(1, poi.progressSec / Math.max(0.1, poi.channelRequiredSec)));
      (entry.ring.material as THREE.MeshBasicMaterial).color.setHex(progress > 0 ? 0x4ade80 : 0xfacc15);
      entry.ring.scale.setScalar(progress > 0 ? 1 - progress * 0.35 : 1);
      if (poi.looted) entry.group.scale.setScalar(0.86);
    }
    for (const [uid, entry] of this.poiMeshes) {
      if (!active.has(uid)) {
        this.raidGroup.remove(entry.group);
        this.disposeObject3D(entry.group);
        this.poiMeshes.delete(uid);
      }
    }
  }

  private syncSonarRing(
    selfPlayer: SeaRaidSnapshot['players'][number] | undefined,
    selfPos: { x: number; y: number; z: number }
  ): void {
    const pulse = selfPlayer?.sonarPulseSec ?? 0;
    if (!selfPlayer || pulse <= 0) {
      this.sonarRingMesh.visible = false;
      return;
    }
    const cfg = boatTierConfig(selfPlayer.gear.boatLevel);
    const t = 1 - Math.max(0, Math.min(1, pulse / Math.max(0.1, cfg.sonarDurationSec)));
    const wave = (t * 2.4) % 1;
    this.sonarRingMesh.visible = true;
    this.sonarRingMesh.position.set(selfPos.x, 0.16, selfPos.z);
    this.sonarRingMesh.scale.setScalar(Math.max(4, wave * cfg.sonarRadius));
    this.sonarRingMat.opacity = (1 - wave) * 0.68;
  }

  private syncRaidPings(raid: SeaRaidSnapshot): void {
    const colorMap: Record<RaidPingKind, number> = {
      loot: 0xfacc15,
      danger: 0xef4444,
      extract: 0x22c55e,
      help: 0x38bdf8
    };
    const active = new Set<string>();
    for (const ping of raid.pings ?? []) {
      active.add(ping.uid);
      let entry = this.pingMeshes.get(ping.uid);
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
        this.raidGroup.add(group);
        entry = { group, diamond };
        this.pingMeshes.set(ping.uid, entry);
      }
      entry.group.position.set(ping.x, 0, ping.z);
      entry.diamond.rotation.y = this.animTime * 3.2;
      entry.diamond.position.y = 2.8 + Math.sin(this.animTime * 4) * 0.35;
    }
    for (const [uid, entry] of this.pingMeshes) {
      if (!active.has(uid)) {
        this.raidGroup.remove(entry.group);
        this.disposeObject3D(entry.group);
        this.pingMeshes.delete(uid);
      }
    }
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.clearBuildingAttackRange();
    for (const [, entry] of this.buildingMeshes) {
      this.shelterGroup.remove(entry.mesh);
      this.disposeObject3D(entry.mesh);
    }
    this.buildingMeshes.clear();
    for (const [, entry] of this.wallMeshes) {
      this.shelterGroup.remove(entry.mesh);
      this.disposeWallGroup(entry.mesh);
    }
    this.wallMeshes.clear();
    for (const [, actor] of this.hostileFishActors) {
      this.shelterGroup.remove(actor.group);
    }
    this.hostileFishActors.clear();
    for (const [, group] of this.microWeatherActors) {
      this.shelterGroup.remove(group);
      this.disposeObject3D(group);
    }
    this.microWeatherActors.clear();
    for (const d of this.shatterDebris) {
      this.shelterGroup.remove(d.mesh);
      (d.mesh.material as THREE.Material).dispose();
    }
    this.shatterDebris = [];
    this.shatterBoxGeo?.dispose();
    this.shatterBoxGeo = null;
    for (const [, entry] of this.poiMeshes) {
      this.raidGroup.remove(entry.group);
      this.disposeObject3D(entry.group);
    }
    this.poiMeshes.clear();
    for (const [, entry] of this.pingMeshes) {
      this.raidGroup.remove(entry.group);
      this.disposeObject3D(entry.group);
    }
    this.pingMeshes.clear();
    for (const [, actor] of this.sharkActors) {
      this.raidGroup.remove(actor);
      this.disposeObject3D(actor);
    }
    this.sharkActors.clear();
    for (const [, sp] of this.lanternSprites) {
      this.shelterGroup.remove(sp);
    }
    this.lanternSprites.clear();
    for (const [, el] of this.floatingLabels) el.remove();
    this.floatingLabels.clear();
    this.sonarRingMesh.geometry.dispose();
    this.sonarRingMat.dispose();
    this.haloWarmMat.dispose();
    this.haloCyanMat.dispose();
    this.haloFireMat.dispose();
    this.haloTexture?.dispose();
    this.haloTexture = null;
    this.scaffoldMat?.dispose();
    this.scaffoldMat = null;
    this.renderer?.dispose();
  }
}
