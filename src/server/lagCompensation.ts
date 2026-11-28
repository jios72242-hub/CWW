import { MULTIPLAYER_CONFIG } from '../shared/config/threatsAndWeather.ts';
import type { PlayerSimState } from '../shared/types.ts';

interface PositionSample {
  timeMs: number;
  x: number;
  y: number;
  z: number;
}

/**
 * Maintains short historical position ring buffers per raid player
 * so authoritative projectile hit checks can rewind up to maxLagCompMs.
 */
export class LagCompensationHistory {
  private history = new Map<string, PositionSample[]>();
  private maxSamples = 32;

  public recordSnapshot(timeMs: number, players: readonly PlayerSimState[]): void {
    for (const p of players) {
      if (!p.alive || p.extracted) continue;
      let list = this.history.get(p.playerId);
      if (!list) {
        list = [];
        this.history.set(p.playerId, list);
      }
      list.push({ timeMs, x: p.x, y: p.y, z: p.z });
      if (list.length > this.maxSamples) {
        list.shift();
      }
    }
  }

  public getInterpolatedPos(
    playerId: string,
    targetTimeMs: number,
    nowMs: number
  ): { x: number; y: number; z: number } | null {
    const list = this.history.get(playerId);
    if (!list || list.length === 0) return null;

    const minAllowedMs = nowMs - MULTIPLAYER_CONFIG.maxLagCompMs;
    const clampedTime = Math.max(minAllowedMs, Math.min(nowMs, targetTimeMs));

    if (clampedTime <= list[0].timeMs) {
      return { x: list[0].x, y: list[0].y, z: list[0].z };
    }
    const last = list[list.length - 1];
    if (clampedTime >= last.timeMs) {
      return { x: last.x, y: last.y, z: last.z };
    }

    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      const b = list[i + 1];
      if (clampedTime >= a.timeMs && clampedTime <= b.timeMs) {
        const span = Math.max(1, b.timeMs - a.timeMs);
        const t = (clampedTime - a.timeMs) / span;
        return {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t
        };
      }
    }
    return { x: last.x, y: last.y, z: last.z };
  }

  public clear(): void {
    this.history.clear();
  }
}
