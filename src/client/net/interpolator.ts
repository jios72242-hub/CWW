import { MULTIPLAYER_CONFIG, STORM_CONFIG } from '../../shared/config/threatsAndWeather.ts';
import { GEAR_CONFIG, SURVIVAL_CONFIG } from '../../shared/config/timeAndSurvival.ts';
import { calcBoatLoad, calcOverloadSpeedMultiplier } from '../../shared/sim/inventory.ts';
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
  private snapBuffer: Array<{ snap: AuthoritativeWorldSnapshot; receivedAt: number }> = [];
  private prevMembersById = new Map<string, RoomMemberInfo>();
  private prevPlayersById = new Map<string, PlayerSimState>();
  private prevPiratesByUid = new Map<string, PirateState>();
  private prevProjectilesByUid = new Map<string, ProjectileState>();

  private predictedSelf = { x: 0, y: 0, z: 0, facingAngle: 0, initialized: false };
  /** Un-applied server reconciliation error, spread over subsequent frames instead of snapping. */
  private reconcile = { x: 0, y: 0, z: 0 };

  public pushSnapshot(snap: AuthoritativeWorldSnapshot, nowMs = performance.now()): void {
    const modeChanged = this.curr !== null && this.curr.mode !== snap.mode;
    this.prev = this.curr;
    this.curr = snap;
    this.currReceivedAtMs = nowMs;

    this.prevMembersById.clear();
    this.prevPlayersById.clear();
    this.prevPiratesByUid.clear();
    this.prevProjectilesByUid.clear();
    if (this.prev) {
      if (Array.isArray(this.prev.members)) {
        for (const m of this.prev.members) this.prevMembersById.set(m.playerId, m);
      }
      const r = this.prev.raid;
      if (r) {
        if (Array.isArray(r.players)) {
          for (const p of r.players) this.prevPlayersById.set(p.playerId, p);
        }
        if (Array.isArray(r.pirates)) {
          for (const pir of r.pirates) this.prevPiratesByUid.set(pir.uid, pir);
        }
        if (Array.isArray(r.projectiles)) {
          for (const proj of r.projectiles) this.prevProjectilesByUid.set(proj.uid, proj);
        }
      }
    }
    if (modeChanged) this.snapBuffer.length = 0;
    this.snapBuffer.push({ snap, receivedAt: nowMs });
    if (this.snapBuffer.length > 4) this.snapBuffer.shift();

    if (!this.predictedSelf.initialized || modeChanged) {
      this.predictedSelf = {
        x: snap.selfPos.x,
        y: snap.selfPos.y,
        z: snap.selfPos.z,
        facingAngle: snap.selfPos.facingAngle,
        initialized: true
      };
      this.reconcile.x = 0;
      this.reconcile.y = 0;
      this.reconcile.z = 0;
    } else {
      const err = Math.hypot(
        snap.selfPos.x - this.predictedSelf.x,
        snap.selfPos.z - this.predictedSelf.z
      );
      if (err > 20) {
        // Real teleport / respawn: snap immediately. Normal draft/speed mismatches are
        // reconciled below instead of hard-snapping the camera mid-sail.
        this.predictedSelf.x = snap.selfPos.x;
        this.predictedSelf.y = snap.selfPos.y;
        this.predictedSelf.z = snap.selfPos.z;
        this.reconcile.x = 0;
        this.reconcile.y = 0;
        this.reconcile.z = 0;
      } else {
        // Do NOT jump 35% toward the server on every snapshot (that was the 20Hz wobble).
        // Blend the fresh error into the pending correction so the correction velocity does
        // not kink at snapshot boundaries, then bleed it in continuously in stepLocalPrediction.
        const errX = snap.selfPos.x - this.predictedSelf.x;
        const errZ = snap.selfPos.z - this.predictedSelf.z;
        this.reconcile.x = this.reconcile.x * 0.5 + errX * 0.5;
        this.reconcile.y = this.reconcile.y * 0.5 + (snap.selfPos.y - this.predictedSelf.y) * 0.5;
        this.reconcile.z = this.reconcile.z * 0.5 + errZ * 0.5;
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
    // Continuous reconciliation: bleed the latest server error in over ~/6 s instead of
    // snapping at 20 Hz. The camera and boat visually follow this prediction, so both stay
    // glass-smooth while authority still wins.
    const mag = Math.hypot(input.moveX, input.moveZ);
    // While standing still, do NOT bleed the last snapshot error backwards: that used to make
    // the boat visibly slide back a little after releasing the stick. Freeze visual position;
    // corrections resume as soon as the player moves again.
    if (mag <= 0.05 && Math.abs(input.diveDelta) <= 0.05) {
      if (Math.hypot(this.reconcile.x, this.reconcile.y, this.reconcile.z) > 2.2) {
        this.predictedSelf.x += this.reconcile.x;
        this.predictedSelf.y += this.reconcile.y;
        this.predictedSelf.z += this.reconcile.z;
        this.reconcile.x = 0;
        this.reconcile.y = 0;
        this.reconcile.z = 0;
      }
      if (this.curr.mode === 'SHELTER') this.predictedSelf.y = 0;
      return;
    }
    {
      const k = 1 - Math.exp(-dt * 5);
      let ax = this.reconcile.x * k;
      let ay = this.reconcile.y * k;
      let az = this.reconcile.z * k;
      // Cap correction velocity so a big server correction can never kick the camera.
      const maxStep = 0.9 * dt;
      const stepLen = Math.hypot(ax, ay, az);
      if (stepLen > maxStep && stepLen > 1e-6) {
        const f = maxStep / stepLen;
        ax *= f;
        ay *= f;
        az *= f;
      }
      this.predictedSelf.x += ax;
      this.predictedSelf.y += ay;
      this.predictedSelf.z += az;
      this.reconcile.x -= ax;
      this.reconcile.y -= ay;
      this.reconcile.z -= az;
    }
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
      const vitals = this.curr.selfVitals;
      const lowVitals = Boolean(
        vitals &&
          (vitals.hunger < SURVIVAL_CONFIG.lowVitalsThreshold ||
            vitals.thirst < SURVIVAL_CONFIG.lowVitalsThreshold)
      );
      const canSprint = Boolean(input.sprint && (vitals?.stamina ?? 100) > 2);
      const vitalsMult =
        (lowVitals ? SURVIVAL_CONFIG.lowVitalsSpeedMult : 1) *
        (canSprint ? GEAR_CONFIG.sprintMultiplier : 1);
      const inventory = this.curr.selfInventory;
      const loadMult = inventory
        ? isOffBoat
          ? calcOverloadSpeedMultiplier(inventory)
          : calcBoatLoad(inventory).speedMult
        : 1;
      const stormMult =
        this.curr.raid?.weatherPhase === 'STORM_ACTIVE' ? STORM_CONFIG.moveSpeedMultiplier : 1;
      const boostMult = (meRaid?.jettisonBoostSec ?? 0) > 0 ? 1.25 : 1;
      const spd =
        (isOffBoat ? GEAR_CONFIG.baseSwimSpeed : GEAR_CONFIG.baseBoatSpeed) *
        vitalsMult *
        loadMult *
        stormMult *
        boostMult;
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
   * Camera-grade self position with a fixed render delay and a small snapshot buffer.
   *
   * The old implementation interpolated prev->curr over one snapshot interval and then held
   * still until the next snapshot, which made a constant-speed boat advance in a sawtooth at
   * low/variable frame rates (visible camera judder). Rendering one snapshot-delay behind lets
   * us always sample a bracketed, constant-velocity segment; if the stream stalls we
   * extrapolate briefly with the authoritative velocity instead of freezing.
   */
  public getInterpolatedSelfPos(nowMs = performance.now()): InterpolatedEntityPos {
    const buf = this.snapBuffer;
    if (buf.length === 0) return { x: 0, y: 0, z: 0, facingAngle: 0 };
    const sample = (snap: AuthoritativeWorldSnapshot): InterpolatedEntityPos => ({
      x: snap.selfPos.x,
      y: snap.selfPos.y,
      z: snap.selfPos.z,
      facingAngle: snap.selfPos.facingAngle
    });
    if (buf.length === 1) return sample(buf[0].snap);

    const RENDER_DELAY_MS = 62;
    const targetMs = nowMs - RENDER_DELAY_MS;
    if (targetMs <= buf[0].receivedAt) return sample(buf[0].snap);

    for (let i = 1; i < buf.length; i++) {
      const a = buf[i - 1];
      const b = buf[i];
      if (targetMs <= b.receivedAt) {
        const span = Math.max(1, b.receivedAt - a.receivedAt);
        const t = Math.max(0, Math.min(1, (targetMs - a.receivedAt) / span));
        return {
          x: lerp(a.snap.selfPos.x, b.snap.selfPos.x, t),
          y: lerp(a.snap.selfPos.y, b.snap.selfPos.y, t),
          z: lerp(a.snap.selfPos.z, b.snap.selfPos.z, t),
          facingAngle: lerpAngle(a.snap.selfPos.facingAngle, b.snap.selfPos.facingAngle, t)
        };
      }
    }

    // Stream stall: extrapolate from the latest authoritative position with its velocity.
    const last = buf[buf.length - 1];
    const overSec = Math.max(0, Math.min(120, targetMs - last.receivedAt)) / 1000;
    const sp = last.snap.selfPos;
    return {
      x: sp.x + sp.vx * overSec,
      y: sp.y,
      z: sp.z + sp.vz * overSec,
      facingAngle: sp.facingAngle
    };
  }

  public interpolateShelterMember(m: RoomMemberInfo, alpha: number): InterpolatedEntityPos {
    const old = this.prevMembersById.get(m.playerId);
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
    const old = this.prevPlayersById.get(p.playerId);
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
    const old = this.prevPiratesByUid.get(p.uid);
    if (!old) return { x: p.x, y: 0, z: p.z, facingAngle: p.facingAngle };
    return {
      x: lerp(old.x, p.x, alpha),
      y: 0,
      z: lerp(old.z, p.z, alpha),
      facingAngle: lerpAngle(old.facingAngle, p.facingAngle, alpha)
    };
  }

  public interpolateProjectile(p: ProjectileState, alpha: number): { x: number; y: number; z: number } {
    const old = this.prevProjectilesByUid.get(p.uid);
    if (!old) return { x: p.x, y: p.y, z: p.z };
    return {
      x: lerp(old.x, p.x, alpha),
      y: lerp(old.y, p.y, alpha),
      z: lerp(old.z, p.z, alpha)
    };
  }
}
