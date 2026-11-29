import { describe, expect, it } from 'vitest';
import { SnapshotInterpolator } from '../src/client/net/interpolator.ts';
import type { AuthoritativeWorldSnapshot, ClientInputState } from '../src/shared/types.ts';

function makeSnap(x: number, z: number, vx: number, vz: number): AuthoritativeWorldSnapshot {
  return {
    mode: 'SEA_RAID',
    youPlayerId: 'p1',
    selfPos: { x, y: 0, z, vx, vz, facingAngle: 0 },
    raid: null
  } as unknown as AuthoritativeWorldSnapshot;
}

const forward: ClientInputState = {
  seq: 1,
  moveX: 0,
  moveZ: -1,
  diveDelta: 0,
  sprint: false,
  extractHold: false
};

describe('Camera/boat motion smoothing (20Hz reconciliation -> continuous motion)', () => {
  it('never snaps the predicted self position when authoritative corrections arrive', () => {
    const interp = new SnapshotInterpolator();
    const speed = 10.5;
    interp.pushSnapshot(makeSnap(0, 0, 0, -speed), 0);
    const positions: Array<{ z: number }> = [];
    const dt = 1 / 60;
    let now = 0;
    let serverZ = 0;
    for (let frame = 0; frame < 240; frame++) {
      now += dt * 1000;
      interp.stepLocalPrediction(forward, dt);
      if (frame % 3 === 0) {
        serverZ -= speed * (dt * 3);
        // Simulate a small authoritative offset (speed mismatch / jitter).
        const jitter = frame % 30 < 3 ? 0.28 : -0.05;
        interp.pushSnapshot(makeSnap(0, serverZ + jitter, 0, -speed), now);
      }
      positions.push({ z: interp.getPredictedSelfPos().z });
    }
    // Ignore the first 30 frames (startup), then require a monotone, smooth advance.
    let maxStepChange = 0;
    let maxStep = 0;
    for (let i = 31; i < positions.length; i++) {
      const step = positions[i].z - positions[i - 1].z;
      maxStep = Math.max(maxStep, Math.abs(step));
      if (i > 31) {
        const prevStep = positions[i - 1].z - positions[i - 2].z;
        maxStepChange = Math.max(maxStepChange, Math.abs(step - prevStep));
      }
      // Never moves backwards significantly (old 35% snapshot lerp could overshoot).
      expect(step).toBeLessThanOrEqual(0.001);
    }
    // Constant-speed boat: per-frame advance ~0.175m; corrections must be bled in, not snapped.
    expect(maxStep).toBeGreaterThan(0.1);
    expect(maxStep).toBeLessThan(0.28);
    expect(maxStepChange).toBeLessThan(0.05);
  });

  it('does not bleed a stale correction backwards while the player is idle', () => {
    const interp = new SnapshotInterpolator();
    interp.pushSnapshot(makeSnap(0, 0, 0, -10), 0);
    // A late server snapshot leaves a 1m forward correction pending.
    interp.pushSnapshot(makeSnap(0, -1, 0, -10), 50);
    const before = interp.getPredictedSelfPos();
    for (let i = 0; i < 30; i++) interp.stepLocalPrediction(forward, 0);
    const after = interp.getPredictedSelfPos();
    expect(after.x).toBeCloseTo(before.x, 5);
    expect(after.z).toBeCloseTo(before.z, 5);
  });

  it('still snaps immediately after a teleport/respawn (error > 8m)', () => {
    const interp = new SnapshotInterpolator();
    interp.pushSnapshot(makeSnap(0, 0, 0, 0), 0);
    interp.pushSnapshot(makeSnap(50, -40, 0, 0), 50);
    const pos = interp.getPredictedSelfPos();
    expect(pos.x).toBeCloseTo(50, 5);
    expect(pos.z).toBeCloseTo(-40, 5);
  });
});
