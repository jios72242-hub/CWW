import { MULTIPLAYER_CONFIG, STORM_CONFIG } from '../../shared/config/threatsAndWeather.ts';
import {
  BOAT_LOAD_CONFIG,
  boatTierConfig,
  GEAR_CONFIG,
  SURVIVAL_CONFIG
} from '../../shared/config/timeAndSurvival.ts';
import { calcBoatLoad, calcOverloadSpeedMultiplier } from '../../shared/sim/inventory.ts';
import { resolveShelterDeckMove } from '../../shared/sim/shelterSim.ts';
import type {
  AuthoritativeWorldSnapshot,
  ClientInputState,
  PirateState,
  PlayerSimState,
  ProjectileState,
  RoomMemberInfo,
  SeaSharkState
} from '../../shared/types.ts';

export interface InterpolatedEntityPos {
  x: number;
  y: number;
  z: number;
  facingAngle: number;
}

/**
 * Where an entity stood when a snapshot arrived. Copied at arrival, not referenced: when two
 * snapshots share the entity object (the single-player loopback used to hand out live server
 * state), the old snapshot already holds the new position and interpolation would do nothing.
 */
interface PrevPose {
  x: number;
  y: number;
  z: number;
  facingAngle: number;
}

function pose(x: number, y: number, z: number, facingAngle: number): PrevPose {
  return { x, y, z, facingAngle };
}

/** Entity poses captured from one snapshot, keyed by player id / uid. */
class PoseFrame {
  readonly members = new Map<string, PrevPose>();
  readonly players = new Map<string, PrevPose>();
  readonly pirates = new Map<string, PrevPose>();
  readonly projectiles = new Map<string, PrevPose>();
  readonly sharks = new Map<string, PrevPose>();

  clear(): void {
    this.members.clear();
    this.players.clear();
    this.pirates.clear();
    this.projectiles.clear();
    this.sharks.clear();
  }

  capture(snap: AuthoritativeWorldSnapshot): void {
    this.clear();
    if (Array.isArray(snap.members)) {
      for (const m of snap.members) this.members.set(m.playerId, pose(m.shelterX, 0, m.shelterZ, m.facingAngle));
    }
    const r = snap.raid;
    if (!r) return;
    if (Array.isArray(r.players)) {
      for (const p of r.players) this.players.set(p.playerId, pose(p.x, p.y, p.z, p.facingAngle));
    }
    if (Array.isArray(r.pirates)) {
      for (const pir of r.pirates) this.pirates.set(pir.uid, pose(pir.x, 0, pir.z, pir.facingAngle));
    }
    if (Array.isArray(r.projectiles)) {
      for (const proj of r.projectiles) this.projectiles.set(proj.uid, pose(proj.x, proj.y, proj.z, 0));
    }
    if (Array.isArray(r.sharks)) {
      for (const sh of r.sharks) this.sharks.set(sh.uid, pose(sh.x, 0, sh.z, sh.angle));
    }
  }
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
  /** Poses of the previous snapshot (interpolation start) and of the current one. */
  private prevPoses = new PoseFrame();
  private currPoses = new PoseFrame();

  private predictedSelf = { x: 0, y: 0, z: 0, facingAngle: 0, initialized: false };
  /** Un-applied server reconciliation error, spread over subsequent frames instead of snapping. */
  private reconcile = { x: 0, y: 0, z: 0 };
  private pendingInputs: Array<{ seq: number; input: ClientInputState; sentAtMs: number }> = [];
  private lastAckedSentAtMs: number | null = null;

  public reset(): void {
    this.prev = null;
    this.curr = null;
    this.currReceivedAtMs = 0;
    this.snapBuffer.length = 0;
    this.prevPoses.clear();
    this.currPoses.clear();
    this.pendingInputs.length = 0;
    this.lastAckedSentAtMs = null;
    this.reconcile.x = 0;
    this.reconcile.y = 0;
    this.reconcile.z = 0;
    this.predictedSelf = { x: 0, y: 0, z: 0, facingAngle: 0, initialized: false };
  }

