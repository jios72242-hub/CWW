import * as THREE from 'three';
import type { NpcId } from '../../shared/types.ts';
import type { MaterialKit } from './proceduralTextures.ts';
import { add, box, cone, cyl, sphere, toonColor, torus } from './buildingModels.ts';

interface NpcLook {
  shirt: number;
  pants: number;
  accent: number;
}

const LOOKS: Record<NpcId, NpcLook> = {
  lao_sui: { shirt: 0x0e7490, pants: 0x78350f, accent: 0xfacc15 },
  tao_shen: { shirt: 0xb45309, pants: 0x7c2d12, accent: 0xf472b6 },
  cen_jie: { shirt: 0x312e81, pants: 0x1e1b4b, accent: 0xa855f7 },
  a_wei: { shirt: 0x0f766e, pants: 0x1f2937, accent: 0x38bdf8 }
};

function baseActor(root: THREE.Group, kit: MaterialKit, look: NpcLook): THREE.Group {
  const skin = toonColor(kit, 0xe8b48a);
  const shirt = toonColor(kit, look.shirt);
  const pants = toonColor(kit, look.pants);
  const accent = toonColor(kit, look.accent);
  const dark = kit.darkSteel;
  // Soft base ring so the NPC reads as standing on the deck.
  add(root, torus(0.32, 0.045, 6, 16), kit.steel, 0, 0.03, 0, Math.PI / 2);
  add(root, box(0.34, 0.1, 0.26), dark, 0, 0.09, 0);
  // Legs and boots
  add(root, box(0.16, 0.38, 0.17), pants, -0.12, 0.33, 0);
  add(root, box(0.16, 0.38, 0.17), pants, 0.12, 0.33, 0);
  add(root, box(0.2, 0.1, 0.26), dark, -0.12, 0.13, 0.02);
  add(root, box(0.2, 0.1, 0.26), dark, 0.12, 0.13, 0.02);
  // Torso / arms
  add(root, box(0.46, 0.48, 0.28), shirt, 0, 0.71, 0);
  add(root, box(0.2, 0.12, 0.24), accent, 0, 0.9, 0.02);
  add(root, box(0.13, 0.38, 0.15), shirt, -0.29, 0.7, 0, 0, 0, 0.16);
  add(root, box(0.13, 0.38, 0.15), shirt, 0.29, 0.7, 0, 0, 0, -0.16);
  add(root, sphere(0.085, 8, 6), skin, -0.34, 0.47, 0.02, 0, 0, 0, { noOutline: true });
  add(root, sphere(0.085, 8, 6), skin, 0.34, 0.47, 0.02, 0, 0, 0, { noOutline: true });
  // Head + eyes
  add(root, cyl(0.11, 0.12, 0.14, 8), skin, 0, 1.02, 0);
  add(root, sphere(0.2, 10, 8), skin, 0, 1.23, 0);
  add(root, sphere(0.035, 6, 5), dark, -0.07, 1.26, 0.17, 0, 0, 0, { noOutline: true });
  add(root, sphere(0.035, 6, 5), dark, 0.07, 1.26, 0.17, 0, 0, 0, { noOutline: true });
  return root;
}

/**
 * Small 3D NPC crew for the raft. Each keeps the same blocky cel-shaded proportions as the
 * diver and carries a prop that identifies them at a glance.
 */
export function createNpcModel(kit: MaterialKit, npcId: NpcId): THREE.Group {
  const root = new THREE.Group();
  const look = LOOKS[npcId];
  baseActor(root, kit, look);
  const accent = toonColor(kit, look.accent);
  const wood = kit.woodTrim;
  const steel = kit.steel;

  if (npcId === 'lao_sui') {
    // Straw conical hat + fishing rod + bait bucket.
    add(root, cone(0.36, 0.16, 12), toonColor(kit, 0xeab308), 0, 1.38, 0);
    add(root, cyl(0.02, 0.02, 1.2, 4), wood, 0.4, 1.1, 0.12, 0, 0, 0.35);
    add(root, cyl(0.008, 0.008, 0.8, 4), steel, 0.53, 1.55, 0.16, 0, 0, 0.35);
    add(root, box(0.28, 0.2, 0.24), kit.rustIron, -0.36, 0.28, 0.2);
    add(root, cyl(0.09, 0.1, 0.08, 8), kit.portBlue, -0.36, 0.4, 0.2);
  } else if (npcId === 'tao_shen') {
    // Red headscarf + apron + market basket.
    add(root, torus(0.21, 0.06, 6, 12), toonColor(kit, 0xef4444), 0, 1.33, 0, Math.PI / 2);
    add(root, box(0.36, 0.36, 0.04), toonColor(kit, 0xfef3c7), 0, 0.68, 0.16);
    add(root, box(0.42, 0.26, 0.32), toonColor(kit, 0xb45309), 0.42, 0.3, 0.16);
    add(root, torus(0.17, 0.025, 5, 12), wood, 0.42, 0.47, 0.16, Math.PI / 2);
    add(root, sphere(0.06, 6, 5), accent, 0.36, 0.5, 0.16, 0, 0, 0, { noOutline: true });
  } else if (npcId === 'cen_jie') {
    // Black coat, shades and a contraband crate.
    add(root, box(0.5, 0.62, 0.32), toonColor(kit, 0x111827), 0, 0.74, 0);
    add(root, box(0.3, 0.1, 0.06), toonColor(kit, 0x0f172a), 0, 1.28, 0.2);
    add(root, box(0.22, 0.07, 0.04), toonColor(kit, 0xa855f7), -0.09, 1.28, 0.235);
    add(root, box(0.22, 0.07, 0.04), toonColor(kit, 0xa855f7), 0.09, 1.28, 0.235);
    add(root, box(0.42, 0.3, 0.3), toonColor(kit, 0xd97706), 0.43, 0.32, 0.18);
    add(root, box(0.46, 0.06, 0.34), kit.hazard, 0.43, 0.45, 0.18);
    add(root, box(0.04, 0.4, 0.04), steel, -0.38, 0.7, 0.1);
  } else {
    // Goggles, wrench and a tool belt.
    add(root, torus(0.2, 0.045, 6, 12), toonColor(kit, 0x22d3ee), 0, 1.26, 0.16);
    add(root, box(0.18, 0.14, 0.06), toonColor(kit, 0x0ea5e9), -0.05, 1.26, 0.2);
    add(root, box(0.18, 0.14, 0.06), toonColor(kit, 0x0ea5e9), 0.18, 1.26, 0.2);
    add(root, box(0.52, 0.14, 0.32), kit.hazard, 0, 0.58, 0);
    add(root, cyl(0.035, 0.035, 0.55, 6), steel, 0.46, 0.8, 0.14, 0, 0, 0.3);
    add(root, torus(0.09, 0.028, 5, 10), toonColor(kit, 0x94a3b8), 0.6, 1.03, 0.2, 0, 0, 0.3);
    add(root, box(0.16, 0.12, 0.08), kit.portRed, -0.42, 0.62, 0.16);
  }
  root.scale.setScalar(1.08);
  return root;
}
