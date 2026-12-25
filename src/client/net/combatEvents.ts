import type { AuthoritativeWorldSnapshot } from '../../shared/types.ts';

/**
 * Snapshot-diff combat events for the audio/visual feedback layer (docs/QOL_FEEDBACK_PLAN.md B).
 *
 * The authoritative server only ships state, so turret volleys, hits and kills are derived on
 * the client by comparing consecutive snapshots: new turret shot ids, HP drops and enemies that
 * vanished. Pure and allocation-light so it can run on every snapshot and be unit tested.
 */

export type CombatEventType = 'turret_fire' | 'shrimp_snap' | 'hit' | 'kill';

export interface CombatEvent {
  type: CombatEventType;
  x: number;
  z: number;
  /** turret_fire: firing turret level (Lv1 stone, Lv2 gust, Lv3 tesla); shrimp_snap: level of the shrimp. */
  level?: 1 | 2 | 3;
  /** hit/kill: stable target id, `fish:<uid>`, `pirate:<uid>` or `shark:<uid>`. */
  targetKey?: string;
  /** hit: where the blow came from, for the knockback direction. */
  fromX?: number;
  fromZ?: number;
  /** hit: damage dealt; kill: max HP of the victim. */
  amount?: number;
  /** kill: a large enemy (tier-3 pirate, high-HP fish) gets a bigger pop. */
  big?: boolean;
}

interface TrackedEnemy {
  hp: number;
  maxHp: number;
  x: number;
  z: number;
}

/** Enemies at or above this max HP count as "big" for the kill pop. */
export const BIG_KILL_MAX_HP = 160;
/** A vanished raid enemy at or below this HP share is treated as killed (not despawned). */
const RAID_KILL_HP_RATIO = 0.34;

export class CombatEventTracker {
  private mode: string | null = null;
  private shotIds = new Set<number>();
  private nextShotIds = new Set<number>();
  private shotsReady = false;
  private fish = new Map<string, TrackedEnemy>();
  private pirates = new Map<string, TrackedEnemy>();
  private sharks = new Map<string, TrackedEnemy>();
  private kills = -1;
  private lastSnap: AuthoritativeWorldSnapshot | null = null;
  private readonly out: CombatEvent[] = [];

  public reset(): void {
    this.mode = null;
    this.shotIds.clear();
    this.shotsReady = false;
    this.fish.clear();
    this.pirates.clear();
    this.sharks.clear();
    this.kills = -1;
    this.lastSnap = null;
  }

  /**
   * Diffs `snap` against the previous snapshot. The returned array is reused between calls:
   * consume it before the next ingest. Re-ingesting the same snapshot yields no events.
   */
  public ingest(snap: AuthoritativeWorldSnapshot): readonly CombatEvent[] {
    this.out.length = 0;
    if (snap === this.lastSnap) return this.out;
    this.lastSnap = snap;
    if (snap.mode !== this.mode) {
      // A mode switch rebuilds every list: prime the trackers without emitting stale events.
      this.reset();
      this.lastSnap = snap;
      this.mode = snap.mode;
      this.prime(snap);
      return this.out;
    }
    if (snap.mode === 'SEA_RAID' && snap.raid) this.ingestRaid(snap);
    else this.ingestShelter(snap);
    return this.out;
  }

  private prime(snap: AuthoritativeWorldSnapshot): void {
    if (snap.mode === 'SEA_RAID' && snap.raid) {
      for (const p of snap.raid.pirates) this.pirates.set(p.uid, { hp: p.hp, maxHp: p.maxHp, x: p.x, z: p.z });
      for (const s of snap.raid.sharks ?? []) this.sharks.set(s.uid, { hp: s.hp, maxHp: s.maxHp, x: s.x, z: s.z });
      return;
    }
    const def = snap.shelter.defense;
    if (!def) return;
    for (const shot of def.shots) this.shotIds.add(shot.id);
    this.shotsReady = true;
    for (const f of def.fish) this.fish.set(f.uid, { hp: f.hp, maxHp: f.maxHp, x: f.x, z: f.z });
    this.kills = def.kills;
  }

