import { evaluateDistanceLootBand, SEA_MAP_CONFIG } from '../config/lootTables.ts';
import { PIRATE_SPAWN_CONFIG, PIRATE_TIERS } from '../config/threatsAndWeather.ts';
import type { SeededRng } from '../rng.ts';
import type {
  ItemStack,
  PirateState,
  PirateTier,
  PlayerSimState,
  ProjectileState,
  ReturnBeaconState,
  WorldLootBag
} from '../types.ts';

/** Picks pirate spawn coordinates outside beacon safe zones and maps distance to Tier 1~3. */
export function spawnPirateInSea(
  rng: SeededRng,
  uid: string,
  beacons: readonly ReturnBeaconState[]
): PirateState | null {
  const half = SEA_MAP_CONFIG.halfSize - 24;
  for (let attempt = 0; attempt < 24; attempt++) {
    const x = rng.range(-half, half);
    const z = rng.range(-half, half);
    const bandEval = evaluateDistanceLootBand(x, z, beacons);
    if (bandEval.nearestBeaconDist < PIRATE_SPAWN_CONFIG.minDistanceFromBeacon) continue;

    const tier: PirateTier =
      bandEval.band >= 3 ? 3 : bandEval.band === 2 ? 2 : 1;
    const cfg = PIRATE_TIERS[tier];
    return {
      uid,
      tier,
      name: cfg.name,
      aiState: 'PATROL',
      x,
      z,
      homeX: x,
      homeZ: z,
      vx: 0,
      vz: 0,
      facingAngle: rng.range(0, Math.PI * 2),
      hp: cfg.maxHp,
      maxHp: cfg.maxHp,
      targetPlayerId: null,
      attackCooldownSec: rng.range(0.2, 1.0),
      stateTimerSec: rng.range(1.5, 4.0)
    };
  }
  return null;
}

export function createPirateLootBag(
  rng: SeededRng,
  uid: string,
  pirate: PirateState
): WorldLootBag {
  const cfg = PIRATE_TIERS[pirate.tier];
  const dropCount = pirate.tier === 3 ? 3 : 2;
  const items: ItemStack[] = [];
  for (let i = 0; i < dropCount; i++) {
    const pick = rng.pickWeighted(cfg.drops);
    const qty = rng.int(pick.minQty, pick.maxQty);
    const existing = items.find((s) => s.itemId === pick.itemId);
    if (existing) existing.qty += qty;
    else items.push({ itemId: pick.itemId, qty });
  }
  return {
    uid,
    ownerName: `${pirate.name}残骸`,
    x: pirate.x,
    y: 0,
    z: pirate.z,
    items,
    ttlSec: SEA_MAP_CONFIG.lootBagTtlSec
  };
}

/**
 * Steps pirate AI state machines: PATROL -> DETECT -> CHASE -> ATTACK -> RETURN.
 */
