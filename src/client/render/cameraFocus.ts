import { smoothDamp } from './cameraRig.ts';

/** Seconds for the camera to ease from the captain onto an alert target (and back). */
export const CAMERA_FOCUS_IN_SEC = 0.6;
export const CAMERA_FOCUS_OUT_SEC = 0.5;
/** How far the rig tucks in while it is focused on something (1 = no zoom). */
export const CAMERA_FOCUS_ZOOM = 0.84;
const PULSE_EVERY_SEC = 1.15;

export interface CameraFocusPose {
  x: number;
  y: number;
  z: number;
}

/**
 * Temporary camera override used by the base-alert bar: the rig glides from the captain to a
 * facility, holds there with a gentle zoom-in, and glides back when released. Switching to the
 * next alert while focused slides the focus point instead of snapping.
 *
 * Pure state + math so it can be unit tested; the renderer feeds it the follow pose each frame.
 */
export class CameraFocus {
  private target: { x: number; z: number; color: number } | null = null;
  private readonly pose = { x: 0, z: 0 };
  private readonly velX = { value: 0 };
  private readonly velZ = { value: 0 };
  /** Linear 0..1 progress of the blend; eased when applied. */
  private blend = 0;
  private pulseSec = 0;
  private pendingPulse = false;

  /** Starts (or retargets) the focus. `color` tints the pulse rings drawn at the target. */
  public focusOn(x: number, z: number, color = 0xfbbf24): void {
    if (!this.target && this.blend <= 0.0001) {
      this.pose.x = x;
      this.pose.z = z;
      this.velX.value = 0;
      this.velZ.value = 0;
    }
    this.target = { x, z, color };
    this.pulseSec = 0;
    this.pendingPulse = true;
  }

  public release(): void {
    this.target = null;
    this.pendingPulse = false;
  }

  /** Drops the override at once (mode switch, teleport). */
  public reset(): void {
    this.target = null;
    this.blend = 0;
    this.pendingPulse = false;
  }

  /** True while a target is held (not while easing back out). */
  public get active(): boolean {
    return this.target !== null;
  }

  /** True while the camera is still away from the captain in any amount. */
  public get engaged(): boolean {
    return this.target !== null || this.blend > 0;
  }

  /** Eased 0..1 weight of the focus pose. */
  public get weight(): number {
    const t = Math.max(0, Math.min(1, this.blend));
    return t * t * (3 - 2 * t);
  }

  /** Multiplier for the rig distance so a focused shot reads a little closer. */
  public get zoomMul(): number {
    return 1 + (CAMERA_FOCUS_ZOOM - 1) * this.weight;
  }

  /**
   * Advances the blend and returns the pose the camera rig should follow. `out` is reused to
   * keep the per-frame path allocation free.
   */
  public apply(follow: CameraFocusPose, dt: number, out: CameraFocusPose): CameraFocusPose {
    const step = Math.max(0, Math.min(0.1, dt));
    if (this.target) {
      this.blend = Math.min(1, this.blend + step / CAMERA_FOCUS_IN_SEC);
      this.pose.x = smoothDamp(this.pose.x, this.target.x, this.velX, 0.28, step);
      this.pose.z = smoothDamp(this.pose.z, this.target.z, this.velZ, 0.28, step);
    } else if (this.blend > 0) {
      this.blend = Math.max(0, this.blend - step / CAMERA_FOCUS_OUT_SEC);
    }
    const w = this.weight;
    out.x = follow.x + (this.pose.x - follow.x) * w;
    out.y = follow.y * (1 - w);
    out.z = follow.z + (this.pose.z - follow.z) * w;
    return out;
  }

  /**
   * Returns the target + tint when a pulse ring is due (first one once the camera has mostly
   * arrived, then every ~1.2 s), otherwise null.
   */
  public consumePulse(dt: number): { x: number; z: number; color: number } | null {
    if (!this.target) return null;
    if (this.pendingPulse) {
      if (this.weight < 0.55) return null;
      this.pendingPulse = false;
      this.pulseSec = PULSE_EVERY_SEC;
      return this.target;
    }
    this.pulseSec -= dt;
    if (this.pulseSec > 0) return null;
    this.pulseSec = PULSE_EVERY_SEC;
    return this.target;
  }
}
