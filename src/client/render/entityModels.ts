import * as THREE from 'three';
import type { AvatarStyleId, PirateFaction, PirateTier } from '../../shared/types.ts';
import { PIRATE_FACTIONS } from '../../shared/config/threatsAndWeather.ts';
import { toonColor } from './primitiveHelpers.ts';
import { cloneSharedModel, disposeObject3D } from './geometryOwnership.ts';
import { mergeStaticSubtree } from './meshBatching.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import {
  createAttackFallbackModel,
  disposeAttackFallbacks,
  getHookAttackKey,
  getHookRopeStyle
} from './attackModels.ts';
import {
  attachAvatarGlbUpgrade,
  attachEntityGlbUpgrade,
  getAttachedHero,
  getBoatEntityKey,
  getLootBagEntityKey,
  getPirateBoatEntityKey,
  getPlayerAvatarEntityKey,
  getSeaSharkEntityKey
} from './entityGlb.ts';
import { updateHeroPose } from './heroRig.ts';
import { getActiveModelAssetManager, type ModelAssetManager } from './modelLoader.ts';

export { getHookRopeStyle };

const boatProtoCache = new WeakMap<MaterialKit, Map<string, THREE.Group>>();
const pirateProtoCache = new WeakMap<MaterialKit, Map<string, THREE.Group>>();
const sharkProtoCache = new WeakMap<MaterialKit, THREE.Group>();
const lootBagProtoCache = new WeakMap<MaterialKit, THREE.Group>();

function releasePrototypeGroup(root: THREE.Group, kit: MaterialKit): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.geometry) obj.geometry.userData = {};
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m && m !== kit.outlineMat) m.userData = {};
    }
  });
  disposeObject3D(root);
}

export function disposeEntityPrototypes(kit: MaterialKit): void {
  const boats = boatProtoCache.get(kit);
  if (boats) {
    for (const g of boats.values()) releasePrototypeGroup(g, kit);
    boats.clear();
    boatProtoCache.delete(kit);
  }
  const pirates = pirateProtoCache.get(kit);
  if (pirates) {
    for (const g of pirates.values()) releasePrototypeGroup(g, kit);
    pirates.clear();
    pirateProtoCache.delete(kit);
  }
  const shark = sharkProtoCache.get(kit);
  if (shark) {
    releasePrototypeGroup(shark, kit);
    sharkProtoCache.delete(kit);
  }
  const bag = lootBagProtoCache.get(kit);
  if (bag) {
    releasePrototypeGroup(bag, kit);
    lootBagProtoCache.delete(kit);
  }
  disposeAttackFallbacks(kit);
}

export interface PlayerActorRig {
  root: THREE.Group;
  boatGroup: THREE.Group;
  boatTierMeshes: Record<1 | 2 | 3 | 4, THREE.Group>;
  boatLv2Group: THREE.Group;
  boatLv3Group: THREE.Group;
  boatBoostFlame: THREE.Group;
  boatMarkerRing: THREE.Group;
  diverGroup: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  leftLegPivot: THREE.Group;
  rightLegPivot: THREE.Group;
  propeller: THREE.Object3D;
  weaponMounts: [THREE.Group, THREE.Group, THREE.Group];
  backTanks: THREE.Group;
  mechanicWrench: THREE.Group | null;
  teamRing: THREE.Mesh;
}

function applyClawTemplate(target: THREE.Group, template: THREE.Group, level: 1 | 2 | 3): void {
  const cloned = cloneSharedModel(template);
  target.clear();
  for (const child of [...cloned.children]) {
    child.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    target.add(child);
  }
  target.userData.hookLevel = level;
}

/**
 * Builds a level-scaled cel-shaded grappling claw (`hookByLevel` Lv1–3) for active salvage hooks.
 * Immediately uses the prewarmed Draco+WebP GLB if cached, otherwise starts with the matching
 * procedural fallback and upgrades in place once the GLB finishes loading.
 */
export function createGrapplingClawModel(
  kit: MaterialKit,
  level: 1 | 2 | 3 = 1,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const g = new THREE.Group();
  updateGrapplingClawLevel(g, kit, level, modelLoader);
  return g;
}

/** Updates an existing grappling claw wrapper in place when the player's hook level changes. */
export function updateGrapplingClawLevel(
  clawGroup: THREE.Group,
  kit: MaterialKit,
  level: 1 | 2 | 3,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): void {
  const normLv: 1 | 2 | 3 = level >= 3 ? 3 : level === 2 ? 2 : 1;
  if (clawGroup.userData.hookLevel === normLv && clawGroup.children.length > 0 && clawGroup.userData.clawUpgraded) {
    return;
  }
  const key = getHookAttackKey(normLv);
  const cached = modelLoader?.getCachedTemplate(key);
  if (cached) {
    applyClawTemplate(clawGroup, cached, normLv);
    clawGroup.userData.clawUpgraded = true;
    return;
  }
  if (clawGroup.userData.hookLevel !== normLv || clawGroup.children.length === 0) {
    applyClawTemplate(clawGroup, createAttackFallbackModel(kit, key), normLv);
    clawGroup.userData.clawUpgraded = false;
  }
  if (modelLoader && clawGroup.userData.clawLoadingLevel !== normLv) {
    clawGroup.userData.clawLoadingLevel = normLv;
    void modelLoader.tryLoadGlb(key, kit).then((tpl) => {
      if (!tpl || clawGroup.userData.hookLevel !== normLv) return;
      applyClawTemplate(clawGroup, tpl, normLv);
      clawGroup.userData.clawUpgraded = true;
    });
  }
}

export interface PlayerPoseOptions {
  animTime: number;
  speed: number;
  inRaid: boolean;
  inBoat: boolean;
  submerged: boolean;
  weaponLevel: 1 | 2 | 3;
  boatLevel?: 1 | 2 | 3 | 4;
}

interface CharacterColors {
  skin: number;
  hair: number;
  hairHighlight: number;
  upperSuit: number;
  pants: number;
  vest: number;
  shoe: number;
}

const CHARACTER_COLORS: Record<AvatarStyleId, CharacterColors> = {
  orange_diver: {
    skin: 0xf4b386,
    hair: 0x5c2d16,
    hairHighlight: 0x7c3e1d,
    upperSuit: 0x1e3550,
    pants: 0x1e3550,
    vest: 0xff6b1a,
    shoe: 0x3a5a78
  },
  cyan_ranger: {
    skin: 0xe6a173,
    hair: 0x4a2511,
    hairHighlight: 0x6b3a1d,
    upperSuit: 0xd8c9ac,
    pants: 0x334155,
    vest: 0x2b394a,
    shoe: 0x3e2723
  },
  lime_tinker: {
    skin: 0xb66e42,
    hair: 0x292524,
    hairHighlight: 0x44403c,
    upperSuit: 0x9333ea,
    pants: 0x4a6967,
    vest: 0xa68958,
    shoe: 0x7c3f23
  }
};

function markNoOutline<T extends THREE.Object3D>(obj: T): T {
  obj.userData.noOutline = true;
  return obj;
}

function toonMat(color: number, kit: MaterialKit): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({ color, gradientMap: kit.toonGradient });
}

function addComicFace(headGroup: THREE.Group, pal: CharacterColors, kit: MaterialKit, hasGoatee: boolean): void {
  const eyeWhiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eyeDarkMat = new THREE.MeshBasicMaterial({ color: 0x1b242c });
  const blushMat = new THREE.MeshBasicMaterial({ color: 0xeb8469 });
  const skinMat = toonMat(pal.skin, kit);
  const hairMat = toonMat(pal.hair, kit);

  // Ears
  for (const sx of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.052, 8, 8), skinMat);
    ear.scale.set(0.6, 1.0, 0.75);
    ear.position.set(sx * 0.215, -0.01, -0.01);
    headGroup.add(ear);
  }

  // Cheerful cartoon eyes on +Z face (marked noOutline so outline shells never cover them)
  for (const sx of [-1, 1]) {
    const sclera = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.042, 10, 8), eyeWhiteMat));
    sclera.scale.set(0.95, 1.15, 0.45);
    sclera.position.set(sx * 0.082, 0.01, 0.202);

    const pupil = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 8), eyeDarkMat));
    pupil.scale.set(0.95, 1.1, 0.5);
    pupil.position.set(sx * 0.082, 0.008, 0.218);

    const shine = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.01, 6, 6), eyeWhiteMat));
    shine.position.set(sx * 0.082 + 0.01, 0.022, 0.228);

    const brow = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.078, 0.02, 0.022), hairMat));
    brow.position.set(sx * 0.082, 0.068, 0.206);
    brow.rotation.z = sx * -0.1;

    const cheek = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.028, 6, 6), blushMat));
    cheek.scale.set(1.2, 0.7, 0.35);
    cheek.position.set(sx * 0.135, -0.042, 0.188);

    headGroup.add(sclera, pupil, shine, brow, cheek);
  }

  // Nose & expressive comic smile
  const nose = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), skinMat));
  nose.scale.set(0.95, 0.85, 1.15);
  nose.position.set(0, -0.028, 0.228);

  const smile = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.026, 0.022), eyeWhiteMat));
  smile.position.set(0, -0.092, 0.206);

  const mouthRim = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.112, 0.042, 0.018), eyeDarkMat));
  mouthRim.position.set(0, -0.092, 0.201);

  headGroup.add(nose, mouthRim, smile);

  if (hasGoatee) {
    const beard = markNoOutline(new THREE.Mesh(new THREE.ConeGeometry(0.048, 0.08, 6), hairMat));
    beard.rotation.x = Math.PI;
    beard.position.set(0, -0.17, 0.17);
    headGroup.add(beard);
  }
}

