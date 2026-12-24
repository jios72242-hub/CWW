import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import type { AuthoritativeWorldSnapshot, PlacedBuilding, PlayerGear } from '../../shared/types.ts';

/** What the gear workshop just did, by the recipe kinds of `upgradeGearAtBench`. */
export type GearWork = 'repair' | 'weapon' | 'hook' | 'oxygen' | 'securePod' | 'boat';

/** A longer silence between two snapshots means a reconnect or a hidden tab: start from what is there now. */
const GAP_MS = 4000;

/** The report may open a moment after the return itself; within this time the pulse still waits. */
const COVER_GRACE = 0.5;

type Gear = Pick<PlayerGear, 'hookLevel' | 'oxygenLevel' | 'weaponLevel' | 'securePodSlots' | 'boatLevel' | 'durability' | 'maxDurability'>;

/** The one thing that improved between two gear readings, or null. An upgrade outranks a repair. */
export function gearWorkBetween(was: Gear, now: Gear): GearWork | null {
  if (now.weaponLevel > was.weaponLevel) return 'weapon';
  if (now.hookLevel > was.hookLevel) return 'hook';
  if (now.oxygenLevel > was.oxygenLevel) return 'oxygen';
  if (now.securePodSlots > was.securePodSlots) return 'securePod';
  if ((now.boatLevel ?? 1) > (was.boatLevel ?? 1)) return 'boat';
  // A camp upgrade raises the ceiling and the reading together; that is not a repair.
  if (now.maxDurability === was.maxDurability && now.durability > was.durability) return 'repair';
  return null;
}

/**
 * Turns settled results in the snapshot into one-shot cues for the shelter scene. It only compares
 * what the server already decided: nothing waits for a cue and nothing is written back. It also
 * watches while the player is at sea, so old events are never replayed on coming home.
 */
export class RaftEvents {
  /** Crew members at sea right now. */
  public away = 0;
  /** Seconds since a raid ended with a safe extraction; Infinity when none was witnessed. */
  public homeAge = Infinity;
  /**
   * Progress of a return channel, 0..1. Not connected: the live rules settle a return at once
   * (`extractionChannelSec` is 0) and the shelter never hears of one in progress. Previews set it.
   */
  public charge = 0;
  /** A full-screen page hides the raft: a return that was just settled waits for it to close. */
  public covered = false;
  /** The same for the workshop: on a phone its panel covers the bench. The result itself never waits. */
  public workCovered = false;
  public work: GearWork | null = null;
  public workAge = Infinity;
  private bench: string | null = null;
  private key = '';
  private raids = 0;
  private timeMs = 0;
  private atHome = false;
  private gear: Gear | null = null;

  /** The cue of the last gear work has only just begun, so it can still wait for a panel to close. */
  public get workWaiting(): boolean {
    return this.work !== null && this.workAge <= COVER_GRACE;
  }

  public reset(): void {
    this.key = '';
    this.gear = null;
    this.away = 0;
    this.homeAge = this.workAge = Infinity;
    this.work = null;
  }

  /** The bench that plays the work: the best one, as in `repairGearAtBench`; of equals the nearest when it began. */
  public benchFor(buildings: readonly PlacedBuilding[], self: { x: number; z: number }): string | null {
    if (this.workAge === 0) this.bench = null;
    if (this.bench && buildings.some((b) => b.uid === this.bench)) return this.bench;
    let best: PlacedBuilding | null = null;
    let near = Infinity;
    for (const b of buildings) {
      if (b.kind !== 'gear_bench' || b.hp <= 0 || (b.constructionSec ?? 0) > 0) continue;
      const at = buildingCenter(b.gx, b.gz, b.kind, RAFT_GRID_CONFIG.tileSizeMeters);
      const d = (at.x - self.x) ** 2 + (at.z - self.z) ** 2;
      if (best && (b.level < best.level || (b.level === best.level && d >= near))) continue;
      best = b;
      near = d;
    }
    this.bench = best?.uid ?? null;
    return this.bench;
  }

  public observe(snap: AuthoritativeWorldSnapshot, dt: number): void {
    if (!this.covered || this.homeAge > COVER_GRACE) this.homeAge += dt;
    if (!this.workCovered || !this.workWaiting) this.workAge += dt;
    this.away = 0;
    for (const m of snap.members) if (m.online && m.mode === 'SEA_RAID') this.away++;

    const key = `${snap.roomCode}:${snap.youPlayerId}`;
    const raids = snap.shelter.totalRaidsCompleted;
    const atHome = snap.mode === 'SHELTER';
    const gear = snap.selfGear;
    const known = key === this.key && Math.abs(snap.serverTimeMs - this.timeMs) < GAP_MS;
    // An emergency evacuation or a lost raid also brings people back, but never raises this counter.
    if (known && raids > this.raids) this.homeAge = 0;
    if (known && atHome && this.atHome && this.gear) {
      const work = gearWorkBetween(this.gear, gear);
      if (work) {
        this.work = work;
        this.workAge = 0;
      }
    }
    this.key = key;
    this.raids = raids;
    this.timeMs = snap.serverTimeMs;
    this.atHome = atHome;
    this.gear = Object.assign(this.gear ?? ({} as Gear), gear);
  }
}
