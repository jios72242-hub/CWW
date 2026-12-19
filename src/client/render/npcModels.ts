import * as THREE from 'three';
import type { NpcId, PirateTier } from '../../shared/types.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import { add, box, cone, cyl, sphere, toonColor, torus } from './primitiveHelpers.ts';
import { cloneSharedModel, disposeObject3D } from './geometryOwnership.ts';
import { mergeStaticSubtree } from './meshBatching.ts';
import { attachEntityGlbUpgrade, getCaptiveEntityKey, getNpcEntityKey } from './entityGlb.ts';
import { getActiveModelAssetManager, type ModelAssetManager } from './modelLoader.ts';

const npcProtoCache = new WeakMap<MaterialKit, Map<NpcId, THREE.Group>>();
const captiveProtoCache = new WeakMap<MaterialKit, Map<PirateTier, THREE.Group>>();

export function disposeNpcPrototypes(kit: MaterialKit): void {
  const npcs = npcProtoCache.get(kit);
  if (npcs) {
    for (const root of npcs.values()) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry) obj.geometry.userData = {};
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && m !== kit.outlineMat) m.userData = {};
          }
        }
      });
      disposeObject3D(root);
    }
    npcs.clear();
    npcProtoCache.delete(kit);
  }
  const caps = captiveProtoCache.get(kit);
  if (caps) {
    for (const root of caps.values()) {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry) obj.geometry.userData = {};
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && m !== kit.outlineMat) m.userData = {};
          }
        }
      });
      disposeObject3D(root);
    }
    caps.clear();
    captiveProtoCache.delete(kit);
  }
}

interface NpcLook {
  shirt: number;
  pants: number;
  accent: number;
  hair: number;
}

const LOOKS: Record<NpcId, NpcLook> = {
  lao_sui: { shirt: 0x0e7490, pants: 0x78350f, accent: 0xfacc15, hair: 0xd6d3d1 },
  tao_shen: { shirt: 0xb45309, pants: 0x7c2d12, accent: 0xf472b6, hair: 0x292524 },
  cen_jie: { shirt: 0x312e81, pants: 0x1e1b4b, accent: 0xa855f7, hair: 0x0f172a },
  a_wei: { shirt: 0x0f766e, pants: 0x1f2937, accent: 0x38bdf8, hair: 0x7c2d12 }
};

function baseActor(root: THREE.Group, kit: MaterialKit, look: NpcLook): THREE.Group {
  const skin = toonColor(kit, 0xe8b48a);
  const shirt = toonColor(kit, look.shirt);
  const pants = toonColor(kit, look.pants);
  const accent = toonColor(kit, look.accent);
  const hair = toonColor(kit, look.hair);
  const dark = kit.darkSteel;

  // Soft grounded contact shadow disc (replaces the clunky grey foot torus)
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.32, 16),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.015;
  shadow.userData.noOutline = true;
  root.add(shadow);

  // Legs and boots (standing cleanly on y = 0)
  for (const sx of [-0.11, 0.11]) {
    add(root, cyl(0.075, 0.068, 0.34, 8), pants, sx, 0.29, 0);
    add(root, box(0.16, 0.12, 0.24), dark, sx, 0.06, 0.02);
  }
  // Torso, belt, collar & articulated cylindrical arms
  add(root, box(0.44, 0.46, 0.26), shirt, 0, 0.71, 0);
  add(root, box(0.46, 0.07, 0.28), dark, 0, 0.51, 0, 0, 0, 0, { noOutline: true });
  add(root, box(0.22, 0.1, 0.22), accent, 0, 0.92, 0.03);
  for (const sx of [-1, 1]) {
    add(root, cyl(0.055, 0.05, 0.34, 8), shirt, sx * 0.28, 0.7, 0, 0, 0, sx * -0.14);
    add(root, sphere(0.068, 8, 6), skin, sx * 0.32, 0.5, 0.02, 0, 0, 0, { noOutline: true });
  }
  // Neck, rounded head, hair cap & expressive eyes
  add(root, cyl(0.09, 0.1, 0.12, 8), skin, 0, 1.0, 0);
  add(root, sphere(0.2, 10, 8), skin, 0, 1.22, 0);
  add(root, sphere(0.205, 10, 8), hair, 0, 1.26, -0.025);
  for (const sx of [-0.075, 0.075]) {
    add(root, sphere(0.036, 6, 5), toonColor(kit, 0xf8fafc), sx, 1.23, 0.175, 0, 0, 0, { noOutline: true });
    add(root, sphere(0.022, 6, 5), dark, sx, 1.23, 0.195, 0, 0, 0, { noOutline: true });
  }
  return root;
}