function buildProtagonistHeadGear(headGroup: THREE.Group, pal: CharacterColors, kit: MaterialKit): void {
  const hairMat = toonMat(pal.hair, kit);
  const hairHiMat = toonMat(pal.hairHighlight, kit);
  const orangeMat = toonMat(pal.vest, kit);
  const strapMat = toonMat(0x1e293b, kit);
  const snorkelBlueMat = toonMat(0x38556e, kit);

  // Crown & nape hair dome
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.242, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.68),
    hairMat
  );
  hairCap.rotation.x = -0.35;
  hairCap.position.set(0, 0.025, -0.02);
  headGroup.add(hairCap);

  // Signature messy spiky chestnut hair tufts visible from top, front & behind (Artwork 4)
  const spikeConfigs: Array<[number, number, number, number, number, number, number, number]> = [
    [0, 0.29, 0.04, 0.078, 0.23, 0.18, 0, -0.08],
    [-0.14, 0.25, 0.06, 0.072, 0.22, 0.14, 0.42, 0.12],
    [0.14, 0.25, 0.06, 0.072, 0.22, 0.14, -0.45, -0.08],
    [-0.22, 0.15, 0.02, 0.068, 0.21, 0.05, 0.85, 0.18],
    [0.22, 0.15, 0.02, 0.068, 0.21, 0.05, -0.85, -0.18],
    [-0.08, 0.24, -0.13, 0.074, 0.22, -0.58, 0.28, 0],
    [0.09, 0.23, -0.14, 0.074, 0.22, -0.62, -0.3, 0],
    [0, 0.12, -0.23, 0.075, 0.22, -1.12, 0, 0],
    [-0.15, 0.07, -0.19, 0.064, 0.19, -1.05, 0.52, 0],
    [0.15, 0.07, -0.19, 0.064, 0.19, -1.05, -0.52, 0],
    [-0.12, 0.13, 0.17, 0.052, 0.14, 1.1, 0.45, 0],
    [0.12, 0.13, 0.17, 0.052, 0.14, 1.1, -0.45, 0]
  ];
  spikeConfigs.forEach(([x, y, z, r, h, rx, rz, ry], idx) => {
    const spike = new THREE.Mesh(
      new THREE.ConeGeometry(r, h, 5),
      idx % 2 === 0 ? hairMat : hairHiMat
    );
    spike.position.set(x, y, z);
    spike.rotation.set(rx, ry, rz);
    headGroup.add(spike);
  });

  // Forehead orange & cyan dive mask (潜水面镜)
  const strap = markNoOutline(
    new THREE.Mesh(new THREE.CylinderGeometry(0.235, 0.235, 0.055, 16, 1, true), strapMat)
  );
  strap.position.set(0, 0.085, 0);
  strap.rotation.x = -0.18;

  const maskFrame = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.155, 0.1), orangeMat);
  maskFrame.position.set(0, 0.105, 0.195);
  maskFrame.rotation.x = -0.22;

  const maskInner = markNoOutline(
    new THREE.Mesh(new THREE.BoxGeometry(0.305, 0.11, 0.108), kit.glassCyan)
  );
  maskInner.position.set(0, 0.105, 0.2);
  maskInner.rotation.x = -0.22;

  const maskGlint = markNoOutline(
    new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.09, 0.114),
      new THREE.MeshBasicMaterial({ color: 0xe0f7ff, transparent: true, opacity: 0.72 })
    )
  );
  maskGlint.position.set(-0.075, 0.105, 0.203);
  maskGlint.rotation.set(-0.22, 0, 0.28);

  const maskNose = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.06, 0.085), strapMat);
  maskNose.position.set(0, 0.052, 0.205);
  maskNose.rotation.x = -0.22;

  headGroup.add(strap, maskFrame, maskInner, maskGlint, maskNose);

  // Curved J-snorkel clipped to character's left ear (+X, matching Artwork 4 portrait)
  const snorkelUpperCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.245, 0.29, 0.01),
    new THREE.Vector3(0.252, 0.17, 0.02),
    new THREE.Vector3(0.25, 0.03, 0.04)
  ]);
  const snorkelUpper = new THREE.Mesh(
    new THREE.TubeGeometry(snorkelUpperCurve, 8, 0.032, 8, false),
    orangeMat
  );

  const snorkelLowerCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.25, 0.03, 0.04),
    new THREE.Vector3(0.25, -0.08, 0.06),
    new THREE.Vector3(0.21, -0.115, 0.115),
    new THREE.Vector3(0.165, -0.11, 0.14)
  ]);
  const snorkelLower = new THREE.Mesh(
    new THREE.TubeGeometry(snorkelLowerCurve, 10, 0.034, 8, false),
    snorkelBlueMat
  );

  headGroup.add(snorkelUpper, snorkelLower);
}

function buildMechanicHeadGear(headGroup: THREE.Group, pal: CharacterColors, kit: MaterialKit): void {
  const hairMat = toonMat(pal.hair, kit);
  const goggleMat = toonMat(0x334155, kit);
  const emeraldMat = toonMat(0x34d399, kit);

  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.65),
    hairMat
  );
  hairCap.rotation.x = -0.35;
  hairCap.position.set(0, 0.03, -0.02);

  const bun = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), hairMat);
  bun.position.set(0, -0.01, -0.24);

  const goggleBand = markNoOutline(
    new THREE.Mesh(new THREE.CylinderGeometry(0.236, 0.236, 0.05, 16, 1, true), goggleMat)
  );
  goggleBand.position.set(0, 0.11, 0);
  goggleBand.rotation.x = -0.16;

  const goggleFrame = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.1), goggleMat);
  goggleFrame.position.set(0, 0.125, 0.195);
  goggleFrame.rotation.x = -0.22;

  const goggleGlass = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.09, 0.11), emeraldMat));
  goggleGlass.position.set(0, 0.125, 0.2);
  goggleGlass.rotation.x = -0.22;

  headGroup.add(hairCap, bun, goggleBand, goggleFrame, goggleGlass);
}

function buildTinkerHeadGear(headGroup: THREE.Group, pal: CharacterColors, kit: MaterialKit): void {
  const hairMat = toonMat(pal.hair, kit);
  const hatMat = toonMat(0xd4be8d, kit);
  const bandMat = toonMat(0x6b7044, kit);

  const hairBack = new THREE.Mesh(
    new THREE.SphereGeometry(0.238, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.72),
    hairMat
  );
  hairBack.rotation.x = -0.45;
  hairBack.position.set(0, -0.02, -0.03);

  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.46, 0.045, 18), hatMat);
  brim.position.set(0, 0.14, 0);
  brim.rotation.x = -0.08;

  const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.24, 0.17, 14), hatMat);
  crown.position.set(0, 0.235, -0.01);

  const hatBand = markNoOutline(new THREE.Mesh(new THREE.CylinderGeometry(0.238, 0.245, 0.04, 14), bandMat));
  hatBand.position.set(0, 0.18, -0.01);

  headGroup.add(hairBack, brim, crown, hatBand);
}

function buildWeaponMounts(kit: MaterialKit, orangeMat: THREE.Material): {
  mounts: [THREE.Group, THREE.Group, THREE.Group];
  backTanks: THREE.Group;
} {
  // Back-mounted twin neon-orange saltwater pressure drums + hoses (reference sheet weapon).
  const backTanks = new THREE.Group();
  for (const bx of [-0.13, 0.13]) {
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.4, 10), orangeMat);
    tank.position.set(bx, 1.02, -0.24);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.06, 8), kit.steel);
    cap.position.set(bx, 1.24, -0.24);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.092, 0.018, 5, 10), kit.darkSteel);
    band.rotation.x = Math.PI / 2;
    band.position.set(bx, 0.96, -0.24);
    backTanks.add(tank, cap, band);
  }
  for (const [hx, hy, hz, rot] of [
    [0.1, 0.86, -0.18, 0.7],
    [-0.1, 0.9, -0.2, -0.6]
  ] as const) {
    const hose = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.022, 5, 10, Math.PI * 1.1), kit.darkSteel);
    hose.position.set(hx, hy, hz);
    hose.rotation.set(0.4, rot, 0.2);
    backTanks.add(hose);
  }
  backTanks.visible = false;

  // Lv1: Compact plastic-bottle High-Pressure Saltwater Cannon in right hand
  const w1 = new THREE.Group();
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.16, 0.34), kit.steel);
  stock.position.set(0, 0, 0.08);
  const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.095, 0.42, 10), kit.glassCyan);
  bottle.rotation.x = Math.PI / 2;
  bottle.position.set(0, 0.04, 0.24);
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 0.12, 8), orangeMat);
  nozzle.rotation.x = Math.PI / 2;
  nozzle.position.set(0, 0.04, 0.48);
  const pumpRod = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.28, 6), kit.steel);
  pumpRod.rotation.x = Math.PI / 2;
  pumpRod.position.set(0.07, -0.02, 0.1);
  const pumpHandle = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.018, 5, 10), kit.hullRed);
  pumpHandle.rotation.y = Math.PI / 2;
  pumpHandle.position.set(0.07, -0.02, -0.04);
  const gauge = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 8), kit.ceramicWhite);
  gauge.rotation.z = Math.PI / 2;
  gauge.position.set(-0.07, 0.1, 0.2);
  const hose = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.016, 5, 10, Math.PI), kit.darkSteel);
  hose.position.set(-0.03, -0.04, 0.34);
  hose.rotation.set(0.3, 0, 0.2);
  w1.add(stock, bottle, nozzle, pumpRod, pumpHandle, gauge, hose);

  // Lv2: Electric Copper-Wrapped Driftwood Paddle
  const w2 = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.038, 0.96, 8), kit.woodDeck);
  shaft.rotation.x = Math.PI * 0.42;
  shaft.position.set(0, 0.08, 0.26);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.36, 0.045), kit.copper);
  blade.rotation.x = Math.PI * 0.42;
  blade.position.set(0, 0.2, 0.62);
  // copper coil wraps + duct-taped battery pack + glowing electrode tips (electric paddle sheet)
  for (let i = 0; i < 3; i++) {
    const coil = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.012, 5, 10), kit.copper);
    coil.rotation.x = Math.PI * 0.42;
    coil.position.set(0, 0.02 + i * 0.045, 0.1 + i * 0.08);
    w2.add(coil);
  }
  const battery = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 0.16), kit.hazard);
  battery.position.set(0, -0.02, -0.02);
  const electrode = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), kit.glowCyan);
  electrode.position.set(0, 0.18, 0.56);
  const electrode2 = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6), kit.glowYellow);
  electrode2.position.set(0.1, 0.12, 0.5);
  w2.add(shaft, blade, battery, electrode, electrode2);
  w2.visible = false;

  // Lv3: CRT Sonic Megaphone
  const w3 = new THREE.Group();
  const crtBox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.22), kit.brassGold);
  crtBox.position.set(0, 0.02, 0.12);
  const horn = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.34, 10), kit.steel);
  horn.rotation.x = -Math.PI / 2;
  horn.position.set(0, 0.16, 0.28);
  const hornRim = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.022, 5, 12), kit.darkSteel);
  hornRim.rotation.y = Math.PI / 2;
  hornRim.position.set(0, 0.16, 0.45);
  const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.03, 8), kit.hullRed);
  knob.rotation.z = Math.PI / 2;
  knob.position.set(0.13, 0.06, 0.05);
  const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.26, 5), kit.steel);
  antenna.position.set(-0.09, 0.24, 0.0);
  antenna.rotation.z = 0.3;
  // comic sound-wave rings
  for (let i = 0; i < 2; i++) {
    const wave = new THREE.Mesh(new THREE.TorusGeometry(0.2 + i * 0.07, 0.012, 4, 14, Math.PI * 1.2), kit.glowYellow);
    wave.rotation.y = Math.PI / 2;
    wave.position.set(0.02, 0.18 + i * 0.03, 0.46 + i * 0.03);
    w3.add(wave);
  }
  w3.add(crtBox, horn, hornRim, knob, antenna);
  w3.visible = false;

  return { mounts: [w1, w2, w3], backTanks };
}


