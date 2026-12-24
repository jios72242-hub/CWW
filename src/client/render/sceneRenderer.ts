import * as THREE from 'three';
import { createAnchorage } from './anchorage.ts';
import { ShelterCamera } from './shelterCamera.ts';
import type { LodgeSite, LodgeVisit } from '../lodge/visit.mjs';
import type { BuildingAnim } from './facilityMotion.ts';
import { shelterShadowSignature } from './shadowSignature.ts';
import { PartBatcher } from './partBatcher.ts';
import { AttackModelPool } from './attackModels.ts';
import { AttackRendering } from './attackRendering.ts';
import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import { previewAdjacency } from '../../shared/config/adjacency.ts';
import { TIME_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import type {
  AuthoritativeWorldSnapshot,
  BarricadeSide,
  BuildingKind,
  NpcId,
  SeaPoiKind,
  SeaRaidSnapshot,
  ShelterState,
  WallKind
} from '../../shared/types.ts';
import type { SnapshotInterpolator } from '../net/interpolator.ts';
import type { DamageNumberKind } from './damageFeedback.ts';
import { disposeEntityPrototypes, type PlayerActorRig } from './entityModels.ts';
import { disposeNpcPrototypes } from './npcModels.ts';
import { createMooredBoatModel, createShelterWorkshopModel, disposeSceneryPrototypes } from './sceneryModels.ts';
import { disposeMeshBatchingMaterials, getSharedStructureOutlineMat } from './meshBatching.ts';
import { InstancedPools } from './instancedPools.ts';
import { ContactShadows } from './contactShadows.ts';
import { AdjacencyPreview } from './adjacencyPreview.ts';
import { UtilityPreview } from './utilityPreview.ts';
import type { AdjacencyFxActor } from './adjacencyFx.ts';
import type { CaptiveActor } from './captiveActors.ts';
import { createDayCycleSample, sampleDayCycle, type DayCycleSample } from './dayCycle.ts';
import { DamageNumberPool } from './damageNumbers.ts';
import {
  createOceanGeometry,
  createOceanShaderMaterial,
  createSkyBackdrop,
  createSunkenCityScenery,
  type CloudSlot
} from './oceanShader.ts';
import { createMaterialKit, type MaterialKit } from './proceduralTextures.ts';
import { ModelAssetManager } from './modelLoader.ts';
import { swimClock } from './fishSwim.ts';
import { disposeObject3D as disposeModelTree } from './geometryOwnership.ts';
import { createFloodDebris } from './floodDebris.ts';
import { createUnderwaterRuins } from './underwaterRuins.ts';
import { hashNoise } from './sceneConsts.ts';
import * as cameraRig from './cameraRig.ts';
import { CameraFocus } from './cameraFocus.ts';
import { HitFlashMaterials, HitReactState, type HitReactSample } from './hitReact.ts';
import type { CombatEvent } from '../net/combatEvents.ts';
import * as worldOverlay from './worldOverlay.ts';
import * as fxManager from './fxManager.ts';
import * as shelterRenderer from './shelterRenderer.ts';
import { chooseOxygenFocus } from './pufferOxygen.ts';
import { beaconFx } from './beaconRig.ts';
import { benchFx } from './benchRig.ts';
import { eelFx } from './eelRig.ts';
import { lampFx } from './jellyLamp.ts';
import { netFx } from './netRig.ts';
import { PondSchool, pondFx } from './pondSchool.ts';
import { RaftEvents } from './raftEvents.ts';
import * as raidRenderer from './raidRenderer.ts';

export class SceneRenderer {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  private sunLight: THREE.DirectionalLight;
  private shadowLayout = Number.NaN;
  private partBatcher = new PartBatcher();
  private batchRoots: THREE.Object3D[] = [];
  private attackGroup = new THREE.Group();
  private attackPool: AttackModelPool;
  public attackRendering: AttackRendering;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.FogExp2;
  public kit: MaterialKit;
  public modelLoader = new ModelAssetManager();
  public isDisposed = false;
  public pools: InstancedPools;
  private dayCycle: DayCycleSample = createDayCycleSample();
  private skyMat: THREE.ShaderMaterial;
  public contactShadows: ContactShadows;
  public adjacencyPreview = new AdjacencyPreview();
  /** Placement-time water/power reach cables (pooled). */
  public utilityPreview = new UtilityPreview();
  public utilityPreviewSig = '';
  /** Placement-bar summary of the current reach preview ('' when none). */
  public utilityReachHint = '';
  /** Enemy hit flash + knockback (fed by `applyCombatEvents`). */
  public readonly hitReact = new HitReactState();
  public readonly hitFlash = new HitFlashMaterials();
  public readonly hitSample: HitReactSample = { flash: 0, offX: 0, offZ: 0, punch: 0 };
  private readonly hitFlashPrewarm: THREE.Mesh;
  /** Deck cell under the pointer while placing or relocating a facility. */
  public adjacencyHover: { gx: number; gz: number } | null = null;
  public adjacencyPreviewSig = '';
  public adjacencyHitsByCell = new Map<string, ReturnType<typeof previewAdjacency>>();
  public damageNumbers: DamageNumberPool;
  public prevPirateHp = new Map<string, number>();
  public prevFishHp = new Map<string, number>();
  public prevSelfHp: number | null = null;

  public oceanMat: THREE.ShaderMaterial;
  private oceanMesh: THREE.Mesh;
  private shelterSeaStyle = 1;
  public smoothedStorm = 0;
  private smoothedRain = 0;
  private ambientLightningFlash = 0;
  private nextAmbientLightningSec = 7.5;
  private debugSeaPhase: number | null = null;
  private debugSeaStorm: number | null = null;
  private debugSeaFlash: number | null = null;
  private seabedMesh: THREE.Mesh;
  private skyGroup: THREE.Group;
  private cloudMesh: THREE.InstancedMesh;
  private cloudSlots: CloudSlot[] = [];
  private cloudDummy = new THREE.Object3D();

  public shelterGroup = new THREE.Group();
  public readonly shelterCamera = new ShelterCamera();
  private readonly anchorage = createAnchorage();
  private readonly rimLight = new THREE.DirectionalLight(0x8fe3ff, 0.32);
  private readonly porchLight = new THREE.PointLight(0xffb465, 0, 5, 1.6);
  private readonly galleryLight = this.porchLight.clone();
  public lodge?: LodgeVisit;
  public raidGroup = new THREE.Group();
  private floodDebris: THREE.Group | null = null;
  private underwaterRuins: THREE.Group | null = null;
  public attackRangeGroup: THREE.Group | null = null;
  public shelterWorkshop: THREE.Group;
  public shelterBoat: THREE.Group;
  public shelterBoatLevel: 1 | 2 | 3 | 4 = 1;
  public shelterBoatPopSec = 0;
  public lastCanvasW = 0;
  public lastCanvasH = 0;

  public playerActors = new Map<
    string,
    PlayerActorRig & { hookLine: THREE.Line; clawMesh: THREE.Group }
  >();
  public sharkActors = new Map<string, THREE.Group>();
  public prevSharkState = new Map<string, string>();
  public prevSharkHp = new Map<string, number>();
  public npcActors = new Map<NpcId, THREE.Group>();
  /** Live performances of the absurd-adjacency combos. */
  public adjacencyFx = new Map<string, AdjacencyFxActor>();
  /** On-deck captive figures with their mood bubbles. */
  public captiveActors = new Map<string, CaptiveActor>();
  /** Small salvage rafts moored along the front edge, one per captive plus spares. */
  public captiveRafts = new Map<string, THREE.Group>();
  public npcWander = new Map<NpcId, { x: number; z: number; tx: number; tz: number; timer: number }>();
  public hostileFishActors = new Map<string, { group: THREE.Group; kind: string }>();
  public hostileFishFxAt = new Map<string, number>();
  public hostileFishLastPos = new Map<string, { x: number; z: number; kind: string }>();
  public microWeatherActors = new Map<string, THREE.Group>();
  public lastShatterId = -1;
  public lightningBolt: THREE.Line;
  public lightningLight: THREE.PointLight;
  public lightningPillar: THREE.Mesh;
  public lightningFlashEl: HTMLDivElement;
  private underwaterOverlay: HTMLElement | null = null;
  private skyRainEl: HTMLElement | null = null;
  private marineSnow: THREE.Points | null = null;
  private rainSplashTimer = 0;
  public lightningLife = 0;
  public lastLightningSeq = -1;
  private lastSelfSample: { x: number; z: number } | null = null;
  private lastSurgeSeq = -1;
  /** Projected labels for adjacency combos, burning facilities and hook-capturable pirates. */
  public floatingLabelLayer: HTMLElement | null = null;
  public floatingLabels = new Map<string, HTMLElement>();
  public fireFxNext = new Map<string, number>();
  public shipHpLayer: HTMLElement | null = null;
  public shipHpBars = new Map<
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
  public shipSmoothScreen = new Map<string, { x: number; y: number }>();
  private lastUnderwaterOpacity = '';
  private lastSkyRainOpacity = '';
  public kitMaterials = new Set<THREE.Material>();
  private tmpSeaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  public tmpHookPos = new THREE.Vector3();
  public smoothedSelfSpeed = 0;
  public prevHookState = new Map<string, { active: boolean; latched: boolean }>();
  public hookSmoothPos = new Map<string, { x: number; y: number; z: number }>();
  public lastRenderDt = 1 / 60;
  private warmupDone = false;
  private contextLost = false;
  public onContextStateChange: ((lost: boolean) => void) | null = null;
  private readonly boundOnContextLost: (e: Event) => void;
  private readonly boundOnContextRestored: () => void;
  private targetPixelRatio = 1.5;
  /** Pixel ratio currently applied to the drawing buffer (target minus dynamic-resolution steps). */
  private effectivePixelRatio = 1.5;
  private qualityMode: 'hd' | 'smooth' = 'hd';
  private autoQualityEnabled = true;
  private lowDetailAuto = false;
  private frameTimeEma = 1 / 60;
  private qualityCooldownSec = 0;
  private resizeObserver: ResizeObserver | null = null;
  private lastFrameAtMs = 0;
  private fpsWindowSec = 0;
  private fpsWindowFrames = 0;
  private lowFpsWindows = 0;
  private highFpsWindows = 0;
  private lastMeasuredFps = 60;
  public prevGrabFlash = new Map<string, number>();
  public cameraFollow = new THREE.Vector3();
  public cameraLook = new THREE.Vector3();
  public playerVisual = new THREE.Vector3(Number.NaN, 0, Number.NaN);
  public cameraVelX = { value: 0 };
  public cameraVelY = { value: 0 };
  public cameraVelZ = { value: 0 };
  public cameraLookVelX = { value: 0 };
  public cameraLookVelY = { value: 0 };
  public cameraLookVelZ = { value: 0 };
  public cameraFollowReady = false;
  /** Alert-bar camera override (glide to a facility and back). */
  public readonly cameraFocus = new CameraFocus();
  private readonly focusPose = { x: 0, y: 0, z: 0 };
  private readonly anchorVec = new THREE.Vector3();
  public aimReticleMesh: THREE.Mesh;
  public aimMarkerGroup: THREE.Group;
  public salvageReticle!: THREE.Group;
  public salvageRingMat!: THREE.MeshBasicMaterial;
  public salvageFillMat!: THREE.MeshBasicMaterial;
  public poiMeshes = new Map<string, { group: THREE.Group; ring: THREE.Mesh; beam: THREE.Mesh }>();
  public pingMeshes = new Map<string, { group: THREE.Group; diamond: THREE.Mesh }>();
  public sonarRingMesh!: THREE.Mesh;
  public sonarRingMat!: THREE.MeshBasicMaterial;
  private haloTexture: THREE.CanvasTexture | null = null;
  public haloWarmMat!: THREE.SpriteMaterial;
  public haloCyanMat!: THREE.SpriteMaterial;
  public haloFireMat!: THREE.SpriteMaterial;
  public lanternSprites = new Map<string, THREE.Sprite>();
  public scaffoldMat: THREE.MeshBasicMaterial | null = null;
  public oxygenFocus?: string;
  /** Fish of every farm on the raft. */
  public pondSchool!: PondSchool;
  /** Settled returns and gear work, watched at home and at sea. */
  public readonly raftEvents = new RaftEvents();
  /** 0 night .. 1 day, from the shared day cycle. */
  public daylight = 1;
  /** Zoomed out far enough that small creatures may update in coarser steps. */
  public farView = false;
  public buildingMeshes = new Map<
    string,
    {
      sig: string;
      mesh: THREE.Group;
      demolishRing: THREE.Mesh;
      constructionFrame: THREE.Group;
      upgradePopSec: number;
      anim: BuildingAnim;
    }
  >();
  public wireLinksGroup = new THREE.Group();
  public wirePortsGroup = new THREE.Group();
  public lastWireLinkSig = '';
  public lastWirePortSig = '';
  public powerCableMat: THREE.MeshToonMaterial | null = null;
  public waterPipeMat: THREE.MeshToonMaterial | null = null;
  public wallMeshes = new Map<string, { sig: string; mesh: THREE.Group }>();
  public wallHitSeen = new Map<string, number>();
  public ghostWallKind: WallKind | null = null;
  public ghostWallMesh: THREE.Group | null = null;
  public ghostWallMat = new THREE.MeshBasicMaterial({
    color: 0x4ade80,
    transparent: true,
    opacity: 0.45,
    depthWrite: false
  });
  public buildingFxNext = new Map<string, number>();
  /** Per-turret throw state: newest stone seen, seconds since release, aim yaw. */
  public turretThrow = new Map<string, { shotId: number; fireAgeSec: number; aimYaw: number }>();
  /** Lazily created marker hovering over the fish the player marked for focus fire. */
  public focusMarker: THREE.Group | null = null;
  public pirateMeshes = new Map<string, THREE.Group>();
  public beaconMeshes = new Map<string, THREE.Group>();
  public bagMeshes = new Map<string, THREE.Group>();

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private tmpVec = new THREE.Vector3();
  private tmpSunDir = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private tmpFlashSky = new THREE.Color();

  public animTime = 0;
  private lastDrawCalls = 0;
  private lastTriangles = 0;
  public zoomFactor = 1.0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ghostWallMat.userData.sharedMat = true;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9ce3ff);
    this.fog = new THREE.FogExp2(0xc7f0ff, 0.0032);
    this.scene.fog = this.fog;

    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.lastCanvasW = w;
    this.lastCanvasH = h;
    this.camera = new THREE.PerspectiveCamera(w < h ? 52 : 46, w / h, 0.5, 950);
    this.setupResizeObserver();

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
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    } catch {
      this.renderer = null;
    }

    this.boundOnContextLost = (e: Event) => {
      e.preventDefault();
      this.handleContextLost();
    };
    this.boundOnContextRestored = () => {
      this.handleContextRestored();
    };
    this.canvas.addEventListener('webglcontextlost', this.boundOnContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.boundOnContextRestored, false);

    this.kit = createMaterialKit();
    for (const val of Object.values(this.kit)) {
      if (val instanceof THREE.Material) this.kitMaterials.add(val);
    }
    this.pools = new InstancedPools(this.kit);
    this.pools.hitReact = this.hitReact;
    // Hidden carrier so the warm-up compile builds the hit-flash program before the first hit
    // (compile() walks invisible objects too); the first flash then never hitches.
    this.hitFlashPrewarm = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01), this.hitFlash.material);
    this.hitFlashPrewarm.visible = false;
    this.hitFlashPrewarm.name = 'hit-flash-prewarm';
    this.scene.add(this.hitFlashPrewarm);
    this.contactShadows = new ContactShadows();
    this.floatingLabelLayer = document.createElement('div');
    this.floatingLabelLayer.className = 'floating-label-layer';
    document.body.appendChild(this.floatingLabelLayer);
    this.damageNumbers = new DamageNumberPool(this.floatingLabelLayer);
    this.shipHpLayer = document.createElement('div');
    this.shipHpLayer.className = 'ship-hp-layer';
    document.body.appendChild(this.shipHpLayer);
    this.shelterWorkshop = createShelterWorkshopModel(this.kit);
    this.shelterBoat = createMooredBoatModel(this.kit);

    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x0e7490, 1.05);
    this.sunLight = new THREE.DirectionalLight(0xfffbeb, 1.45);
    this.sunLight.position.set(28, 48, 22);
    const shadow = this.sunLight.shadow;
    shadow.autoUpdate = false;
    shadow.mapSize.set(2048, 2048);
    shadow.bias = -0.00045;
    shadow.normalBias = 0.025;
    Object.assign(shadow.camera, { left: -23, right: 23, top: 23, bottom: -23, near: 20, far: 100 });
    shadow.camera.updateProjectionMatrix();
    for (const deck of [this.pools.shelterTilesMesh, ...this.pools.shelterTileVariants]) {
      deck.receiveShadow = true;
    }
    this.rimLight.position.set(-30, 16, -26);
    this.scene.add(this.hemiLight, this.sunLight, this.rimLight, this.partBatcher.group);
    // Attack models (Antigravity, 2504310): pooled instances for shots in flight and attack cues.
    this.attackGroup.name = 'attackModels';
    this.scene.add(this.attackGroup);
    this.attackPool = new AttackModelPool(this.attackGroup, this.kit);
    this.attackRendering = new AttackRendering(this.attackPool, this.pools);
    this.pools.attackModelsActive = true;
    this.pools.onGustImpact = (x, y, z, yaw) => this.attackRendering.continueGust(x, y, z, yaw);
    // Hand the real kit to the lobby prewarm before it runs; otherwise it builds the cached
    // templates with a stand-in kit and the game would reuse those materials.
    // Settle the shadow state first: it is part of every shader key, so warming up without it
    // would compile programs the game never uses.
    this.syncStaticShadows(true);
    this.modelLoader.attachWarmupContext(this.kit, this.renderer, this.scene, this.camera);
    this.attackPool.upgradeFromModelLoader(this.modelLoader);
    this.pools.fishSchool.attach(this.modelLoader, this.kit);
    this.pondSchool = new PondSchool(this.modelLoader, this.kit);
    this.shelterGroup.add(this.pondSchool.group);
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
    this.skyMat = sky.skyMat;
    this.skyGroup = sky.group;
    this.cloudMesh = sky.cloudMesh;
    this.cloudMesh.visible = false;
    this.cloudSlots = sky.cloudSlots;
    this.scene.add(this.skyGroup);

    // Unified ocean shader is now the default for both shelter and raid; ?sea=current / cel /
    // cinematic keep earlier comparisons available for debugging.
    const searchParams = new URLSearchParams(window.location.search);
    const seaStyleParam = searchParams.get('sea');
    const seaStyle =
      seaStyleParam === 'current'
        ? 0
        : seaStyleParam === 'cel'
          ? 4
          : seaStyleParam === 'cinematic'
            ? 2
            : 1;
    const parseOptNum = (key: string): number | null => {
      const raw = searchParams.get(key);
      if (raw === null || raw.trim() === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    this.debugSeaPhase = parseOptNum('seaPhase');
    this.debugSeaStorm = parseOptNum('seaStorm');
    this.debugSeaFlash = parseOptNum('seaFlash');
    this.shelterSeaStyle = seaStyle;
    this.oceanMat = createOceanShaderMaterial(seaStyle);
    this.applyDetailLevel();
    this.oceanMesh = new THREE.Mesh(createOceanGeometry(1000, 64), this.oceanMat);
    this.oceanMesh.rotation.x = -Math.PI / 2;
    this.oceanMesh.frustumCulled = false;
    this.scene.add(this.oceanMesh);

    this.seabedMesh = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), this.kit.seabed);
    this.seabedMesh.rotation.x = -Math.PI / 2;
    this.seabedMesh.position.y = -40;
    this.scene.add(this.seabedMesh);

    const sunkenCity = createSunkenCityScenery(this.kit);
    this.shelterGroup.add(
      this.anchorage.sea, this.porchLight, this.galleryLight,
      sunkenCity,
      this.pools.shelterTilesMesh,
      ...this.pools.shelterTileVariants,
      this.pools.shelterRailsMesh,
      this.pools.shelterBarrelsMesh,
      this.pools.shelterAmbientGroup,
      this.pools.expandHintsMesh,
      this.pools.buildHintsMesh,
      this.pools.barricadeMesh,
      this.pools.shatterMesh,
      this.contactShadows.mesh,
      this.adjacencyPreview.group,
      this.utilityPreview.group,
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

    this.raidGroup.add(
      this.pools.lootNodesMesh,
      this.pools.lootIconGroup,
      this.pools.projectilesMesh,
      this.pools.projectileTrailMesh,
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
    // Rings too: turret splashes, gusts and swells spawn them at the base as well as at sea.
    this.scene.add(
      this.shelterGroup,
      this.raidGroup,
      this.pools.burstMesh,
      this.pools.ringMesh,
      this.pools.rainMesh
    );
  }

  private applyDetailLevel(): void {
    const lowDetail = this.qualityMode === 'smooth' || this.lowDetailAuto;
    beaconFx.beam = !lowDetail;
    benchFx.particles = !lowDetail;
    eelFx.arcs = !lowDetail;
    lampFx.detail = !lowDetail;
    netFx.splash = !lowDetail;
    pondFx.full = !lowDetail;
    getSharedStructureOutlineMat(this.kit).visible = !lowDetail;
    if (this.oceanMat?.uniforms?.uQuality) {
      this.oceanMat.uniforms.uQuality.value = lowDetail ? 0 : 1;
    }
  }

  /** Switches render resolution between crisp (hd) and battery-friendly (smooth). */
  public setQuality(mode: 'hd' | 'smooth'): void {
    this.qualityMode = mode === 'smooth' ? 'smooth' : 'hd';
    if (this.qualityMode === 'hd') {
      this.lowDetailAuto = false;
    }
    this.applyRenderPixelRatio();
    this.applyDetailLevel();
  }

  private applyRenderPixelRatio(): void {
    if (!this.renderer) return;
    // Cap pixel ratio at 1.5 in HD and 1.0 in Smooth to cut Retina fill-rate cost by ~44%.
    const cap = this.qualityMode === 'smooth' ? 1.0 : 1.5;
    this.targetPixelRatio = Math.min(window.devicePixelRatio || 1, cap);
    // A manual quality switch resets any dynamic-resolution step.
    this.effectivePixelRatio = this.targetPixelRatio;
    this.resetDynamicResolutionWindows();
    this.renderer.setPixelRatio(this.effectivePixelRatio);
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h, false);
    this.lastCanvasW = w;
    this.lastCanvasH = h;
  }

  /**
   * Canvas size is tracked by a ResizeObserver, so the 60Hz render loop never reads
   * `clientWidth/clientHeight` (which forces a synchronous layout between the per-frame HUD
   * DOM writes).
   */
  private setupResizeObserver(): void {
    if (typeof ResizeObserver !== 'function') return;
    this.resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const w = Math.max(1, Math.round(entry.contentRect.width));
      const h = Math.max(1, Math.round(entry.contentRect.height));
      if (w === this.lastCanvasW && h === this.lastCanvasH) return;
      this.applyCanvasSize(w, h);
    });
    this.resizeObserver.observe(this.canvas);
  }

  private applyCanvasSize(w: number, h: number): void {
    this.lastCanvasW = w;
    this.lastCanvasH = h;
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 52 : 46;
    this.camera.updateProjectionMatrix();
    if (this.renderer) {
      this.renderer.setPixelRatio(this.effectivePixelRatio);
      this.renderer.setSize(w, h, false);
    }
  }

  /** Event-driven fallback (window/orientation/visualViewport resize); never called per frame. */
  public resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.applyCanvasSize(w, h);
  }

  public setAutoQuality(enabled: boolean): void {
    this.autoQualityEnabled = enabled;
    if (!enabled && this.lowDetailAuto) {
      this.lowDetailAuto = false;
    }
    this.applyDetailLevel();
    this.resetDynamicResolutionWindows();
    if (!enabled && this.effectivePixelRatio !== this.targetPixelRatio) {
      this.effectivePixelRatio = this.targetPixelRatio;
      if (this.renderer) {
        this.renderer.setPixelRatio(this.effectivePixelRatio);
        this.renderer.setSize(this.lastCanvasW, this.lastCanvasH, false);
      }
    }
  }

  /** Live numbers for the settings panel: applied DPR, capped target DPR and smoothed FPS. */
  public getQualityStats(): {
    pixelRatio: number;
    targetPixelRatio: number;
    fps: number;
    auto: boolean;
    quality: 'hd' | 'smooth';
  } {
    return {
      pixelRatio: this.effectivePixelRatio,
      targetPixelRatio: this.targetPixelRatio,
      fps: this.lastMeasuredFps,
      auto: this.autoQualityEnabled,
      quality: this.qualityMode
    };
  }

  private resetDynamicResolutionWindows(): void {
    this.fpsWindowSec = 0;
    this.fpsWindowFrames = 0;
    this.lowFpsWindows = 0;
    this.highFpsWindows = 0;
    this.qualityCooldownSec = 0;
  }

  private stepDynamicResolution(direction: -1 | 1): void {
    if (!this.renderer) return;
    const floor = Math.min(this.autoQualityEnabled ? 0.85 : 1.0, this.targetPixelRatio);
    const next =
      direction < 0
        ? Math.max(floor, this.effectivePixelRatio - 0.25)
        : Math.min(this.targetPixelRatio, this.effectivePixelRatio + 0.25);
    if (Math.abs(next - this.effectivePixelRatio) < 1e-3) return;
    this.effectivePixelRatio = next;
    // Let the new resolution settle before judging it again.
    this.qualityCooldownSec = direction < 0 ? 1 : 2;
    this.renderer.setPixelRatio(next);
    this.renderer.setSize(this.lastCanvasW, this.lastCanvasH, false);
  }

  /**
   * Dynamic resolution & detail: in HD mode, one 1-second window below 48fps steps
   * effective DPR down by 0.25 (floor 0.85) and drops heavy shader/outline detail if
   * frame rate remains low; six consecutive windows at 57fps+ step detail/DPR back up.
   */
  private updateDynamicResolution(): void {
    if (!this.renderer || !this.autoQualityEnabled || this.qualityMode !== 'hd') {
      this.lastFrameAtMs = 0;
      this.resetDynamicResolutionWindows();
      return;
    }
    const now = performance.now();
    const frameMs = this.lastFrameAtMs > 0 ? now - this.lastFrameAtMs : 1000 / 60;
    this.lastFrameAtMs = now;
    // Ignore long background pauses while letting genuinely slow frames (< 4 FPS) still sample.
    if (frameMs > 2500) {
      return;
    }
    const sampleMs = Math.min(frameMs, 500);
    this.frameTimeEma += (sampleMs / 1000 - this.frameTimeEma) * 0.1;
    this.fpsWindowSec += sampleMs / 1000;
    this.fpsWindowFrames += 1;
    if (this.fpsWindowSec < 1) return;

    const fps = this.fpsWindowFrames / this.fpsWindowSec;
    this.lastMeasuredFps = fps;
    this.fpsWindowSec = 0;
    this.fpsWindowFrames = 0;
    if (this.qualityCooldownSec > 0) {
      this.qualityCooldownSec -= 1;
      return;
    }
    if (fps < 48) {
      this.lowFpsWindows += 1;
      this.highFpsWindows = 0;
    } else if (fps >= 57) {
      this.highFpsWindows += 1;
      this.lowFpsWindows = 0;
    } else {
      this.lowFpsWindows = 0;
      this.highFpsWindows = 0;
    }
    if (this.lowFpsWindows >= 1) {
      this.lowFpsWindows = 0;
      const floor = Math.min(this.autoQualityEnabled ? 0.85 : 1.0, this.targetPixelRatio);
      if (this.effectivePixelRatio > floor + 1e-3) {
        this.stepDynamicResolution(-1);
      }
      if (!this.lowDetailAuto && (fps < 28 || (this.effectivePixelRatio <= floor + 1e-3 && fps < 44))) {
        this.lowDetailAuto = true;
        this.applyDetailLevel();
        this.qualityCooldownSec = 1;
      }
    } else if (this.highFpsWindows >= 6) {
      this.highFpsWindows = 0;
      if (this.lowDetailAuto) {
        this.lowDetailAuto = false;
        this.applyDetailLevel();
        this.qualityCooldownSec = 2;
      } else {
        this.stepDynamicResolution(1);
      }
    }
  }

  public disposeObject3D(root: THREE.Object3D): void {
    // Shared cached primitives (and kit/shared materials) must survive: see geometryOwnership.ts.
    disposeModelTree(root, this.kitMaterials);
  }

  public async prepareLodge(
    loadVisit: () => Promise<typeof import('../lodge/visit.mjs')>,
    leave: () => void
  ): Promise<LodgeVisit> {
    if (this.lodge) return this.lodge;
    if (!this.renderer || this.isDisposed) throw new Error('WebGL unavailable');
    const [module, room, items] = await Promise.all([
      loadVisit(),
      this.modelLoader.tryLoadGlb('lodge:room', this.kit),
      this.modelLoader.tryLoadGlb('lodge:items', this.kit)
    ]);
    if (!room || !items || this.isDisposed) throw new Error('Cabin assets unavailable');
    this.lodge = module.createVisit({
      renderer: this.renderer, sky: this.skyGroup, ocean: this.oceanMesh, islands: this.anchorage.sea,
      room: room.clone(true), items: items.clone(true), leave
    });
    return this.lodge;
  }

  public lodgeSite(shelter: ShelterState): LodgeSite | undefined {
    const core = shelter.buildings.find(b => b.kind === 'camp_core' && b.hp > 0 && (b.constructionSec ?? 0) <= 0);
    if (!core || !shelter.tiles.length) return;
    const building = this.buildingMeshes.get(core.uid)?.mesh;
    if (!building) return;
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    let xMin=Infinity, xMax=-Infinity, zMin=Infinity, zMax=-Infinity;
    for (const t of shelter.tiles) {
      xMin=Math.min(xMin,t.gx); xMax=Math.max(xMax,t.gx);
      zMin=Math.min(zMin,t.gz); zMax=Math.max(zMax,t.gz);
    }
    return {
      x: (core.gx + 0.5)*step, z:(core.gz+0.5)*step, building,
      level:Math.max(core.level, shelter.progression?.campLevel ?? 1),
      extent:{ x:(xMin+xMax)*step/2, z:(zMin+zMax)*step/2,
        size:step*(1+Math.max(xMax-xMin,zMax-zMin)) }
    };
  }

  /** Use the actual roof, balcony and walls for clicks, including batched source meshes. */
  public pickFacility(clientX: number, clientY: number): string | null {
    this.screenToSeaPoint(clientX, clientY, 0.51);
    let uid: string | null = null;
    let best = Infinity;
    const mask = this.raycaster.layers.mask;
    this.raycaster.layers.enableAll();
    try {
      for (const [id,entry] of this.buildingMeshes) {
        for (const hit of this.raycaster.intersectObject(entry.mesh,true)) {
          if (!hit.object.visible || hit.object === entry.demolishRing || hit.distance >= best) continue;
          let parent:THREE.Object3D|null=hit.object.parent;
          while (parent && parent.visible && parent!==entry.mesh) parent=parent.parent;
          if (parent!==entry.mesh) continue;
          best=hit.distance;
          uid=id;
          break;
        }
      }
      return uid;
    } finally { this.raycaster.layers.mask = mask; }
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
    fxManager.spawnBurstEffect(this, x, y, z, colorHex);
  }

  /** Local firing feedback: muzzle flash + splash/sonic ring in front of the boat. No camera shake. */
  public playWeaponFireFx(
    x: number,
    y: number,
    z: number,
    facingAngle: number,
    weaponLevel: 1 | 2 | 3
  ): void {
    fxManager.playWeaponFireFx(this, x, y, z, facingAngle, weaponLevel);
  }

  /** Shows/updates the point-targeted salvage circle (radius in world meters). */
  public setSalvageTarget(
    target: { x: number; y?: number; z: number; radius: number; valid: boolean } | null
  ): void {
    raidRenderer.setSalvageTarget(this, target);
  }

  /** Projects a world point to canvas pixel coordinates (used by the aim reticle + E2E). */
  public worldToScreen(x: number, y: number, z: number): { x: number; y: number } | null {
    const p = this.tmpVec.set(x, y, z).project(this.camera);
    if (p.z < -1 || p.z > 1) return null;
    const w = this.lastCanvasW || window.innerWidth;
    const h = this.lastCanvasH || window.innerHeight;
    return { x: (p.x * 0.5 + 0.5) * w, y: (-p.y * 0.5 + 0.5) * h };
  }

  /**
   * World → NDC for HUD edge indicators. Unlike `worldToScreen` it never returns null: points
   * behind the camera come back mirrored back into the right direction with `behind` set.
   */
  public projectNdc(x: number, y: number, z: number, out: { x: number; y: number; behind: boolean }): void {
    const v = this.tmpVec.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    const behind = v.z > -0.05;
    if (behind) v.z = Math.min(v.z, -0.05) - 2 * Math.max(0, v.z);
    v.applyMatrix4(this.camera.projectionMatrix);
    out.x = v.x;
    out.y = v.y;
    out.behind = behind;
  }

  /** Canvas size in CSS pixels (matches the projection helpers). */
  public getViewSize(): { width: number; height: number } {
    return {
      width: this.lastCanvasW || window.innerWidth,
      height: this.lastCanvasH || window.innerHeight
    };
  }

  /** Smoothed on-screen position of a player model (raid or shelter), or null if not shown. */
  public getPlayerAnchor(playerId: string): { x: number; y: number; z: number } | null {
    const actor = this.playerActors.get(playerId);
    if (!actor || !actor.root.visible || !actor.root.parent) return null;
    const p = actor.root.getWorldPosition(this.anchorVec);
    return p;
  }

  public adjustZoom(delta: number): void {
    cameraRig.adjustZoom(this, delta);
  }

  public isContextLost(): boolean {
    return this.contextLost;
  }

  private handleContextLost(): void {
    if (this.contextLost) return;
    this.contextLost = true;
    this.hitFlash.restoreAll();
    this.onContextStateChange?.(true);
  }

  private handleContextRestored(): void {
    this.contextLost = false;
    if (this.renderer) {
      this.applyRenderPixelRatio();
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.shadowLayout = Number.NaN;
      const rippleTex = this.oceanMat.uniforms.uRippleTex?.value as THREE.Texture | undefined;
      if (rippleTex) rippleTex.needsUpdate = true;
      if (this.haloTexture) this.haloTexture.needsUpdate = true;
      this.warmupDone = false;
    }
    this.onContextStateChange?.(false);
  }

  public getDiagnostics(): {
    webglActive: boolean;
    contextLost: boolean;
    drawCalls: number;
    triangles: number;
    camera: { x: number; y: number; z: number };
    pixelRatio: number;
    fps: number;
  } {
    return {
      webglActive: this.renderer !== null && !this.contextLost,
      contextLost: this.contextLost,
      drawCalls: this.lastDrawCalls,
      triangles: this.lastTriangles,
      camera: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
      pixelRatio: this.effectivePixelRatio,
      fps: this.lastMeasuredFps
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
    // Canvas size comes from the ResizeObserver; only browsers without it fall back to the
    // viewport size, which does not force a layout.
    if (!this.resizeObserver && this.renderer) {
      const vw = Math.max(1, window.innerWidth);
      const vh = Math.max(1, window.innerHeight);
      if (vw !== this.lastCanvasW || vh !== this.lastCanvasH) {
        this.applyCanvasSize(vw, vh);
      }
    }
    this.updateDynamicResolution();
    this.animTime += dt;
    swimClock.value = this.animTime;
    this.lastRenderDt = Math.max(0.001, Math.min(0.1, dt));
    this.hitReact.step(dt);
    if (!this.warmupDone) {
      this.warmupDone = true;
      // Prefer non-blocking parallel shader compilation so initial frame never hitches.
      requestAnimationFrame(() => {
        if (this.isDisposed || this.contextLost || !this.renderer) return;
        try {
          const r = this.renderer as THREE.WebGLRenderer & {
            compileAsync?: (s: THREE.Scene, c: THREE.Camera) => Promise<unknown>;
          };
          if (typeof r.compileAsync === 'function') {
            void r.compileAsync(this.scene, this.camera).catch(() => {});
          } else {
            r.compile(this.scene, this.camera);
          }
        } catch {
          /* best effort */
        }
      });
    }

    this.oceanMat.uniforms.uTime.value = this.animTime;
    this.skyMat.uniforms.uTime.value = this.animTime;

    for (let i = 0; i < this.cloudSlots.length; i++) {
      const slot = this.cloudSlots[i];
      slot.x += dt * 0.55;
      if (slot.x > 220) slot.x = -220;
      this.cloudDummy.position.set(slot.x, slot.y, slot.z);
      this.cloudDummy.scale.setScalar(slot.scale);
      this.cloudDummy.updateMatrix();
      this.cloudMesh.setMatrixAt(i, this.cloudDummy.matrix);
    }
    this.cloudMesh.instanceMatrix.needsUpdate = true;
    if (this.floodDebris) {
      this.floodDebris.position.y = Math.sin(this.animTime * 0.45) * 0.025;
      this.floodDebris.rotation.z = Math.sin(this.animTime * 0.18) * 0.006;
    }

    if (!snap) {
      this.raftEvents.reset();
      this.shelterGroup.visible = true;
      this.raidGroup.visible = false;
      this.oceanMat.uniforms.uShowRaftFoam.value = 1;
      this.oceanMat.uniforms.uStyle.value = this.shelterSeaStyle;
      const landingStorm =
        this.debugSeaStorm !== null ? THREE.MathUtils.clamp(this.debugSeaStorm, 0, 1) : 0;
      const landingRain = landingStorm > 0.2 ? landingStorm * 0.78 : 0;
      const landingFlash = Math.min(1, Math.max(0, this.debugSeaFlash ?? 0));
      const landingTimeSec =
        (this.debugSeaPhase ?? 0.77) * TIME_CONFIG.dayLengthGameSeconds;
      const landingCycle = sampleDayCycle(landingTimeSec, landingStorm, this.dayCycle);
      this.applySkyAndOceanAtmosphere(landingCycle, landingStorm, landingRain, landingFlash);
      this.fog.density = 0.0032 + landingStorm * 0.006;
      this.pools.stepEffects(dt, 0, 0, landingRain, false);
      this.cameraFollowReady = false;
      this.camera.position.set(Math.sin(this.animTime * 0.14) * 16, 19, 21);
      this.camera.lookAt(0, 0.5, 0);
      if (this.renderer && !this.contextLost) {
        this.renderer.render(this.scene, this.camera);
        this.lastDrawCalls = this.renderer.info.render.calls;
        this.lastTriangles = this.renderer.info.render.triangles;
      }
      return;
    }

    this.raftEvents.observe(snap, dt);
    const inRaid = snap.mode === 'SEA_RAID' && snap.raid !== null;
    const visit = !inRaid && this.lodge?.active ? this.lodge : undefined;
    if (!visit && this.camera.near !== 0.5) {
      this.camera.near = 0.5;
      this.camera.updateProjectionMatrix();
    }
    this.shelterGroup.visible = !inRaid;
    this.raidGroup.visible = inRaid;
    if (inRaid) {
      this.lightningBolt.visible = false;
      this.lightningPillar.visible = false;
      this.lightningLight.intensity = 0;
    } else {
      this.updateShatterFx(snap);
      this.updateLightningFx(snap, dt);
    }
    this.oceanMat.uniforms.uShowRaftFoam.value = inRaid ? 0 : 1;
    this.oceanMat.uniforms.uStyle.value = inRaid ? 1 : this.shelterSeaStyle;

    let targetStorm: number;
    let targetRain: number;
    if (this.debugSeaStorm !== null) {
      targetStorm = THREE.MathUtils.clamp(this.debugSeaStorm, 0, 1);
      targetRain = targetStorm > 0.2 ? targetStorm * 0.78 : 0;
      this.smoothedStorm = targetStorm;
      this.smoothedRain = targetRain;
    } else {
      if (inRaid && snap.raid) {
        targetStorm = snap.raid.stormIntensity;
        targetRain =
          snap.raid.weatherPhase === 'STORM_ACTIVE'
            ? 0.72
            : snap.raid.weatherPhase === 'STORM_WARNING'
              ? 0.24
              : 0;
      } else {
        targetStorm =
          snap.shelter.weatherPhase === 'STORM_ACTIVE'
            ? 0.88
            : snap.shelter.weatherPhase === 'STORM_WARNING'
              ? 0.36
              : 0;
        targetRain =
          snap.shelter.weatherPhase === 'STORM_ACTIVE'
            ? 0.72
            : snap.shelter.weatherPhase === 'STORM_WARNING'
              ? 0.26
              : 0;
      }
      const blend = 1 - Math.exp(-dt * 0.55);
      this.smoothedStorm += (targetStorm - this.smoothedStorm) * blend;
      this.smoothedRain += (targetRain - this.smoothedRain) * blend;
    }

    if (this.smoothedStorm > 0.55) {
      this.nextAmbientLightningSec -= dt;
      if (this.nextAmbientLightningSec <= 0) {
        this.ambientLightningFlash = 0.85;
        this.nextAmbientLightningSec = 8 + Math.random() * 6;
      }
    } else {
      this.nextAmbientLightningSec = Math.min(this.nextAmbientLightningSec, 7.5);
    }
    if (this.ambientLightningFlash > 0) {
      this.ambientLightningFlash = Math.max(0, this.ambientLightningFlash - dt * 2.4);
    }
    const flash = Math.min(
      1,
      Math.max(this.lightningLife, this.ambientLightningFlash, this.debugSeaFlash ?? 0)
    );

    const storm = this.smoothedStorm;
    const effectiveWorldTimeSec =
      visit ? (visit.dusk ? 0.768 : 0.47) * TIME_CONFIG.dayLengthGameSeconds :
      this.debugSeaPhase !== null
        ? this.debugSeaPhase * TIME_CONFIG.dayLengthGameSeconds
        : snap.raid
          ? snap.raid.worldTimeSec
          : snap.shelter.worldTimeSec;
    const cycle = sampleDayCycle(effectiveWorldTimeSec, storm, this.dayCycle);
    const daylight = cycle.daylight;
    this.daylight = daylight;

    this.applySkyAndOceanAtmosphere(cycle, storm, this.smoothedRain, flash);
    if (!inRaid) {
      const cutter=this.anchorage.cutter;
      cutter.position.y=0.085*Math.sin(this.animTime*1.13);
      cutter.rotation.z=0.049*Math.sin(this.animTime*0.917);
      cutter.rotation.x=0.046*Math.cos(this.animTime*0.8);
      const core = snap.shelter.buildings.find(b=>b.kind==='camp_core' && b.hp>0 && (b.constructionSec??0)<=0);
      if (core) {
        const x=(core.gx+0.5)*RAFT_GRID_CONFIG.tileSizeMeters;
        const z=(core.gz+0.5)*RAFT_GRID_CONFIG.tileSizeMeters;
        this.porchLight.position.set(x,2.723,z+2.07);
        this.galleryLight.position.set(x-1.11,5.303,z+2.29);
      }
      const late = visit?.dusk;
      this.porchLight.intensity = core ? (late ? 8 : 1.6 + 6.4 * (1 - daylight)) : 0;
      this.galleryLight.intensity = core ? (late ? 7 : 1.5 + 5.5 * (1 - daylight)) : 0;
      // Gallery lighting only. The shared ocean continues to use the live shader,
      // and the next frame outside the visit restores the game day cycle.
      if (visit) {
        this.hemiLight.color.setHex(late ? 0x9bbbf7 : 0xfffcf8);
        this.hemiLight.groundColor.setHex(late ? 0x927686 : 0xc7c5ba);
        this.hemiLight.intensity = late ? 1.082 : 1.878;
        this.sunLight.color.setHex(late ? 0xffa182 : 0xffeac3);
        this.sunLight.intensity = late ? 1.166 : 2.435;
      }
      if (visit?.inside && this.renderer && !this.contextLost) {
        this.oceanMat.uniforms.uShowRaftFoam.value = 0;
        visit.drawRoom(dt);
        this.lastDrawCalls=this.renderer.info.render.calls;
        this.lastTriangles=this.renderer.info.render.triangles;
        return;
      }
    }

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
    if (inRaid && snap.raid) {
      const selfPlayer = snap.raid.players.find((p) => p.playerId === snap.youPlayerId);
      const aboardBoat = selfPlayer ? selfPlayer.aboardBoat !== false : true;
      const bx = aboardBoat ? selfPos.x : (selfPlayer?.boatX ?? selfPos.x);
      const bz = aboardBoat ? selfPos.z : (selfPlayer?.boatZ ?? selfPos.z);
      const bYaw = aboardBoat ? selfPos.facingAngle : (selfPlayer?.boatFacing ?? selfPos.facingAngle);
      this.oceanMat.uniforms.uBoatWake.value.set(bx, bz, Math.sin(bYaw), Math.cos(bYaw));
      this.oceanMat.uniforms.uBoatSpeed.value = aboardBoat ? this.smoothedSelfSpeed : 0;
    } else {
      this.oceanMat.uniforms.uBoatSpeed.value = 0;
    }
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
      const op = submerged || this.smoothedRain <= 0.04
        ? '0'
        : (0.22 + Math.min(0.2, this.smoothedRain * 0.2)).toFixed(3);
      if (op !== this.lastSkyRainOpacity) {
        this.lastSkyRainOpacity = op;
        this.skyRainEl.style.opacity = op;
      }
    }
    if (!submerged && this.smoothedRain > 0.05) {
      this.rainSplashTimer -= dt;
      if (this.rainSplashTimer <= 0) {
        this.rainSplashTimer = (0.18 + Math.random() * 0.14) / Math.max(0.25, this.smoothedRain);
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

    const alpha = interpolator.getAlpha();

    this.updateDamageNumbers(snap);
    this.damageNumbers.update(dt, (x, y, z) => this.worldToScreen(x, y, z));

    this.attackPool.beginFrame();
    if (inRaid && snap.raid) {
      this.syncRaidScene(snap, interpolator, alpha, selfPos);
    } else {
      this.updateContactShadows(snap);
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
      this.adjacencyPreview.update(this.animTime);
      this.utilityPreview.update(this.animTime);
      this.syncLanternHalos(snap, daylight, storm);
      const def = snap.shelter.defense;
      if (def) {
        this.pools.syncShelterDefense(def, dt, this.animTime);
        this.attackRendering.pushDefenseShots(def);
        this.attackRendering.syncEnemyAttackCues(def);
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
      submerged ? 0 : this.smoothedRain,
      inRaid,
      this.camera.position
    );

    this.hitFlash.sweepDetached();
    let camPose: { x: number; y: number; z: number } = interpolator.getPredictedSelfPos();
    let zoomMul = 1;
    if (inRaid) {
      if (this.cameraFocus.engaged) this.cameraFocus.reset();
    } else if (this.cameraFocus.engaged) {
      camPose = this.cameraFocus.apply(camPose, dt, this.focusPose);
      zoomMul = this.cameraFocus.zoomMul;
      const pulse = this.cameraFocus.consumePulse(dt);
      if (pulse) {
        this.pools.spawnRing(pulse.x, 0.22, pulse.z, pulse.color, 2.6, 0.9);
        this.pools.spawnRing(pulse.x, 0.2, pulse.z, 0xffffff, 1.6, 0.6);
      }
    }
    if (visit) {
      const site=this.lodgeSite(snap.shelter);
      if(site) visit.update(site);
      const view=visit.frame(dt);
      this.camera.position.copy(view.position);
      this.camera.quaternion.copy(view.quaternion);
      this.camera.fov=view.fov;
      this.camera.near=view.near;
      this.camera.updateProjectionMatrix();
    } else {
      cameraRig.updateCameraRig(this, camPose, inRaid, dt, zoomMul);
      if (!inRaid && !this.cameraFocus.engaged) this.shelterCamera.apply(this.camera, this.cameraLook);
    }
    this.updateShipHealthBars(snap, inRaid);
    this.updateWorldLabels(snap, inRaid);
    if (!inRaid) this.emitPowerFx(snap);

    this.attackPool.stepEffects(dt);
    this.attackPool.endFrame();

    if (this.renderer && !this.contextLost) {
      this.syncStaticShadows(inRaid);
      // Batched building parts need this frame's world matrices before the draw, so update the
      // graph once here and keep render() from walking all ~2k nodes a second time.
      this.scene.updateMatrixWorld();
      this.camera.updateMatrixWorld();
      this.batchRoots.length = 0;
      for (const entry of this.buildingMeshes.values()) this.batchRoots.push(entry.mesh);
      // A frame that re-renders the cached shadow map needs off-screen casters too.
      this.partBatcher.sync(this.batchRoots, this.sunLight.shadow.needsUpdate ? null : this.camera);
      this.scene.matrixWorldAutoUpdate = false;
      const tone = this.renderer.toneMapping;
      try {
        if (visit) {
          this.rimLight.color.setHex(visit.dusk ? 0xff9655 : 0xffefd3);
          this.rimLight.intensity = visit.dusk ? 1.051 : 1.35;
          this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        }
        this.renderer.render(this.scene, this.camera);
      } finally {
        this.renderer.toneMapping = tone;
        if (visit) {
          this.rimLight.color.setHex(0x8fe3ff);
          this.rimLight.intensity = 0.32;
        }
        this.scene.matrixWorldAutoUpdate = true;
      }
      this.lastDrawCalls = this.renderer.info.render.calls;
      this.lastTriangles = this.renderer.info.render.triangles;
    }
  }

  // Only rigid parts contribute to the cached shadow map. Camera movement, fish and
  // machinery don't require an extra pass.
  //
  // Shadows follow the player's quality mode only. Flipping castShadow / shadowMap.enabled
  // changes the lights state, which recompiles every lit material: doing that on every raid
  // transition, on the first placed building, or each time auto quality toggled low detail
  // caused a visible hitch, and the hitch itself could re-trigger the auto-quality toggle.
  // The map is cached (autoUpdate = false), so keeping it on costs nothing until the layout changes.
  private syncStaticShadows(inRaid: boolean): void {
    if (!this.renderer) return;
    const enabled = this.qualityMode === 'hd';
    if (this.sunLight.castShadow !== enabled || this.renderer.shadowMap.enabled !== enabled) {
      this.sunLight.castShadow = this.renderer.shadowMap.enabled = enabled;
      this.shadowLayout = Number.NaN;
    }
    if (!enabled || inRaid) return;
    const layout = shelterShadowSignature(this.buildingMeshes.values(), this.wallMeshes.values());
    if (this.shadowLayout !== layout) {
      this.shadowLayout = layout;
      this.sunLight.shadow.needsUpdate = true;
    }
  }

  private applySkyAndOceanAtmosphere(
    cycle: DayCycleSample,
    storm: number,
    rain: number,
    flash: number
  ): void {
    // Sun arcs smoothly in front of the three-quarter camera: low golden disc just above
    // the left-center horizon at dusk/dawn rising to ~25 deg at noon.
    const noonBell = Math.max(
      0,
      Math.sin(Math.max(0, Math.min(1, (cycle.phase - 0.16) / 0.68)) * Math.PI)
    );
    const sunElev = 0.032 + Math.pow(noonBell, 2.3) * 0.39;
    const sunAzimuth = -0.36 + (0.77 - cycle.phase) * 0.48;
    this.tmpSunDir.set(Math.sin(sunAzimuth), sunElev, -Math.cos(sunAzimuth)).normalize();

    this.oceanMat.uniforms.uDaylight.value = cycle.daylight;
    this.oceanMat.uniforms.uStormFactor.value = storm;
    this.oceanMat.uniforms.uTint.value.copy(cycle.waterTint);
    this.oceanMat.uniforms.uNight.value = cycle.night;
    this.oceanMat.uniforms.uSunDir.value.copy(this.tmpSunDir);
    this.oceanMat.uniforms.uSunColor.value.copy(cycle.sun);
    this.oceanMat.uniforms.uSkyTop.value.copy(cycle.skyTop);
    this.oceanMat.uniforms.uSkyHorizon.value.copy(cycle.skyHorizon);
    this.oceanMat.uniforms.uLightningFlash.value = flash;
    this.oceanMat.uniforms.uRainFactor.value = rain;

    this.skyMat.uniforms.uSunDir.value.copy(this.tmpSunDir);
    this.skyMat.uniforms.uSunColor.value.copy(cycle.sun);
    this.skyMat.uniforms.uTopColor.value.copy(cycle.skyTop);
    this.skyMat.uniforms.uHorizonColor.value.copy(cycle.skyHorizon);
    this.skyMat.uniforms.uStormFactor.value = storm;
    this.skyMat.uniforms.uNight.value = cycle.night;
    this.skyMat.uniforms.uLightningFlash.value = flash;

    const cloudMat = this.cloudMesh.material as THREE.MeshBasicMaterial;
    cloudMat.color.copy(cycle.skyHorizon).lerp(cycle.skyTop, 0.35 + storm * 0.35);
    if (flash > 0.01) {
      this.tmpColor.setRGB(0.84, 0.9, 0.98);
      cloudMat.color.lerp(this.tmpColor, flash * 0.72);
    }

    this.tmpColor.copy(cycle.sky);
    if (flash > 0.01) {
      this.tmpColor.lerp(this.tmpFlashSky.setRGB(0.66, 0.74, 0.86), flash * 0.48);
    }
    (this.scene.background as THREE.Color).copy(this.tmpColor);
    this.fog.color.copy(this.tmpColor);

    this.sunLight.color.copy(cycle.sun);
    this.sunLight.intensity = cycle.sunIntensity;
    this.hemiLight.color.copy(cycle.hemiSky);
    this.hemiLight.groundColor.copy(cycle.hemiGround);
    this.hemiLight.intensity = cycle.hemiIntensity + flash * 0.85;
  }

  /**
   * Floating hull-durability bars for the player boat and every pirate boat, projected from
   * world space each frame. Values come from the authoritative boatHp/boatMaxHp fields.
   */
  private updateShipHealthBars(snap: AuthoritativeWorldSnapshot | null, inRaid: boolean): void {
    worldOverlay.updateShipHealthBars(this, snap, inRaid);
  }

  /**
   * Deck cell under the pointer while a facility is being placed or relocated. The combo preview
   * (rings, beams and projected labels) is derived from it every frame; `null` clears it.
   */
  public setAdjacencyHover(gx: number | null, gz: number | null): void {
    if (gx === null || gz === null) {
      this.adjacencyHover = null;
      return;
    }
    if (this.adjacencyHover && this.adjacencyHover.gx === gx && this.adjacencyHover.gz === gz) return;
    this.adjacencyHover = { gx, gz };
  }

  /**
   * Snapshot-diffed combat events: hits start the flash/knockback on the target model, kills
   * get a small pop. Turret volleys are audio-only (their projectile models already render).
   */
  public applyCombatEvents(events: readonly CombatEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'hit' && ev.targetKey) {
        const strength = 0.6 + Math.min(1, (ev.amount ?? 10) / 40);
        this.hitReact.hit(ev.targetKey, ev.x, ev.z, ev.fromX ?? ev.x, ev.fromZ ?? ev.z - 1, strength);
      } else if (ev.type === 'kill') {
        const y = ev.targetKey?.startsWith('fish:') ? 0.55 : 0.4;
        this.pools.spawnBurst(ev.x, y, ev.z, 0xffffff, ev.big ? 14 : 8, ev.big ? 1.3 : 1);
        this.pools.spawnRing(ev.x, 0.16, ev.z, ev.big ? 0xfde047 : 0xe0f2fe, ev.big ? 3.4 : 2.2, ev.big ? 0.55 : 0.4);
      }
    }
  }

  /** Glides the shelter camera onto a world point (alert bar); pulse rings use `color`. */
  public focusCameraOn(x: number, z: number, color?: number): void {
    this.cameraFocus.focusOn(x, z, color);
  }

  /** Eases the camera back onto the captain. */
  public releaseCameraFocus(): void {
    this.cameraFocus.release();
  }

  public isCameraFocused(): boolean {
    return this.cameraFocus.active;
  }

  /** Hides projected world labels while a HUD drawer would cover them. */
  public setFloatingLabelsVisible(visible: boolean): void {
    worldOverlay.setFloatingLabelsVisible(this, visible);
  }

  /** Shows the circular attack range of a selected defence facility. */
  public showBuildingAttackRange(kind: string, level: number, gx: number, gz: number): void {
    shelterRenderer.showBuildingAttackRange(this, kind, level, gx, gz);
  }

  public projectWorld(x: number, y: number, z: number): { x: number; y: number } | null {
    return worldOverlay.projectWorld(this, x, y, z);
  }

  public clearBuildingAttackRange(): void {
    shelterRenderer.clearBuildingAttackRange(this);
  }

  public comboEffectText(rule: string, bonus: number): string {
    return worldOverlay.comboEffectText(this, rule, bonus);
  }

  /** Projected world labels: adjacency combos, burning facilities, capturable pirates. */
  private updateWorldLabels(snap: AuthoritativeWorldSnapshot, inRaid: boolean): void {
    worldOverlay.updateWorldLabels(this, snap, inRaid);
  }

  /** Burning-facility sparks and overload arcs, throttled per facility. */
  private emitPowerFx(snap: AuthoritativeWorldSnapshot): void {
    fxManager.emitPowerFx(this, snap);
  }

  private updateShatterFx(snap: AuthoritativeWorldSnapshot): void {
    fxManager.updateShatterFx(this, snap);
  }

  private updateLightningFx(snap: AuthoritativeWorldSnapshot, dt: number): void {
    fxManager.updateLightningFx(this, snap, dt);
  }

  public ensureSharkActor(uid: string): THREE.Group {
    return raidRenderer.ensureSharkActor(this, uid);
  }

  public ensurePlayerActor(
    playerId: string,
    avatar: 'orange_diver' | 'cyan_ranger' | 'lime_tinker',
    isTeammate: boolean,
    parent: THREE.Group
  ) {
    return shelterRenderer.ensurePlayerActor(this, playerId, avatar, isTeammate, parent);
  }

  private syncHostileFishModels(def: ShelterState['defense'], dt: number): void {
    shelterRenderer.syncHostileFishModels(this, def, dt);
  }

  private syncMicroWeather(def: ShelterState['defense']): void {
    shelterRenderer.syncMicroWeather(this, def);
  }

  public syncNpcActors(activeEventId: string | null, dt: number, shelter: ShelterState): void {
    shelterRenderer.syncNpcActors(this, activeEventId, dt, shelter);
  }

  public getNpcPosition(id: NpcId): { x: number; z: number } {
    return shelterRenderer.getNpcPosition(this, id);
  }

  public syncUtilityLinks(
    shelter: ShelterState,
    wireMode: boolean,
    selectedSourceUid: string | null
  ): void {
    shelterRenderer.syncUtilityLinks(this, shelter, wireMode, selectedSourceUid);
  }

  /** Crit when a boat ram just landed next to the victim, otherwise a normal hit. */
  public classifyRaidHit(
    raid: { players: ReadonlyArray<{ x: number; z: number; boatRamCooldownSec?: number }> },
    x: number,
    z: number
  ): DamageNumberKind {
    return raidRenderer.classifyRaidHit(this, raid, x, z);
  }

  /** Pooled damage numbers, driven by the HP deltas between two snapshots. */
  private updateDamageNumbers(snap: AuthoritativeWorldSnapshot): void {
    fxManager.updateDamageNumbers(this, snap);
  }

  /** Soft contact shadows under everything that stands on (or floats beside) the raft. */
  private updateContactShadows(snap: AuthoritativeWorldSnapshot): void {
    fxManager.updateContactShadows(this, snap);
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
    this.farView = this.zoomFactor * this.shelterCamera.zoom > 1.3;
    this.oxygenFocus = this.qualityMode === 'hd'
      ? chooseOxygenFocus(snap.shelter.buildings, this.cameraFocus.engaged ? this.cameraLook : this.shelterCamera.target,
          RAFT_GRID_CONFIG.tileSizeMeters, this.zoomFactor * this.shelterCamera.zoom, this.oxygenFocus)
      : undefined;
    shelterRenderer.syncShelterScene(
      this,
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
  }

  /** Frees the merged geometry of a wall model (materials/textures are shared by the kit). */
  public disposeWallGroup(group: THREE.Object3D): void {
    shelterRenderer.disposeWallGroup(this, group);
  }

  /**
   * Modular walls: one detailed model per placed wall, oriented by its facing side.
   * Floating water obstacles bob on the swell; all walls shake and spark while being chewed.
   */
  public syncWalls(shelter: ShelterState): void {
    shelterRenderer.syncWalls(this, shelter);
  }

  /**
   * Combo preview for the current placement session: a ring on every legal cell that would
   * trigger a rule, plus beams / partner rings for the hovered cell. The per-cell evaluation is
   * cached behind a signature so a static base costs nothing per frame.
   */
  public syncAdjacencyPreview(
    snap: AuthoritativeWorldSnapshot,
    spots: ReadonlyArray<{ gx: number; gz: number }>,
    kind: BuildingKind,
    level: 1 | 2 | 3,
    ignoreUid: string | null
  ): void {
    shelterRenderer.syncAdjacencyPreview(this, snap, spots, kind, level, ignoreUid);
  }

  public clearAdjacencyPreview(): void {
    shelterRenderer.clearAdjacencyPreview(this);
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
    shelterRenderer.setWallGhost(this, kind, gx, gz, side, valid);
  }

  private syncRaidScene(
    snap: AuthoritativeWorldSnapshot,
    interpolator: SnapshotInterpolator,
    alpha: number,
    selfPos: { x: number; y: number; z: number; facingAngle: number }
  ): void {
    raidRenderer.syncRaidScene(this, snap, interpolator, alpha, selfPos);
  }

  private createHaloTexture(): THREE.CanvasTexture | null {
    return fxManager.createHaloTexture(this);
  }

  private syncLanternHalos(snap: AuthoritativeWorldSnapshot, daylight: number, storm: number): void {
    fxManager.syncLanternHalos(this, snap, daylight, storm);
  }

  public createConstructionFrame(kind: BuildingKind): THREE.Group {
    return shelterRenderer.createConstructionFrame(this, kind);
  }

  public createPoiMesh(kind: SeaPoiKind): { group: THREE.Group; ring: THREE.Mesh; beam: THREE.Mesh } {
    return raidRenderer.createPoiMesh(this, kind);
  }

  public syncSeaPois(raid: SeaRaidSnapshot): void {
    raidRenderer.syncSeaPois(this, raid);
  }

  public syncSonarRing(
    selfPlayer: SeaRaidSnapshot['players'][number] | undefined,
    selfPos: { x: number; y: number; z: number }
  ): void {
    raidRenderer.syncSonarRing(this, selfPlayer, selfPos);
  }

  public syncRaidPings(raid: SeaRaidSnapshot): void {
    raidRenderer.syncRaidPings(this, raid);
  }

  public dispose(): void {
    this.lodge?.close();
    this.anchorage.sea.traverse(obj => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose();
    });
    this.disposeObject3D(this.anchorage.sea);
    this.isDisposed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    // Prototype models outlive every instance, so their buffers are released here.
    disposeNpcPrototypes(this.kit);
    disposeEntityPrototypes(this.kit);
    for (const [, entry] of this.buildingMeshes) {
      this.shelterGroup.remove(entry.mesh);
      this.disposeObject3D(entry.mesh);
    }
    this.buildingMeshes.clear();
    this.turretThrow.clear();
    for (const actor of this.adjacencyFx.values()) {
      this.shelterGroup.remove(actor.group);
      this.disposeObject3D(actor.group);
    }
    this.adjacencyFx.clear();
    for (const actor of this.captiveActors.values()) {
      this.shelterGroup.remove(actor.group);
      actor.texture?.dispose();
      (actor.bubble.material as THREE.SpriteMaterial).dispose();
      this.disposeObject3D(actor.group);
    }
    this.captiveActors.clear();
    for (const raft of this.captiveRafts.values()) {
      this.shelterGroup.remove(raft);
      this.disposeObject3D(raft);
    }
    this.captiveRafts.clear();
    if (this.focusMarker) {
      this.shelterGroup.remove(this.focusMarker);
      this.disposeObject3D(this.focusMarker);
      this.focusMarker = null;
    }
    for (const [, entry] of this.wallMeshes) {
      this.shelterGroup.remove(entry.mesh);
      this.disposeWallGroup(entry.mesh);
    }
    this.wallMeshes.clear();
    shelterRenderer.disposeWallBatches(this);
    if (this.ghostWallMesh) {
      this.shelterGroup.remove(this.ghostWallMesh);
      this.disposeWallGroup(this.ghostWallMesh);
      this.ghostWallMesh = null;
      this.ghostWallKind = null;
    }
    disposeSceneryPrototypes(this.kit);
    this.pools.fishSchool.dispose();
    this.pondSchool.dispose();
    this.modelLoader.dispose();
    disposeMeshBatchingMaterials(this.kit);
    for (const [, actor] of this.hostileFishActors) {
      this.shelterGroup.remove(actor.group);
    }
    this.hostileFishActors.clear();
    for (const [, group] of this.microWeatherActors) {
      this.shelterGroup.remove(group);
      this.disposeObject3D(group);
    }
    this.microWeatherActors.clear();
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
    this.damageNumbers?.clear();
    this.contactShadows?.dispose();
    this.adjacencyPreview.dispose();
    this.utilityPreview.dispose();
    this.hitFlashPrewarm.removeFromParent();
    this.hitFlashPrewarm.geometry.dispose();
    this.hitFlash.dispose();
    this.hitReact.clear();
    this.sonarRingMesh.geometry.dispose();
    this.sonarRingMat.dispose();
    this.haloWarmMat.dispose();
    this.haloCyanMat.dispose();
    this.haloFireMat.dispose();
    this.haloTexture?.dispose();
    this.haloTexture = null;
    this.scaffoldMat?.dispose();
    this.scaffoldMat = null;
    this.ghostWallMat.dispose();
    this.sunLight.shadow.dispose();
    this.partBatcher.dispose();
    this.attackPool.dispose();
    this.canvas.removeEventListener('webglcontextlost', this.boundOnContextLost, false);
    this.canvas.removeEventListener('webglcontextrestored', this.boundOnContextRestored, false);
    this.renderer?.dispose();
  }
}