  public recordSentInput(input: ClientInputState, nowMs = performance.now()): void {
    this.pendingInputs.push({
      seq: input.seq,
      sentAtMs: nowMs,
      input: {
        seq: input.seq,
        moveX: input.moveX,
        moveZ: input.moveZ,
        diveDelta: input.diveDelta,
        sprint: input.sprint,
        extractHold: input.extractHold
      }
    });
    if (this.pendingInputs.length > 64) {
      this.pendingInputs.shift();
    }
  }

  public pushSnapshot(snap: AuthoritativeWorldSnapshot, nowMs = performance.now()): void {
    const modeChanged = this.curr !== null && this.curr.mode !== snap.mode;
    this.prev = this.curr;
    this.curr = snap;
    this.currReceivedAtMs = nowMs;

    // Swap frames: the poses captured when the previous snapshot arrived become the start.
    const recycled = this.prevPoses;
    this.prevPoses = this.prev ? this.currPoses : recycled;
    if (!this.prev) this.prevPoses.clear();
    this.currPoses = this.prev ? recycled : this.currPoses;
    this.currPoses.capture(snap);
    if (modeChanged) {
      this.snapBuffer.length = 0;
      this.pendingInputs.length = 0;
      this.lastAckedSentAtMs = null;
    }
    this.snapBuffer.push({ snap, receivedAt: nowMs });
    if (this.snapBuffer.length > 4) this.snapBuffer.shift();

    if (typeof snap.lastAckInputSeq === 'number' && this.pendingInputs.length > 0) {
      let dropCount = 0;
      while (
        dropCount < this.pendingInputs.length &&
        this.pendingInputs[dropCount].seq <= snap.lastAckInputSeq
      ) {
        this.lastAckedSentAtMs = this.pendingInputs[dropCount].sentAtMs;
        dropCount += 1;
      }
      if (dropCount > 0) {
        this.pendingInputs.splice(0, dropCount);
      }
    }

    const authPose = {
      x: snap.selfPos.x,
      y: snap.selfPos.y,
      z: snap.selfPos.z,
      facingAngle: snap.selfPos.facingAngle
    };
    if (!modeChanged && this.pendingInputs.length > 0) {
      let totalReplaySec = 0;
      for (let i = 0; i < this.pendingInputs.length; i++) {
        const entry = this.pendingInputs[i];
        const prevMs =
          i > 0
            ? this.pendingInputs[i - 1].sentAtMs
            : this.lastAckedSentAtMs ?? entry.sentAtMs - MULTIPLAYER_CONFIG.snapshotIntervalMs;
        const stepSec = Math.max(0.005, Math.min(0.1, (entry.sentAtMs - prevMs) / 1000));
        const clampedDt = Math.min(stepSec, Math.max(0, 0.65 - totalReplaySec));
        if (clampedDt <= 0) break;
        totalReplaySec += clampedDt;
        this.simulateStep(snap, authPose, entry.input, clampedDt);
      }
      const lastEntry = this.pendingInputs[this.pendingInputs.length - 1];
      const tailSec = Math.max(
        0,
        Math.min(0.08, (nowMs - lastEntry.sentAtMs) / 1000, 0.65 - totalReplaySec)
      );
      if (tailSec > 0.001) {
        this.simulateStep(snap, authPose, lastEntry.input, tailSec);
      }
    }

    if (!this.predictedSelf.initialized || modeChanged) {
      this.predictedSelf = {
        x: authPose.x,
        y: authPose.y,
        z: authPose.z,
        facingAngle: authPose.facingAngle,
        initialized: true
      };
      this.reconcile.x = 0;
      this.reconcile.y = 0;
      this.reconcile.z = 0;
    } else {
      const err = Math.hypot(
        authPose.x - this.predictedSelf.x,
        authPose.z - this.predictedSelf.z
      );
      if (err > 20) {
        // Real teleport / respawn: snap immediately. Normal draft/speed mismatches are
        // reconciled below instead of hard-snapping the camera mid-sail.
        this.predictedSelf.x = authPose.x;
        this.predictedSelf.y = authPose.y;
        this.predictedSelf.z = authPose.z;
        this.reconcile.x = 0;
        this.reconcile.y = 0;
        this.reconcile.z = 0;
      } else {
        // Blend fresh replay error into pending correction so correction velocity never kinks at 20Hz.
        const errX = authPose.x - this.predictedSelf.x;
        const errZ = authPose.z - this.predictedSelf.z;
        this.reconcile.x = this.reconcile.x * 0.5 + errX * 0.5;
        this.reconcile.y = this.reconcile.y * 0.5 + (authPose.y - this.predictedSelf.y) * 0.5;
        this.reconcile.z = this.reconcile.z * 0.5 + errZ * 0.5;
      }
      const turnAlpha = this.pendingInputs.length > 0 ? 0.15 : 0.4;
      this.predictedSelf.facingAngle = lerpAngle(
        this.predictedSelf.facingAngle,
        authPose.facingAngle,
        turnAlpha
      );
    }
  }