/**
 * Towed teardrop fishing net behind the boat: a translucent drop-shaped membrane with a
 * proper knotted rope grid (longitudinal + transverse lines), rim rope and two tow lines.
 */
function buildTowedTeardropNet(kit: MaterialKit): THREE.Group {
  const group = new THREE.Group();
  const segs = 30;
  const length = 4.4;
  const startZ = -1.45;
  const y = 0.1;
  const halfWidth = (t: number): number => {
    // Water-drop silhouette: narrow neck at the stern, widening into a bulb, then a
    // rounded semicircular tail cap (instead of the old flat wide end).
    const clamped = Math.max(0, Math.min(1, t));
    const grow = Math.sin((Math.PI / 2) * Math.min(1, clamped / 0.86));
    const capT = Math.max(0, (clamped - 0.86) / 0.14);
    const cap = Math.sqrt(Math.max(0, 1 - capT * capT));
    return (0.16 + 1.34 * grow) * cap;
  };
  const pointAt = (t: number, side: number): THREE.Vector3 =>
    new THREE.Vector3(side * halfWidth(t), y, startZ - t * length);

  // Translucent teardrop membrane (two triangles per length segment).
  const verts: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const l = pointAt(t, -1);
    const r = pointAt(t, 1);
    verts.push(l.x, l.y, l.z, r.x, r.y, r.z);
    if (i < segs) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }
  const fillGeo = new THREE.BufferGeometry();
  fillGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  fillGeo.setIndex(indices);
  const fillMat = new THREE.MeshBasicMaterial({
    color: 0xc8f0e8,
    transparent: true,
    opacity: 0.17,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  group.add(markNoOutline(new THREE.Mesh(fillGeo, fillMat)));

  const ropeMat = new THREE.LineBasicMaterial({
    color: 0xf4e4bd,
    transparent: true,
    opacity: 0.94,
    depthWrite: false
  });

  // Rim rope around the teardrop.
  const rimPts: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) rimPts.push(pointAt(i / segs, -1));
  for (let i = segs; i >= 0; i--) rimPts.push(pointAt(i / segs, 1));
  const rim = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(rimPts), ropeMat);
  group.add(rim);

  // Grid: longitudinal ropes (converge at the ends) + transverse ropes across the net.
  const grid: THREE.Vector3[] = [];
  const addSegment = (a: THREE.Vector3, b: THREE.Vector3) => grid.push(a, b);
  for (const u of [-1, -0.66, -0.33, 0, 0.33, 0.66, 1]) {
    let prev: THREE.Vector3 | null = null;
    for (let i = 0; i <= 18; i++) {
      const t = 0.025 + (i / 18) * 0.95;
      const p = pointAt(t, u);
      if (prev) addSegment(prev, p);
      prev = p;
    }
  }
  for (let i = 1; i <= 10; i++) {
    const t = i / 11;
    addSegment(pointAt(t, -1), pointAt(t, 1));
  }
  const gridLines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(grid), ropeMat);
  group.add(gridLines);

  // Two tow ropes from the stern cleats to the net mouth.
  const towMat = new THREE.LineBasicMaterial({ color: 0xd8c49a, transparent: true, opacity: 0.9 });
  for (const side of [-1, 1]) {
    const tow = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(side * 0.42, 0.2, -1.18),
        pointAt(0.015, side)
      ]),
      towMat
    );
    group.add(tow);
  }

  // Tiny cork floats keep the silhouette readable from a distance.
  for (const [t, side] of [[0.18, -1], [0.18, 1], [0.58, -1], [0.58, 1]] as Array<[number, number]>) {
    const p = pointAt(t, side);
    const float = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.1, 7, 5), kit.glowYellow));
    float.position.set(p.x, y + 0.06, p.z);
    group.add(float);
  }

  return group;
}

/**
 * Extrudes a sharp, nautical pointed hull facing strictly along +Z (bow at +bowZ, stern at sternZ).
 */
function createPointedHullGeo(
  halfW: number,
  sternZ: number,
  shoulderZ: number,
  bowZ: number,
  depth: number
): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-halfW * 0.72, sternZ);
  s.lineTo(halfW * 0.72, sternZ);
  s.lineTo(halfW, shoulderZ);
  s.lineTo(0, bowZ);
  s.lineTo(-halfW, shoulderZ);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.07,
    bevelSegments: 2
  });
  geo.rotateX(Math.PI / 2);
  geo.translate(0, depth * 0.5, 0);
  geo.clearGroups();
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds one of the 4 distinct salvage vessel models facing strictly along +Z:
 *  - Lv.1 红澡盆打捞船 (hollow red claw-foot bathtub)
 *  - Lv.2 双浮筒摩托打捞艇 (ocean-teal speedboat + twin yellow/orange pontoons + windshield + crane jib)
 *  - Lv.3 铁甲废土打捞拖船 (riveted steel trawler + hazard ram prow + wheelhouse + crane davit + twin cyan turbos)
 *  - Lv.4 海皇级电鳗旗舰艇 (obsidian & gold dreadnought + gilded double-blade ram + energy harpoon turret + radar + plasma nacelles)
 */
