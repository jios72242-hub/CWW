import { evaluateDistanceLootBand, SEA_MAP_CONFIG } from '../config/lootTables.ts';
import { PIRATE_FACTIONS, PIRATE_SPAWN_CONFIG, PIRATE_TIERS } from '../config/threatsAndWeather.ts';
import type { SeededRng } from '../rng.ts';
import type {
  ItemStack,
  PirateFaction,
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
  beacons: readonly ReturnBeaconState[],
  faction: PirateFaction = rng.range(0, 1) < 0.5 ? 'salt_crew' : 'rust_fleet',
  powerMult = 1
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
      name: `${PIRATE_FACTIONS[faction].shortName}·${cfg.name}`,
      faction,
      aiState: 'PATROL',
      x,
      z,
      homeX: x,
      homeZ: z,
      vx: 0,
      vz: 0,
      facingAngle: rng.range(0, Math.PI * 2),
      hp: Math.round(cfg.maxHp * powerMult),
      maxHp: Math.round(cfg.maxHp * powerMult),
      targetPlayerId: null,
      targetPirateUid: null,
      powerMult,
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
        p.targetPirateUid = null;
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

    // Rival sea faction: the two fleets skirmish on their own, not just with players.
    let nearestEnemyPirate: PirateState | null = null;
    let nearestPirateDist = Number.POSITIVE_INFINITY;
    for (const other of pirates) {
      if (other.uid === p.uid || other.faction === p.faction) continue;
      if (other.hp <= 0 || other.aiState === 'STUNNED') continue;
      const d = Math.hypot(other.x - p.x, other.z - p.z);
      if (d < nearestPirateDist) {
        nearestPirateDist = d;
        nearestEnemyPirate = other;
      }
    }
    if (nearestEnemyPirate && nearestPirateDist < nearestDist) {
      nearestTarget = null;
      nearestDist = nearestPirateDist;
    } else {
      nearestEnemyPirate = null;
    }

    const distFromHome = Math.hypot(p.x - p.homeX, p.z - p.homeZ);

    if (p.aiState === 'PATROL') {
      if (nearestDist <= cfg.detectRadius && (nearestTarget || nearestEnemyPirate)) {
        p.aiState = 'DETECT';
        p.targetPlayerId = nearestTarget?.playerId ?? null;
        p.targetPirateUid = nearestEnemyPirate?.uid ?? null;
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
      if (p.targetPirateUid) {
        const rival = pirates.find(
          (o) => o.uid === p.targetPirateUid && o.hp > 0 && o.faction !== p.faction
        );
        if (!rival) {
          p.aiState = 'RETURN';
          p.targetPirateUid = null;
        } else if (p.stateTimerSec <= 0) {
          p.aiState = 'CHASE';
        }
      } else {
        const target = players.find((pl) => pl.playerId === p.targetPlayerId && pl.alive && !pl.extracted);
        if (!target) {
          p.aiState = 'RETURN';
        } else if (p.stateTimerSec <= 0) {
          p.aiState = 'CHASE';
        }
      }
    } else if (p.aiState === 'CHASE') {
      const rival = p.targetPirateUid
        ? pirates.find(
            (o) => o.uid === p.targetPirateUid && o.hp > 0 && o.faction !== p.faction
          )
        : null;
      const target = p.targetPirateUid ? null : players.find((pl) => pl.playerId === p.targetPlayerId && pl.alive && !pl.extracted);
      const targetX = rival?.x ?? target?.x;
      const targetZ = rival?.z ?? target?.z;
      if (
        (p.targetPirateUid && !rival) ||
        (!p.targetPirateUid && !target) ||
        targetX === undefined ||
        targetZ === undefined ||
        distFromHome > cfg.chaseMaxRadius ||
        Math.hypot(targetX - p.x, targetZ - p.z) > cfg.chaseMaxRadius
      ) {
        p.aiState = 'RETURN';
        p.targetPlayerId = null;
        p.targetPirateUid = null;
      } else {
        const dx = targetX - p.x;
        const dz = targetZ - p.z;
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
      const rival = p.targetPirateUid
        ? pirates.find(
            (o) => o.uid === p.targetPirateUid && o.hp > 0 && o.faction !== p.faction
          )
        : null;
      const target = p.targetPirateUid ? null : players.find((pl) => pl.playerId === p.targetPlayerId && pl.alive && !pl.extracted);
      if ((p.targetPirateUid && !rival) || (!p.targetPirateUid && (!target || target.y < -14))) {
        p.aiState = 'RETURN';
        p.targetPlayerId = null;
        p.targetPirateUid = null;
      } else {
        const targetX = rival?.x ?? target?.x ?? p.x;
        const targetY = rival ? 0.5 : (target?.y ?? 0.5) - 0.5;
        const targetZ = rival?.z ?? target?.z ?? p.z;
        const dx = targetX - p.x;
        const dy = targetY;
        const dz = targetZ - p.z;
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
            teamId: `PIRATE_${p.faction}`,
            faction: p.faction,
            isPirate: true,
            x: p.x,
            y: 0.7,
            z: p.z,
            vx: (dx / totalDist) * cfg.projectileSpeed,
            vy: (dy / totalDist) * cfg.projectileSpeed,
            vz: (dz / totalDist) * cfg.projectileSpeed,
            damage: Math.round(cfg.attackDamage * (p.powerMult ?? 1)),
            ttlSec: 1.7
          });
        }
      }
    } else if (p.aiState === 'RETURN') {
      p.targetPlayerId = null;
      p.targetPirateUid = null;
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
