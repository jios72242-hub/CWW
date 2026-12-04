import * as THREE from 'three';
import type { AvatarStyleId, PirateFaction, PirateTier } from '../../shared/types.ts';
import { PIRATE_FACTIONS } from '../../shared/config/threatsAndWeather.ts';
import { addComicOutline, type MaterialKit } from './proceduralTextures.ts';

export interface PlayerActorRig {
  root: THREE.Group;
  boatGroup: THREE.Group;
  boatLv2Group: THREE.Group;
  boatLv3Group: THREE.Group;
  boatBoostFlame: THREE.Mesh;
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

/** Builds a visible 3-pronged cel-shaded grappling claw for active salvage hooks. */
export function createGrapplingClawModel(kit: MaterialKit): THREE.Group {
  const g = new THREE.Group();
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.36, 8), kit.copper);
  collar.rotation.x = Math.PI / 2;
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), kit.glowCyan);
  core.position.z = 0.24;
  for (let i = 0; i < 3; i++) {
    const ang = (i / 3) * Math.PI * 2;
    const arm = new THREE.Group();
    arm.rotation.z = ang;
    const prong = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.42, 5), kit.steel);
    prong.position.set(0, 0.22, 0.28);
    prong.rotation.x = 0.55;
    arm.add(prong);
    g.add(arm);
  }
  g.add(collar, core);
  addComicOutline(g, kit.outlineMat, 1.07);
  return g;
}