export function buildBoatTierMesh(
  kit: MaterialKit,
  tier: 1 | 2 | 3 | 4,
  isTeammate: boolean,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getBoatEntityKey(tier);
  if (modelLoader?.getCachedTemplate(key)) {
    const wrapper = new THREE.Group();
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader, {
      onAfterSwap: (w) => {
        w.userData.mooredRadar = undefined;
        w.userData.mooredFlags = undefined;
      }
    });
    return wrapper;
  }

  const cacheKey = `${tier}:${isTeammate ? 1 : 0}`;
  let byKey = boatProtoCache.get(kit);
  if (!byKey) {
    byKey = new Map();
    boatProtoCache.set(kit, byKey);
  }
  const cached = byKey.get(cacheKey);
  if (cached) {
    const inst = cloneSharedModel(cached);
    if (modelLoader) {
      attachEntityGlbUpgrade(inst, key, kit, modelLoader, {
        onAfterSwap: (w) => {
          w.userData.mooredRadar = undefined;
          w.userData.mooredFlags = undefined;
        }
      });
    }
    return inst;
  }

  const g = new THREE.Group();
  const hullMat = isTeammate ? kit.hullRed : kit.pirateHull;
  const teal = toonColor(kit, 0x16879c);
  const orangeFloat = toonColor(kit, 0xe85d22);
  const obsidian = toonColor(kit, 0x1e293b);
  const creamStripe = toonColor(kit, 0xf8fafc);

  if (tier === 1) {
    // --- Tier 1: Red & Cream Hollow Claw-Foot Bathtub Salvage Boat ---
    const tubGeo = new THREE.CylinderGeometry(1.5, 1.15, 0.85, 20, 1, true);
    tubGeo.scale(0.84, 1, 1.32);
    const hull = new THREE.Mesh(tubGeo, hullMat);
    hull.position.y = 0.05;

    const innerCeramicMat = new THREE.MeshToonMaterial({
      color: 0xf7efe1,
      gradientMap: kit.toonGradient,
      side: THREE.BackSide
    });
    const innerTubGeo = new THREE.CylinderGeometry(1.42, 1.08, 0.82, 20, 1, true);
    innerTubGeo.scale(0.84, 1, 1.32);
    const innerHull = markNoOutline(new THREE.Mesh(innerTubGeo, innerCeramicMat));
    innerHull.position.y = 0.06;

    const tubBottomGeo = new THREE.CircleGeometry(1.13, 20);
    tubBottomGeo.rotateX(-Math.PI / 2);
    tubBottomGeo.scale(0.84, 1, 1.32);
    const tubBottom = markNoOutline(new THREE.Mesh(tubBottomGeo, innerCeramicMat));
    tubBottom.position.y = -0.34;
    const tubOuterBottomGeo = new THREE.CircleGeometry(1.15, 20);
    tubOuterBottomGeo.rotateX(Math.PI / 2);
    tubOuterBottomGeo.scale(0.84, 1, 1.32);
    const tubOuterBottom = markNoOutline(new THREE.Mesh(tubOuterBottomGeo, hullMat));
    tubOuterBottom.position.y = -0.37;

    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.16, 8, 24), kit.ceramicWhite);
    rim.rotation.x = Math.PI / 2;
    rim.scale.set(0.84, 1.32, 1);
    rim.position.y = 0.48;

    for (const [fx, fz] of [
      [-0.88, 1.08],
      [0.88, 1.08],
      [-0.88, -1.08],
      [0.88, -1.08]
    ]) {
      const foot = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), kit.brassGold);
      foot.scale.set(1.1, 0.75, 1.25);
      foot.position.set(fx, -0.32, fz);
      g.add(foot);
    }

    for (let i = -2; i <= 2; i++) {
      const plankLen = i === 0 ? 2.45 : Math.abs(i) === 1 ? 2.25 : 1.85;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, plankLen), kit.woodDeck);
      plank.position.set(i * 0.36, 0.14, 0.04);
      g.add(plank);
    }
    for (const bz of [-0.62, 0.62]) {
      const beam = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.05, 0.14), kit.woodTrim));
      beam.position.set(0, 0.1, bz);
      g.add(beam);
    }
    const sternBench = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.09, 0.38), kit.woodTrim);
    sternBench.position.set(0, 0.34, -0.78);

    const winchStand = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.42, 0.52), kit.steel);
    winchStand.position.set(0, 0.36, 0.92);
    for (const sx of [-0.34, 0.34]) {
      const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 0.38), kit.darkSteel);
      cheek.position.set(sx, 0.62, 0.92);
      g.add(cheek);
    }
    const winchDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.58, 12), kit.ropeTan);
    winchDrum.rotation.z = Math.PI / 2;
    winchDrum.position.set(0, 0.66, 0.92);
    const winchCrank = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.24, 0.06), kit.brassGold);
    winchCrank.position.set(0.42, 0.72, 0.92);
    const ropeCoil = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.09, 6, 14), kit.ropeTan);
    ropeCoil.rotation.x = Math.PI / 2;
    ropeCoil.position.set(-0.36, 0.22, 1.38);

    const anchorShank = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.58, 0.08), kit.darkSteel);
    anchorShank.position.set(-1.18, 0.02, 1.05);
    const anchorFluke = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.06, 6, 10, Math.PI), kit.darkSteel);
    anchorFluke.rotation.z = Math.PI;
    anchorFluke.position.set(-1.18, -0.22, 1.05);

    for (const sx of [-1.25, 1.25]) {
      const bumper = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.4, 4, 8), kit.steel);
      bumper.position.set(sx, 0.14, 0.15);
      g.add(bumper);
    }

    const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.48, 0.46), kit.rustIron);
    consoleBox.position.set(0, 0.4, -0.96);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.04, 6, 12), kit.brassGold);
    wheel.position.set(0.22, 0.74, -1.04);
    const compassHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.12, 10), kit.darkSteel);
    compassHousing.position.set(-0.22, 0.68, -0.96);
    const compassGlow = markNoOutline(new THREE.Mesh(new THREE.CircleGeometry(0.075, 10), kit.glowCyan));
    compassGlow.rotation.x = -Math.PI / 2;
    compassGlow.position.set(-0.22, 0.745, -0.96);
    const motorHead = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.48), kit.steel);
    motorHead.position.set(0, 0.58, -1.92);

    g.add(
      hull,
      innerHull,
      tubBottom,
      tubOuterBottom,
      rim,
      sternBench,
      winchStand,
      winchDrum,
      winchCrank,
      ropeCoil,
      anchorShank,
      anchorFluke,
      consoleBox,
      wheel,
      compassHousing,
      compassGlow,
      motorHead
    );
  } else if (tier === 2) {
    // --- Tier 2: Ocean-Teal Twin-Pontoon Salvage Skiff (~4.0m long) ---
    const lowerHull = new THREE.Mesh(createPointedHullGeo(0.94, -1.78, 0.58, 2.08, 0.44), teal);
    lowerHull.position.y = -0.14;
    const stripeHull = markNoOutline(
      new THREE.Mesh(createPointedHullGeo(0.9, -1.74, 0.56, 2.04, 0.12), creamStripe)
    );
    stripeHull.position.y = -0.26;
    const gunwaleRim = new THREE.Mesh(createPointedHullGeo(0.98, -1.8, 0.6, 2.1, 0.14), kit.darkSteel);
    gunwaleRim.position.y = 0.24;

    // Wooden foredeck planks + strapped cargo crate
    for (let i = -2; i <= 2; i++) {
      const len = i === 0 ? 2.75 : Math.abs(i) === 1 ? 2.25 : 1.5;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.06, len), kit.woodDeck);
      plank.position.set(i * 0.3, 0.33, 0.05);
      g.add(plank);
    }
    const crate = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.42, 0.54), kit.woodTrim);
    crate.position.set(0, 0.55, 1.05);
    for (const cz of [-0.14, 0.14]) {
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.45, 0.07), kit.darkSteel);
      strap.position.set(0, 0.55, 1.05 + cz);
      g.add(strap);
    }

    // Angled translucent cyan glass windshield frame + pilot console & bench
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.48, 0.08), kit.glassCyan);
    windshield.position.set(0, 0.66, 0.36);
    windshield.rotation.x = -0.42;
    const frameTop = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.07, 0.11), kit.darkSteel);
    frameTop.position.set(0, 0.87, 0.26);
    const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.44, 0.42), kit.darkSteel);
    consoleBox.position.set(0, 0.5, 0.12);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.04, 6, 12), kit.brassGold);
    wheel.position.set(0, 0.72, -0.14);
    const bench = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.26, 0.42), orangeFloat);
    bench.position.set(0, 0.46, -1.16);

    // Side salvage jib crane arm with hanging cable & hook
    const jibMast = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.05, 0.14), kit.hazard);
    jibMast.position.set(-0.84, 0.84, 0.32);
    const jibBoom = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.95), kit.hazard);
    jibBoom.position.set(-0.84, 1.42, 0.7);
    jibBoom.rotation.x = -0.32;
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.55, 5), kit.steel);
    cable.position.set(-0.84, 1.24, 1.12);
    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.12), kit.darkSteel);
    hook.position.set(-0.84, 0.92, 1.12);

    // Twin oversized yellow & orange torpedo pontoons strapped by dark steel outriggers
    for (const sx of [-1.42, 1.42]) {
      const pontoon = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 1.95, 6, 12), kit.barrelYellow);
      pontoon.rotation.x = Math.PI / 2;
      pontoon.position.set(sx, 0.08, -0.1);
      const bowCap = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.52, 12), orangeFloat);
      bowCap.rotation.x = Math.PI / 2;
      bowCap.position.set(sx, 0.08, 1.12);
      const sternCap = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.45, 12), orangeFloat);
      sternCap.rotation.x = -Math.PI / 2;
      sternCap.position.set(sx, 0.08, -1.32);
      g.add(pontoon, bowCap, sternCap);
      for (const sz of [-0.62, 0.52]) {
        const strap = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.04, 6, 14), kit.darkSteel);
        strap.position.set(sx, 0.08, sz);
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.11, 0.16), kit.darkSteel);
        strut.position.set(Math.sign(sx) * 1.12, 0.24, sz);
        g.add(strap, strut);
      }
    }

    // Quad angled chrome stern exhausts + outboard drive
    for (const sx of [-0.46, -0.22, 0.22, 0.46]) {
      const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.68, 8), kit.steel);
      exhaust.position.set(sx, 0.72, -1.94);
      exhaust.rotation.x = -0.45;
      g.add(exhaust);
    }
    const outboard = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.56, 0.52), kit.darkSteel);
    outboard.position.set(0, 0.54, -2.02);

    g.add(
      lowerHull,
      stripeHull,
      gunwaleRim,
      crate,
      windshield,
      frameTop,
      consoleBox,
      wheel,
      bench,
      jibMast,
      jibBoom,
      cable,
      hook,
      outboard
    );
  } else if (tier === 3) {
    // --- Tier 3: Riveted Armored Scrap-Iron Salvage Trawler (~4.8m long) ---
    const hull = new THREE.Mesh(createPointedHullGeo(1.1, -2.08, 0.75, 2.38, 0.58), kit.darkSteel);
    hull.position.y = -0.1;
    const rustBelt = new THREE.Mesh(createPointedHullGeo(1.13, -2.04, 0.76, 2.4, 0.2), kit.rustIron);
    rustBelt.position.y = -0.28;
    const deck = new THREE.Mesh(createPointedHullGeo(0.98, -1.98, 0.7, 2.22, 0.12), kit.woodTrim);
    deck.position.y = 0.42;

    // Side riveted armor shields
    for (const sx of [-1.14, 1.14]) {
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.62, 2.58), kit.steel);
      plate.position.set(sx, 0.44, -0.35);
      g.add(plate);
      for (const rz of [-1.25, -0.35, 0.55]) {
        const rivet = new THREE.Mesh(new THREE.SphereGeometry(0.045, 6, 5), kit.brassGold);
        rivet.position.set(sx + Math.sign(sx) * 0.08, 0.54, rz);
        g.add(rivet);
      }
    }

    // Bold pointed Yellow-and-Black Hazard Steel Ramming Prow hugging the trawler bow cleanly
    const ramWedge = new THREE.Mesh(createPointedHullGeo(0.58, 1.78, 2.02, 2.68, 0.74), kit.hazard);
    ramWedge.position.y = -0.05;
    const keelBeak = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.56, 0.58), kit.darkSteel);
    keelBeak.position.set(0, 0.22, 2.42);

    // Open work foredeck cargo box + Standing pilot space at z = +0.62
    const foreCargo = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.46, 0.56), kit.steel);
    foreCargo.position.set(0, 0.7, 1.16);

    // Elevated corrugated wheelhouse cabin at stern with glowing warm golden windows + searchlight
    const wheelhouse = new THREE.Mesh(new THREE.BoxGeometry(1.48, 1.05, 1.25), kit.rustIron);
    wheelhouse.position.set(0, 1.12, -0.78);
    const cabinRoof = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.12, 1.42), kit.darkSteel);
    cabinRoof.position.set(0, 1.7, -0.78);
    cabinRoof.rotation.x = -0.08;
    for (const wx of [-0.42, 0.42]) {
      const win = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.38, 0.07), kit.glowYellow));
      win.position.set(wx, 1.28, -0.14);
      g.add(win);
    }
    for (const wz of [-0.45, -1.05]) {
      for (const side of [-0.76, 0.76]) {
        const port = markNoOutline(new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.06, 10), kit.glowYellow));
        port.rotation.z = Math.PI / 2;
        port.position.set(side, 1.26, wz);
        g.add(port);
      }
    }
    const spotBase = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.26, 10), kit.darkSteel);
    spotBase.rotation.x = Math.PI / 2;
    spotBase.position.set(0, 1.9, -0.35);
    const spotLens = markNoOutline(new THREE.Mesh(new THREE.CircleGeometry(0.13, 10), kit.glowYellow));
    spotLens.position.set(0, 1.9, -0.21);

    // Tall starboard yellow lattice salvage crane davit
    const craneBase = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.65, 0.28), kit.hazard);
    craneBase.position.set(0.86, 1.25, -1.46);
    const craneBoom = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 1.55), kit.hazard);
    craneBoom.position.set(0.95, 2.28, -1.78);
    craneBoom.rotation.x = 0.42;
    const craneCable = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.78, 5), kit.steel);
    craneCable.position.set(0.95, 2.08, -2.42);

    // Twin flanking glowing cyan eel-turbo booster pods wrapped in copper coils
    for (const sx of [-1.26, 1.26]) {
      const pod = markNoOutline(new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 1.05, 12), kit.glowCyan));
      pod.rotation.x = Math.PI / 2;
      pod.position.set(sx, 0.42, -1.48);
      for (let c = 0; c < 4; c++) {
        const coil = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.036, 6, 12), kit.copper);
        coil.position.set(sx, 0.42, -1.06 - c * 0.26);
        g.add(coil);
      }
      g.add(pod);
    }

    g.add(
      hull,
      rustBelt,
      deck,
      ramWedge,
      keelBeak,
      foreCargo,
      wheelhouse,
      cabinRoof,
      spotBase,
      spotLens,
      craneBase,
      craneBoom,
      craneCable
    );
  } else {
    // --- Tier 4: Sovereign Eel-Core Dreadnought (~5.6m long, ~3.6m wide) ---
    const hull = new THREE.Mesh(createPointedHullGeo(1.26, -2.42, 0.88, 2.75, 0.72), obsidian);
    hull.position.y = -0.08;
    const goldTrimHull = new THREE.Mesh(createPointedHullGeo(1.3, -2.44, 0.9, 2.78, 0.16), kit.brassGold);
    goldTrimHull.position.y = 0.56;
    const deck = new THREE.Mesh(createPointedHullGeo(1.12, -2.3, 0.8, 2.55, 0.1), kit.woodTrim);
    deck.position.y = 0.62;

    // Twin protruding gilded golden double-blade prow ramming tusks
    for (const sx of [-0.52, 0.52]) {
      const blade = new THREE.Mesh(new THREE.ConeGeometry(0.26, 1.62, 4), kit.brassGold);
      blade.rotation.x = Math.PI / 2;
      blade.rotation.z = Math.PI / 4;
      blade.rotation.y = sx > 0 ? 0.12 : -0.12;
      blade.position.set(sx, 0.28, 2.94);
      g.add(blade);
    }
    const bowCrest = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.58, 0.56), kit.brassGold);
    bowCrest.position.set(0, 0.44, 2.38);

    // Front deck twin-barrel glowing cyan energy harpoon turret
    const turretBase = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.52, 0.24, 10), kit.brassGold);
    turretBase.position.set(0, 0.78, 1.38);
    const turretHead = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.44, 0.66), teal);
    turretHead.position.set(0, 1.06, 1.38);
    for (const bx of [-0.18, 0.18]) {
      const barrel = markNoOutline(new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.085, 0.95, 8), kit.glowCyan));
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(bx, 1.08, 1.92);
      g.add(barrel);
    }

    // Helm deck + Elevated panoramic golden-windowed flagship command bridge
    const bridgeLower = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.85, 1.48), obsidian);
    bridgeLower.position.set(0, 1.12, -0.88);
    const bridgeGoldRim = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.14, 1.56), kit.brassGold);
    bridgeGoldRim.position.set(0, 1.58, -0.88);
    const bridgeUpper = new THREE.Mesh(new THREE.BoxGeometry(1.54, 0.78, 1.24), obsidian);
    bridgeUpper.position.set(0, 2.02, -0.92);
    const bridgeRoof = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.14, 1.36), kit.brassGold);
    bridgeRoof.position.set(0, 2.44, -0.92);
    for (const wx of [-0.46, 0, 0.46]) {
      const win = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.08), kit.glowYellow));
      win.position.set(wx, 2.02, -0.28);
      g.add(win);
    }
    const helmConsole = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.42, 0.34), kit.darkSteel);
    helmConsole.position.set(0, 0.92, 0.58);
    const helmWheel = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.04, 6, 12), kit.brassGold);
    helmWheel.position.set(0, 1.18, 0.44);

    // Spinning steel radar dish on bridge roof (named `boatRadar` for rotation)
    const radarGroup = new THREE.Group();
    radarGroup.name = 'boatRadar';
    radarGroup.position.set(0, 2.52, -0.78);
    const radarMast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.34, 8), kit.steel);
    radarMast.position.y = 0.17;
    const dish = new THREE.Mesh(new THREE.ConeGeometry(0.48, 0.24, 14, 1, false), kit.steel);
    dish.rotation.x = -0.85;
    dish.position.set(0, 0.44, 0.04);
    const dishFeed = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.075, 7, 5), kit.glowCyan));
    dishFeed.position.set(0, 0.56, 0.22);
    radarGroup.add(radarMast, dish, dishFeed);
    mergeStaticSubtree(radarGroup, kit, { outlineThickness: 0.02, shareGeometry: true });
    g.add(radarGroup);

    // Twin crimson & royal-gold commander pennants (named `boatFlags` for fluttering animation)
    const flagsGroup = new THREE.Group();
    flagsGroup.name = 'boatFlags';
    for (const fx of [-0.66, 0.66]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 1.1, 6), kit.brassGold);
      pole.position.set(fx, 2.98, -1.32);
      const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.36, 0.72), kit.hullRed);
      cloth.position.set(fx, 3.32, -1.68);
      const goldTrim = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.72), kit.brassGold);
      goldTrim.position.set(fx, 3.16, -1.68);
      g.add(pole);
      flagsGroup.add(cloth, goldTrim);
    }
    mergeStaticSubtree(flagsGroup, kit, { outlineThickness: 0.02, shareGeometry: true });
    g.add(flagsGroup);

    // Giant twin side-mounted cyan plasma eel-turbo nacelles wrapped in 5 copper Tesla coils
    for (const sx of [-1.52, 1.52]) {
      const nacelleMount = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.24, 1.25), obsidian);
      nacelleMount.position.set(Math.sign(sx) * 1.22, 0.46, -1.12);
      const core = markNoOutline(new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 1.65, 14), kit.glowCyan));
      core.rotation.x = Math.PI / 2;
      core.position.set(sx, 0.46, -1.16);
      for (let c = 0; c < 5; c++) {
        const coil = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.042, 6, 14), kit.copper);
        coil.position.set(sx, 0.46, -0.58 - c * 0.29);
        g.add(coil);
      }
      g.add(nacelleMount, core);
    }

    g.add(hull, goldTrimHull, deck, bowCrest, turretBase, turretHead, bridgeLower, bridgeGoldRim, bridgeUpper, bridgeRoof, helmConsole, helmWheel);
  }

  mergeStaticSubtree(g, kit, {
    outlineThickness: 0.025,
    shareGeometry: true,
    skipSubtree: (obj) => obj.name === 'boatRadar' || obj.name === 'boatFlags'
  });
  byKey.set(cacheKey, g);
  const inst = cloneSharedModel(g);
  if (modelLoader) {
    attachEntityGlbUpgrade(inst, key, kit, modelLoader, {
      onAfterSwap: (w) => {
        w.userData.mooredRadar = undefined;
        w.userData.mooredFlags = undefined;
      }
    });
  }
  return inst;
}

