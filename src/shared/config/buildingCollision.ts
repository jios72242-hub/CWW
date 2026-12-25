import type { BuildingKind } from '../types.ts';

/**
 * Solid collision volumes for shelter facilities, measured from the actual cel-shaded 3D model
 * bounds (half extents on X/Z, meters) so the diver cannot walk through walls, arms or pipes.
 * Values are deliberately the visual footprint, not a sloppy centre circle.
 */
export interface BuildingCollisionBox {
  halfX: number;
  halfZ: number;
}

const DEFAULT_BOX: Record<1 | 2 | 3, BuildingCollisionBox> = {
  1: { halfX: 0.81, halfZ: 0.84 },
  2: { halfX: 0.81, halfZ: 0.84 },
  3: { halfX: 0.81, halfZ: 0.84 }
};

const SQUARE_BOX: Record<1 | 2 | 3, BuildingCollisionBox> = {
  1: { halfX: 0.84, halfZ: 0.84 },
  2: { halfX: 0.84, halfZ: 0.84 },
  3: { halfX: 0.84, halfZ: 0.84 }
};

export const BUILDING_COLLISION_BOXES: Record<BuildingKind, Record<1 | 2 | 3, BuildingCollisionBox>> = {
  camp_core: {
    1: { halfX: 2.38, halfZ: 2.34 },
    2: { halfX: 2.42, halfZ: 2.38 },
    3: { halfX: 2.46, halfZ: 2.42 }
  },
  dormitory: {
    1: { halfX: 0.84, halfZ: 0.8 },
    2: { halfX: 0.86, halfZ: 0.82 },
    3: { halfX: 0.88, halfZ: 0.84 }
  },
  water_purifier: {
    1: { halfX: 0.81, halfZ: 0.84 },
    2: { halfX: 0.82, halfZ: 0.84 },
    3: { halfX: 0.82, halfZ: 0.84 }
  },
  sea_purifier: {
    1: { halfX: 0.94, halfZ: 0.88 },
    2: { halfX: 0.98, halfZ: 0.92 },
    3: { halfX: 1.02, halfZ: 0.96 }
  },
  eel_generator: {
    1: { halfX: 0.9, halfZ: 0.9 },
    2: { halfX: 0.94, halfZ: 0.94 },
    3: { halfX: 0.98, halfZ: 0.98 }
  },
  fishing_net: {
    1: { halfX: 0.81, halfZ: 0.84 },
    2: { halfX: 0.81, halfZ: 0.84 },
    3: { halfX: 0.82, halfZ: 0.84 }
  },
  crop_planter: DEFAULT_BOX,
  salt_rack: DEFAULT_BOX,
  storage_chest: DEFAULT_BOX,
  gear_bench: DEFAULT_BOX,
  respawn_beacon: DEFAULT_BOX,
  /** The catapult's rotating arm / Lv3 belt drive makes the turret notably wider than 1 tile. */
  defense_turret: {
    1: { halfX: 0.92, halfZ: 0.86 },
    2: { halfX: 0.98, halfZ: 0.85 },
    3: { halfX: 1.0, halfZ: 0.96 }
  },
  golden_toilet: DEFAULT_BOX,
  puffer_oxygen: DEFAULT_BOX,
  fish_farm: DEFAULT_BOX,
  megaphone: DEFAULT_BOX,
  /** Bicycle + generator drum + battery pack make the pedal rig a little deeper than a plain tank. */
  pedal_generator: {
    1: { halfX: 0.9, halfZ: 0.92 },
    2: { halfX: 0.92, halfZ: 0.94 },
    3: { halfX: 0.95, halfZ: 0.96 }
  },
  /** The mast + guy wires need a little more room than a storage crate. */
  lightning_rod: {
    1: { halfX: 0.78, halfZ: 0.78 },
    2: { halfX: 0.8, halfZ: 0.8 },
    3: { halfX: 0.84, halfZ: 0.84 }
  },
  wok_radar: {
    1: { halfX: 0.84, halfZ: 0.84 },
    2: { halfX: 0.86, halfZ: 0.86 },
    3: { halfX: 0.9, halfZ: 0.9 }
  },
  /** Barrel foot behind, float hanging in front: slim enough to walk past on either side. */
  jellyfish_lamp: {
    1: { halfX: 0.52, halfZ: 0.84 },
    2: { halfX: 0.52, halfZ: 0.84 },
    3: { halfX: 0.52, halfZ: 0.84 }
  },
  sponge_filter: {
    1: { halfX: 0.82, halfZ: 0.84 },
    2: { halfX: 0.82, halfZ: 0.84 },
    3: { halfX: 0.88, halfZ: 0.84 }
  },
  /** Both turn towards the water, so the part on deck counts as a square. */
  crab_salvage: SQUARE_BOX,
  oyster_farm: SQUARE_BOX,
  /** The barrel, the plank rack and the swing of the hammer lie along X. */
  otter_repair: {
    1: { halfX: 1.12, halfZ: 0.84 },
    2: { halfX: 1.12, halfZ: 0.84 },
    3: { halfX: 1.16, halfZ: 0.88 }
  },
  /** The tub is round and stays put; only the claw turns, above head height. */
  snap_cannon: { ...SQUARE_BOX, 3: { halfX: 0.88, halfZ: 0.88 } }
};

export function getBuildingCollisionBox(kind: BuildingKind, level: 1 | 2 | 3): BuildingCollisionBox {
  const boxes = BUILDING_COLLISION_BOXES[kind];
  return boxes?.[level] ?? DEFAULT_BOX[level];
}

/** True when two axis-aligned facility volumes would interpenetrate at their tile centres. */
export function buildingBoxesOverlap(
  aX: number,
  aZ: number,
  a: BuildingCollisionBox,
  bX: number,
  bZ: number,
  b: BuildingCollisionBox,
  padding = 0.02
): boolean {
  return (
    Math.abs(aX - bX) < a.halfX + b.halfX + padding &&
    Math.abs(aZ - bZ) < a.halfZ + b.halfZ + padding
  );
}

/**
 * Circle (diver) vs axis-aligned facility box test. This is the authoritative walkability rule,
 * shared by server movement and client prediction so the character stops exactly at the model.
 */
export function circleOverlapsBuildingBox(
  x: number,
  z: number,
  radius: number,
  boxX: number,
  boxZ: number,
  box: BuildingCollisionBox,
  skin = 0.02
): boolean {
  const nearestX = Math.max(boxX - box.halfX, Math.min(boxX + box.halfX, x));
  const nearestZ = Math.max(boxZ - box.halfZ, Math.min(boxZ + box.halfZ, z));
  const dx = x - nearestX;
  const dz = z - nearestZ;
  const rr = radius + skin;
  return dx * dx + dz * dz < rr * rr;
}

/** Build-safe expanded box for placing a facility without trapping nearby players. */
export function pointIntersectsFacilityBox(
  pointX: number,
  pointZ: number,
  pointRadius: number,
  boxX: number,
  boxZ: number,
  box: BuildingCollisionBox
): boolean {
  return circleOverlapsBuildingBox(pointX, pointZ, pointRadius, boxX, boxZ, box);
}