function makeGroundShadowDisc(): THREE.Mesh {
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.32, 16),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.015;
  shadow.userData.noOutline = true;
  shadow.userData.keepOnGlbUpgrade = true;
  shadow.castShadow = false;
  shadow.receiveShadow = false;
  return shadow;
}

/**
 * Small 3D NPC crew for the raft. Each shares the player's comic ink-outline proportions
 * and carries signature props so they read immediately at a glance.
 */
export function createNpcModel(
  kit: MaterialKit,
  npcId: NpcId,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getNpcEntityKey(npcId);
  const cachedGlb = modelLoader?.getCachedTemplate(key);
  if (cachedGlb) {
    const wrapper = new THREE.Group();
    wrapper.add(makeGroundShadowDisc());
    wrapper.scale.setScalar(1.08);
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader);
    return wrapper;
  }

  let byId = npcProtoCache.get(kit);
  if (!byId) {
    byId = new Map();
    npcProtoCache.set(kit, byId);
  }
  let cached = byId.get(npcId);
  if (!cached) {
    const root = new THREE.Group();
    const look = LOOKS[npcId];
    baseActor(root, kit, look);
    const accent = toonColor(kit, look.accent);
    const wood = kit.woodTrim;
    const steel = kit.steel;

    if (npcId === 'lao_sui') {
      // Straw conical hat + bamboo fishing rod + bait bucket
      add(root, cone(0.38, 0.17, 14), toonColor(kit, 0xeab308), 0, 1.4, 0);
      add(root, torus(0.21, 0.022, 5, 12), toonColor(kit, 0xb45309), 0, 1.33, 0, Math.PI / 2);
      add(root, cyl(0.022, 0.028, 1.22, 6), wood, 0.4, 1.05, 0.12, 0, 0, 0.35);
      add(root, cyl(0.008, 0.008, 0.78, 4), steel, 0.54, 1.5, 0.16, 0, 0, 0.35);
      add(root, cyl(0.14, 0.12, 0.24, 10), kit.rustIron, -0.36, 0.14, 0.18);
      add(root, cyl(0.11, 0.12, 0.06, 8), kit.portBlue, -0.36, 0.26, 0.18);
    } else if (npcId === 'tao_shen') {
      // Red headscarf + cream apron + woven market basket with fresh greens
      add(root, torus(0.21, 0.055, 6, 14), toonColor(kit, 0xef4444), 0, 1.34, 0, Math.PI / 2);
      add(root, box(0.34, 0.36, 0.04), toonColor(kit, 0xfef3c7), 0, 0.68, 0.15);
      add(root, box(0.4, 0.24, 0.3), toonColor(kit, 0xb45309), 0.4, 0.32, 0.16);
      add(root, torus(0.16, 0.025, 5, 12), wood, 0.4, 0.48, 0.16, Math.PI / 2);
      add(root, sphere(0.08, 6, 5), toonColor(kit, 0x22c55e), 0.36, 0.46, 0.16, 0, 0, 0, { noOutline: true });
      add(root, sphere(0.06, 6, 5), accent, 0.46, 0.46, 0.18, 0, 0, 0, { noOutline: true });
    } else if (npcId === 'cen_jie') {
      // Black trench coat, purple-tinted shades & strapped contraband crate
      add(root, box(0.48, 0.58, 0.3), toonColor(kit, 0x111827), 0, 0.68, 0);
      add(root, box(0.3, 0.09, 0.05), toonColor(kit, 0x0f172a), 0, 1.25, 0.2);
      add(root, box(0.12, 0.065, 0.03), accent, -0.075, 1.25, 0.22);
      add(root, box(0.12, 0.065, 0.03), accent, 0.075, 1.25, 0.22);
      add(root, box(0.4, 0.28, 0.28), toonColor(kit, 0xd97706), 0.42, 0.3, 0.18);
      add(root, box(0.44, 0.06, 0.32), kit.hazard, 0.42, 0.42, 0.18);
    } else {
      // Mechanic goggles, utility belt, big steel wrench & toolbox
      add(root, torus(0.205, 0.042, 6, 14), toonColor(kit, 0x22d3ee), 0, 1.32, 0.01, Math.PI / 2);
      add(root, cyl(0.065, 0.065, 0.06, 8), kit.glassCyan, -0.075, 1.32, 0.2, Math.PI / 2);
      add(root, cyl(0.065, 0.065, 0.06, 8), kit.glassCyan, 0.075, 1.32, 0.2, Math.PI / 2);
      add(root, box(0.48, 0.12, 0.3), kit.hazard, 0, 0.56, 0);
      add(root, cyl(0.032, 0.032, 0.55, 6), steel, 0.44, 0.8, 0.14, 0, 0, 0.28);
      add(root, torus(0.09, 0.028, 5, 10), steel, 0.58, 1.03, 0.18, 0, 0, 0.28);
      add(root, box(0.24, 0.18, 0.16), kit.portRed, -0.38, 0.12, 0.12);
    }
    mergeStaticSubtree(root, kit, {
      outlineThickness: 0.018,
      shareGeometry: true,
      skipSubtree: (obj) => obj instanceof THREE.Mesh && obj.geometry instanceof THREE.CircleGeometry
    });
    root.scale.setScalar(1.08);
    byId.set(npcId, root);
    cached = root;
  }

  const inst = cloneSharedModel(cached);
  for (const c of inst.children) {
    if (c instanceof THREE.Mesh && c.geometry instanceof THREE.CircleGeometry) {
      c.userData.keepOnGlbUpgrade = true;
    }
  }
  if (modelLoader) {
    attachEntityGlbUpgrade(inst, key, kit, modelLoader);
  }
  return inst;
}

