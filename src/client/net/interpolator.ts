import { MULTIPLAYER_CONFIG } from '../../shared/config/threatsAndWeather.ts';
import { GEAR_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import { resolveShelterDeckMove } from '../../shared/sim/shelterSim.ts';
import type {
  AuthoritativeWorldSnapshot,
  ClientInputState,
  PirateState,
  PlayerSimState,
  ProjectileState,
  RoomMemberInfo
} from '../../shared/types.ts';

export interface InterpolatedEntityPos {
  x: number;
  y: number;
  z: number;
  facingAngle: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Smoothly interpolates remote entities between 20Hz authoritative snapshots
 * and predicts + reconciles the local player at full display framerate.
 */
export class SnapshotInterpolator {
  private prev: AuthoritativeWorldSnapshot | null = null;
  private curr: AuthoritativeWorldSnapshot | null = null;
  private currReceivedAtMs = 0;

  private predictedSelf = { x: 0, y: 0, z: 0, facingAngle: 0, initialized: false };

  public pushSnapshot(snap: AuthoritativeWorldSnapshot, nowMs = performance.now()): void {
    const modeChanged = this.curr !== null && this.curr.mode !== snap.mode;
    this.prev = this.curr;
    this.curr = snap;
    this.currReceivedAtMs = nowMs;

    if (!this.predictedSelf.initialized || modeChanged) {
      this.predictedSelf = {
        x: snap.selfPos.x,
        y: snap.selfPos.y,
        z: snap.selfPos.z,
        facingAngle: snap.selfPos.facingAngle,
        initialized: true
      };
    } else {
      const err = Math.hypot(
        snap.selfPos.x - this.predictedSelf.x,
        snap.selfPos.z - this.predictedSelf.z
      );
      if (err > 8) {
        this.predictedSelf.x = snap.selfPos.x;
        this.predictedSelf.y = snap.selfPos.y;
        this.predictedSelf.z = snap.selfPos.z;
      } else {
        this.predictedSelf.x = lerp(this.predictedSelf.x, snap.selfPos.x, 0.35);
        this.predictedSelf.y = lerp(this.predictedSelf.y, snap.selfPos.y, 0.38);
        this.predictedSelf.z = lerp(this.predictedSelf.z, snap.selfPos.z, 0.35);
      }
      this.predictedSelf.facingAngle = lerpAngle(
        this.predictedSelf.facingAngle,
        snap.selfPos.facingAngle,
        0.4
      );
    }
  }

  public get latest(): AuthoritativeWorldSnapshot | null {
    return this.curr;
  }

  public stepLocalPrediction(input: ClientInputState, dt: number): void {
    if (!this.curr || !this.predictedSelf.initialized) return;
    const mag = Math.hypot(input.moveX, input.moveZ);
    const nx = mag > 1 ? input.moveX / mag : input.moveX;
    const nz = mag > 1 ? input.moveZ / mag : input.moveZ;

    if (this.curr.mode === 'SHELTER') {
      const targetX = mag > 0.05 ? this.predictedSelf.x + nx * 7.5 * dt : this.predictedSelf.x;
      const targetZ = mag > 0.05 ? this.predictedSelf.z + nz * 7.5 * dt : this.predictedSelf.z;
      const resolved = resolveShelterDeckMove(
        this.curr.shelter,
        this.predictedSelf.x,
        this.predictedSelf.z,
        targetX,
        targetZ
      );
      this.predictedSelf.x = resolved.x;
      this.predictedSelf.z = resolved.z;
      this.predictedSelf.y = 0;
      if (mag > 0.05) {
        this.predictedSelf.facingAngle = Math.atan2(nx, nz);
      }
      return;
    }

    const meRaid = this.curr.raid?.players.find((p) => p.playerId === this.curr!.youPlayerId);
    const isOffBoat = meRaid ? meRaid.aboardBoat === false : this.predictedSelf.y < -0.6;
    if (mag > 0.05) {
      const spd = isOffBoat ? GEAR_CONFIG.baseSwimSpeed : GEAR_CONFIG.baseBoatSpeed;
      this.predictedSelf.x += nx * spd * dt;
      this.predictedSelf.z += nz * spd * dt;
      this.predictedSelf.facingAngle = Math.atan2(nx, nz);
    }
    if (this.curr.mode === 'SEA_RAID' && input.diveDelta !== 0) {
      this.predictedSelf.y = Math.max(
        -38,
        Math.min(0, this.predictedSelf.y + input.diveDelta * 7.2 * dt)
      );
    }
  }

  public getAlpha(nowMs = performance.now()): number {
    const elapsed = Math.max(0, nowMs - this.currReceivedAtMs);
    return Math.min(1, elapsed / MULTIPLAYER_CONFIG.snapshotIntervalMs);
  }

  public getPredictedSelfPos(): InterpolatedEntityPos {
    return {
      x: this.predictedSelf.x,
      y: this.predictedSelf.y,
      z: this.predictedSelf.z,
      facingAngle: this.predictedSelf.facingAngle
    };
  }

  /**
   * Camera-grade self position: interpolates the two latest authoritative snapshots instead
   * of the local prediction. This removes the 20Hz prediction-vs-server correction jitter
   * that used to make the camera shake while sailing.
   */
  public getInterpolatedSelfPos(nowMs = performance.now()): InterpolatedEntityPos {
    if (!this.curr) return { x: 0, y: 0, z: 0, facingAngle: 0 };
    if (!this.prev) {
      return {
        x: this.curr.selfPos.x,
        y: this.curr.selfPos.y,
        z: this.curr.selfPos.z,
        facingAngle: this.curr.selfPos.facingAngle
      };
    }
    const a = this.getAlpha(nowMs);
    return {
      x: lerp(this.prev.selfPos.x, this.curr.selfPos.x, a),
      y: lerp(this.prev.selfPos.y, this.curr.selfPos.y, a),
      z: lerp(this.prev.selfPos.z, this.curr.selfPos.z, a),
      facingAngle: lerpAngle(this.prev.selfPos.facingAngle, this.curr.selfPos.facingAngle, a)
    };
  }

  public interpolateShelterMember(m: RoomMemberInfo, alpha: number): InterpolatedEntityPos {
    const old = this.prev?.members.find((o) => o.playerId === m.playerId);
    if (!old) {
      return { x: m.shelterX, y: 0, z: m.shelterZ, facingAngle: m.facingAngle };
    }
    return {
      x: lerp(old.shelterX, m.shelterX, alpha),
      y: 0,
      z: lerp(old.shelterZ, m.shelterZ, alpha),
      facingAngle: lerpAngle(old.facingAngle, m.facingAngle, alpha)
    };
  }

  public interpolateRemotePlayer(p: PlayerSimState, alpha: number): InterpolatedEntityPos {
    const old = this.prev?.raid?.players.find((o) => o.playerId === p.playerId);
    if (!old) {
      return { x: p.x, y: p.y, z: p.z, facingAngle: p.facingAngle };
    }
    return {
      x: lerp(old.x, p.x, alpha),
      y: lerp(old.y, p.y, alpha),
      z: lerp(old.z, p.z, alpha),
      facingAngle: lerpAngle(old.facingAngle, p.facingAngle, alpha)
    };
  }

  public interpolatePirate(p: PirateState, alpha: number): InterpolatedEntityPos {
    const old = this.prev?.raid?.pirates.find((o) => o.uid === p.uid);
    if (!old) return { x: p.x, y: 0, z: p.z, facingAngle: p.facingAngle };
    return {
      x: lerp(old.x, p.x, alpha),
      y: 0,
      z: lerp(old.z, p.z, alpha),
      facingAngle: lerpAngle(old.facingAngle, p.facingAngle, alpha)
    };
  }

  public interpolateProjectile(p: ProjectileState, alpha: number): { x: number; y: number; z: number } {
    const old = this.prev?.raid?.projectiles.find((o) => o.uid === p.uid);
    if (!old) return { x: p.x, y: p.y, z: p.z };
    return {
      x: lerp(old.x, p.x, alpha),
      y: lerp(old.y, p.y, alpha),
      z: lerp(old.z, p.z, alpha)
    };
  }
}