  public get latest(): AuthoritativeWorldSnapshot | null {
    return this.curr;
  }

  private simulateStep(
    snap: AuthoritativeWorldSnapshot,
    pose: { x: number; y: number; z: number; facingAngle: number },
    input: ClientInputState,
    dt: number
  ): void {
    const mag = Math.hypot(input.moveX, input.moveZ);
    const nx = mag > 1 ? input.moveX / mag : input.moveX;
    const nz = mag > 1 ? input.moveZ / mag : input.moveZ;

    const vitals = snap.selfVitals;
    const lowVitals = Boolean(
      vitals &&
        (vitals.hunger < SURVIVAL_CONFIG.lowVitalsThreshold ||
          vitals.thirst < SURVIVAL_CONFIG.lowVitalsThreshold)
    );
    const lowStamina = Boolean(vitals && vitals.stamina < SURVIVAL_CONFIG.lowStaminaThreshold);
    const canSprint = Boolean(input.sprint && (vitals?.stamina ?? 100) > 2 && mag > 0.05);
    const vitalsMult =
      (lowVitals ? SURVIVAL_CONFIG.lowVitalsSpeedMult : 1) *
      (lowStamina ? SURVIVAL_CONFIG.lowStaminaSpeedMult : 1) *
      (canSprint ? GEAR_CONFIG.sprintMultiplier : 1);

    if (snap.mode === 'SHELTER') {
      if (snap.sleepingInCamp) {
        pose.y = 0;
        return;
      }
      const spd = 7.5 * vitalsMult;
      const targetX = mag > 0.05 ? pose.x + nx * spd * dt : pose.x;
      const targetZ = mag > 0.05 ? pose.z + nz * spd * dt : pose.z;
      if (snap.shelter) {
        const resolved = resolveShelterDeckMove(snap.shelter, pose.x, pose.z, targetX, targetZ);
        pose.x = resolved.x;
        pose.z = resolved.z;
      } else {
        pose.x = targetX;
        pose.z = targetZ;
      }
      pose.y = 0;
      if (mag > 0.05) {
        pose.facingAngle = Math.atan2(nx, nz);
      }
      return;
    }

    const meRaid = snap.raid?.players.find((p) => p.playerId === snap.youPlayerId);
    const isOffBoat = meRaid ? meRaid.aboardBoat === false : pose.y < -0.6;
    if (mag > 0.05) {
      const boatCfg = boatTierConfig(snap.selfGear?.boatLevel);
      const inventory = snap.selfInventory;
      let loadMult = 1;
      if (inventory) {
        if (isOffBoat) {
          loadMult = calcOverloadSpeedMultiplier(inventory);
        } else {
          const rawLoad = calcBoatLoad(inventory).speedMult;
          loadMult = 1 - (1 - rawLoad) * (1 - boatCfg.loadPenaltyReduction);
        }
      }
      const stormMult =
        snap.raid?.weatherPhase === 'STORM_ACTIVE' ? STORM_CONFIG.moveSpeedMultiplier : 1;
      const boostMult =
        ((meRaid?.jettisonBoostSec ?? 0) > 0 ? BOAT_LOAD_CONFIG.jettisonBoostMult : 1) *
        (!isOffBoat && (meRaid?.boatBoostSec ?? 0) > 0 ? boatCfg.boostSpeedMult : 1);
      const spd =
        (isOffBoat ? GEAR_CONFIG.baseSwimSpeed : GEAR_CONFIG.baseBoatSpeed * boatCfg.speedMult) *
        vitalsMult *
        loadMult *
        stormMult *
        boostMult;
      pose.x += nx * spd * dt;
      pose.z += nz * spd * dt;
      pose.facingAngle = Math.atan2(nx, nz);
    }
    if (snap.mode === 'SEA_RAID' && input.diveDelta !== 0) {
      pose.y = Math.max(-38, Math.min(0, pose.y + input.diveDelta * 7.2 * dt));
    }
  }