export interface PlayerPoseOptions {
  animTime: number;
  speed: number;
  inRaid: boolean;
  inBoat: boolean;
  submerged: boolean;
  weaponLevel: 1 | 2 | 3;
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
 * Creates the articulated cel-shaded comic player character (matching Artwork 4)
 * plus the iconic red claw-foot bathtub salvage boat (Artwork 1, 3, 8).
 */
export function createPlayerRaftActor(
  kit: MaterialKit,
  avatar: AvatarStyleId,
  isTeammate: boolean
): PlayerActorRig {
  const root = new THREE.Group();
  const pal = CHARACTER_COLORS[avatar];

  // --- Red & Cream Claw-Foot Bathtub Salvage Boat (Artwork 3) ---
  const boatGroup = new THREE.Group();
  const tubGeo = new THREE.CylinderGeometry(1.5, 1.15, 0.85, 16);
  tubGeo.scale(0.84, 1, 1.32);
  const hull = new THREE.Mesh(tubGeo, isTeammate ? kit.hullRed : kit.pirateHull);
  hull.position.y = 0.05;

  const rimGeo = new THREE.TorusGeometry(1.42, 0.16, 8, 22);
  const rim = new THREE.Mesh(rimGeo, kit.ceramicWhite);
  rim.rotation.x = Math.PI / 2;
  rim.scale.set(0.84, 1.32, 1);
  rim.position.y = 0.48;

  // Inner wooden deck floorboards
  const deckGeo = new THREE.CylinderGeometry(1.1, 1.05, 0.12, 14);
  deckGeo.scale(0.8, 1, 1.25);
  const deck = new THREE.Mesh(deckGeo, kit.woodDeck);
  deck.position.y = -0.02;

  // Bow mechanical winch drum & thick rope coil
  const winchStand = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.52, 0.55), kit.steel);
  winchStand.position.set(0, 0.35, 0.88);
  const winchDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.56, 12), kit.ropeTan);
  winchDrum.rotation.z = Math.PI / 2;
  winchDrum.position.set(0, 0.58, 0.88);
  const ropeCoil = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.1, 6, 14), kit.ropeTan);
  ropeCoil.rotation.x = Math.PI / 2;
  ropeCoil.position.set(-0.35, 0.14, 1.35);

  // Hanging iron anchor on port bow
  const anchorShank = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.58, 0.08), kit.darkSteel);
  anchorShank.position.set(-1.18, 0.02, 1.05);
  const anchorFluke = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.06, 6, 10, Math.PI), kit.darkSteel);
  anchorFluke.rotation.z = Math.PI;
  anchorFluke.position.set(-1.18, -0.22, 1.05);

  // Side cylindrical bumper buoys
  for (const sx of [-1.25, 1.25]) {
    const bumper = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.4, 4, 8), kit.steel);
    bumper.position.set(sx, 0.14, 0.15);
    boatGroup.add(bumper);
  }

  // Stern console + outboard motor + spinning propeller
  const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.55, 0.48), kit.rustIron);
  consoleBox.position.set(0, 0.36, -0.95);
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.04, 6, 10), kit.brassGold);
  wheel.position.set(0.22, 0.72, -1.02);
  const motorHead = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.48), kit.steel);
  motorHead.position.set(0, 0.58, -1.92);
  const propeller = new THREE.Group();
  const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.1, 0.06), kit.brassGold);
  const b2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.45, 0.06), kit.brassGold);
  propeller.add(b1, b2);
  propeller.position.set(0, -0.22, -2.05);

  // A visible trawl net drags behind the boat in a teardrop shape with a rope grid.
  const towedNet = buildTowedTeardropNet(kit);
  boatGroup.add(towedNet);
  const wakeMat = new THREE.MeshBasicMaterial({ color: 0xe8fdff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
  const sternFoam = markNoOutline(new THREE.Mesh(new THREE.RingGeometry(0.68, 0.86, 24, 1, 0.15, Math.PI - 0.3), wakeMat));
  sternFoam.rotation.x = -Math.PI / 2;
  sternFoam.position.set(0, 0.085, -1.72);
  boatGroup.add(sternFoam);

  boatGroup.add(
    hull,
    rim,
    deck,
    winchStand,
    winchDrum,
    ropeCoil,
    anchorShank,
    anchorFluke,
    consoleBox,
    wheel,
    motorHead,
    propeller
  );

  // Boat Lv2 upgrades: twin yellow side pontoons + bow steel cargo rack + dual exhausts
  const boatLv2Group = new THREE.Group();
  for (const sx of [-1.42, 1.42]) {
    const pontoon = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 1.9, 5, 10), kit.barrelYellow);
    pontoon.rotation.x = Math.PI / 2;
    pontoon.position.set(sx, 0.08, 0.05);
    boatLv2Group.add(pontoon);
  }
  const cargoRack = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.14, 0.72), kit.steel);
  cargoRack.position.set(0, 0.56, 1.32);
  boatLv2Group.add(cargoRack);
  for (const sx of [-0.28, 0.28]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.52, 8), kit.rustIron);
    pipe.position.set(sx, 0.82, -1.78);
    pipe.rotation.x = -0.35;
    boatLv2Group.add(pipe);
  }
  boatLv2Group.visible = false;
  boatGroup.add(boatLv2Group);

  // Boat Lv3 upgrades: armored prow ram + steel side shields + glowing cyan eel-turbo + bow floodlight mast
  const boatLv3Group = new THREE.Group();
  const prow = new THREE.Mesh(new THREE.ConeGeometry(0.75, 1.15, 6), kit.steel);
  prow.rotation.x = Math.PI / 2;
  prow.position.set(0, 0.25, 2.22);
  boatLv3Group.add(prow);
  for (const sx of [-1.2, 1.2]) {
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.56, 2.35), kit.darkSteel);
    plate.position.set(sx, 0.34, 0.05);
    boatLv3Group.add(plate);
  }
  const turboPod = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.65, 10), kit.glowCyan);
  turboPod.rotation.x = Math.PI / 2;
  turboPod.position.set(0, 0.55, -1.96);
  const floodMast = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 8), kit.steel);
  floodMast.position.set(0.68, 0.85, 0.85);
  const floodLamp = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, 0.22), kit.glowYellow);
  floodLamp.position.set(0.68, 1.38, 0.92);
  boatLv3Group.add(turboPod, floodMast, floodLamp);
  boatLv3Group.visible = false;
  boatGroup.add(boatLv3Group);

  const boatBoostFlame = markNoOutline(
    new THREE.Mesh(
      new THREE.ConeGeometry(0.26, 1.25, 8),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 })
    )
  );
  boatBoostFlame.rotation.x = -Math.PI / 2;
  boatBoostFlame.position.set(0, 0.32, -2.55);
  boatBoostFlame.visible = false;
  boatGroup.add(boatBoostFlame);

  addComicOutline(boatGroup, kit.outlineMat, 1.045);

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

  diverGroup.add(bodyGroup, headGroup, leftArmPivot, rightArmPivot, leftLegPivot, rightLegPivot);
  addComicOutline(diverGroup, kit.outlineMat, 1.05);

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
  teamRing.rotation.x = -Math.PI / 2;
  teamRing.position.y = 0.07;

  root.add(diverGroup, teamRing);
  return {
    root,
    boatGroup,
    boatLv2Group,
    boatLv3Group,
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
    // Braced pilot stance inside the claw-foot bathtub salvage boat
    const sway = Math.sin(animTime * 3.0) * 0.04;
    rig.diverGroup.position.set(0, 0.04, -0.14);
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
 * Builds distinct Pirate Tier 1~3 craft matching the chunky cel-shaded DIY aesthetic.
 */
export function createPirateBoatModel(
  kit: MaterialKit,
  tier: PirateTier,
  faction: PirateFaction = 'salt_crew'
): THREE.Group {
  const g = new THREE.Group();
  const scale = tier === 3 ? 1.48 : tier === 2 ? 1.22 : 1.0;
  const factionCfg = PIRATE_FACTIONS[faction];

  const hull = new THREE.Mesh(
    new THREE.BoxGeometry(1.9, 0.75, 3.2),
    faction === 'rust_fleet' ? kit.rustIron : tier === 1 ? kit.woodDeck : kit.pirateHull
  );
  hull.position.y = 0.18;
  const prow = new THREE.Mesh(
    new THREE.ConeGeometry(0.95, 1.25, 4),
    faction === 'rust_fleet' ? kit.pirateHull : kit.hazard
  );
  prow.rotation.x = Math.PI / 2;
  prow.rotation.z = Math.PI / 4;
  prow.position.set(0, 0.25, 2.05);

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.5, 8), kit.darkSteel);
  mast.position.set(0, 1.45, -0.2);
  const sailMat = new THREE.MeshToonMaterial({
    color: factionCfg.sail,
    gradientMap: kit.toonGradient
  });
  const sail = new THREE.Mesh(new THREE.BoxGeometry(1.65, 1.25, 0.1), sailMat);
  sail.position.set(0, 1.75, -0.1);

  const flag = new THREE.Mesh(
    new THREE.BoxGeometry(0.75, 0.28, 0.04),
    new THREE.MeshToonMaterial({ color: factionCfg.accent, gradientMap: kit.toonGradient })
  );
  flag.position.set(0.42, 2.35, -0.15);

  const skullLamp = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 8, 8),
    new THREE.MeshBasicMaterial({ color: factionCfg.accent })
  );
  skullLamp.position.set(0, 2.8, -0.2);

  g.add(hull, prow, mast, sail, flag, skullLamp);
  addComicOutline(g, kit.outlineMat, 1.06);
  g.scale.setScalar(scale);
  return g;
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
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.12;

  const buoy = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.88, 2.1, 10), kit.hazard);
  buoy.position.y = 1.05;
  const beaconOrb = new THREE.Mesh(
    new THREE.SphereGeometry(0.45, 10, 10),
    new THREE.MeshBasicMaterial({ color: col })
  );
  beaconOrb.position.y = 2.45;
  addComicOutline(buoy, kit.outlineMat, 1.06);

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
  beam.position.y = 14;

  g.add(ring, buoy, beaconOrb, beam);
  return g;
}

export function createLootBagModel(kit: MaterialKit): THREE.Group {
  const g = new THREE.Group();
  const crate = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.85, 1.15), kit.hazard);
  crate.position.y = 0.25;
  const buoy = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 10), kit.hullRed);
  buoy.position.y = 1.3;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.95, 6), kit.steel);
  pole.position.y = 0.78;
  g.add(crate, buoy, pole);
  addComicOutline(g, kit.outlineMat, 1.06);
  return g;
}
