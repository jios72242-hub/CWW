import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import type { ProjectileState, ShelterDefenseState, ShelterFishState } from '../../shared/types.ts';
import { getEnemyAttackKey, getWeaponAttackKey, type AttackModelPool } from './attackModels.ts';
import { emitEnemyAttackCue, emitWeaponAttackModelFx } from './fxManager.ts';
import type { InstancedPools } from './instancedPools.ts';
import { getTurretProjectileSpec } from './turretThrow.ts';
import { SHELTER_DEFENSE_CONFIG } from '../../shared/config/shelterDefense.ts';

type FishAttackKind = ShelterFishState['attackKind'];

/** Hostile attacks whose payload flies as a defense shot: their model rides the shot instead. */
const SHOT_ATTACKS: ReadonlySet<FishAttackKind> = new Set<FishAttackKind>(['acid', 'ranged']);
/** Attacks that land on the targeted deck tile rather than at the fish's mouth. */
const AREA_ATTACKS: ReadonlySet<FishAttackKind> = new Set<FishAttackKind>(['lightning', 'waterspout', 'frost']);

/** Time the gust takes to cross the stretch behind its mark. */
const GUST_CARRY_SEC = 0.34;

/**
 * Puts Antigravity's attack models (AttackModelPool) into the live game: turret stones / gusts /
 * tesla orbs and enemy spit in flight, a 3D cue for every enemy attack the moment it starts, and
 * the player / pirate projectiles at sea. Allocation-free per frame apart from Map bookkeeping
 * when a fish or projectile first appears.
 */
export class AttackRendering {
  private readonly lastAttackAnim = new Map<string, number>();
  private readonly seenProjectiles = new Set<string>();
  private readonly live = new Set<string>();

  constructor(
    private readonly pool: AttackModelPool,
    private readonly pools: Pick<InstancedPools, 'spawnBurst' | 'spawnRing'>
  ) {}

  /** Shots in flight. Mirrors the trajectory InstancedPools uses for the trail ghosts. */
  public pushDefenseShots(def: ShelterDefenseState): void {
    for (const shot of def.shots) {
      if (shot.snap) continue;
      const dx = shot.toX - shot.fromX;
      const dy = shot.toY - shot.fromY;
      const dz = shot.toZ - shot.fromZ;
      const horiz = Math.hypot(dx, dz);
      if (horiz + Math.abs(dy) < 0.01) continue;
      const flight = shot.flightSec ?? 0.4;
      const arc = shot.arcHeight ?? 0.35;
      const t = Math.max(0, Math.min(1, shot.ageSec / flight));
      if (t >= 1 || shot.landed) continue;
      const x = shot.fromX + dx * t;
      const y = shot.fromY + dy * t + Math.sin(t * Math.PI) * arc;
      const z = shot.fromZ + dz * t;
      const yaw = Math.atan2(dx, dz);
      // Nose follows the arc: climbing on the way up, diving on the way down.
      const slope = (dy + Math.cos(t * Math.PI) * Math.PI * arc) / Math.max(0.01, horiz);
      const pitch = -Math.atan(slope);
      if (shot.hostile) {
        const key = getEnemyAttackKey(shot.attackKind ?? 'ranged');
        this.pool.pushInstance(key, x, y, z, pitch, yaw, shot.ageSec * 9, 0.85);
        continue;
      }
      const spec = getTurretProjectileSpec(shot.level ?? 1);
      this.pool.pushInstance(
        spec.assetKey,
        x,
        y,
        z,
        pitch + shot.ageSec * spec.tumbleSpeed,
        yaw,
        shot.ageSec * spec.spinSpeed,
        spec.scale
      );
    }
  }

  /** The Lv2 gust does not stop at its mark: the same vortex blows on down the lane, widening. */
  public continueGust(x: number, y: number, z: number, yaw: number): void {
    const spec = getTurretProjectileSpec(2);
    this.pool.spawnEffect(spec.assetKey, {
      x,
      y,
      z,
      yaw,
      scale: spec.scale,
      endScale: spec.scale * 1.9,
      durationSec: GUST_CARRY_SEC,
      spinSpeed: spec.spinSpeed,
      forwardSpeed: SHELTER_DEFENSE_CONFIG.turretGustPierceMeters / GUST_CARRY_SEC
    });
  }

  /** One 3D cue per enemy attack, fired on the snapshot where its attack animation restarts. */
  public syncEnemyAttackCues(def: ShelterDefenseState): void {
    const live = this.live;
    live.clear();
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    for (const fish of def.fish) {
      live.add(fish.uid);
      const cur = fish.attackAnimSec ?? 0;
      const prev = this.lastAttackAnim.get(fish.uid);
      this.lastAttackAnim.set(fish.uid, cur);
      // A fish seen for the first time mid-attack is not a new attack.
      if (prev === undefined || cur <= prev + 1e-3) continue;
      const kind = fish.attackKind;
      if (!kind || SHOT_ATTACKS.has(kind)) continue;
      const tx = fish.targetGx * step;
      const tz = fish.targetGz * step;
      let x = fish.x;
      let z = fish.z;
      if (AREA_ATTACKS.has(kind)) {
        x = tx;
        z = tz;
      } else if (kind !== 'explode') {
        // Melee: the contact point between the fish and the deck it is biting / ramming / sawing.
        x = fish.x + (tx - fish.x) * 0.35;
        z = fish.z + (tz - fish.z) * 0.35;
      }
      emitEnemyAttackCue(this.pools, this.pool, {
        attackKind: kind,
        x,
        z,
        yaw: Math.atan2(tx - fish.x, tz - fish.z),
        scale: Math.max(0.8, Math.min(1.6, fish.scale ?? 1))
      });
    }
    if (this.lastAttackAnim.size > live.size) {
      for (const uid of this.lastAttackAnim.keys()) if (!live.has(uid)) this.lastAttackAnim.delete(uid);
    }
  }

  /** Player weapon shots and pirate shells at sea, plus a muzzle model the frame a shot appears. */
  public pushProjectiles(projs: readonly ProjectileState[], localWeaponLevel: 1 | 2 | 3, animTime: number): void {
    const live = this.live;
    live.clear();
    for (const p of projs) {
      live.add(p.uid);
      const level = p.level ?? localWeaponLevel;
      const key = p.isPirate ? 'attack:pirate:shot' : getWeaponAttackKey(level);
      const horiz = Math.hypot(p.vx, p.vz);
      const yaw = Math.atan2(p.vx, p.vz);
      const pitch = -Math.atan2(p.vy, Math.max(1e-4, horiz));
      const roll = p.isPirate ? animTime * 6 : level === 2 ? animTime * 12 : animTime * 4;
      this.pool.pushInstance(key, p.x, p.y, p.z, pitch, yaw, roll, p.isPirate ? 1.1 : 1);
      if (!p.isPirate && !this.seenProjectiles.has(p.uid)) {
        // The projectile spawns at the muzzle (player y + 0.9); the helper adds that offset back.
        emitWeaponAttackModelFx(this.pool, p.x, p.y - 0.9, p.z, yaw, level);
      }
    }
    // Bounded bookkeeping: keep only uids that are still flying.
    for (const uid of live) this.seenProjectiles.add(uid);
    if (this.seenProjectiles.size > live.size) {
      for (const uid of this.seenProjectiles) if (!live.has(uid)) this.seenProjectiles.delete(uid);
    }
  }

  public reset(): void {
    this.lastAttackAnim.clear();
    this.seenProjectiles.clear();
    this.pool.clearEffects();
  }
}