/**
 * Creates the articulated cel-shaded comic player character (matching Artwork 4)
 * plus the 4-tier upgrading salvage vessel rig (Lv.1–Lv.4).
 */
export function createPlayerRaftActor(
  kit: MaterialKit,
  avatar: AvatarStyleId,
  isTeammate: boolean,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): PlayerActorRig {
  const root = new THREE.Group();
  const pal = CHARACTER_COLORS[avatar];

  const boatGroup = new THREE.Group();
  const boatTierMeshes: Record<1 | 2 | 3 | 4, THREE.Group> = {
    1: buildBoatTierMesh(kit, 1, isTeammate, modelLoader),
    2: buildBoatTierMesh(
      kit,
      2,
      isTeammate,
      modelLoader?.hasCached(getBoatEntityKey(2)) ? modelLoader : null
    ),
    3: buildBoatTierMesh(
      kit,
      3,
      isTeammate,
      modelLoader?.hasCached(getBoatEntityKey(3)) ? modelLoader : null
    ),
    4: buildBoatTierMesh(
      kit,
      4,
      isTeammate,
      modelLoader?.hasCached(getBoatEntityKey(4)) ? modelLoader : null
    )
  };
  if (modelLoader) {
    const scheduleIdleBoatUpgrade = (tier: 2 | 3 | 4): void => {
      const key = getBoatEntityKey(tier);
      if (modelLoader.hasCached(key)) return;
      const run = (): void => {
        attachEntityGlbUpgrade(boatTierMeshes[tier], key, kit, modelLoader, {
          onAfterSwap: (w) => {
            w.userData.mooredRadar = undefined;
            w.userData.mooredFlags = undefined;
          }
        });
      };
      const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') {
        ric(run, { timeout: 1200 });
      } else {
        globalThis.setTimeout(run, 800);
      }
    };
    scheduleIdleBoatUpgrade(2);
    scheduleIdleBoatUpgrade(3);
    scheduleIdleBoatUpgrade(4);
  }
  boatTierMeshes[2].visible = false;
  boatTierMeshes[3].visible = false;
  boatTierMeshes[4].visible = false;
  boatGroup.add(boatTierMeshes[1], boatTierMeshes[2], boatTierMeshes[3], boatTierMeshes[4]);

  const propeller = new THREE.Group();
  const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 0.06), kit.brassGold);
  const b2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.45, 0.06), kit.brassGold);
  propeller.add(b1, b2);
  mergeStaticSubtree(propeller, kit, { outlineThickness: 0.015 });
  propeller.position.set(0, -0.22, -2.05);
  boatGroup.add(propeller);

  // A visible trawl net drags behind the boat in a teardrop shape with a rope grid.
  const towedNet = buildTowedTeardropNet(kit);
  boatGroup.add(towedNet);
  const wakeMat = new THREE.MeshBasicMaterial({
    color: 0xe8fdff,
    transparent: true,
    opacity: 0.5,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const sternFoam = markNoOutline(
    new THREE.Mesh(new THREE.RingGeometry(0.68, 0.86, 24, 1, 0.15, Math.PI - 0.3), wakeMat)
  );
  sternFoam.userData.noHitFlash = true;
  sternFoam.rotation.x = -Math.PI / 2;
  sternFoam.position.set(0, 0.085, -1.72);
  boatGroup.add(sternFoam);

  const boatBoostFlame = new THREE.Group();
  const flameMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 });
  for (const fx of [-0.4, 0.4]) {
    const jet = markNoOutline(new THREE.Mesh(new THREE.ConeGeometry(0.24, 1.3, 8), flameMat));
    jet.userData.noHitFlash = true;
    jet.rotation.x = -Math.PI / 2;
    jet.position.set(fx, 0.36, 0);
    boatBoostFlame.add(jet);
  }
  boatBoostFlame.position.set(0, 0, -2.55);
  boatBoostFlame.visible = false;
  boatGroup.add(boatBoostFlame);

  // Boarding halo ring + beacon buoy shown when the player leaves the boat to dive
  const boatMarkerRing = new THREE.Group();
  const parkRing = markNoOutline(
    new THREE.Mesh(
      new THREE.RingGeometry(3.2, 3.85, 32),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.72
      })
    )
  );
  parkRing.userData.noHitFlash = true;
  parkRing.rotation.x = -Math.PI / 2;
  parkRing.position.y = 0.14;
  const parkPillar = markNoOutline(
    new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.45, 7.5, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    )
  );
  parkPillar.userData.noHitFlash = true;
  parkPillar.position.y = 3.8;
  boatMarkerRing.add(parkRing, parkPillar);
  boatMarkerRing.visible = false;
  boatGroup.add(boatMarkerRing);

  // --- Full-Body Articulated Comic Protagonist / Crew Model (Artwork 4) ---
  const diverGroup = new THREE.Group();
  const skinMat = toonMat(pal.skin, kit);
  const upperSuitMat = toonMat(pal.upperSuit, kit);
  const pantsMat = toonMat(pal.pants, kit);
  const vestMat = toonMat(pal.vest, kit);
  const shoeMat = toonMat(pal.shoe, kit);
  const soleMat = toonMat(0x1b2634, kit);
  const strapMat = toonMat(0x263238, kit);
  const cyanTrimMat = toonMat(0x4ea8de, kit);

  // Contact shadow disc under feet
  const shadowDisc = markNoOutline(
    new THREE.Mesh(
      new THREE.CircleGeometry(0.35, 18),
      new THREE.MeshBasicMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.24,
        depthWrite: false
      })
    )
  );
  shadowDisc.name = 'contactShadow';
  shadowDisc.userData.noHitFlash = true;
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.015;
  diverGroup.add(shadowDisc);

  // Articulated legs grounded so boot sole bottom hits local y = 0 (hip pivot at y = 0.72)
  const buildLeg = (side: -1 | 1): THREE.Group => {
    const legPivot = new THREE.Group();
    legPivot.position.set(side * 0.145, 0.72, 0);

    if (avatar === 'orange_diver') {
      const shorts = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.092, 0.28, 10), pantsMat);
      shorts.position.y = -0.13;
      const sideStripe = markNoOutline(
        new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.24, 0.085), cyanTrimMat)
      );
      sideStripe.position.set(side * 0.092, -0.13, 0);

      const calf = new THREE.Mesh(new THREE.CylinderGeometry(0.084, 0.068, 0.28, 10), skinMat);
      calf.position.y = -0.39;

      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.084, 0.088, 0.14, 10), shoeMat);
      cuff.position.y = -0.58;
      const forefoot = new THREE.Mesh(new THREE.CapsuleGeometry(0.076, 0.12, 4, 8), shoeMat);
      forefoot.rotation.x = Math.PI / 2;
      forefoot.position.set(0, -0.635, 0.055);
      const sole = new THREE.Mesh(new THREE.BoxGeometry(0.165, 0.045, 0.27), soleMat);
      sole.position.set(0, -0.6975, 0.048);

      legPivot.add(shorts, sideStripe, calf, cuff, forefoot, sole);
    } else {
      const legShoeMat =
        avatar === 'lime_tinker' && side === 1 ? toonMat(0x556b2f, kit) : shoeMat;
      const trouser = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.095, 0.46, 10), pantsMat);
      trouser.position.y = -0.23;

      if (avatar === 'lime_tinker') {
        const cuffMat = toonMat(0x94a3b8, kit);
        const rolledCuff = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.102, 0.08, 10), cuffMat);
        rolledCuff.position.y = -0.47;
        legPivot.add(rolledCuff);
      }

      const bootTop = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.096, 0.18, 10), legShoeMat);
      bootTop.position.y = -0.57;
      const bootFoot = new THREE.Mesh(new THREE.BoxGeometry(0.175, 0.11, 0.28), legShoeMat);
      bootFoot.position.set(0, -0.645, 0.05);
      const bootSole = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.04, 0.295), soleMat);
      bootSole.position.set(0, -0.7, 0.05);
      legPivot.add(trouser, bootTop, bootFoot, bootSole);
    }
    return legPivot;
  };

  const leftLegPivot = buildLeg(-1);
  const rightLegPivot = buildLeg(1);

  // Torso & Costume Group
  const bodyGroup = new THREE.Group();
  const pelvis = new THREE.Mesh(
    new THREE.CylinderGeometry(0.20, 0.19, 0.16, 12),
    pantsMat
  );
  pelvis.scale.set(1.06, 1, 0.8);
  pelvis.position.y = 0.74;

  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.225, 0.195, 0.44, 12), upperSuitMat);
  torso.scale.set(1.05, 1, 0.78);
  torso.position.y = 0.99;

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.098, 0.16, 10), skinMat);
  neck.position.y = 1.26;
  bodyGroup.add(pelvis, torso, neck);

  let mechanicWrench: THREE.Group | null = null;

  if (avatar === 'orange_diver') {
    // High wetsuit rashguard collar
    const rashCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.12, 0.08, 10), upperSuitMat);
    rashCollar.position.y = 1.21;

    // Bright orange PFD life vest with open front zipper channel + upturned collar
    const chestLeft = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.42, 0.25), vestMat);
    chestLeft.position.set(0.115, 0.99, 0.045);
    const chestRight = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.42, 0.25), vestMat);
    chestRight.position.set(-0.115, 0.99, 0.045);
    const backPad = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.43, 0.18), vestMat);
    backPad.position.set(0, 1.0, -0.075);

    const pfdCollar = new THREE.Mesh(
      new THREE.TorusGeometry(0.185, 0.068, 8, 16, Math.PI * 1.32),
      vestMat
    );
    pfdCollar.rotation.set(Math.PI / 2, 0, Math.PI * 0.84);
    pfdCollar.position.set(0, 1.21, -0.02);

    // Horizontal dark buckle belts + quick-release slate clasps + chest badges
    const beltLow = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.048, 0.34), strapMat)
    );
    beltLow.position.set(0, 0.87, 0);
    const beltHigh = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.04, 0.33), strapMat)
    );
    beltHigh.position.set(0, 1.03, 0);

    const frontBuckle = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.075, 0.05), toonMat(0x64748b, kit))
    );
    frontBuckle.position.set(0, 0.87, 0.175);

    const patchRight = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.09, 0.02), toonMat(0xf3d5b5, kit))
    );
    patchRight.position.set(-0.125, 1.09, 0.176);

    const patchLeft = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.036, 0.02), toonMat(0xfde68a, kit))
    );
    patchLeft.position.set(0.125, 1.08, 0.176);

    // Cross-body strap + tan hip salvage pouch (Artwork 4)
    const satchelStrap = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.56, 0.31), toonMat(0x5c3a21, kit))
    );
    satchelStrap.position.set(-0.04, 0.94, 0.01);
    satchelStrap.rotation.z = -0.68;

    const pouchMat = toonMat(0xb89468, kit);
    const satchel = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.2, 0.19), pouchMat);
    satchel.position.set(-0.24, 0.74, -0.02);
    const satchelFlap = markNoOutline(
      new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.07, 0.205), toonMat(0x9c7a50, kit))
    );
    satchelFlap.position.set(-0.24, 0.81, -0.02);

    bodyGroup.add(
      rashCollar,
      chestLeft,
      chestRight,
      backPad,
      pfdCollar,
      beltLow,
      beltHigh,
      frontBuckle,
      patchRight,
      patchLeft,
      satchelStrap,
      satchel,
      satchelFlap
    );
  } else if (avatar === 'cyan_ranger') {
    const bib = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.34, 0.3), vestMat);
    bib.position.set(0, 0.92, 0.02);
    const belt = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 0.33), toonMat(0x7c3f1d, kit)));
    belt.position.set(0, 0.8, 0);
    const buckle = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.07, 0.04), kit.brassGold));
    buckle.position.set(0, 0.8, 0.17);
    mechanicWrench = new THREE.Group();
    const wrenchBar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.85, 0.06), kit.steel);
    const wrenchJaw = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.045, 6, 12, Math.PI * 1.4), kit.steel);
    wrenchJaw.position.y = 0.44;
    mechanicWrench.add(wrenchBar, wrenchJaw);
    mechanicWrench.position.set(0.08, 1.18, -0.2);
    mechanicWrench.rotation.z = -0.68;
    bodyGroup.add(bib, belt, buckle, mechanicWrench);
  } else {
    const vestL = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.42, 0.28), vestMat);
    vestL.position.set(0.125, 0.98, 0.01);
    const vestR = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.42, 0.28), vestMat);
    vestR.position.set(-0.125, 0.98, 0.01);
    const vestBack = new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.42, 0.15), vestMat);
    vestBack.position.set(0, 0.98, -0.09);
    const belt = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.05, 0.33), toonMat(0x7c3f1d, kit)));
    belt.position.set(0, 0.78, 0);
    bodyGroup.add(vestL, vestR, vestBack, belt);
  }

  // Articulated Arms (pivoting at shoulder y = 1.14)
  const gloveMat = avatar === 'cyan_ranger' ? toonMat(0x4e342e, kit) : skinMat;
  const sleeveMat = avatar === 'orange_diver' ? upperSuitMat : skinMat;

  const buildArm = (side: -1 | 1): THREE.Group => {
    const armPivot = new THREE.Group();
    armPivot.position.set(side * 0.29, 1.14, 0);

    const shoulderCap = new THREE.Mesh(new THREE.SphereGeometry(0.082, 8, 8), upperSuitMat);
    shoulderCap.position.y = -0.02;

    const armShaft = new THREE.Mesh(new THREE.CapsuleGeometry(0.064, 0.28, 4, 8), sleeveMat);
    armShaft.position.y = -0.19;

    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), gloveMat);
    hand.position.y = -0.37;

    armPivot.add(shoulderCap, armShaft, hand);

    if (avatar === 'orange_diver') {
      const armStripe = markNoOutline(
        new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.26, 0.055), cyanTrimMat)
      );
      armStripe.position.set(side * 0.058, -0.19, 0);
      armPivot.add(armStripe);
    }
    return armPivot;
  };

  const leftArmPivot = buildArm(-1);
  const rightArmPivot = buildArm(1);

  const { mounts: weaponMounts, backTanks } = buildWeaponMounts(kit, vestMat);
  const weaponHandMount = new THREE.Group();
  weaponHandMount.position.set(0.02, -0.36, 0.14);
  weaponHandMount.add(weaponMounts[0], weaponMounts[1], weaponMounts[2]);
  rightArmPivot.add(weaponHandMount);
  bodyGroup.add(backTanks);

  // Expressive Comic Head Group (at y = 1.42)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.42, 0);
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.225, 14, 12), skinMat);
  headMesh.scale.set(0.96, 1.02, 0.95);
  headGroup.add(headMesh);

  addComicFace(headGroup, pal, kit, avatar === 'lime_tinker');
  if (avatar === 'orange_diver') {
    buildProtagonistHeadGear(headGroup, pal, kit);
  } else if (avatar === 'cyan_ranger') {
    buildMechanicHeadGear(headGroup, pal, kit);
  } else {
    buildTinkerHeadGear(headGroup, pal, kit);
  }

  mergeStaticSubtree(headGroup, kit, { outlineThickness: 0.014 });
  mergeStaticSubtree(leftArmPivot, kit, { outlineThickness: 0.014 });
  mergeStaticSubtree(rightArmPivot, kit, {
    outlineThickness: 0.014,
    skipSubtree: (obj) => obj === weaponHandMount
  });
  for (const wm of weaponMounts) {
    mergeStaticSubtree(wm, kit, { outlineThickness: 0.012 });
  }
  mergeStaticSubtree(backTanks, kit, { outlineThickness: 0.012 });
  if (mechanicWrench) {
    mergeStaticSubtree(mechanicWrench, kit, { outlineThickness: 0.012 });
  }
  mergeStaticSubtree(bodyGroup, kit, {
    outlineThickness: 0.016,
    skipSubtree: (obj) => obj === backTanks || obj === mechanicWrench
  });
  mergeStaticSubtree(leftLegPivot, kit, { outlineThickness: 0.014 });
  mergeStaticSubtree(rightLegPivot, kit, { outlineThickness: 0.014 });

  // Flag visual-only children on each pivot so async/cached avatar GLBs swap them cleanly
  // without touching runtime attachments (weaponHandMount, backTanks, mechanicWrench).
  for (const pivot of [bodyGroup, headGroup, leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot]) {
    for (const child of pivot.children) {
      if (child !== weaponHandMount && child !== backTanks && child !== mechanicWrench) {
        child.userData.isAvatarVisual = true;
      }
    }
  }
  if (modelLoader) {
    attachAvatarGlbUpgrade(
      diverGroup,
      { bodyGroup, headGroup, leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot },
      getPlayerAvatarEntityKey(avatar),
      kit,
      modelLoader,
      { weaponHandMount, backTanks }
    );
  }

  diverGroup.add(bodyGroup, headGroup, leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot);

  const teamRing = new THREE.Mesh(
    new THREE.RingGeometry(1.75, 2.02, 24),
    new THREE.MeshBasicMaterial({
      color: isTeammate ? 0x22c55e : 0xef4444,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.78
    })
  );
  teamRing.userData.noOutline = true;
  teamRing.userData.noHitFlash = true;
  teamRing.rotation.x = -Math.PI / 2;
  teamRing.position.y = 0.07;

  root.add(diverGroup, teamRing);
  return {
    root,
    boatGroup,
    boatTierMeshes,
    boatLv2Group: boatTierMeshes[2],
    boatLv3Group: boatTierMeshes[3],
    boatBoostFlame,
    boatMarkerRing,
    diverGroup,
    bodyGroup,
    headGroup,
    leftArmPivot,
    rightArmPivot,
    leftLegPivot,
    rightLegPivot,
    propeller,
    weaponMounts,
    backTanks,
    mechanicWrench,
    teamRing
  };
}

