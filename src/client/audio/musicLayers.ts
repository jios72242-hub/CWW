import type { AuthoritativeWorldSnapshot } from '../../shared/types.ts';

/**
 * Dynamic BGM layering (docs/QOL_FEEDBACK_PLAN.md B3). Three stems sit on top of the 180 s base
 * loop and fade in with the situation:
 *   ⛈ storm  – low drone, timpani rolls, wind swells      (storm warning / active storm)
 *   ⚔ siege  – kick/snare groove, staccato brass          (fish wave hitting the base)
 *   🏴‍☠️ naval – taiko pattern, rising stabs                (pirates or sharks closing in at sea)
 * This module is pure: it turns a snapshot into target levels and crossfades them over time.
 */

export type MusicLayerId = 'storm' | 'siege' | 'naval';

export type MusicMood = Record<MusicLayerId, number>;

export const MUSIC_LAYER_IDS: readonly MusicLayerId[] = ['storm', 'siege', 'naval'];

/** Seconds for a layer to fade fully in or out. */
export const MUSIC_CROSSFADE_SEC = 1.2;
/** Pirates/sharks within this many metres of the captain wake the naval layer. */
export const NAVAL_THREAT_RANGE = 42;

export function emptyMood(): MusicMood {
  return { storm: 0, siege: 0, naval: 0 };
}

/** Target layer levels (0..1) for the current situation. */
export function musicMoodFromSnapshot(snap: AuthoritativeWorldSnapshot | null, out: MusicMood = emptyMood()): MusicMood {
  out.storm = 0;
  out.siege = 0;
  out.naval = 0;
  if (!snap) return out;
  if (snap.mode === 'SEA_RAID' && snap.raid) {
    const raid = snap.raid;
    out.storm =
      raid.weatherPhase === 'STORM_ACTIVE'
        ? Math.max(0.65, Math.min(1, raid.stormIntensity ?? 1))
        : raid.weatherPhase === 'STORM_WARNING'
          ? 0.4
          : 0;
    let threat = 0;
    const sx = snap.selfPos.x;
    const sz = snap.selfPos.z;
    for (const p of raid.pirates) {
      if (p.hp <= 0) continue;
      const d = Math.hypot(p.x - sx, p.z - sz);
      if (d > NAVAL_THREAT_RANGE) continue;
      const aggro = p.aiState === 'CHASE' || p.aiState === 'ATTACK' ? 1 : 0.55;
      threat = Math.max(threat, aggro * (1 - d / (NAVAL_THREAT_RANGE * 1.25)));
    }
    for (const s of raid.sharks ?? []) {
      if (s.hp <= 0 || s.state === 'PATROL') continue;
      const d = Math.hypot(s.x - sx, s.z - sz);
      if (d > NAVAL_THREAT_RANGE * 0.7) continue;
      threat = Math.max(threat, 0.8 * (1 - d / NAVAL_THREAT_RANGE));
    }
    out.naval = threat <= 0.05 ? 0 : Math.min(1, 0.35 + threat);
    return out;
  }
  const shelter = snap.shelter;
  out.storm =
    shelter.weatherPhase === 'STORM_ACTIVE' ? 0.85 : shelter.weatherPhase === 'STORM_WARNING' ? 0.4 : 0;
  const def = shelter.defense;
  if (def && def.fish.length > 0) {
    // One straggler is tension, a full wave is a siege.
    out.siege = Math.min(1, 0.45 + def.fish.length * 0.09);
  }
  return out;
}

/** Linear crossfade of the three layers toward their targets. */
export class MusicLayerMixer {
  public readonly levels: MusicMood = emptyMood();
  private prevTarget: MusicMood = emptyMood();

  /**
   * Advances the fades. Returns the layer whose target just rose from silent (for the one-shot
   * stinger), or null.
   */
  public step(target: MusicMood, dt: number): MusicLayerId | null {
    const rate = Math.max(0, dt) / MUSIC_CROSSFADE_SEC;
    let rose: MusicLayerId | null = null;
    for (const id of MUSIC_LAYER_IDS) {
      const want = Math.max(0, Math.min(1, target[id]));
      const cur = this.levels[id];
      this.levels[id] = want > cur ? Math.min(want, cur + rate) : Math.max(want, cur - rate);
      if (this.prevTarget[id] <= 0.01 && want > 0.3 && rose === null) rose = id;
      this.prevTarget[id] = want;
    }
    return rose;
  }

  /** Base-melody gain: the lead steps back while a combat layer is up. */
  public melodyDuck(): number {
    const combat = Math.max(this.levels.siege, this.levels.naval);
    return 1 - 0.45 * combat - 0.2 * this.levels.storm * (1 - combat);
  }

  public reset(): void {
    for (const id of MUSIC_LAYER_IDS) {
      this.levels[id] = 0;
      this.prevTarget[id] = 0;
    }
  }
}
