import * as THREE from 'three';
import { deckSurface, makeSurfaceTexture } from './marineMaterials.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RAFT_GRID_CONFIG, buildingCells } from '../../shared/config/buildings.ts';
import { WALL_DEFS } from '../../shared/config/walls.ts';
import type {
  PlacedBuilding,
  ProjectileState,
  RaftTile,
  ShelterDefenseState,
  ShelterFishKind,
  RaftBarricadeState,
  RaftWallState,
  WorldLootNode
} from '../../shared/types.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import type { HitReactSample, HitReactState } from './hitReact.ts';
import { getItemIconTextureUrl } from '../ui/comicIcons.ts';
import { isHostileFishKind } from '../../shared/config/hostileFish.ts';

interface BurstParticle {
  scale?: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  color: number;
}

interface JunkPiece {
  mesh: THREE.InstancedMesh;
  index: number;
  x: number;
  z: number;
  rotY: number;
  phase: number;
}

/** Converts a geometry to non-indexed and bakes a flat per-vertex colour (comic palette). */
function coloredGeo(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const count = g.getAttribute('position').count;
  const color = new THREE.Color(hex);
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

const SHELTER_FISH_COLORS: Record<ShelterFishKind, number> = {
  darter: 0x67e8f9,
  mutant: 0x34d399,
  puffer: 0xfbbf24,
  armor: 0xf59e0b,
  shark: 0xdc2626,
  storm_eel: 0x60a5fa,
  fog_angler: 0xa78bfa,
  chainsaw_sawfish: 0x64748b,
  mine_puffer: 0xef4444,
  acid_archerfish: 0x84cc16,
  storm_manta: 0x7c3aed,
  vortex_swordfish: 0x22d3ee,
  frost_hail_whale: 0xbae6fd
};

/** Builds a vertex-coloured merged geometry from `[geometry, colour]` pairs. */
function mergedColored(parts: Array<[THREE.BufferGeometry, number]>): THREE.BufferGeometry | null {
  const geos = parts.map(([geo, hex]) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const colored = coloredGeo(g, hex);
    if (g !== geo) geo.dispose();
    return colored;
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  return merged;
}

/**
 * InstancedMesh batch renderers & object pools in comic cel-shaded style:
 * - Upper wood/rust deck tiles + Wooden perimeter guardrails + Underneath tied plastic barrels
 * - Floating sea loot collectibles + Projectile effects + Storm rain + Splash bursts
 */
/** Procedural Minecraft-style crack overlays for damaged deck plates. */
function makeDeckCrackTexture(stage: 1 | 2 | 3): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = 'rgba(28, 22, 16, 0.82)';
  ctx.lineCap = 'round';
  const branches = stage === 1 ? 2 : stage === 2 ? 4 : 6;
  let seed = 17 + stage * 31;
  const rand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  for (let i = 0; i < branches; i++) {
    let x = rand() * size;
    let y = rand() * size;
    ctx.lineWidth = stage === 1 ? 2 : 2.6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const segments = 2 + stage * 2;
    for (let s = 0; s < segments; s++) {
      x += (rand() - 0.5) * (18 + stage * 9);
      y += (rand() - 0.5) * (18 + stage * 9);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** One splinter of a shattered deck tile / wall, simulated on the CPU and drawn instanced. */
interface ShatterPiece {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  vx: number;
  vy: number;
  vz: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  size: number;
  life: number;
  color: number;
}

const SHATTER_CAPACITY = 96;

/** Deterministic 0..1 hash of a deck cell (plus a salt) for stable scatter. */
export function cellHash(gx: number, gz: number, salt: number): number {
  return Math.abs(Math.sin(gx * 127.1 + gz * 311.7 + salt) * 43758.5453) % 1;
}

/**
 * Stable deck look per 2x2 region: a whole block of four tiles shares one salvaged material,
 * so the raft reads as platforms patched together out of big pieces instead of per-tile
 * noise. A checkerboard bias keeps neighbouring regions from repeating.
 */
export function deckRegionIndex(gx: number, gz: number): number {
  const rx = Math.floor(gx / 2);
  const rz = Math.floor(gz / 2);
  const h = Math.abs(Math.sin(rx * 269.5 + rz * 183.3) * 43758.5453) % 1;
  const even = ((rx + rz) & 1) === 0;
  return even ? (h < 0.5 ? 0 : 2) : h < 0.5 ? 1 : 3;
}

/** Chalk and paint scribbles survivors left on the deck (tallies and an arrow). */
function makeDeckGraffitiTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 7;
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.moveTo(22 + i * 14, 24);
      ctx.lineTo(20 + i * 14, 60);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(14, 52);
    ctx.lineTo(76, 32);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.94)';
    ctx.beginPath();
    ctx.moveTo(28, 104);
    ctx.lineTo(98, 90);
    ctx.moveTo(80, 76);
    ctx.lineTo(100, 90);
    ctx.lineTo(84, 108);
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class InstancedPools {
  public readonly shelterTilesMesh: THREE.InstancedMesh;
  /** Extra deck looks (driftwood, scrap patchwork, lashed logs) so the raft is not one repeated tile. */
  public readonly shelterTileVariants: THREE.InstancedMesh[] = [];
  public readonly shelterRailsMesh: THREE.InstancedMesh;
  public readonly shelterBarrelsMesh: THREE.InstancedMesh;
  public readonly expandHintsMesh: THREE.InstancedMesh;
  public readonly lootNodesMesh: THREE.InstancedMesh;
  public readonly lootIconGroup = new THREE.Group();
  private lootIconMeshes = new Map<string, { mesh: THREE.InstancedMesh }>();
  private lootIconTextures = new Map<string, THREE.Texture>();
  public readonly projectilesMesh: THREE.InstancedMesh;
  /**
   * Set by SceneRenderer once an AttackModelPool draws the projectile heads (weapon shots,
   * pirate shells, turret stones/gusts, enemy spit). The pools then keep only the trails,
   * tesla sparks and impact FX so nothing is drawn twice.
   */
  public attackModelsActive = false;
  public readonly rainMesh: THREE.InstancedMesh;
  public readonly burstMesh: THREE.InstancedMesh;
  /** Pooled splinters of shattered deck tiles and walls. */
  public readonly shatterMesh: THREE.InstancedMesh;
  /** Extra scrap/wasteland dressing around the raft (bollards, patches, floating junk). */
  public readonly shelterAmbientGroup = new THREE.Group();

  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private lastTileTopologyKey = '';
  private particles: BurstParticle[] = [];
  private shatterPieces: ShatterPiece[] = [];
  private prevActiveShatter = 0;
  private rainDrops: Array<{
    x: number;
    y: number;
    z: number;
    spd: number;
    size: number;
    wind: number;
    sway: number;
  }> = [];
  private rainClusters: Array<{ x: number; z: number }> = [];
  private rainWindTime = 0;
  private rainAnchorSet = false;
  private lastRainAnchorX = 0;
  private lastRainAnchorZ = 0;
  private rainDirection = new THREE.Vector3(0, -1, 0);
  private readonly rainUp = new THREE.Vector3(0, 1, 0);
  private ambientTime = 0;
  private barrelBases: Array<{ x: number; z: number; phase: number }> = [];
  private junkPieces: JunkPiece[] = [];
  private bollardMesh: THREE.InstancedMesh;
  private patchMesh: THREE.InstancedMesh;
  private tireMesh: THREE.InstancedMesh;
  private buoyMesh: THREE.InstancedMesh;
  private debrisMesh: THREE.InstancedMesh;
  private crateMesh: THREE.InstancedMesh;
  private tier2Mesh: THREE.InstancedMesh;
  private tier3Mesh: THREE.InstancedMesh;
  private tierBumperMesh: THREE.InstancedMesh;
  private ironPatchMesh: THREE.InstancedMesh;
  private woodPatchMesh: THREE.InstancedMesh;
  private deckCrackMeshes: THREE.InstancedMesh[] = [];
  /** Random deck dressing: patches, graffiti, holes and rope lashings. */
  private deckPatchScatterMesh: THREE.InstancedMesh;
  private deckGraffitiMesh: THREE.InstancedMesh;
  private deckHoleMesh: THREE.InstancedMesh;
  private deckRopeMesh: THREE.InstancedMesh;
  public readonly projectileTrailMesh: THREE.InstancedMesh;
  public readonly ringMesh: THREE.InstancedMesh;
  public readonly buildHintsMesh: THREE.InstancedMesh;
  public readonly barricadeMesh: THREE.InstancedMesh;
  public readonly shelterFishMesh: THREE.InstancedMesh;
  public readonly shelterTracerMesh: THREE.InstancedMesh;
  public readonly shelterStoneMesh: THREE.InstancedMesh;
  private fishRender = new Map<string, { x: number; z: number; angle: number; biteFlash: number; kind: ShelterFishKind }>();
  private lastProjectiles = new Map<string, { x: number; y: number; z: number; color: number }>();
  private rings: Array<{ x: number; y: number; z: number; r1: number; life: number; maxLife: number; color: number }> = [];
  private lastShelterTilesSig = '';
  /** In-flight stones we have already seen, so muzzle/impact FX fire exactly once each. */
  private shotState = new Map<
    number,
    { toX: number; toY: number; toZ: number; hostile: boolean; level: number; impacted: boolean }
  >();
  private lastBarricadesSig = '';
  private lastBuildHintsSig = '';
  private prevActiveBursts = 0;
  private prevActiveRain = 0;
  private ambientBobAccum = 0;
  private readonly textureLoader = new THREE.TextureLoader();
  private readonly lootIconGeo = new THREE.PlaneGeometry(1.45, 1.45);
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpSeen = new Set<string>();
  private readonly tmpDirtyMeshes = new Set<THREE.InstancedMesh>();

  /** Creates one drop. One third falls uniformly, the rest belong to loose local clusters. */
  private makeRainDrop(index: number, initial = false): {
    x: number;
    y: number;
    z: number;
    spd: number;
    size: number;
    wind: number;
    sway: number;
  } {
    let x = (Math.random() - 0.5) * 54;
    let z = (Math.random() - 0.5) * 54;
    if (index % 3 !== 0 && this.rainClusters.length > 0) {
      const c = this.rainClusters[index % this.rainClusters.length];
      // Sum of randoms gives a soft-edged cluster rather than a hard ring.
      x = c.x + (Math.random() + Math.random() + Math.random() - 1.5) * 5.5;
      z = c.z + (Math.random() + Math.random() + Math.random() - 1.5) * 5.5;
    }
    return {
      x,
      y: initial ? Math.random() * 24 : 18 + Math.random() * 10,
      z,
      spd: 10 + Math.random() * 11,
      size: 0.55 + Math.random() * 0.5,
      wind: 0.55 + Math.random() * 0.9,
      sway: Math.random() * Math.PI * 2
    };
  }

  /** Enemy hit reaction shared with the renderer (flash + knockback for the fish blobs). */
  public hitReact: HitReactState | null = null;
  private readonly hitSample: HitReactSample = { flash: 0, offX: 0, offZ: 0, punch: 0 };
  private readonly hitWhite = new THREE.Color(0xffffff);

  constructor(kit: MaterialKit) {
    const tileSize = RAFT_GRID_CONFIG.tileSizeMeters - 0.08;

    // 1. Raft deck tiles: painted teal planks with cream/red accents, like the reference's
    // hand-drawn floating junk-town rafts.
    const plankParts: Array<[THREE.BufferGeometry, number]> = [];
    const base = new THREE.BoxGeometry(tileSize, 0.2, tileSize);
    base.translate(0, -0.08, 0);
    plankParts.push([base, 0x4f8278]);
    const plankCount = 6;
    for (let i = 0; i < plankCount; i++) {
      const depth = tileSize / plankCount - 0.028;
      const plankZ = -tileSize / 2 + (i + 0.5) * (tileSize / plankCount);
      const plank = new THREE.BoxGeometry(tileSize * 0.995, 0.095, depth);
      plank.translate(0, 0.125, plankZ);
      const tint =
        i % 4 === 0 ? 0x93cbbb : i % 4 === 1 ? 0xacdac8 : i % 4 === 2 ? 0x7fb8a7 : 0xe4d6b4;
      plankParts.push([plank, tint]);
      // Single grain groove per plank instead of a dark multiplying texture map.
      const grain = new THREE.BoxGeometry(tileSize * 0.8, 0.008, 0.014);
      grain.translate(0, 0.176, plankZ);
      plankParts.push([grain, 0x4b746a]);
    }
    for (const z of [-tileSize * 0.33, tileSize * 0.33]) {
      const rope = new THREE.CylinderGeometry(0.035, 0.035, tileSize * 0.99, 6);
      rope.rotateZ(Math.PI / 2);
      rope.translate(0, 0.19, z);
      plankParts.push([rope, 0x3e6b61]);
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const bolt = new THREE.CylinderGeometry(0.04, 0.045, 0.035, 5);
        bolt.translate(sx * (tileSize / 2 - 0.09), 0.185, sz * (tileSize / 2 - 0.09));
        plankParts.push([bolt, 0xf2c14e]);
      }
    }
    const tileGeo = mergedColored(plankParts) ?? new THREE.BoxGeometry(tileSize, 0.34, tileSize);
    const deckGrain = makeSurfaceTexture();
    const tileMat = deckSurface('paint', deckGrain);
    tileMat.addEventListener('dispose', () => deckGrain.dispose());
    this.shelterTilesMesh = new THREE.InstancedMesh(tileGeo, tileMat, 256);
    this.shelterTilesMesh.count = 0;
    this.shelterTilesMesh.frustumCulled = false;

    // 1c-1e. Three more deck looks so the raft reads as a hand-built junk raft instead of one
    // repeated tile: raw driftwood, a scrap patchwork plate and lashed logs. Every variant keeps
    // the walkable top surface at the same height as the painted plank tile.
    const deckTop = 0.1725;
    const variantSpecs: Array<Array<[THREE.BufferGeometry, number]>> = [];

    // Driftwood: uneven warm planks running along Z with nail heads at the corners.
    {
      const parts: Array<[THREE.BufferGeometry, number]> = [];
      const baseGeo = new THREE.BoxGeometry(tileSize, 0.2, tileSize);
      baseGeo.translate(0, -0.08, 0);
      parts.push([baseGeo, 0x6b4a2b]);
      const planks = 5;
      for (let i = 0; i < planks; i++) {
        const width = tileSize / planks - 0.04;
        const px = -tileSize / 2 + (i + 0.5) * (tileSize / planks);
        const len = tileSize * (0.84 + ((i * 37) % 5) * 0.03);
        const plank = new THREE.BoxGeometry(width, 0.095, len);
        plank.translate(px, 0.125, ((i * 13) % 5 - 2) * 0.035);
        parts.push([plank, i % 3 === 0 ? 0xc08a52 : i % 3 === 1 ? 0xa8703f : 0xd9a05b]);
        const grain = new THREE.BoxGeometry(0.014, 0.008, len * 0.76);
        grain.translate(px, deckTop + 0.004, 0);
        parts.push([grain, 0x7a5230]);
      }
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const nail = new THREE.CylinderGeometry(0.035, 0.035, 0.03, 6);
          nail.translate(sx * (tileSize / 2 - 0.12), deckTop + 0.012, sz * (tileSize / 2 - 0.12));
          parts.push([nail, 0x3b3f45]);
        }
      }
      variantSpecs.push(parts);
    }

    // Scrap patchwork: corrugated sheet on one half, planks on the other, rust + hazard stripe.
    {
      const parts: Array<[THREE.BufferGeometry, number]> = [];
      const baseGeo = new THREE.BoxGeometry(tileSize, 0.2, tileSize);
      baseGeo.translate(0, -0.08, 0);
      parts.push([baseGeo, 0x475569]);
      const sheet = new THREE.BoxGeometry(tileSize * 0.5, 0.09, tileSize * 0.96);
      sheet.translate(-tileSize * 0.25, 0.125, 0);
      parts.push([sheet, 0x94a3b8]);
      for (let i = 0; i < 6; i++) {
        const ridge = new THREE.BoxGeometry(0.05, 0.02, tileSize * 0.94);
        ridge.translate(-tileSize * 0.5 + (i + 0.5) * ((tileSize * 0.5) / 6), deckTop + 0.004, 0);
        parts.push([ridge, 0xcbd5e1]);
      }
      for (let i = 0; i < 3; i++) {
        const depth = tileSize / 3 - 0.03;
        const pz = -tileSize / 2 + (i + 0.5) * (tileSize / 3);
        const plank = new THREE.BoxGeometry(tileSize * 0.48, 0.095, depth);
        plank.translate(tileSize * 0.25, 0.125, pz);
        parts.push([plank, i === 1 ? 0xb45309 : 0xc08a52]);
      }
      const rust = new THREE.BoxGeometry(tileSize * 0.24, 0.012, tileSize * 0.3);
      rust.translate(-tileSize * 0.28, deckTop + 0.006, tileSize * 0.2);
      parts.push([rust, 0xb45309]);
      const hazard = new THREE.BoxGeometry(tileSize * 0.46, 0.014, 0.09);
      hazard.translate(tileSize * 0.25, deckTop + 0.006, -tileSize * 0.36);
      parts.push([hazard, 0xfacc15]);
      variantSpecs.push(parts);
    }

    // Lashed logs: five round logs bound by two rope bands.
    {
      const parts: Array<[THREE.BufferGeometry, number]> = [];
      const baseGeo = new THREE.BoxGeometry(tileSize, 0.2, tileSize);
      baseGeo.translate(0, -0.08, 0);
      parts.push([baseGeo, 0x5a3e22]);
      const logs = 5;
      const radius = tileSize / logs / 2 - 0.012;
      for (let i = 0; i < logs; i++) {
        const log = new THREE.CylinderGeometry(radius, radius, tileSize * 0.97, 8);
        log.rotateZ(Math.PI / 2);
        log.translate(0, deckTop - radius, -tileSize / 2 + (i + 0.5) * (tileSize / logs));
        parts.push([log, i % 2 === 0 ? 0xa8703f : 0x8a5a33]);
      }
      for (const x of [-tileSize * 0.3, tileSize * 0.3]) {
        const band = new THREE.BoxGeometry(0.11, 0.03, tileSize * 0.97);
        band.translate(x, deckTop + 0.006, 0);
        parts.push([band, 0xe2d6b4]);
      }
      variantSpecs.push(parts);
    }

    const finishes = ['planks', 'metal', 'deck'] as const;
    for (const [idx, parts] of variantSpecs.entries()) {
      const variantMat = deckSurface(finishes[idx], deckGrain);
      const geo = mergedColored(parts) ?? new THREE.BoxGeometry(tileSize, 0.34, tileSize);
      const mesh = new THREE.InstancedMesh(geo, variantMat, 256);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.shelterTileVariants.push(mesh);
    }

    // 1b. Perimeter wooden fence: posts + two rails + rope lashings (asset sheet construction).
    const railLength = RAFT_GRID_CONFIG.tileSizeMeters * 0.94;
    const railParts: Array<[THREE.BufferGeometry, number]> = [];
    for (const x of [-railLength / 2 + 0.05, railLength / 2 - 0.05]) {
      const post = new THREE.BoxGeometry(0.12, 0.62, 0.12);
      post.translate(x, 0.02, 0);
      railParts.push([post, 0x4b7f75]);
      const wrap = new THREE.TorusGeometry(0.085, 0.024, 4, 6);
      wrap.rotateX(Math.PI / 2);
      wrap.translate(x, 0.22, 0);
      railParts.push([wrap, 0xf2c14e]);
    }
    for (const y of [0.05, 0.24]) {
      const plank = new THREE.BoxGeometry(railLength, 0.11, 0.07);
      plank.translate(0, y, 0.02);
      railParts.push([plank, y < 0.1 ? 0x6fa599 : 0x9ed0c0]);
    }
    const railGeo = mergedColored(railParts) ?? new THREE.BoxGeometry(railLength, 0.36, 0.14);
    const railMat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient });
    this.shelterRailsMesh = new THREE.InstancedMesh(railGeo, railMat, 600);
    this.shelterRailsMesh.count = 0;
    this.shelterRailsMesh.frustumCulled = false;

    // 2. Colourful blue/yellow/red plastic float barrels beneath raft tiles (2 per tile).
    const barrelParts: Array<[THREE.BufferGeometry, number]> = [];
    const body = new THREE.CylinderGeometry(0.34, 0.34, 0.82, 8);
    body.rotateZ(Math.PI / 2);
    barrelParts.push([body, 0xffffff]);
    for (const x of [-0.22, 0.22]) {
      const band = new THREE.TorusGeometry(0.345, 0.045, 4, 8);
      band.rotateY(Math.PI / 2);
      band.translate(x, 0, 0);
      barrelParts.push([band, 0x555e66]);
    }
    const barrelGeo = mergedColored(barrelParts) ?? new THREE.CylinderGeometry(0.36, 0.36, 0.8, 10);
    const barrelMat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient });
    this.shelterBarrelsMesh = new THREE.InstancedMesh(barrelGeo, barrelMat, 512);
    this.shelterBarrelsMesh.count = 0;
    this.shelterBarrelsMesh.frustumCulled = false;

    // 3. Adjacent expansion ghost hints
    const hintGeo = new THREE.PlaneGeometry(tileSize * 0.9, tileSize * 0.9);
    hintGeo.rotateX(-Math.PI / 2);
    const hintMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide
    });
    this.expandHintsMesh = new THREE.InstancedMesh(hintGeo, hintMat, 256);
    this.expandHintsMesh.count = 0;
    this.expandHintsMesh.frustumCulled = false;

    // Green pads showing where the currently selected facility can be placed.
    const buildHintGeo = new THREE.PlaneGeometry(
      RAFT_GRID_CONFIG.tileSizeMeters * 0.82,
      RAFT_GRID_CONFIG.tileSizeMeters * 0.82
    );
    buildHintGeo.rotateX(-Math.PI / 2);
    const buildHintMat = new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.buildHintsMesh = new THREE.InstancedMesh(buildHintGeo, buildHintMat, 256);
    this.buildHintsMesh.count = 0;
    this.buildHintsMesh.frustumCulled = false;

    // Edge barricades: scrap-wood wall with steel plates, spikes and a hazard stripe.
    const wallParts: Array<[THREE.BufferGeometry, number]> = [];
    for (const sx of [-0.92, 0.92]) {
      const post = new THREE.BoxGeometry(0.14, 0.92, 0.16);
      post.translate(sx, 0.46, 0);
      wallParts.push([post, 0x6b4a2b]);
    }
    for (const [y, tint] of [[0.26, 0x9a6b3f], [0.46, 0x855a34], [0.66, 0x9a6b3f]] as const) {
      const plank = new THREE.BoxGeometry(1.9, 0.17, 0.13);
      plank.translate(0, y, 0);
      wallParts.push([plank, tint]);
    }
    const plate = new THREE.BoxGeometry(0.58, 0.5, 0.08);
    plate.translate(0, 0.45, 0.09);
    wallParts.push([plate, 0x7a8794]);
    const hazard = new THREE.BoxGeometry(1.72, 0.09, 0.03);
    hazard.translate(0, 0.76, 0.08);
    wallParts.push([hazard, 0xfacc15]);
    for (const sx of [-0.62, 0, 0.62]) {
      const spike = new THREE.ConeGeometry(0.09, 0.34, 4);
      spike.translate(sx, 1.03, 0);
      wallParts.push([spike, 0xb7c2cc]);
    }
    const wallGeo = mergedColored(wallParts)!;
    const wallMat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient });
    this.barricadeMesh = new THREE.InstancedMesh(wallGeo, wallMat, 64);
    this.barricadeMesh.count = 0;
    this.barricadeMesh.frustumCulled = false;
    this.shelterAmbientGroup.add(this.barricadeMesh);

    // 4. Sea loot collectibles (toon shaded beveled boxes/octahedra)
    const lootGeo = new THREE.BoxGeometry(1.05, 0.78, 1.05);
    const lootMat = new THREE.MeshToonMaterial({ gradientMap: kit.toonGradient });
    this.lootNodesMesh = new THREE.InstancedMesh(lootGeo, lootMat, 420);
    this.lootNodesMesh.count = 0;
    this.lootNodesMesh.frustumCulled = false;

    // 5. Harpoons & pirate projectiles
    const projGeo = new THREE.SphereGeometry(0.3, 8, 8);
    const projMat = new THREE.MeshBasicMaterial();
    this.projectilesMesh = new THREE.InstancedMesh(projGeo, projMat, 80);
    this.projectilesMesh.count = 0;
    this.projectilesMesh.frustumCulled = false;

    const trailGeo = new THREE.SphereGeometry(0.22, 6, 5);
    const trailMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.32 });
    this.projectileTrailMesh = new THREE.InstancedMesh(trailGeo, trailMat, 240);
    this.projectileTrailMesh.count = 0;
    this.projectileTrailMesh.frustumCulled = false;

    const ringGeo = new THREE.TorusGeometry(1, 0.06, 4, 20);
    ringGeo.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.8 });
    this.ringMesh = new THREE.InstancedMesh(ringGeo, ringMat, 32);
    this.ringMesh.count = 0;
    this.ringMesh.frustumCulled = false;

    // Shelter tower-defense: sculpted cartoon attacker fish (+Z forward) + physical projectiles.
    const fishParts: Array<[THREE.BufferGeometry, number]> = [];
    const fbody = new THREE.SphereGeometry(0.55, 10, 7);
    fbody.scale(0.54, 0.68, 1.52);
    fishParts.push([fbody, 0xffffff]);
    const fbelly = new THREE.SphereGeometry(0.42, 8, 6);
    fbelly.scale(0.42, 0.34, 1.24);
    fbelly.translate(0, -0.14, 0.02);
    fishParts.push([fbelly, 0xf1f5f9]);
    const ftailTop = new THREE.ConeGeometry(0.22, 0.62, 4);
    ftailTop.rotateX(-0.95);
    ftailTop.translate(0, 0.16, -0.98);
    fishParts.push([ftailTop, 0xcbd5e1]);
    const ftailBot = new THREE.ConeGeometry(0.16, 0.44, 4);
    ftailBot.rotateX(-2.2);
    ftailBot.translate(0, -0.14, -0.94);
    fishParts.push([ftailBot, 0xcbd5e1]);
    const fdorsal = new THREE.ConeGeometry(0.16, 0.44, 3);
    fdorsal.rotateX(-0.22);
    fdorsal.translate(0, 0.44, -0.08);
    fishParts.push([fdorsal, 0x94a3b8]);
    const ffinL = new THREE.ConeGeometry(0.12, 0.38, 3);
    ffinL.rotateZ(1.15);
    ffinL.translate(-0.38, -0.05, 0.12);
    fishParts.push([ffinL, 0x94a3b8]);
    const ffinR = new THREE.ConeGeometry(0.12, 0.38, 3);
    ffinR.rotateZ(-1.15);
    ffinR.translate(0.38, -0.05, 0.12);
    fishParts.push([ffinR, 0x94a3b8]);
    const fjaw = new THREE.BoxGeometry(0.26, 0.08, 0.24);
    fjaw.translate(0, -0.1, 0.68);
    fishParts.push([fjaw, 0xe2e8f0]);
    for (const sx of [-1, 1]) {
      const eye = new THREE.SphereGeometry(0.105, 6, 5);
      eye.translate(sx * 0.2, 0.15, 0.56);
      fishParts.push([eye, 0xffffff]);
      const pupil = new THREE.SphereGeometry(0.055, 5, 4);
      pupil.translate(sx * 0.21, 0.15, 0.64);
      fishParts.push([pupil, 0x111827]);
    }
    const fishGeo = mergedColored(fishParts)!;
    const fishMat = new THREE.MeshToonMaterial({
      vertexColors: true,
      gradientMap: kit.toonGradient
    });
    this.shelterFishMesh = new THREE.InstancedMesh(fishGeo, fishMat, 36);
    this.shelterFishMesh.count = 0;
    this.shelterFishMesh.frustumCulled = false;

    // Turret arrows and hostile thrown stones. These are physical projectiles, not beams.
    const arrowParts: Array<[THREE.BufferGeometry, number]> = [];
    const shaft = new THREE.CylinderGeometry(0.03, 0.03, 0.58, 5);
    shaft.translate(0, 0.02, 0);
    arrowParts.push([shaft, 0xb98554]);
    const head = new THREE.ConeGeometry(0.095, 0.22, 5);
    head.translate(0, 0.4, 0);
    arrowParts.push([head, 0xcbd5e1]);
    for (const rot of [0, Math.PI / 2]) {
      const fletch = new THREE.BoxGeometry(0.18, 0.15, 0.022);
      fletch.translate(0, -0.25, 0);
      fletch.rotateY(rot);
      arrowParts.push([fletch, 0xef4444]);
    }
    const arrowGeo = mergedColored(arrowParts)!;
    const arrowMat = new THREE.MeshToonMaterial({
      vertexColors: true,
      gradientMap: kit.toonGradient
    });
    this.shelterTracerMesh = new THREE.InstancedMesh(arrowGeo, arrowMat, 32);
    this.shelterTracerMesh.count = 0;
    this.shelterTracerMesh.frustumCulled = false;

    // A chunky lobbed rock: one main stone with two smaller chips so it reads as a
    // hand-thrown boulder instead of a perfect polyhedron.
    const stoneParts: Array<[THREE.BufferGeometry, number]> = [];
    stoneParts.push([new THREE.DodecahedronGeometry(0.26, 0), 0xffffff]);
    const chipA = new THREE.DodecahedronGeometry(0.13, 0);
    chipA.translate(0.17, 0.1, -0.08);
    stoneParts.push([chipA, 0xe2e8f0]);
    const chipB = new THREE.DodecahedronGeometry(0.1, 0);
    chipB.translate(-0.14, -0.12, 0.12);
    stoneParts.push([chipB, 0xcbd5e1]);
    const stoneGeo = mergedColored(stoneParts) ?? new THREE.DodecahedronGeometry(0.24, 0);
    const stoneMat = new THREE.MeshToonMaterial({
      vertexColors: true,
      gradientMap: kit.toonGradient
    });
    this.shelterStoneMesh = new THREE.InstancedMesh(stoneGeo, stoneMat, 96);
    this.shelterStoneMesh.count = 0;
    this.shelterStoneMesh.frustumCulled = false;
    this.shelterAmbientGroup.add(this.shelterFishMesh, this.shelterTracerMesh, this.shelterStoneMesh);

    // 6. Storm rain streaks (delicate wind-slanted rain streaks)
    const rainGeo = new THREE.CylinderGeometry(0.006, 0.008, 1.15, 3);
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.3,
      depthWrite: false
    });
    this.rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, 300);
    this.rainMesh.count = 0;
    this.rainMesh.frustumCulled = false;
    // Rain is world-anchored around the raft. A few loose clusters keep the overall
    // coverage even while producing local thick patches and gaps.
    for (let c = 0; c < 12; c++) {
      this.rainClusters.push({
        x: (Math.random() - 0.5) * 42,
        z: (Math.random() - 0.5) * 42
      });
    }
    for (let i = 0; i < 300; i++) {
      this.rainDrops.push(this.makeRainDrop(i, true));
    }

    // 7. Splash & hit burst particles
    const burstGeo = new THREE.SphereGeometry(0.2, 6, 6);
    const burstMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.92 });
    this.burstMesh = new THREE.InstancedMesh(burstGeo, burstMat, 64);
    this.burstMesh.count = 0;
    this.burstMesh.frustumCulled = false;

    // 8. Shatter splinters: preallocated instances, tinted per instance, no per-shatter allocation.
    const shatterGeo = new THREE.BoxGeometry(1, 0.55, 0.8);
    const shatterMat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: kit.toonGradient });
    this.shatterMesh = new THREE.InstancedMesh(shatterGeo, shatterMat, SHATTER_CAPACITY);
    this.shatterMesh.count = 0;
    this.shatterMesh.frustumCulled = false;
    for (let i = 0; i < SHATTER_CAPACITY; i++) {
      this.shatterPieces.push({
        x: 0,
        y: -50,
        z: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        spinX: 0,
        spinY: 0,
        spinZ: 0,
        size: 0.2,
        life: 0,
        color: 0xffffff
      });
    }
    for (let i = 0; i < 64; i++) {
      this.particles.push({
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 0.5,
        color: 0xbae6fd
      });
    }

    // 8. Wasteland dressing: corner rope bollards, rust patches and floating scrap around the raft.
    const bollardParts: Array<[THREE.BufferGeometry, number]> = [];
    const bollardPost = new THREE.CylinderGeometry(0.07, 0.09, 0.52, 7);
    bollardPost.translate(0, 0.26, 0);
    bollardParts.push([bollardPost, 0x8b5a2b]);
    for (const y of [0.16, 0.34]) {
      const wrap = new THREE.TorusGeometry(0.095, 0.026, 4, 6);
      wrap.rotateX(Math.PI / 2);
      wrap.translate(0, y, 0);
      bollardParts.push([wrap, 0xd0a86a]);
    }
    const bollardGeo = mergedColored(bollardParts) ?? bollardPost;
    this.bollardMesh = new THREE.InstancedMesh(
      bollardGeo,
      new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient }),
      256
    );
    this.bollardMesh.count = 0;
    this.bollardMesh.frustumCulled = false;

    const patchGeo = new THREE.BoxGeometry(0.62, 0.025, 0.42);
    this.patchMesh = new THREE.InstancedMesh(patchGeo, kit.rustIron, 128);
    this.patchMesh.count = 0;
    this.patchMesh.frustumCulled = false;

    const tireGeo = new THREE.TorusGeometry(0.3, 0.12, 6, 10);
    tireGeo.rotateX(Math.PI / 2);
    this.tireMesh = new THREE.InstancedMesh(tireGeo, kit.darkSteel, 64);
    this.tireMesh.count = 0;
    this.tireMesh.frustumCulled = false;

    const buoyParts: Array<[THREE.BufferGeometry, number]> = [];
    buoyParts.push([new THREE.SphereGeometry(0.2, 8, 6), 0xffffff]);
    const buoyPole = new THREE.CylinderGeometry(0.028, 0.028, 0.34, 6);
    buoyPole.translate(0, 0.24, 0);
    buoyParts.push([buoyPole, 0x39434d]);
    const buoyGeo = mergedColored(buoyParts) ?? new THREE.SphereGeometry(0.2, 8, 6);
    this.buoyMesh = new THREE.InstancedMesh(
      buoyGeo,
      new THREE.MeshToonMaterial({ color: 0xffffff, vertexColors: true, gradientMap: kit.toonGradient }),
      72
    );
    this.buoyMesh.count = 0;
    this.buoyMesh.frustumCulled = false;

    this.debrisMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.72, 0.1, 0.24), kit.woodDeck, 64);
    this.debrisMesh.count = 0;
    this.debrisMesh.frustumCulled = false;

    this.crateMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.46, 0.4, 0.46), kit.woodTrim, 40);
    this.crateMesh.count = 0;
    this.crateMesh.frustumCulled = false;

    // 9. Raft reinforcement tiers (patched iron deck -> riveted steel deck with wiring ports).
    const tier2Parts: Array<[THREE.BufferGeometry, number]> = [];
    const p1 = new THREE.BoxGeometry(1.9, 0.035, 0.78);
    p1.translate(0, 0, -0.36);
    tier2Parts.push([p1, 0x8a8f96]);
    const p2 = new THREE.BoxGeometry(1.18, 0.035, 0.62);
    p2.translate(0.3, 0, 0.42);
    tier2Parts.push([p2, 0x9a7c66]);
    const tier2Geo = mergedColored(tier2Parts) ?? new THREE.BoxGeometry(1.9, 0.04, 1.9);
    this.tier2Mesh = new THREE.InstancedMesh(
      tier2Geo,
      new THREE.MeshToonMaterial({ vertexColors: true, map: kit.rustIron.map, gradientMap: kit.toonGradient }),
      256
    );
    this.tier2Mesh.count = 0;
    this.tier2Mesh.frustumCulled = false;

    const tier3Parts: Array<[THREE.BufferGeometry, number]> = [];
    const deck = new THREE.BoxGeometry(1.94, 0.05, 1.94);
    tier3Parts.push([deck, 0xaab3bd]);
    for (let i = 0; i < 5; i++) {
      const bar = new THREE.BoxGeometry(1.9, 0.02, 0.1);
      bar.translate(0, 0.045, -0.8 + i * 0.4);
      tier3Parts.push([bar, 0x5c6670]);
    }
    for (let i = 0; i < 5; i++) {
      const bar = new THREE.BoxGeometry(0.1, 0.02, 1.9);
      bar.translate(-0.8 + i * 0.4, 0.045, 0);
      tier3Parts.push([bar, 0x5c6670]);
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rivet = new THREE.CylinderGeometry(0.055, 0.06, 0.05, 6);
        rivet.translate(sx * 0.86, 0.06, sz * 0.86);
        tier3Parts.push([rivet, 0xc9a85a]);
      }
    }
    const port = new THREE.BoxGeometry(0.26, 0.14, 0.18);
    port.translate(0.72, 0.1, -0.72);
    tier3Parts.push([port, 0xfacc15]);
    const tier3Geo = mergedColored(tier3Parts) ?? new THREE.BoxGeometry(1.94, 0.06, 1.94);
    this.tier3Mesh = new THREE.InstancedMesh(
      tier3Geo,
      new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient }),
      256
    );
    this.tier3Mesh.count = 0;
    this.tier3Mesh.frustumCulled = false;

    const bumperGeo = new THREE.TorusGeometry(0.21, 0.085, 6, 12);
    this.tierBumperMesh = new THREE.InstancedMesh(bumperGeo, kit.darkSteel, 512);
    this.tierBumperMesh.count = 0;
    this.tierBumperMesh.frustumCulled = false;

    // Mixed-material repair layers: small riveted iron plates and replacement wood boards.
    // They sit on top of the base deck in irregular clusters so wood/iron transitions look
    // patched by survivors rather than changing material at a hard tile boundary.
    const ironPatchParts: Array<[THREE.BufferGeometry, number]> = [];
    const plateA = new THREE.BoxGeometry(1.12, 0.022, 0.78);
    plateA.translate(-0.22, 0, -0.26);
    ironPatchParts.push([plateA, 0xc8d2d8]);
    const plateB = new THREE.BoxGeometry(0.58, 0.02, 0.62);
    plateB.translate(0.55, 0.002, 0.38);
    ironPatchParts.push([plateB, 0xd4b698]);
    const plateC = new THREE.BoxGeometry(0.34, 0.018, 0.5);
    plateC.translate(0.5, 0.004, -0.55);
    ironPatchParts.push([plateC, 0xb0bec5]);
    for (const [rx, rz] of [
      [-0.65, -0.58],
      [0.12, -0.58],
      [0.12, 0.05],
      [0.74, 0.12],
      [0.36, 0.62]
    ] as Array<[number, number]>) {
      const rivet = new THREE.CylinderGeometry(0.032, 0.036, 0.02, 6);
      rivet.translate(rx, 0.016, rz);
      ironPatchParts.push([rivet, 0xe8c468]);
    }
    const edge = new THREE.BoxGeometry(0.05, 0.03, 1.16);
    edge.translate(-0.7, 0.014, 0);
    ironPatchParts.push([edge, 0x94a3b8]);
    const ironPatchGeo = mergedColored(ironPatchParts) ?? new THREE.BoxGeometry(1.2, 0.025, 1.2);
    this.ironPatchMesh = new THREE.InstancedMesh(
      ironPatchGeo,
      new THREE.MeshToonMaterial({
        vertexColors: true,
        gradientMap: kit.toonGradient
      }),
      256
    );
    this.ironPatchMesh.count = 0;
    this.ironPatchMesh.frustumCulled = false;

    const woodPatchParts: Array<[THREE.BufferGeometry, number]> = [];
    for (let i = 0; i < 3; i++) {
      const board = new THREE.BoxGeometry(0.3, 0.024, 1.06 - i * 0.08);
      board.translate(-0.28 + i * 0.3, 0.004 + i * 0.002, 0.06 - i * 0.08);
      woodPatchParts.push([board, i === 1 ? 0xd8b88c : 0xc7a373]);
    }
    for (const [nx, nz] of [
      [-0.38, -0.32],
      [-0.08, 0.34],
      [0.2, -0.32]
    ] as Array<[number, number]>) {
      const nail = new THREE.CylinderGeometry(0.018, 0.02, 0.016, 5);
      nail.translate(nx, 0.02, nz);
      woodPatchParts.push([nail, 0xe5d3a1]);
    }
    const woodPatchGeo = mergedColored(woodPatchParts) ?? new THREE.BoxGeometry(0.9, 0.04, 1.1);
    this.woodPatchMesh = new THREE.InstancedMesh(
      woodPatchGeo,
      new THREE.MeshToonMaterial({
        vertexColors: true,
        gradientMap: kit.toonGradient
      }),
      256
    );
    this.woodPatchMesh.count = 0;
    this.woodPatchMesh.frustumCulled = false;

    this.shelterAmbientGroup.add(
      this.bollardMesh,
      this.patchMesh,
      this.tireMesh,
      this.buoyMesh,
      this.debrisMesh,
      this.crateMesh,
      this.tier2Mesh,
      this.tier3Mesh,
      this.tierBumperMesh,
      this.ironPatchMesh,
      this.woodPatchMesh
    );

    // Deck dressing: random patches, graffiti, holes and rope lashings scattered per cell.
    const scatterParts: Array<[THREE.BufferGeometry, number]> = [];
    const boardA = new THREE.BoxGeometry(0.62, 0.02, 0.2);
    boardA.translate(-0.1, 0.012, -0.12);
    scatterParts.push([boardA, 0xb88a5a]);
    const boardB = new THREE.BoxGeometry(0.56, 0.02, 0.18);
    boardB.rotateY(0.5);
    boardB.translate(0.14, 0.016, 0.14);
    scatterParts.push([boardB, 0xa9763f]);
    for (const [nx, nz] of [
      [-0.34, -0.12],
      [0.14, -0.12],
      [0.3, 0.2]
    ] as Array<[number, number]>) {
      const nail = new THREE.CylinderGeometry(0.016, 0.018, 0.014, 5);
      nail.translate(nx, 0.026, nz);
      scatterParts.push([nail, 0xe5d3a1]);
    }
    const scatterGeo = mergedColored(scatterParts) ?? new THREE.BoxGeometry(0.6, 0.02, 0.2);
    this.deckPatchScatterMesh = new THREE.InstancedMesh(
      scatterGeo,
      new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient }),
      256
    );
    this.deckPatchScatterMesh.count = 0;
    this.deckPatchScatterMesh.frustumCulled = false;

    const graffitiGeo = new THREE.PlaneGeometry(tileSize * 0.6, tileSize * 0.6);
    graffitiGeo.rotateX(-Math.PI / 2);
    this.deckGraffitiMesh = new THREE.InstancedMesh(
      graffitiGeo,
      new THREE.MeshBasicMaterial({
        map: makeDeckGraffitiTexture(),
        transparent: true,
        depthWrite: false,
        opacity: 0.85
      }),
      256
    );
    this.deckGraffitiMesh.count = 0;
    this.deckGraffitiMesh.frustumCulled = false;

    const holeGeo = new THREE.CircleGeometry(0.24, 7);
    holeGeo.rotateX(-Math.PI / 2);
    this.deckHoleMesh = new THREE.InstancedMesh(
      holeGeo,
      new THREE.MeshBasicMaterial({
        color: 0x0b1220,
        transparent: true,
        opacity: 0.88,
        depthWrite: false
      }),
      256
    );
    this.deckHoleMesh.count = 0;
    this.deckHoleMesh.frustumCulled = false;

    const ropeParts: Array<[THREE.BufferGeometry, number]> = [];
    const ropeA = new THREE.CylinderGeometry(0.028, 0.028, tileSize * 0.96, 5);
    ropeA.rotateZ(Math.PI / 2);
    ropeA.translate(0, 0.02, -0.3);
    ropeParts.push([ropeA, 0xd6b67c]);
    const ropeB = new THREE.CylinderGeometry(0.028, 0.028, tileSize * 0.96, 5);
    ropeB.rotateX(Math.PI / 2);
    ropeB.translate(0.26, 0.024, 0);
    ropeParts.push([ropeB, 0xc9a56b]);
    const knot = new THREE.SphereGeometry(0.06, 6, 5);
    knot.translate(0.26, 0.03, -0.3);
    ropeParts.push([knot, 0xb98f58]);
    const ropeGeo = mergedColored(ropeParts) ?? new THREE.BoxGeometry(1, 0.03, 0.03);
    this.deckRopeMesh = new THREE.InstancedMesh(
      ropeGeo,
      new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: kit.toonGradient }),
      256
    );
    this.deckRopeMesh.count = 0;
    this.deckRopeMesh.frustumCulled = false;

    this.shelterAmbientGroup.add(
      this.deckPatchScatterMesh,
      this.deckGraffitiMesh,
      this.deckHoleMesh,
      this.deckRopeMesh
    );

    const crackGeo = new THREE.PlaneGeometry(tileSize * 0.98, tileSize * 0.98);
    crackGeo.rotateX(-Math.PI / 2);
    for (const stage of [1, 2, 3] as const) {
      const mesh = new THREE.InstancedMesh(
        crackGeo,
        new THREE.MeshBasicMaterial({
          map: makeDeckCrackTexture(stage),
          transparent: true,
          depthWrite: false,
          opacity: 0.9,
          side: THREE.DoubleSide
        }),
        256
      );
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.deckCrackMeshes.push(mesh);
      this.shelterAmbientGroup.add(mesh);
    }
  }

  public syncShelterTiles(
    tiles: readonly RaftTile[],
    showExpandHints: boolean,
    buildings: readonly PlacedBuilding[] = [],
    walls: readonly RaftWallState[] = []
  ): void {
    const count = Math.min(tiles.length, 256);
    // Lightweight dirty signature so static shelter decks don't rebuild & re-upload 15+ GPU buffers every frame.
    let sig = `${showExpandHints ? 1 : 0}|${count}|`;
    for (let i = 0; i < count; i++) {
      const t = tiles[i];
      const hpBucket = Math.round((t.hp / Math.max(1, t.maxHp)) * 20);
      sig += `${t.gx},${t.gz},${t.tier},${hpBucket};`;
    }
    sig += '|';
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      // Deck dressing is scattered around the facilities, so every occupied cell is part of the key.
      for (const cell of buildingCells(b.gx, b.gz, b.kind)) sig += `${cell.gx},${cell.gz};`;
    }
    sig += '|';
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      sig += `${w.gx},${w.gz},${w.side};`;
    }
    if (sig === this.lastShelterTilesSig) return;
    this.lastShelterTilesSig = sig;

    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    this.shelterBarrelsMesh.count = count * 2;
    const variantCounts = [0, 0, 0, 0];

    const barrelPalette = [0x2596ff, 0xfbbf24, 0xef4444];
    const occupied = new Set<string>();
    const fishingNets = new Set<string>();
    this.barrelBases.length = 0;
    this.junkPieces.length = 0;
    for (const b of buildings) {
      if (b.kind === 'fishing_net') fishingNets.add(`${b.gx},${b.gz}`);
    }

    for (let i = 0; i < count; i++) {
      const t = tiles[i];
      occupied.add(`${t.gx},${t.gz}`);
      const wx = t.gx * step;
      const wz = t.gz * step;

      const variant = deckRegionIndex(t.gx, t.gz);
      const tileMesh =
        variant === 0 ? this.shelterTilesMesh : this.shelterTileVariants[variant - 1];
      const slot = variantCounts[variant]++;

      this.dummy.position.set(wx, 0.34, wz);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      tileMesh.setMatrixAt(slot, this.dummy.matrix);

      const hpRatio = Math.max(0.3, t.hp / t.maxHp);
      const cellHash = Math.abs(Math.sin(t.gx * 127.1 + t.gz * 311.7) * 43758.5453) % 1;
      if (variant === 0 && (t.tier >= 2 || cellHash < 0.22)) {
        this.tmpColor.setRGB(0.76 * hpRatio, 0.8 * hpRatio, 0.82 * hpRatio);
      } else if (variant === 0 && t.tier === 2) {
        this.tmpColor.setRGB(0.68 * hpRatio, 0.9 * hpRatio, 0.9 * hpRatio);
      } else if (t.tier >= 2) {
        // Reinforced variants keep their own material colour and only get a cool brightening.
        this.tmpColor.setRGB(0.95 * hpRatio, 0.98 * hpRatio, 1.0 * hpRatio);
      } else {
        this.tmpColor.setRGB(1.02 * hpRatio, 0.98 * hpRatio, 0.88 * hpRatio);
      }
      tileMesh.setColorAt(slot, this.tmpColor);

      // Pair of colorful tied barrels underneath
      for (let b = 0; b < 2; b++) {
        this.dummy.position.set(wx, -0.02, wz + (b === 0 ? -0.58 : 0.58));
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        const bi = i * 2 + b;
        this.shelterBarrelsMesh.setMatrixAt(bi, this.dummy.matrix);
        this.tmpColor.setHex(barrelPalette[Math.abs(t.gx + t.gz + b) % 3]);
        this.shelterBarrelsMesh.setColorAt(bi, this.tmpColor);
        this.barrelBases.push({
          x: wx,
          z: wz + (b === 0 ? -0.58 : 0.58),
          phase: (i * 2 + b) * 1.7
        });
      }
    }

    // Deck dressing: patches, graffiti, holes and rope lashings scattered deterministically, so
    // the raft keeps the same hand-built look from frame to frame.
    const occupiedCells = new Set<string>();
    for (const b of buildings) {
      for (const cell of buildingCells(b.gx, b.gz, b.kind)) {
        occupiedCells.add(`${cell.gx},${cell.gz}`);
      }
    }
    let scatterCount = 0;
    let graffitiCount = 0;
    let holeCount = 0;
    let ropeCount = 0;
    for (let i = 0; i < count; i++) {
      const t = tiles[i];
      if (occupiedCells.has(`${t.gx},${t.gz}`)) continue;
      const wx = t.gx * step;
      const wz = t.gz * step;
      const rot = cellHash(t.gx, t.gz, 7.7) * Math.PI * 2;
      if (cellHash(t.gx, t.gz, 11.3) < 0.16 && scatterCount < 256) {
        this.dummy.position.set(wx, 0.51, wz);
        this.dummy.rotation.set(0, rot, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.deckPatchScatterMesh.setMatrixAt(scatterCount++, this.dummy.matrix);
      }
      if (cellHash(t.gx, t.gz, 47.9) < 0.1 && graffitiCount < 256) {
        this.dummy.position.set(wx, 0.535, wz);
        this.dummy.rotation.set(0, rot, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.deckGraffitiMesh.setMatrixAt(graffitiCount++, this.dummy.matrix);
      }
      if (t.tier === 1 && cellHash(t.gx, t.gz, 83.1) < 0.07 && holeCount < 256) {
        this.dummy.position.set(
          wx + (cellHash(t.gx, t.gz, 3.3) - 0.5) * 0.8,
          0.53,
          wz + (cellHash(t.gx, t.gz, 5.1) - 0.5) * 0.8
        );
        this.dummy.rotation.set(0, rot, 0);
        this.dummy.scale.setScalar(0.8 + cellHash(t.gx, t.gz, 9.9) * 0.6);
        this.dummy.updateMatrix();
        this.deckHoleMesh.setMatrixAt(holeCount++, this.dummy.matrix);
      }
      if (cellHash(t.gx, t.gz, 129.7) < 0.14 && ropeCount < 256) {
        this.dummy.position.set(wx, 0.51, wz);
        this.dummy.rotation.set(0, (Math.floor(cellHash(t.gx, t.gz, 21.1) * 4) * Math.PI) / 2, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.deckRopeMesh.setMatrixAt(ropeCount++, this.dummy.matrix);
      }
    }
    this.deckPatchScatterMesh.count = scatterCount;
    this.deckPatchScatterMesh.instanceMatrix.needsUpdate = true;
    this.deckGraffitiMesh.count = graffitiCount;
    this.deckGraffitiMesh.instanceMatrix.needsUpdate = true;
    this.deckHoleMesh.count = holeCount;
    this.deckHoleMesh.instanceMatrix.needsUpdate = true;
    this.deckRopeMesh.count = ropeCount;
    this.deckRopeMesh.instanceMatrix.needsUpdate = true;

    this.shelterTilesMesh.count = variantCounts[0];
    this.shelterTilesMesh.instanceMatrix.needsUpdate = true;
    if (this.shelterTilesMesh.instanceColor) this.shelterTilesMesh.instanceColor.needsUpdate = true;
    for (let v = 0; v < this.shelterTileVariants.length; v++) {
      const mesh = this.shelterTileVariants[v];
      mesh.count = variantCounts[v + 1];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.shelterBarrelsMesh.instanceMatrix.needsUpdate = true;
    if (this.shelterBarrelsMesh.instanceColor) this.shelterBarrelsMesh.instanceColor.needsUpdate = true;

    // Damage is communicated as Minecraft-like expanding cracks, never a durability bar.
    const crackCounts = [0, 0, 0];
    for (const t of tiles) {
      const ratio = t.hp / Math.max(1, t.maxHp);
      if (ratio >= 0.985) continue;
      const stage = ratio < 0.35 ? 3 : ratio < 0.7 ? 2 : 1;
      const idx = crackCounts[stage - 1]++;
      if (idx >= 256) continue;
      this.dummy.position.set(t.gx * step, 0.565, t.gz * step);
      this.dummy.rotation.set(0, (Math.abs(t.gx * 13 + t.gz * 7) % 4) * (Math.PI / 2), 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.deckCrackMeshes[stage - 1].setMatrixAt(idx, this.dummy.matrix);
    }
    for (let i = 0; i < 3; i++) {
      this.deckCrackMeshes[i].count = crackCounts[i];
      this.deckCrackMeshes[i].instanceMatrix.needsUpdate = true;
    }

    // Build perimeter guardrails along every open-ocean edge (leaving fishing nets clear)
    let railCount = 0;
    const wallByCell = new Map<string, RaftWallState>();
    for (const w of walls) {
      if (WALL_DEFS[w.kind]?.footprint === 'water_cell') continue;
      wallByCell.set(`${w.gx},${w.gz}`, w);
    }
    const edgeOffset = step * 0.5 - 0.09;
    const edgeDirs: Array<[number, number, number]> = [
      [0, -1, 0],
      [0, 1, 0],
      [1, 0, Math.PI / 2],
      [-1, 0, Math.PI / 2]
    ];
    for (const t of tiles) {
      if (fishingNets.has(`${t.gx},${t.gz}`)) continue;
      const wall = wallByCell.get(`${t.gx},${t.gz}`);
      for (const [dx, dz, rotY] of edgeDirs) {
        if (occupied.has(`${t.gx + dx},${t.gz + dz}`)) continue;
        // A modular wall replaces the little scrap guardrail on the edges it covers.
        if (wall) {
          const side = dz < 0 ? 'N' : dz > 0 ? 'S' : dx > 0 ? 'E' : 'W';
          if (WALL_DEFS[wall.kind]?.footprint === 'deck_full' || wall.side === side) continue;
        }
        if (railCount >= 600) break;
        this.dummy.position.set(t.gx * step + dx * edgeOffset, 0.52, t.gz * step + dz * edgeOffset);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.shelterRailsMesh.setMatrixAt(railCount, this.dummy.matrix);
        railCount++;
      }
    }
    this.shelterRailsMesh.count = railCount;
    this.shelterRailsMesh.instanceMatrix.needsUpdate = true;

    // 3. Wasteland dressing: rope bollards on outer corners, rust patches, floating scrap.
    const hash = (a: number, b: number, c: number): number => {
      const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
      return v - Math.floor(v);
    };
    let bollardCount = 0;
    let patchCount = 0;
    const junk = {
      tire: { mesh: this.tireMesh, count: 0, limit: 64 },
      buoy: { mesh: this.buoyMesh, count: 0, limit: 72 },
      debris: { mesh: this.debrisMesh, count: 0, limit: 64 },
      crate: { mesh: this.crateMesh, count: 0, limit: 40 }
    };
    const pushJunk = (
      key: keyof typeof junk,
      x: number,
      z: number,
      rotY: number,
      phase: number
    ): void => {
      const slot = junk[key];
      if (slot.count >= slot.limit) return;
      const idx = slot.count++;
      this.dummy.position.set(x, 0.02, z);
      this.dummy.rotation.set(0, rotY, 0);
      this.dummy.scale.setScalar(key === 'crate' ? 1 : key === 'buoy' ? 1.1 : 1);
      this.dummy.updateMatrix();
      slot.mesh.setMatrixAt(idx, this.dummy.matrix);
      if (key === 'buoy') {
        this.tmpColor.setHex([0xfb923c, 0xfde047, 0x38bdf8][Math.floor(hash(x, z, 5) * 3)]);
        slot.mesh.setColorAt(idx, this.tmpColor);
      } else if (key === 'crate') {
        this.tmpColor.setHex(0xb08a5a);
        slot.mesh.setColorAt(idx, this.tmpColor);
      }
      this.junkPieces.push({ mesh: slot.mesh, index: idx, x, z, rotY, phase });
    };

    for (const t of tiles) {
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          if (
            !occupied.has(`${t.gx + sx},${t.gz}`) &&
            !occupied.has(`${t.gx},${t.gz + sz}`) &&
            !occupied.has(`${t.gx + sx},${t.gz + sz}`) &&
            bollardCount < 256
          ) {
            this.dummy.position.set(
              t.gx * step + sx * (step / 2 - 0.14),
              0.5,
              t.gz * step + sz * (step / 2 - 0.14)
            );
            this.dummy.rotation.set(0, sx * sz * 0.4, 0);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.bollardMesh.setMatrixAt(bollardCount++, this.dummy.matrix);
          }
        }
      }
      if (hash(t.gx, t.gz, 3) < 0.08 && patchCount < 128) {
        const offX = (hash(t.gx, t.gz, 4) - 0.5) * 0.8;
        const offZ = (hash(t.gx, t.gz, 6) - 0.5) * 0.8;
        this.dummy.position.set(t.gx * step + offX, 0.525, t.gz * step + offZ);
        this.dummy.rotation.set(0, hash(t.gx, t.gz, 7) * Math.PI, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.patchMesh.setMatrixAt(patchCount++, this.dummy.matrix);
      }
      for (const [dirIndex, [dx, dz]] of [
        [0, [0, -1]],
        [1, [0, 1]],
        [2, [1, 0]],
        [3, [-1, 0]]
      ] as Array<[number, [number, number]]>) {
        if (occupied.has(`${t.gx + dx},${t.gz + dz}`)) continue;
        if (hash(t.gx, t.gz, dirIndex + 10) > 0.3) continue;
        const dist = step / 2 + 1.3 + hash(t.gx, t.gz, dirIndex + 20) * 4.2;
        const lateral = (hash(t.gx, t.gz, dirIndex + 30) - 0.5) * step * 1.1;
        const wx = t.gx * step + dx * dist - dz * lateral;
        const wz = t.gz * step + dz * dist + dx * lateral;
        const pick = hash(t.gx, t.gz, dirIndex + 40);
        const key: keyof typeof junk = pick < 0.32 ? 'tire' : pick < 0.58 ? 'buoy' : pick < 0.85 ? 'debris' : 'crate';
        pushJunk(key, wx, wz, hash(t.gx, t.gz, dirIndex + 50) * Math.PI * 2, hash(t.gx, t.gz, dirIndex + 60) * 6.28);
      }
    }
    this.bollardMesh.count = bollardCount;
    this.bollardMesh.instanceMatrix.needsUpdate = true;
    this.patchMesh.count = patchCount;
    this.patchMesh.instanceMatrix.needsUpdate = true;
    for (const slot of Object.values(junk)) {
      slot.mesh.count = slot.count;
      slot.mesh.instanceMatrix.needsUpdate = true;
      if (slot.mesh.instanceColor) slot.mesh.instanceColor.needsUpdate = true;
    }

    // Mixed repair patches on top of wood and iron tiles.
    let ironPatchCount = 0;
    let woodPatchCount = 0;
    for (const t of tiles) {
      const wx = t.gx * step;
      const wz = t.gz * step;
      const h = Math.abs(Math.sin(t.gx * 127.1 + t.gz * 311.7) * 43758.5453) % 1;
      const h2 = Math.abs(Math.sin(t.gx * 39.3 + t.gz * 91.7 + 7.1) * 15731.743) % 1;
      const ironChance = t.tier >= 2 ? 0.55 : 0.18;
      if (h < ironChance && ironPatchCount < 256) {
        this.dummy.position.set(wx, 0.516, wz);
        this.dummy.rotation.set(0, h2 * Math.PI * 2, 0);
        this.dummy.scale.set(0.68 + h * 0.24, 1, 0.66 + h2 * 0.22);
        this.dummy.updateMatrix();
        this.ironPatchMesh.setMatrixAt(ironPatchCount, this.dummy.matrix);
        if (h < 0.12) {
          this.tmpColor.setHex(0xd4b698);
        } else if (h > 0.62) {
          this.tmpColor.setHex(0xc8d4da);
        } else {
          this.tmpColor.setHex(0xdce4e6);
        }
        this.ironPatchMesh.setColorAt(ironPatchCount, this.tmpColor);
        ironPatchCount++;
      }
      const woodChance = t.tier >= 2 ? 0.3 : 0.1;
      if (h2 < woodChance && woodPatchCount < 256) {
        this.dummy.position.set(wx, 0.52, wz);
        this.dummy.rotation.set(0, h * Math.PI * 2, 0);
        this.dummy.scale.set(0.86 + h2 * 0.16, 1, 0.84 + h * 0.16);
        this.dummy.updateMatrix();
        this.woodPatchMesh.setMatrixAt(woodPatchCount, this.dummy.matrix);
        this.tmpColor.setHex(h < 0.5 ? 0xd7c19f : 0xc9ad87);
        this.woodPatchMesh.setColorAt(woodPatchCount, this.tmpColor);
        woodPatchCount++;
      }
    }
    this.ironPatchMesh.count = ironPatchCount;
    this.ironPatchMesh.instanceMatrix.needsUpdate = true;
    if (this.ironPatchMesh.instanceColor) this.ironPatchMesh.instanceColor.needsUpdate = true;
    this.woodPatchMesh.count = woodPatchCount;
    this.woodPatchMesh.instanceMatrix.needsUpdate = true;
    if (this.woodPatchMesh.instanceColor) this.woodPatchMesh.instanceColor.needsUpdate = true;

    // Raft reinforcement tiers: patched-iron plates (Lv2) and riveted steel deck + bumpers (Lv3).
    let tier2Count = 0;
    let tier3Count = 0;
    let bumperCount = 0;
    for (const t of tiles) {
      if (t.tier < 2) continue;
      const wx = t.gx * step;
      const wz = t.gz * step;
      if (t.tier === 2 && tier2Count < 256) {
        this.dummy.position.set(wx, 0.525, wz);
        this.dummy.rotation.set(0, ((t.gx + t.gz) % 2) * Math.PI * 0.5, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.tier2Mesh.setMatrixAt(tier2Count++, this.dummy.matrix);
      } else if (t.tier >= 3 && tier3Count < 256) {
        this.dummy.position.set(wx, 0.53, wz);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.tier3Mesh.setMatrixAt(tier3Count++, this.dummy.matrix);
      }
      for (const [sx, sz] of [
        [1, 1],
        [-1, -1]
      ] as Array<[number, number]>) {
        if (bumperCount >= 512) break;
        this.dummy.position.set(wx + sx * (step / 2 - 0.18), 0.52, wz + sz * (step / 2 - 0.18));
        this.dummy.rotation.set(Math.PI / 2, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.tierBumperMesh.setMatrixAt(bumperCount++, this.dummy.matrix);
      }
    }
    this.tier2Mesh.count = tier2Count;
    this.tier2Mesh.instanceMatrix.needsUpdate = true;
    this.tier3Mesh.count = tier3Count;
    this.tier3Mesh.instanceMatrix.needsUpdate = true;
    this.tierBumperMesh.count = bumperCount;
    this.tierBumperMesh.instanceMatrix.needsUpdate = true;

    let hintCount = 0;
    if (showExpandHints) {
      const hintCoords = new Set<string>();
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (const t of tiles) {
        for (const [dx, dz] of dirs) {
          const nx = t.gx + dx;
          const nz = t.gz + dz;
          if (
            nx < RAFT_GRID_CONFIG.minCoord ||
            nx > RAFT_GRID_CONFIG.maxCoord ||
            nz < RAFT_GRID_CONFIG.minCoord ||
            nz > RAFT_GRID_CONFIG.maxCoord
          ) {
            continue;
          }
          const k = `${nx},${nz}`;
          if (occupied.has(k) || hintCoords.has(k)) continue;
          hintCoords.add(k);
          if (hintCount >= 256) break;

          this.dummy.position.set(nx * step, 0.36, nz * step);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.expandHintsMesh.setMatrixAt(hintCount, this.dummy.matrix);
          hintCount++;
        }
      }
      this.expandHintsMesh.instanceMatrix.needsUpdate = true;
    }
    this.expandHintsMesh.count = hintCount;

    const topologyKey = `${tiles.map((t) => `${t.gx},${t.gz}`).join(';')}:${railCount}:${hintCount}`;
    if (topologyKey !== this.lastTileTopologyKey) {
      this.lastTileTopologyKey = topologyKey;
      if (count > 0) {
        this.shelterTilesMesh.computeBoundingSphere();
        for (const mesh of this.shelterTileVariants) mesh.computeBoundingSphere();
        this.shelterBarrelsMesh.computeBoundingSphere();
      }
      if (railCount > 0) {
        this.shelterRailsMesh.computeBoundingSphere();
      }
      if (hintCount > 0) {
        this.expandHintsMesh.computeBoundingSphere();
      }
    }
  }

  /** Edge barricades (do not occupy deck tiles; absorbed hits damage them first). */
  public syncBarricades(barricades: readonly RaftBarricadeState[]): void {
    const count = Math.min(barricades.length, 64);
    let sig = `${count}|`;
    for (let i = 0; i < count; i++) {
      const w = barricades[i];
      sig += `${w.gx},${w.gz},${w.side},${Math.round(w.hp)}/${w.maxHp};`;
    }
    if (sig === this.lastBarricadesSig) return;
    this.lastBarricadesSig = sig;

    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    for (let i = 0; i < count; i++) {
      const w = barricades[i];
      const dx = w.side === 'E' ? 1 : w.side === 'W' ? -1 : 0;
      const dz = w.side === 'N' ? -1 : w.side === 'S' ? 1 : 0;
      this.dummy.position.set(w.gx * step + dx * (step * 0.5 - 0.08), 0.55, w.gz * step + dz * (step * 0.5 - 0.08));
      this.dummy.rotation.set(0, w.side === 'E' || w.side === 'W' ? Math.PI / 2 : 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.barricadeMesh.setMatrixAt(i, this.dummy.matrix);
      const hpRatio = Math.max(0.25, w.hp / Math.max(1, w.maxHp));
      this.tmpColor.setRGB(1, 0.55 + hpRatio * 0.45, 0.55 + hpRatio * 0.45);
      this.barricadeMesh.setColorAt(i, this.tmpColor);
    }
    this.barricadeMesh.count = count;
    this.barricadeMesh.instanceMatrix.needsUpdate = true;
    if (this.barricadeMesh.instanceColor) this.barricadeMesh.instanceColor.needsUpdate = true;
  }

  /** Renders green placement pads on every valid deck tile for the selected facility. */
  public syncBuildHints(coords: ReadonlyArray<{ gx: number; gz: number }>): void {
    const count = Math.min(coords.length, 256);
    let sig = `${count}|`;
    for (let i = 0; i < count; i++) {
      sig += `${coords[i].gx},${coords[i].gz};`;
    }
    if (sig === this.lastBuildHintsSig) return;
    this.lastBuildHintsSig = sig;

    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    for (let i = 0; i < count; i++) {
      this.dummy.position.set(coords[i].gx * step, 0.57, coords[i].gz * step);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.buildHintsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.buildHintsMesh.count = count;
    this.buildHintsMesh.instanceMatrix.needsUpdate = true;
  }

  private lootIconTexture(itemId: string): THREE.Texture {
    let texture = this.lootIconTextures.get(itemId);
    if (!texture) {
      const url = getItemIconTextureUrl(itemId as Parameters<typeof getItemIconTextureUrl>[0]);
      texture = this.textureLoader.load(url);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      this.lootIconTextures.set(itemId, texture);
    }
    return texture;
  }

  /**
   * Floating loot is drawn as billboards using the exact inventory icon art. Surface items are
   * bigger and fully opaque; submerged items are smaller and paler so deep water reads as deep.
   */
  public syncLootNodes(
    nodes: readonly WorldLootNode[],
    animTime: number,
    latchedUids?: ReadonlySet<string>,
    cameraQuat?: THREE.Quaternion
  ): void {
    this.lootNodesMesh.count = 0;
    const groups = new Map<string, { itemId: string; underwater: boolean; list: WorldLootNode[] }>();
    for (const n of nodes) {
      if (n.collected) continue;
      const underwater = n.y < -0.6;
      const key = `${n.itemId}|${underwater ? 'u' : 's'}`;
      let group = groups.get(key);
      if (!group) {
        group = { itemId: n.itemId, underwater, list: [] };
        groups.set(key, group);
      }
      if (group.list.length < 64) group.list.push(n);
    }
    for (const [key, group] of groups) {
      let entry = this.lootIconMeshes.get(key);
      if (!entry) {
        const geo = this.lootIconGeo;
        const mat = new THREE.MeshBasicMaterial({
          map: this.lootIconTexture(group.itemId),
          transparent: true,
          alphaTest: group.underwater ? 0.02 : 0.03,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
          color: group.underwater ? 0xd9f6ff : 0xffffff,
          opacity: group.underwater ? 0.72 : 1
        });
        const mesh = new THREE.InstancedMesh(geo, mat, 64);
        mesh.frustumCulled = false;
        mesh.count = 0;
        this.lootIconGroup.add(mesh);
        entry = { mesh };
        this.lootIconMeshes.set(key, entry);
      }
      let idx = 0;
      for (const n of group.list) {
        const isLatched = latchedUids?.has(n.uid) ?? false;
        const bob = isLatched
          ? Math.sin(animTime * 18) * 0.12
          : Math.sin(animTime * 2.4 + n.x * 0.4 + n.z * 0.3) * (group.underwater ? 0.1 : 0.17);
        const baseSc = group.underwater
          ? n.rarity === 'epic' ? 1.02 : n.rarity === 'rare' ? 0.9 : 0.8
          : n.rarity === 'epic' ? 1.9 : n.rarity === 'rare' ? 1.68 : 1.45;
        const sc = isLatched ? baseSc * (1.15 + Math.sin(animTime * 22) * 0.08) : baseSc;
        this.dummy.position.set(n.x, n.y + bob + (group.underwater ? 0.25 : 0.8), n.z);
        this.dummy.quaternion.copy(cameraQuat ?? new THREE.Quaternion());
        this.dummy.scale.setScalar(sc);
        this.dummy.updateMatrix();
        entry.mesh.setMatrixAt(idx++, this.dummy.matrix);
      }
      entry.mesh.count = idx;
      entry.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const [key, entry] of this.lootIconMeshes) {
      if (!groups.has(key)) entry.mesh.count = 0;
    }
  }

  public syncProjectiles(
    projs: readonly ProjectileState[],
    localWeaponLevel = 1
  ): void {
    const seen = this.tmpSeen;
    seen.clear();
    const up = this.tmpUp;
    const dir = this.tmpDir;
    const quat = this.tmpQuat;
    let idx = 0;
    let trailIdx = 0;
    for (const p of projs) {
      if (idx >= 80) break;
      seen.add(p.uid);
      if (p.isPirate && !this.lastProjectiles.has(p.uid)) {
        this.spawnBurst(p.x, p.y, p.z, 0xffb08a, 8);
        this.spawnRing(p.x, Math.max(0, p.y - 0.3), p.z, 0xff7043, 1.1, 0.28);
      }
      // Each shot carries its shooter's weapon level; older snapshots fall back to ours.
      const lv = p.level ?? localWeaponLevel;
      const color = p.isPirate ? 0xff6a3c : lv >= 3 ? 0xc084fc : lv === 2 ? 0xffe95a : 0x7fe7ff;
      const speed = Math.hypot(p.vx, p.vy, p.vz);
      dir.set(p.vx, p.vy, p.vz);
      if (speed < 1e-4) dir.set(0, 0, -1);
      else dir.multiplyScalar(1 / speed);
      quat.setFromUnitVectors(up, dir);

      const levelScale = p.isPirate ? 1.35 : lv >= 3 ? 1.5 : lv === 2 ? 1.28 : 1.15;
      this.tmpColor.setHex(color);
      if (!this.attackModelsActive) {
        this.dummy.position.set(p.x, p.y, p.z);
        this.dummy.quaternion.copy(quat);
        this.dummy.scale.set(levelScale, levelScale, levelScale + Math.min(2.0, speed * 0.04));
        this.dummy.updateMatrix();
        this.projectilesMesh.setMatrixAt(idx, this.dummy.matrix);
        this.projectilesMesh.setColorAt(idx, this.tmpColor);
        idx++;
      }

      // Trailing glow segments behind the projectile.
      for (let t = 1; t <= 2 && trailIdx < 240; t++) {
        this.dummy.position.set(p.x - dir.x * 0.42 * t, p.y - dir.y * 0.42 * t, p.z - dir.z * 0.42 * t);
        this.dummy.quaternion.copy(quat);
        this.dummy.scale.setScalar(t === 1 ? 1.15 : 0.8);
        this.dummy.updateMatrix();
        this.projectileTrailMesh.setMatrixAt(trailIdx, this.dummy.matrix);
        this.projectileTrailMesh.setColorAt(trailIdx, this.tmpColor);
        trailIdx++;
      }

      const prev = this.lastProjectiles.get(p.uid);
      if (!prev) {
        // New shot: muzzle flash + a small air/water ring at the launch point.
        this.spawnBurst(p.x - dir.x * 0.6, p.y - dir.y * 0.6, p.z - dir.z * 0.6, color, 7);
        this.spawnRing(p.x - dir.x * 0.6, Math.max(0.16, p.y - 0.5), p.z - dir.z * 0.6, color, 1.5, 0.4);
        this.lastProjectiles.set(p.uid, { x: p.x, y: p.y, z: p.z, color });
      } else {
        prev.x = p.x;
        prev.y = p.y;
        prev.z = p.z;
        prev.color = color;
      }
    }

    // Projectiles that disappeared hit something / expired: splash ring + impact burst.
    for (const [uid, last] of this.lastProjectiles) {
      if (seen.has(uid)) continue;
      this.spawnBurst(last.x, last.y, last.z, last.color, 10);
      this.spawnBurst(last.x, last.y, last.z, 0xffffff, 4);
      this.spawnRing(last.x, Math.max(0.16, last.y - 0.2), last.z, last.color, 3.0, 0.55);
      this.lastProjectiles.delete(uid);
    }

    if (idx > 0 || this.projectilesMesh.count > 0) {
      this.projectilesMesh.count = idx;
      this.projectilesMesh.instanceMatrix.needsUpdate = true;
      if (this.projectilesMesh.instanceColor) this.projectilesMesh.instanceColor.needsUpdate = true;
    }
    if (trailIdx > 0 || this.projectileTrailMesh.count > 0) {
      this.projectileTrailMesh.count = trailIdx;
      this.projectileTrailMesh.instanceMatrix.needsUpdate = true;
      if (this.projectileTrailMesh.instanceColor) this.projectileTrailMesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Smoothly renders the shelter tower-defense wave: mutant fish circling the raft plus
   * instanced turret tracer beams. Fish positions are authoritative but low-passed for 60fps.
   */
  public syncShelterDefense(def: ShelterDefenseState, dt: number, animTime: number): void {
    const seen = this.tmpSeen;
    seen.clear();
    let fishIdx = 0;
    const k = 1 - Math.exp(-Math.max(0.001, dt) * 12);
    for (const fish of def.fish) {
      if (fishIdx >= 36) break;
      // Hostile elites/bosses use distinct merged 3D models, not the shared fish blob.
      if (isHostileFishKind(fish.kind)) continue;
      seen.add(fish.uid);
      let render = this.fishRender.get(fish.uid);
      if (!render) {
        render = { x: fish.x, z: fish.z, angle: fish.angle, biteFlash: fish.biteFlashSec, kind: fish.kind };
        this.fishRender.set(fish.uid, render);
      } else {
        render.x += (fish.x - render.x) * k;
        render.z += (fish.z - render.z) * k;
        let diff = ((fish.angle - render.angle + Math.PI) % (Math.PI * 2)) - Math.PI;
        if (diff < -Math.PI) diff += Math.PI * 2;
        render.angle += diff * k;
        render.biteFlash = fish.biteFlashSec;
      }
      const bob = Math.sin(animTime * 3.4 + fishIdx * 1.7) * 0.06;
      const attackT = Math.max(0, Math.min(1, (fish.attackAnimSec ?? 0) / 0.5));
      const lunge = fish.attackKind === 'lunge' ? Math.sin((1 - attackT) * Math.PI) * 0.55 : 0;
      const lungeX = Math.sin(render.angle) * lunge;
      const lungeZ = Math.cos(render.angle) * lunge;
      const hs = this.hitSample;
      const hit = this.hitReact?.sample(`fish:${fish.uid}`, hs) ?? false;
      this.dummy.position.set(
        render.x + lungeX + (hit ? hs.offX : 0),
        fish.y + bob + lunge * 0.12,
        render.z + lungeZ + (hit ? hs.offZ : 0)
      );
      this.dummy.rotation.set(0, render.angle, Math.sin(animTime * 2.6 + fishIdx) * 0.08);
      const attackPulse =
        1 + Math.sin((1 - attackT) * Math.PI) * (fish.attackKind === 'ranged' ? 0.12 : 0.08);
      this.dummy.scale.setScalar(
        fish.scale * attackPulse * (1 + Math.sin(animTime * 4 + fishIdx) * 0.03) * (1 + (hit ? hs.punch : 0))
      );
      this.dummy.updateMatrix();
      this.shelterFishMesh.setMatrixAt(fishIdx, this.dummy.matrix);
      this.tmpColor.setHex(SHELTER_FISH_COLORS[fish.kind] ?? 0x34d399);
      // Hit flash: the instanced blob blends to white for the first ~0.1 s of the impact.
      if (hit && hs.flash > 0) this.tmpColor.lerp(this.hitWhite, hs.flash * 0.9);
      this.shelterFishMesh.setColorAt(fishIdx, this.tmpColor);
      // Bite splash cue (visual only).
      if (fish.biteFlashSec > 0.28) {
        const splashColor = fish.kind === 'storm_eel' ? 0xfde047 : fish.kind === 'fog_angler' ? 0xc4b5fd : 0x7dd3fc;
        this.spawnBurst(render.x, 0.25, render.z, splashColor, fish.kind === 'shark' ? 10 : 5);
      }
      fishIdx++;
    }
    for (const uid of this.fishRender.keys()) {
      if (!seen.has(uid)) this.fishRender.delete(uid);
    }
    if (fishIdx > 0 || this.shelterFishMesh.count > 0) {
      this.shelterFishMesh.count = fishIdx;
      this.shelterFishMesh.instanceMatrix.needsUpdate = true;
      if (this.shelterFishMesh.instanceColor) this.shelterFishMesh.instanceColor.needsUpdate = true;
    }

    let stoneIdx = 0;
    const dir = this.tmpDir;
    const quat = this.tmpQuat;
    const euler = this.tmpEuler;
    for (const shot of def.shots) {
      dir.set(shot.toX - shot.fromX, shot.toY - shot.fromY, shot.toZ - shot.fromZ);
      const len = dir.length();
      if (len < 0.01) continue;
      const flight = shot.flightSec ?? 0.4;
      const arc = shot.arcHeight ?? 0.35;
      const t = Math.max(0, Math.min(1, shot.ageSec / flight));
      const level = shot.hostile ? 0 : (shot.level ?? 1);
      const baseColor =
        shot.color ??
        (shot.hostile ? 0xf87171 : level === 3 ? 0x67e8f9 : level === 2 ? 0xe0f2fe : 0xb0a99f);
      let st = this.shotState.get(shot.id);
      if (!st) {
        st = {
          toX: shot.toX,
          toY: shot.toY,
          toZ: shot.toZ,
          hostile: Boolean(shot.hostile),
          level,
          impacted: false
        };
        this.shotState.set(shot.id, st);
        // Muzzle puff: the first frame a shot is seen is when it leaves the turret. Lv2/Lv3
        // muzzle FX belong to the turret renderer, which knows where the module points.
        if (shot.hostile || level === 1) {
          this.spawnBurst(shot.fromX, shot.fromY + 0.1, shot.fromZ, 0xfde68a, 5);
        }
      }
      // The shot homes in on its mark, so keep the cached landing point in step with the
      // authoritative target: the splash has to appear where the shot really comes down.
      st.toX = shot.toX;
      st.toY = shot.toY;
      st.toZ = shot.toZ;
      if (t >= 1 && !st.impacted) {
        st.impacted = true;
        this.spawnShotImpact(st);
      }
      if (level === 3) {
        // Tesla bolt: a jittering chain of sparks from the electrode down to the mark.
        const reach = Math.max(0.05, t);
        const segLen = (len * reach) / 6;
        dir.normalize();
        euler.set(Math.acos(Math.max(-1, Math.min(1, dir.y))), Math.atan2(dir.x, dir.z), 0, 'YXZ');
        quat.setFromEuler(euler);
        for (let s = 0; s < 6; s++) {
          if (stoneIdx >= 96) break;
          const ts = (reach * (s + 0.5)) / 6;
          const jitter = Math.sin(shot.id * 12.9898 + s * 78.233 + animTime * 47) * 0.14;
          const px = shot.fromX + (shot.toX - shot.fromX) * ts + dir.z * jitter;
          const py =
            shot.fromY + (shot.toY - shot.fromY) * ts + Math.sin(ts * Math.PI) * arc + jitter * 0.5;
          const pz = shot.fromZ + (shot.toZ - shot.fromZ) * ts - dir.x * jitter;
          this.dummy.position.set(px, py, pz);
          this.dummy.quaternion.copy(quat);
          this.dummy.scale.set(0.3, Math.max(0.5, segLen * 2.4), 0.3);
          this.dummy.updateMatrix();
          this.shelterStoneMesh.setMatrixAt(stoneIdx, this.dummy.matrix);
          this.tmpColor.setHex(s % 3 === 0 ? 0xffffff : s % 3 === 1 ? 0x67e8f9 : 0xfde047);
          this.shelterStoneMesh.setColorAt(stoneIdx, this.tmpColor);
          stoneIdx++;
        }
        continue;
      }
      // The stone itself plus two shrinking ghosts: reads as a thrown rock with a motion trail.
      // With attack models on, the model is the stone and only the ghosts stay here.
      for (let g = this.attackModelsActive ? 1 : 0; g < 3; g++) {
        if (stoneIdx >= 96) break;
        const tg = Math.max(0, t - g * 0.07);
        const px = shot.fromX + (shot.toX - shot.fromX) * tg;
        const py = shot.fromY + (shot.toY - shot.fromY) * tg + Math.sin(tg * Math.PI) * arc;
        const pz = shot.fromZ + (shot.toZ - shot.fromZ) * tg;
        if (level === 2) {
          euler.set(tg * 22, tg * 17, tg * 13, 'XYZ');
        } else {
          euler.set(tg * 11, tg * 8, tg * 6, 'XYZ');
        }
        quat.setFromEuler(euler);
        this.dummy.position.set(px, py, pz);
        this.dummy.quaternion.copy(quat);
        this.dummy.scale.setScalar(
          (shot.hostile ? 1 : level === 2 ? 1.7 : 1.3) * (g === 0 ? 1 : g === 1 ? 0.72 : 0.48)
        );
        this.dummy.updateMatrix();
        this.shelterStoneMesh.setMatrixAt(stoneIdx, this.dummy.matrix);
        if (level === 2) {
          // A gust is a pale, fast-spinning puff that cycles through the horn's rainbow.
          this.tmpColor.setHex(g === 0 ? 0xffffff : g === 1 ? 0x7dd3fc : 0xc4b5fd);
        } else {
          // Turrets throw plain rock; hostile specials keep their elemental stone tint.
          this.tmpColor.setHex(baseColor);
          if (g > 0) this.tmpColor.multiplyScalar(1.3);
        }
        this.shelterStoneMesh.setColorAt(stoneIdx, this.tmpColor);
        stoneIdx++;
      }
    }
    // A stone can expire on the server between two client frames: land it anyway so the
    // throw always ends in a splash instead of vanishing mid-air.
    if (this.shotState.size > 0) {
      const live = new Set<number>();
      for (const shot of def.shots) live.add(shot.id);
      for (const [id, st] of this.shotState) {
        if (live.has(id)) continue;
        if (!st.impacted) this.spawnShotImpact(st);
        this.shotState.delete(id);
      }
    }
    this.shelterTracerMesh.count = 0;
    if (stoneIdx > 0 || this.shelterStoneMesh.count > 0) {
      this.shelterStoneMesh.count = stoneIdx;
      this.shelterStoneMesh.instanceMatrix.needsUpdate = true;
      if (this.shelterStoneMesh.instanceColor) this.shelterStoneMesh.instanceColor.needsUpdate = true;
    }
  }

  /** Splash + ring where a shot lands; the look follows the module that fired it. */
  private spawnShotImpact(st: {
    toX: number;
    toY: number;
    toZ: number;
    hostile: boolean;
    level: number;
  }): void {
    const y = Math.max(0.3, st.toY);
    if (st.hostile) {
      this.spawnBurst(st.toX, y, st.toZ, 0xfca5a5, 9);
      this.spawnRing(st.toX, 0.3, st.toZ, 0xf87171, 1.8, 0.42);
      return;
    }
    if (st.level === 3) {
      this.spawnBurst(st.toX, y, st.toZ, 0xfde047, 10);
      this.spawnBurst(st.toX, y, st.toZ, 0x67e8f9, 6);
      this.spawnRing(st.toX, 0.3, st.toZ, 0x22d3ee, 2.6, 0.45);
      return;
    }
    if (st.level === 2) {
      this.spawnBurst(st.toX, y, st.toZ, 0xffffff, 8);
      this.spawnRing(st.toX, 0.3, st.toZ, 0xe0f2fe, 3.0, 0.5);
      return;
    }
    this.spawnBurst(st.toX, y, st.toZ, 0xe0f2fe, 9);
    this.spawnRing(st.toX, 0.3, st.toZ, 0x7dd3fc, 2.4, 0.42);
  }

  /** Spawns an expanding flat ring (splash / electric pulse / sonic wave). */
  public spawnRing(x: number, y: number, z: number, colorHex: number, maxScale = 2.6, lifeSec = 0.5): void {
    if (this.rings.length >= 32) this.rings.shift();
    this.rings.push({ x, y, z, r1: maxScale, life: lifeSec, maxLife: lifeSec, color: colorHex });
  }

  public spawnBurst(x: number, y: number, z: number, colorHex = 0xbae6fd, count = 8, scale = 1): void {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.life > 0) continue;
      const ang = (spawned / Math.max(1, count)) * Math.PI * 2;
      p.x = x;
      p.y = y;
      p.z = z;
      p.scale = scale;
      p.vx = Math.cos(ang) * 3.2 * scale;
      p.vy = (2.4 + (spawned % 3) * 0.8) * Math.sqrt(scale);
      p.vz = Math.sin(ang) * 3.2 * scale;
      p.maxLife = 0.5;
      p.life = p.maxLife;
      p.color = colorHex;
      spawned++;
      if (spawned >= count) break;
    }
  }

  /** Free slot for a new splinter, or the one closest to expiring when the pool is saturated. */
  private takeShatterSlot(): ShatterPiece {
    let oldest = this.shatterPieces[0];
    for (const piece of this.shatterPieces) {
      if (piece.life <= 0) return piece;
      if (piece.life < oldest.life) oldest = piece;
    }
    return oldest;
  }

  /** Throws `count` splinters of `colorHex` out of a shattered tile / wall at (x, y, z). */
  public spawnShatterDebris(x: number, y: number, z: number, colorHex: number, count: number): void {
    for (let i = 0; i < count; i++) {
      const p = this.takeShatterSlot();
      p.x = x + (Math.random() - 0.5) * 0.9;
      p.y = y;
      p.z = z + (Math.random() - 0.5) * 0.9;
      p.rx = Math.random() * 3;
      p.ry = Math.random() * 3;
      p.rz = Math.random() * 3;
      p.vx = (Math.random() - 0.5) * 5;
      p.vy = 2.4 + Math.random() * 3.2;
      p.vz = (Math.random() - 0.5) * 5;
      p.spinX = (Math.random() - 0.5) * 12;
      p.spinY = (Math.random() - 0.5) * 12;
      p.spinZ = (Math.random() - 0.5) * 12;
      p.size = 0.12 + Math.random() * 0.22;
      p.life = 1.25 + Math.random() * 0.45;
      p.color = colorHex;
    }
  }

  public stepEffects(
    dt: number,
    camCenterX: number,
    camCenterZ: number,
    stormIntensity: number,
    inRaid = false,
    camPos?: { x: number; y: number; z: number }
  ): void {
    // Ambient raft animation: buoyancy bobbing for float barrels and the floating scrap ring.
    // Skip when in sea raid mode since shelterGroup is hidden, and throttle to ~30 Hz.
    this.ambientTime += dt;
    const at = this.ambientTime;
    this.ambientBobAccum += dt;
    if (!inRaid && this.ambientBobAccum >= 1 / 30) {
      this.ambientBobAccum = 0;
      if (this.barrelBases.length > 0 && this.shelterBarrelsMesh.count > 0) {
        const n = Math.min(this.shelterBarrelsMesh.count, this.barrelBases.length);
        for (let i = 0; i < n; i++) {
          const b = this.barrelBases[i];
          this.dummy.position.set(b.x, -0.02 + Math.sin(at * 1.5 + b.phase) * 0.055, b.z);
          this.dummy.rotation.set(
            Math.sin(at * 1.2 + b.phase) * 0.08,
            0,
            Math.sin(at * 1.7 + b.phase) * 0.05
          );
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.shelterBarrelsMesh.setMatrixAt(i, this.dummy.matrix);
        }
        this.shelterBarrelsMesh.instanceMatrix.needsUpdate = true;
      }
      if (this.junkPieces.length > 0) {
        const dirty = this.tmpDirtyMeshes;
        dirty.clear();
        for (const j of this.junkPieces) {
          this.dummy.position.set(
            j.x,
            0.03 + Math.sin(at * 1.35 + j.phase) * 0.075,
            j.z
          );
          this.dummy.rotation.set(
            Math.sin(at * 1.1 + j.phase) * 0.09,
            j.rotY + Math.sin(at * 0.55 + j.phase) * 0.22,
            Math.sin(at * 1.6 + j.phase) * 0.11
          );
          this.dummy.scale.setScalar(1);
          this.dummy.updateMatrix();
          j.mesh.setMatrixAt(j.index, this.dummy.matrix);
          dirty.add(j.mesh);
        }
        for (const mesh of dirty) mesh.instanceMatrix.needsUpdate = true;
      }
    }

    // Impact / splash rings expand and disappear (in-place compaction).
    if (this.rings.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.rings.length; i++) {
        const ring = this.rings[i];
        ring.life -= dt;
        if (ring.life <= 0) continue;
        const t = 1 - ring.life / ring.maxLife;
        const scale = 0.4 + (ring.r1 - 0.4) * (1 - (1 - t) * (1 - t));
        this.dummy.position.set(ring.x, ring.y, ring.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.setScalar(scale);
        this.dummy.updateMatrix();
        this.ringMesh.setMatrixAt(writeIdx, this.dummy.matrix);
        this.tmpColor.setHex(ring.color);
        this.ringMesh.setColorAt(writeIdx, this.tmpColor);
        this.rings[writeIdx] = ring;
        writeIdx++;
      }
      this.rings.length = writeIdx;
      this.ringMesh.count = writeIdx;
      this.ringMesh.instanceMatrix.needsUpdate = true;
      if (this.ringMesh.instanceColor) this.ringMesh.instanceColor.needsUpdate = true;
    }

    if (stormIntensity <= 0.04) {
      if (this.prevActiveRain > 0) {
        this.rainMesh.count = 0;
        this.prevActiveRain = 0;
      }
    } else {
      // World anchor: the raft/buildings stay fixed, so panning the camera must not move rain.
      // In a raid the anchor is the boat; in the shelter it is the raft origin.
      if (!this.rainAnchorSet) {
        for (const r of this.rainDrops) {
          r.x += camCenterX;
          r.z += camCenterZ;
        }
        this.lastRainAnchorX = camCenterX;
        this.lastRainAnchorZ = camCenterZ;
        this.rainAnchorSet = true;
      } else {
        const shiftX = camCenterX - this.lastRainAnchorX;
        const shiftZ = camCenterZ - this.lastRainAnchorZ;
        if (Math.abs(shiftX) > 0.001 || Math.abs(shiftZ) > 0.001) {
          for (const r of this.rainDrops) {
            r.x += shiftX;
            r.z += shiftZ;
          }
          this.lastRainAnchorX = camCenterX;
          this.lastRainAnchorZ = camCenterZ;
        }
      }
      this.rainWindTime += dt;
      const t = this.rainWindTime;
      // Cinematic diagonal wind slant with gentle veering gusts.
      const windX = 4.6 + Math.sin(t * 0.18) * 1.1;
      const windZ = 1.2 + Math.cos(t * 0.14) * 0.6;
      const activeRain = Math.min(220, Math.round(stormIntensity * 220));
      for (let i = 0; i < activeRain; i++) {
        const r = this.rainDrops[i];
        // Independent fall speeds plus a local gust field = uneven, non-metronomic rain.
        const localGust =
          0.78 + Math.sin(t * 0.9 + r.sway) * 0.24 + Math.sin(r.x * 0.16 + t * 0.33) * 0.18;
        const fall = r.spd * localGust;
        const vx = windX * r.wind * (0.85 + localGust * 0.22) + Math.sin(t * 1.4 + r.sway) * 0.22;
        const vz = windZ * r.wind * (0.85 + localGust * 0.22) + Math.cos(t * 1.1 + r.sway) * 0.18;
        r.y -= fall * dt;
        r.x += vx * dt;
        r.z += vz * dt;
        const dx = r.x - camCenterX;
        const dz = r.z - camCenterZ;
        if (r.y < -0.5 || Math.abs(dx) > 32 || Math.abs(dz) > 32) {
          const fresh = this.makeRainDrop(i);
          r.x = camCenterX + fresh.x;
          r.z = camCenterZ + fresh.z;
          r.y = fresh.y;
          r.spd = fresh.spd;
          r.size = fresh.size;
          r.wind = fresh.wind;
          r.sway = fresh.sway;
        }
        let nearCamScale = 1;
        if (camPos) {
          const cx = r.x - camPos.x;
          const cy = r.y - camPos.y;
          const cz = r.z - camPos.z;
          if (cx * cx + cy * cy + cz * cz < 6.5 * 6.5) {
            nearCamScale = 0;
          }
        }
        this.rainDirection.set(vx, -fall, vz).normalize();
        this.dummy.position.set(r.x, r.y, r.z);
        this.dummy.quaternion.setFromUnitVectors(this.rainUp, this.rainDirection);
        this.dummy.scale.set(
          r.size * nearCamScale,
          (0.9 + r.size * 0.75) * nearCamScale,
          r.size * nearCamScale
        );
        this.dummy.updateMatrix();
        this.rainMesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.rainMesh.count = activeRain;
      this.prevActiveRain = activeRain;
      this.rainMesh.instanceMatrix.needsUpdate = true;
    }

    let activeBursts = 0;
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy -= 8.0 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const t = p.life / p.maxLife;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar((0.35 + t * 0.85) * (p.scale ?? 1));
      this.dummy.updateMatrix();
      this.burstMesh.setMatrixAt(activeBursts, this.dummy.matrix);
      this.tmpColor.setHex(p.color);
      this.burstMesh.setColorAt(activeBursts, this.tmpColor);
      activeBursts++;
    }
    if (activeBursts > 0 || this.prevActiveBursts > 0) {
      this.burstMesh.count = activeBursts;
      this.burstMesh.instanceMatrix.needsUpdate = true;
      if (this.burstMesh.instanceColor) {
        this.burstMesh.instanceColor.needsUpdate = true;
      }
    }
    this.prevActiveBursts = activeBursts;

    // Shatter splinters: ballistic tumble, then they shrink away over their last 0.4s.
    let activeShatter = 0;
    for (const p of this.shatterPieces) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy -= 10 * dt;
      p.x += p.vx * dt;
      p.y = Math.max(0.15, p.y + p.vy * dt);
      p.z += p.vz * dt;
      p.rx += p.spinX * dt;
      p.ry += p.spinY * dt;
      p.rz += p.spinZ * dt;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.rx, p.ry, p.rz);
      this.dummy.scale.setScalar(p.size * Math.min(1, p.life / 0.4));
      this.dummy.updateMatrix();
      this.shatterMesh.setMatrixAt(activeShatter, this.dummy.matrix);
      this.tmpColor.setHex(p.color);
      this.shatterMesh.setColorAt(activeShatter, this.tmpColor);
      activeShatter++;
    }
    if (activeShatter > 0 || this.prevActiveShatter > 0) {
      this.shatterMesh.count = activeShatter;
      this.shatterMesh.instanceMatrix.needsUpdate = true;
      if (this.shatterMesh.instanceColor) this.shatterMesh.instanceColor.needsUpdate = true;
    }
    this.prevActiveShatter = activeShatter;
  }
}