/** Where the pilot's feet stand on each vessel tier. */
const HELM_DECK_POS: Record<1 | 2 | 3 | 4, readonly [number, number, number]> = {
  1: [0, 0.12, -0.18],
  2: [0, 0.28, -0.42],
  3: [0, 0.42, 0.62],
  4: [0, 0.48, 0.25]
};

/**
 * Updates character limbs, weapon attachments, and diving/walking/piloting pose.
 */
export function updatePlayerActorPose(rig: PlayerActorRig, opts: PlayerPoseOptions): void {
  const { animTime, speed, inRaid, inBoat, submerged, weaponLevel } = opts;
  const moveBlend = Math.min(1, speed / 3.8);

  // Raid weapons & dual tanks render during Sea Raid combat/salvage; Shelter keeps pure outfit look
  rig.weaponMounts.forEach((w, idx) => {
    w.visible = inRaid && idx + 1 === weaponLevel;
  });
  rig.backTanks.visible = inRaid && weaponLevel === 1;
  if (rig.mechanicWrench) {
    rig.mechanicWrench.visible = !inRaid;
  }

  const hero = getAttachedHero(rig.diverGroup);
  if (hero) {
    updateHeroPose(hero, rig.diverGroup, opts, HELM_DECK_POS[opts.boatLevel ?? 1]);
    return;
  }

  if (submerged) {
    const kick = Math.sin(animTime * 9.5) * 0.55;
    rig.diverGroup.position.set(0, Math.sin(animTime * 3.2) * 0.08, 0);
    rig.diverGroup.rotation.set(0.88, 0, 0);
    rig.leftLegPivot.rotation.set(kick, 0, 0);
    rig.rightLegPivot.rotation.set(-kick, 0, 0);
    rig.leftArmPivot.rotation.set(-0.9 + Math.sin(animTime * 5) * 0.35, 0, -0.2);
    rig.rightArmPivot.rotation.set(-0.65, 0, 0.14);
    rig.headGroup.rotation.set(-0.55, 0, 0);
    return;
  }

  if (inRaid && !inBoat) {
    // Treading water at the ocean surface while boat stays parked elsewhere
    const kick = Math.sin(animTime * 7.5) * 0.42;
    rig.diverGroup.position.set(0, -0.58 + Math.sin(animTime * 3.8) * 0.08, 0);
    rig.diverGroup.rotation.set(0.24 * moveBlend, 0, 0);
    rig.leftLegPivot.rotation.set(kick, 0, 0);
    rig.rightLegPivot.rotation.set(-kick, 0, 0);
    rig.leftArmPivot.rotation.set(-0.55, 0, -0.45 - Math.sin(animTime * 4.5) * 0.25);
    rig.rightArmPivot.rotation.set(-0.55, 0, 0.45 + Math.sin(animTime * 4.5) * 0.25);
    rig.headGroup.rotation.set(-0.1, 0, 0);
    return;
  }

  if (inRaid && inBoat) {
    // Braced pilot stance matched to the vessel tier's deck height & helm location
    const sway = Math.sin(animTime * 3.0) * 0.04;
    const deckPos = HELM_DECK_POS[opts.boatLevel ?? 1];
    rig.diverGroup.position.set(deckPos[0], deckPos[1], deckPos[2]);
    rig.diverGroup.rotation.set(0, 0, sway);
    rig.leftLegPivot.rotation.set(-0.08, 0, -0.06);
    rig.rightLegPivot.rotation.set(0.08, 0, 0.06);
    rig.leftArmPivot.rotation.set(-0.45, 0, -0.1);
    rig.rightArmPivot.rotation.set(-0.85, 0, 0.08);
    rig.headGroup.rotation.set(0, Math.sin(animTime * 1.4) * 0.06, 0);
    return;
  }

  // On shelter deck: grounded walk/sprint gait vs relaxed breathing idle
  const stride = Math.sin(animTime * 10.5) * 0.65 * moveBlend;
  const bounce = Math.abs(Math.sin(animTime * 10.5)) * 0.075 * moveBlend;
  const idleBreathe = Math.sin(animTime * 2.4) * 0.018 * (1 - moveBlend);

  rig.diverGroup.position.set(0, bounce, 0);
  rig.diverGroup.rotation.set(0.1 * moveBlend, 0, 0);
  rig.leftLegPivot.rotation.set(stride, 0, 0);
  rig.rightLegPivot.rotation.set(-stride, 0, 0);
  rig.leftArmPivot.rotation.set(-stride * 0.8, 0, -0.1 - idleBreathe);
  rig.rightArmPivot.rotation.set(stride * 0.8, 0, 0.1 + idleBreathe);
  rig.headGroup.rotation.set(0, 0, Math.sin(animTime * 5.25) * 0.03 * moveBlend);
}