export function stepPiratesAi(params: {
  pirates: PirateState[];
  players: readonly PlayerSimState[];
  beacons: readonly ReturnBeaconState[];
  projectiles: ProjectileState[];
  dt: number;
  rng: SeededRng;
  allocUid: (prefix: string) => string;
}): void {
  const { pirates, players, beacons, projectiles, dt, rng, allocUid } = params;

  for (const p of pirates) {
    const cfg = PIRATE_TIERS[p.tier];
    p.attackCooldownSec = Math.max(0, p.attackCooldownSec - dt);
    p.stateTimerSec = Math.max(0, p.stateTimerSec - dt);
    p.stunSec = Math.max(0, (p.stunSec ?? 0) - dt);

    // Stunned / drowning: no steering, no attacks. Recovers and flees if not hooked in time.
    if (p.aiState === 'STUNNED') {
      p.vx = 0;
      p.vz = 0;
      if (p.stunSec <= 0) {
        p.aiState = 'RETURN';
        p.targetPlayerId = null;
        p.hp = Math.max(p.hp, p.maxHp * 0.3);
        p.stateTimerSec = 2;
      }
      continue;
    }

    // Find closest living surface/shallow player outside safe beacon zone
    let nearestTarget: PlayerSimState | null = null;
    let nearestDist = Number.POSITIVE_INFINITY;
    for (const pl of players) {
      if (!pl.alive || pl.extracted || pl.spawnProtectionSec > 0) continue;
      // Deep divers (< -14m) break visual aggro from surface patrol boats
      if (pl.y < -14) continue;
      let inSafeBeacon = false;
      for (const b of beacons) {
        if (Math.hypot(pl.x - b.x, pl.z - b.z) < b.interactRadius + 8) {
          inSafeBeacon = true;
          break;
        }
      }
      if (inSafeBeacon) continue;
      const d = Math.hypot(pl.x - p.x, pl.z - p.z);
      if (d < nearestDist) {
        nearestDist = d;
        nearestTarget = pl;
      }
    }

    const distFromHome = Math.hypot(p.x - p.homeX, p.z - p.homeZ);

    if (p.aiState === 'PATROL') {
      if (nearestTarget && nearestDist <= cfg.detectRadius) {
        p.aiState = 'DETECT';
        p.targetPlayerId = nearestTarget.playerId;
        p.stateTimerSec = 0.5;
      } else {
        if (p.stateTimerSec <= 0) {
          p.stateTimerSec = rng.range(2.2, 4.5);
          const ang = rng.range(0, Math.PI * 2);
          p.vx = Math.cos(ang) * cfg.speed * 0.42;
          p.vz = Math.sin(ang) * cfg.speed * 0.42;
        }
        if (distFromHome > PIRATE_SPAWN_CONFIG.patrolRadius) {
          const toHomeX = p.homeX - p.x;
          const toHomeZ = p.homeZ - p.z;
          const hl = Math.hypot(toHomeX, toHomeZ) || 1;
          p.vx = (toHomeX / hl) * cfg.speed * 0.5;
          p.vz = (toHomeZ / hl) * cfg.speed * 0.5;
        }
      }
    } else if (p.aiState === 'DETECT') {
      const target = players.find((pl) => pl.playerId === p.targetPlayerId && pl.alive && !pl.extracted);
      if (!target) {
        p.aiState = 'RETURN';
      } else if (p.stateTimerSec <= 0) {
        p.aiState = 'CHASE';
      }
    } else if (p.aiState === 'CHASE') {
      const target = players.find((pl) => pl.playerId === p.targetPlayerId && pl.alive && !pl.extracted);
      if (!target || distFromHome > cfg.chaseMaxRadius || Math.hypot(target.x - p.x, target.z - p.z) > cfg.chaseMaxRadius) {
        p.aiState = 'RETURN';
        p.targetPlayerId = null;
      } else {
        const dx = target.x - p.x;
        const dz = target.z - p.z;
        const d = Math.hypot(dx, dz) || 1;
        if (d <= cfg.attackRadius) {
          p.aiState = 'ATTACK';
          p.vx = 0;
          p.vz = 0;
        } else {
          p.vx = (dx / d) * cfg.speed;
          p.vz = (dz / d) * cfg.speed;
        }
      }
    } else if (p.aiState === 'ATTACK') {
      const target = players.find((pl) => pl.playerId === p.targetPlayerId && pl.alive && !pl.extracted);
      if (!target || target.y < -14) {
        p.aiState = 'RETURN';
        p.targetPlayerId = null;
      } else {
        const dx = target.x - p.x;
        const dy = target.y - 0.5;
        const dz = target.z - p.z;
        const d = Math.hypot(dx, dz) || 1;
        p.facingAngle = Math.atan2(dx, dz);
        if (d > cfg.attackRadius * 1.25) {
          p.aiState = 'CHASE';
        } else if (p.attackCooldownSec <= 0) {
          p.attackCooldownSec = cfg.attackCooldownSec;
          const totalDist = Math.hypot(dx, dy, dz) || 1;
          projectiles.push({
            uid: allocUid('proj'),
            ownerId: p.uid,
            teamId: 'PIRATES',
            isPirate: true,
            x: p.x,
            y: 0.7,
            z: p.z,
            vx: (dx / totalDist) * cfg.projectileSpeed,
            vy: (dy / totalDist) * cfg.projectileSpeed,
            vz: (dz / totalDist) * cfg.projectileSpeed,
            damage: cfg.attackDamage,
            ttlSec: 1.7
          });
        }
      }
    } else if (p.aiState === 'RETURN') {
      const dx = p.homeX - p.x;
      const dz = p.homeZ - p.z;
      const d = Math.hypot(dx, dz);
      if (d < 4) {
        p.aiState = 'PATROL';
        p.vx = 0;
        p.vz = 0;
      } else {
        p.vx = (dx / d) * cfg.speed * 0.75;
        p.vz = (dz / d) * cfg.speed * 0.75;
      }
    }

    p.x += p.vx * dt;
    p.z += p.vz * dt;
    if (Math.hypot(p.vx, p.vz) > 0.2) {
      p.facingAngle = Math.atan2(p.vx, p.vz);
    }
  }
}