const CAPTIVE_LOOKS: Record<PirateTier, NpcLook> = {
  1: { shirt: 0xea580c, pants: 0x7c2d12, accent: 0x1e293b, hair: 0x292524 },
  2: { shirt: 0xb45309, pants: 0x1f2937, accent: 0x0f172a, hair: 0x44403c },
  3: { shirt: 0x6d28d9, pants: 0x111827, accent: 0xfacc15, hair: 0x0f172a }
};

/**
 * A captured pirate put to work on the deck: jumpsuit, stripes, bandana by tier and a
 * ball-and-chain, so it reads as a prisoner at a glance.
 */
export function createCaptiveModel(
  kit: MaterialKit,
  tier: PirateTier,
  modelLoader: ModelAssetManager | null = getActiveModelAssetManager()
): THREE.Group {
  const key = getCaptiveEntityKey(tier);
  const cachedGlb = modelLoader?.getCachedTemplate(key);
  if (cachedGlb) {
    const wrapper = new THREE.Group();
    wrapper.add(makeGroundShadowDisc());
    wrapper.scale.setScalar(0.98);
    attachEntityGlbUpgrade(wrapper, key, kit, modelLoader);
    return wrapper;
  }

  let byTier = captiveProtoCache.get(kit);
  if (!byTier) {
    byTier = new Map();
    captiveProtoCache.set(kit, byTier);
  }
  let cached = byTier.get(tier);
  if (!cached) {
    const root = new THREE.Group();
    baseActor(root, kit, CAPTIVE_LOOKS[tier]);
    const dark = kit.darkSteel;
    add(root, box(0.46, 0.06, 0.28), dark, 0, 0.78, 0, 0, 0, 0, { noOutline: true });
    add(root, box(0.46, 0.06, 0.28), dark, 0, 0.62, 0, 0, 0, 0, { noOutline: true });
    add(
      root,
      torus(0.21, 0.05, 6, 14),
      toonColor(kit, tier === 3 ? 0xfacc15 : 0x1e293b),
      0,
      1.34,
      0,
      Math.PI / 2
    );
    add(root, sphere(0.11, 8, 6), dark, 0.3, 0.11, 0.22);
    add(root, cyl(0.012, 0.012, 0.22, 4), dark, 0.22, 0.2, 0.14, 0, 0, 0.6);
    mergeStaticSubtree(root, kit, {
      outlineThickness: 0.018,
      shareGeometry: true,
      skipSubtree: (obj) => obj instanceof THREE.Mesh && obj.geometry instanceof THREE.CircleGeometry
    });
    root.scale.setScalar(0.98);
    byTier.set(tier, root);
    cached = root;
  }

  const inst = cloneSharedModel(cached);
  for (const c of inst.children) {
    if (c instanceof THREE.Mesh && c.geometry instanceof THREE.CircleGeometry) {
      c.userData.keepOnGlbUpgrade = true;
    }
  }
  if (modelLoader) {
    attachEntityGlbUpgrade(inst, key, kit, modelLoader);
  }
  return inst;
}