/**
 * Builds a sleek comic-shaded deep-sea shark oriented strictly along +Z forward
 * (matching `shark.angle = Math.atan2(dx, dz)`), with a wagging `tailFin` pivot.
 */
export function createSeaSharkModel(
  kit: MaterialKit,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getSeaSharkEntityKey();
  if (modelLoader?.getCachedTemplate(key)) {
    const wrapper = new THREE.Group();
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader);
    return wrapper;
  }

  const cached = sharkProtoCache.get(kit);
  if (cached) {
    const inst = cloneSharedModel(cached);
    if (modelLoader) {
      attachEntityGlbUpgrade(inst, key, kit, modelLoader, {
        onAfterSwap: (w) => {
          w.scale.setScalar(1);
        }
      });
    }
    return inst;
  }

  const g = new THREE.Group();
  const skin = toonColor(kit, 0x475569);
  const belly = toonColor(kit, 0xcbd5e1);
  const toothMat = toonColor(kit, 0xf8fafc);

  const body = new THREE.Mesh(new THREE.SphereGeometry(0.56, 12, 8), skin);
  body.scale.set(0.62, 0.68, 2.25);
  g.add(body);

  const bellyMesh = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 7), belly);
  bellyMesh.scale.set(0.52, 0.42, 1.95);
  bellyMesh.position.set(0, -0.15, 0.04);
  g.add(bellyMesh);

  const snout = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.72, 8), skin);
  snout.rotation.x = Math.PI / 2;
  snout.scale.set(0.85, 1, 0.65);
  snout.position.set(0, 0.04, 1.18);
  g.add(snout);

  const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.1, 0.36), belly);
  jaw.position.set(0, -0.12, 1.0);
  jaw.rotation.x = 0.14;
  g.add(jaw);

  for (let i = -2; i <= 2; i++) {
    const tooth = markNoOutline(new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.09, 4), toothMat));
    tooth.rotation.x = Math.PI;
    tooth.position.set(i * 0.065, -0.05, 1.14 - Math.abs(i) * 0.025);
    g.add(tooth);
  }

  const dorsal = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.78, 5), skin);
  dorsal.position.set(0, 0.56, -0.08);
  dorsal.rotation.x = -0.24;
  g.add(dorsal);

  for (const sx of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.62, 4), skin);
    fin.position.set(sx * 0.52, -0.08, 0.22);
    fin.rotation.set(0.18, 0, sx * -1.18);
    g.add(fin);

    for (let gi = 0; gi < 3; gi++) {
      const gill = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.14, 0.03), kit.darkSteel));
      gill.position.set(sx * 0.32, 0.02, 0.42 - gi * 0.08);
      g.add(gill);
    }

    const eye = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 5), kit.darkSteel));
    eye.position.set(sx * 0.24, 0.14, 0.82);
    const glint = markNoOutline(new THREE.Mesh(new THREE.SphereGeometry(0.02, 5, 4), toothMat));
    glint.position.set(sx * 0.255, 0.155, 0.865);
    g.add(eye, glint);
  }

  const tailFin = new THREE.Group();
  tailFin.name = 'tailFin';
  tailFin.position.set(0, 0.04, -1.18);
  const upperLobe = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.76, 4), skin);
  upperLobe.rotation.x = -0.82;
  upperLobe.position.set(0, 0.24, -0.26);
  const lowerLobe = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.48, 4), skin);
  lowerLobe.rotation.x = -2.35;
  lowerLobe.position.set(0, -0.14, -0.18);
  tailFin.add(upperLobe, lowerLobe);
  mergeStaticSubtree(tailFin, kit, { outlineThickness: 0.025, shareGeometry: true });
  g.add(tailFin);

  mergeStaticSubtree(g, kit, {
    outlineThickness: 0.025,
    shareGeometry: true,
    skipSubtree: (obj) => obj.name === 'tailFin'
  });
  g.scale.setScalar(1.25);
  sharkProtoCache.set(kit, g);
  const inst = cloneSharedModel(g);
  if (modelLoader) {
    attachEntityGlbUpgrade(inst, key, kit, modelLoader, {
      onAfterSwap: (w) => {
        w.scale.setScalar(1);
      }
    });
  }
  return inst;
}