  private ingestShelter(snap: AuthoritativeWorldSnapshot): void {
    const def = snap.shelter.defense;
    if (!def) return;
    // 1. Turret volleys: shot ids the client has not seen yet.
    this.nextShotIds.clear();
    for (const shot of def.shots) {
      this.nextShotIds.add(shot.id);
      // Only turret volleys (they carry the turret uid); the player's strike has its own sound.
      if (!this.shotsReady || this.shotIds.has(shot.id) || shot.hostile || !shot.fromUid) continue;
      if (shot.snap) {
        this.out.push({ type: 'shrimp_snap', x: shot.fromX, z: shot.fromZ, level: shot.level ?? 1 });
        continue;
      }
      this.out.push({ type: 'turret_fire', x: shot.fromX, z: shot.fromZ, level: shot.level ?? 1 });
    }
    const swap = this.shotIds;
    this.shotIds = this.nextShotIds;
    this.nextShotIds = swap;
    this.shotsReady = true;

    // 2. Hits: HP drops. The landing shot aimed at the fish gives the knockback origin.
    const seen = new Set<string>();
    for (const f of def.fish) {
      seen.add(f.uid);
      const prev = this.fish.get(f.uid);
      if (prev && f.hp < prev.hp - 0.01) {
        let fromX = 0;
        let fromZ = 0;
        for (const shot of def.shots) {
          if (shot.targetUid === f.uid && !shot.hostile) {
            fromX = shot.fromX;
            fromZ = shot.fromZ;
            break;
          }
        }
        this.out.push({
          type: 'hit',
          x: f.x,
          z: f.z,
          targetKey: `fish:${f.uid}`,
          fromX,
          fromZ,
          amount: prev.hp - f.hp
        });
      }
      if (prev) {
        prev.hp = f.hp;
        prev.maxHp = f.maxHp;
        prev.x = f.x;
        prev.z = f.z;
      } else {
        this.fish.set(f.uid, { hp: f.hp, maxHp: f.maxHp, x: f.x, z: f.z });
      }
    }

    // 3. Kills: the defence kill counter says how many of the vanished fish were killed.
    let killBudget = this.kills >= 0 ? Math.max(0, def.kills - this.kills) : 0;
    this.kills = def.kills;
    for (const [uid, f] of this.fish) {
      if (seen.has(uid)) continue;
      this.fish.delete(uid);
      if (killBudget <= 0) continue;
      killBudget--;
      this.out.push({
        type: 'kill',
        x: f.x,
        z: f.z,
        targetKey: `fish:${uid}`,
        amount: f.maxHp,
        big: f.maxHp >= BIG_KILL_MAX_HP
      });
    }
  }

  private ingestRaid(snap: AuthoritativeWorldSnapshot): void {
    const raid = snap.raid!;
    const fromX = snap.selfPos.x;
    const fromZ = snap.selfPos.z;
    this.diffRaidList('pirate', this.pirates, raid.pirates, fromX, fromZ, (p) => p.tier === 3);
    this.diffRaidList('shark', this.sharks, raid.sharks ?? [], fromX, fromZ, () => true);
  }

  private diffRaidList<T extends { uid: string; hp: number; maxHp: number; x: number; z: number }>(
    prefix: string,
    map: Map<string, TrackedEnemy>,
    list: readonly T[],
    fromX: number,
    fromZ: number,
    isBig: (e: T) => boolean
  ): void {
    const seen = new Set<string>();
    for (const e of list) {
      seen.add(e.uid);
      const prev = map.get(e.uid);
      if (prev && e.hp < prev.hp - 0.01) {
        if (e.hp <= 0 && prev.hp > 0) {
          this.out.push({ type: 'kill', x: e.x, z: e.z, targetKey: `${prefix}:${e.uid}`, amount: e.maxHp, big: isBig(e) });
        } else if (e.hp > 0) {
          this.out.push({
            type: 'hit',
            x: e.x,
            z: e.z,
            targetKey: `${prefix}:${e.uid}`,
            fromX,
            fromZ,
            amount: prev.hp - e.hp
          });
        }
      }
      if (prev) {
        prev.hp = e.hp;
        prev.maxHp = e.maxHp;
        prev.x = e.x;
        prev.z = e.z;
      } else {
        map.set(e.uid, { hp: e.hp, maxHp: e.maxHp, x: e.x, z: e.z });
      }
    }
    for (const [uid, e] of map) {
      if (seen.has(uid)) continue;
      map.delete(uid);
      // Vanished while badly hurt (and not already reported at 0 HP): count it as a kill.
      if (e.hp > 0 && e.hp <= e.maxHp * RAID_KILL_HP_RATIO) {
        this.out.push({
          type: 'kill',
          x: e.x,
          z: e.z,
          targetKey: `${prefix}:${uid}`,
          amount: e.maxHp,
          big: prefix === 'shark' || e.maxHp >= BIG_KILL_MAX_HP
        });
      }
    }
  }
}