  public stepLocalPrediction(input: ClientInputState, dt: number): void {
    if (!this.curr || !this.predictedSelf.initialized) return;
    // Continuous reconciliation: bleed the latest server error in smoothly instead of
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
      const reconcileLen = Math.hypot(this.reconcile.x, this.reconcile.y, this.reconcile.z);
      const k = 1 - Math.exp(-dt * 5);
      let ax = this.reconcile.x * k;
      let ay = this.reconcile.y * k;
      let az = this.reconcile.z * k;
      // Cap correction velocity so small 20Hz jitters stay silky, while larger desyncs catch up cleanly.
      const maxStep = Math.max(0.9, Math.min(4.5, reconcileLen * 2.5)) * dt;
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
    this.simulateStep(this.curr, this.predictedSelf, input, dt);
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
    const old = this.prevPoses.members.get(m.playerId);
    if (!old) {
      return { x: m.shelterX, y: 0, z: m.shelterZ, facingAngle: m.facingAngle };
    }
    return {
      x: lerp(old.x, m.shelterX, alpha),
      y: 0,
      z: lerp(old.z, m.shelterZ, alpha),
      facingAngle: lerpAngle(old.facingAngle, m.facingAngle, alpha)
    };
  }

  public interpolateRemotePlayer(p: PlayerSimState, alpha: number): InterpolatedEntityPos {
    const old = this.prevPoses.players.get(p.playerId);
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
    const old = this.prevPoses.pirates.get(p.uid);
    if (!old) return { x: p.x, y: 0, z: p.z, facingAngle: p.facingAngle };
    return {
      x: lerp(old.x, p.x, alpha),
      y: 0,
      z: lerp(old.z, p.z, alpha),
      facingAngle: lerpAngle(old.facingAngle, p.facingAngle, alpha)
    };
  }

  public interpolateProjectile(p: ProjectileState, alpha: number): { x: number; y: number; z: number } {
    const old = this.prevPoses.projectiles.get(p.uid);
    if (!old) return { x: p.x, y: p.y, z: p.z };
    return {
      x: lerp(old.x, p.x, alpha),
      y: lerp(old.y, p.y, alpha),
      z: lerp(old.z, p.z, alpha)
    };
  }

  /** Sharks used to be drawn at their raw 20Hz position, which stepped visibly while chasing. */
  public interpolateShark(s: SeaSharkState, alpha: number): InterpolatedEntityPos {
    const old = this.prevPoses.sharks.get(s.uid);
    if (!old) return { x: s.x, y: 0, z: s.z, facingAngle: s.angle };
    return {
      x: lerp(old.x, s.x, alpha),
      y: 0,
      z: lerp(old.z, s.z, alpha),
      facingAngle: lerpAngle(old.facingAngle, s.angle, alpha)
    };
  }
}