/**
 * Builds distinct Pirate Tier 1~3 craft matching the chunky cel-shaded DIY aesthetic.
 */
export function createPirateBoatModel(
  kit: MaterialKit,
  tier: PirateTier,
  faction: PirateFaction = 'salt_crew',
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getPirateBoatEntityKey(tier, faction);
  if (modelLoader?.getCachedTemplate(key)) {
    const wrapper = new THREE.Group();
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader);
    return wrapper;
  }

  const cacheKey = `${tier}:${faction}`;
  let byKey = pirateProtoCache.get(kit);
  if (!byKey) {
    byKey = new Map();
    pirateProtoCache.set(kit, byKey);
  }
  const cached = byKey.get(cacheKey);
  if (cached) {
    const inst = cloneSharedModel(cached);
    if (modelLoader) {
      attachEntityGlbUpgrade(inst, key, kit, modelLoader, {
        onAfterSwap: (w) => {
          w.scale.setScalar(1);
        }
      });
    }
    return inst;
  }

  const g = new THREE.Group();
  const scale = tier === 3 ? 1.44 : tier === 2 ? 1.2 : 1.0;
  const factionCfg = PIRATE_FACTIONS[faction];
  const hullMat = faction === 'rust_fleet' ? kit.rustIron : tier === 1 ? kit.woodDeck : kit.pirateHull;
  const trimMat = toonColor(kit, factionCfg.accent);
  const sailMat = toonColor(kit, factionCfg.sail);

  // Tapered hull + gunwales + slatted deck
  const hullBase = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.68, 3.05), hullMat);
  hullBase.position.y = 0.16;
  const deckInlay = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.08, 2.65), kit.woodTrim);
  deckInlay.position.y = 0.48;
  for (const sx of [-0.88, 0.88]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.22, 3.05), kit.darkSteel);
    rail.position.set(sx, 0.56, 0);
    g.add(rail);
  }
  const prow = new THREE.Mesh(
    new THREE.ConeGeometry(0.96, 1.28, 4),
    faction === 'rust_fleet' ? kit.pirateHull : kit.hazard
  );
  prow.rotation.x = Math.PI / 2;
  prow.rotation.z = Math.PI / 4;
  prow.position.set(0, 0.24, 2.02);

  const bowsprit = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 1.1, 6), kit.woodTrim);
  bowsprit.rotation.x = Math.PI / 2 - 0.24;
  bowsprit.position.set(0, 0.56, 2.35);

  const sternCabin = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.44, 0.72), kit.darkSteel);
  sternCabin.position.set(0, 0.66, -1.06);

  // Mast, crow's nest, yardarm, billowed sail, pennant & masthead lamp
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.105, 2.75, 8), kit.darkSteel);
  mast.position.set(0, 1.56, -0.1);
  const yardarm = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.95, 6), kit.woodTrim);
  yardarm.rotation.z = Math.PI / 2;
  yardarm.position.set(0, 2.35, -0.04);
  const crowsNest = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.22, 0.24, 8), kit.woodTrim);
  crowsNest.position.set(0, 2.6, -0.1);

  const sailMain = new THREE.Mesh(new THREE.BoxGeometry(1.68, 1.25, 0.09), sailMat);
  sailMain.position.set(0, 1.72, 0.02);
  sailMain.rotation.x = 0.08;
  const sailStripe = markNoOutline(new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.22, 0.11), trimMat));
  sailStripe.position.set(0, 1.74, 0.03);
  sailStripe.rotation.x = 0.08;

  const flag = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.28, 0.04), trimMat);
  flag.position.set(0.42, 2.82, -0.1);

  const skullLamp = markNoOutline(
    new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 8), new THREE.MeshBasicMaterial({ color: factionCfg.accent }))
  );
  skullLamp.position.set(0, 3.04, -0.1);

  // Tier 2+: side cannons; Tier 3: fore-ram + twin cannons + aft jib sail
  if (tier >= 2) {
    for (const sx of [-0.96, 0.96]) {
      const cannon = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.56, 8), kit.darkSteel);
      cannon.rotation.z = Math.PI / 2;
      cannon.position.set(sx, 0.62, 0.32);
      g.add(cannon);
    }
  }
  if (tier >= 3) {
    for (const sx of [-0.96, 0.96]) {
      const cannon2 = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.56, 8), kit.darkSteel);
      cannon2.rotation.z = Math.PI / 2;
      cannon2.position.set(sx, 0.62, -0.36);
      g.add(cannon2);
    }
    const ram = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.95, 6), kit.steel);
    ram.rotation.x = Math.PI / 2;
    ram.position.set(0, 0.16, 2.75);
    const jib = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.85, 0.07), sailMat);
    jib.position.set(0, 1.38, 1.25);
    jib.rotation.x = 0.14;
    g.add(ram, jib);
  }

  g.add(hullBase, deckInlay, prow, bowsprit, sternCabin, mast, yardarm, crowsNest, sailMain, sailStripe, flag, skullLamp);
  mergeStaticSubtree(g, kit, { outlineThickness: 0.024, shareGeometry: true });
  g.scale.setScalar(scale);
  byKey.set(cacheKey, g);
  const inst = cloneSharedModel(g);
  if (modelLoader) {
    attachEntityGlbUpgrade(inst, key, kit, modelLoader, {
      onAfterSwap: (w) => {
        w.scale.setScalar(1);
      }
    });
  }
  return inst;
}

export function createReturnBeaconModel(colorCss: string, kit: MaterialKit): THREE.Group {
  const g = new THREE.Group();
  const col = new THREE.Color(colorCss);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(9.2, 10.0, 48),
    new THREE.MeshBasicMaterial({
      color: col,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72
    })
  );
  ring.userData.noOutline = true;
  ring.userData.noHitFlash = true;
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.12;

  const pontoonBase = new THREE.Mesh(new THREE.CylinderGeometry(1.18, 1.3, 0.36, 8), kit.darkSteel);
  pontoonBase.position.y = 0.14;
  const buoy = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.92, 1.55, 10), kit.hazard);
  buoy.position.y = 0.96;
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.09, 6, 14), kit.steel);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.85;

  // Tripod steel mast + 3 angled solar fins + lantern cage
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.35, 6), kit.steel);
    leg.position.set(Math.cos(a) * 0.24, 2.22, Math.sin(a) * 0.24);
    leg.rotation.z = Math.cos(a) * 0.18;
    leg.rotation.x = -Math.sin(a) * 0.18;
    g.add(leg);

    const solar = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 0.32), kit.barrelBlue);
    solar.position.set(Math.cos(a) * 0.56, 1.85, Math.sin(a) * 0.56);
    solar.rotation.y = -a;
    solar.rotation.z = -0.35;
    g.add(solar);
  }
  const lanternCap = new THREE.Mesh(new THREE.ConeGeometry(0.45, 0.32, 8), kit.darkSteel);
  lanternCap.position.y = 3.12;
  const beaconOrb = new THREE.Mesh(
    new THREE.SphereGeometry(0.36, 10, 10),
    new THREE.MeshBasicMaterial({ color: col })
  );
  beaconOrb.userData.noOutline = true;
  beaconOrb.position.y = 2.75;
  g.add(pontoonBase, buoy, collar, lanternCap, beaconOrb);
  mergeStaticSubtree(g, kit, { outlineThickness: 0.024 });

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.38, 1.15, 28, 12, 1, true),
    new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  beam.userData.noOutline = true;
  beam.userData.noHitFlash = true;
  beam.position.y = 14;

  g.add(ring, beam);
  return g;
}

export function createLootBagModel(
  kit: MaterialKit,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getLootBagEntityKey();
  if (modelLoader?.getCachedTemplate(key)) {
    const wrapper = new THREE.Group();
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader);
    return wrapper;
  }

  const cached = lootBagProtoCache.get(kit);
  if (cached) {
    const inst = cloneSharedModel(cached);
    if (modelLoader) {
      attachEntityGlbUpgrade(inst, key, kit, modelLoader);
    }
    return inst;
  }

  const g = new THREE.Group();
  const crate = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.84, 1.16), kit.hazard);
  crate.position.y = 0.24;
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.76, 0.12, 6, 14), kit.barrelYellow);
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.12;
  for (const sx of [-0.42, 0.42]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.88, 1.2), kit.darkSteel);
    band.position.set(sx, 0.24, 0);
    g.add(band);
  }
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.05, 6), kit.steel);
  pole.position.y = 0.86;
  const buoy = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 10), kit.hullRed);
  buoy.position.y = 1.42;
  const pennant = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.2, 0.04), kit.barrelYellow);
  pennant.position.set(0.24, 1.22, 0);
  g.add(crate, collar, pole, buoy, pennant);
  mergeStaticSubtree(g, kit, { outlineThickness: 0.02, shareGeometry: true });
  lootBagProtoCache.set(kit, g);
  const inst = cloneSharedModel(g);
  if (modelLoader) {
    attachEntityGlbUpgrade(inst, key, kit, modelLoader);
  }
  return inst;
}
