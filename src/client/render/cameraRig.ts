import * as THREE from 'three';
import type { SceneRenderer } from './sceneRenderer.ts';

export type CameraRigHost = Pick<
  SceneRenderer,
  | 'camera'
  | 'cameraFollow'
  | 'cameraFollowReady'
  | 'cameraLook'
  | 'cameraLookVelX'
  | 'cameraLookVelY'
  | 'cameraLookVelZ'
  | 'cameraVelX'
  | 'cameraVelY'
  | 'cameraVelZ'
  | 'zoomFactor'
>;

export function smoothDamp(
  current: number,
  target: number,
  velocity: { value: number },
  smoothTime: number,
  dt: number
): number {
  const omega = 2 / Math.max(0.0001, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity.value + omega * change) * dt;
  velocity.value = (velocity.value - omega * temp) * exp;
  return target + (change + temp) * exp;
}

export function adjustZoom(self: CameraRigHost, delta: number): void {
  self.zoomFactor = Math.max(0.65, Math.min(1.65, self.zoomFactor + delta));
}

/**
 * Camera rig: portrait/landscape framing, dive blending and the critically damped follow
 * that absorbs the server-reconciliation jitter of the boat position.
 */
export function updateCameraRig(
  self: CameraRigHost,
  camPose: { x: number; y: number; z: number },
  inRaid: boolean,
  dt: number,
  zoomMul = 1
): void {
  const isPortrait = self.camera.aspect < 0.95;
  // Blend the camera rig continuously by actual depth instead of switching rigs at y=-0.6.
  // The old hard switch made the camera height/distance jump while diving or surfacing.
  const diveT = inRaid
    ? THREE.MathUtils.smoothstep(-camPose.y, 0.15, 3.2)
    : 0;
  const baseHeight = inRaid
    ? THREE.MathUtils.lerp(
        isPortrait ? 17.8 : 12.5,
        isPortrait ? 5.8 : 4.6,
        diveT
      )
    : isPortrait
      ? 15.2
      : 10.3;
  const baseDistZ = inRaid
    ? THREE.MathUtils.lerp(
        isPortrait ? 23.2 : 20.4,
        isPortrait ? 13.0 : 11.2,
        diveT
      )
    : isPortrait
      ? 24.4
      : 21.2;
  const lookAheadZ = inRaid ? THREE.MathUtils.lerp(-4.0, -2.2, diveT) : -2.3;
  const lookHeight = inRaid ? THREE.MathUtils.lerp(1.25, 0.55, diveT) : 1.45;
  const camHeight = baseHeight * self.zoomFactor * zoomMul;
  const camDistZ = baseDistZ * self.zoomFactor * zoomMul;
  // Three-quarter key-art camera: lower pitch plus a lateral offset so the raft reads as a
  // chunky isometric diorama instead of a straight top-down board. When diving, the rig
  // tucks in behind the diver so the underwater layer fills the frame.
  const camOffsetX =
    (isPortrait ? 5.8 : 6.8) * self.zoomFactor * zoomMul * THREE.MathUtils.lerp(1, 0.42, diveT);
  const targetFov = (isPortrait ? 52 : 46) + diveT * 9;
  if (Math.abs(self.camera.fov - targetFov) > 0.05) {
    self.camera.fov = targetFov;
    self.camera.updateProjectionMatrix();
  }

  // Camera stability: follow the locally predicted boat position (continuous, full frame
  // rate) whose server-reconciliation error is bled in smoothly instead of snapping at
  // 20 Hz. A light follow filter removes residual sub-centimetre corrections.
  const desiredX = camPose.x + camOffsetX;
  const desiredY = camPose.y + camHeight;
  const desiredZ = camPose.z + camDistZ;
  const teleportDist = Math.hypot(
    desiredX - self.cameraFollow.x,
    desiredY - self.cameraFollow.y,
    desiredZ - self.cameraFollow.z
  );
  if (!self.cameraFollowReady || teleportDist > 60) {
    self.cameraFollow.set(desiredX, desiredY, desiredZ);
    self.cameraLook.set(camPose.x, camPose.y + lookHeight, camPose.z + lookAheadZ);
    self.cameraVelX.value = 0;
    self.cameraVelY.value = 0;
    self.cameraVelZ.value = 0;
    self.cameraLookVelX.value = 0;
    self.cameraLookVelY.value = 0;
    self.cameraLookVelZ.value = 0;
    self.cameraFollowReady = true;
  } else {
    // Critically damped follow absorbs a 100ms frame hitch instead of teleporting the view.
    // The boat position itself is predicted at display rate; this only filters camera motion.
    self.cameraFollow.x = smoothDamp(self.cameraFollow.x, desiredX, self.cameraVelX, 0.11, dt);
    self.cameraFollow.y = smoothDamp(self.cameraFollow.y, desiredY, self.cameraVelY, 0.14, dt);
    self.cameraFollow.z = smoothDamp(self.cameraFollow.z, desiredZ, self.cameraVelZ, 0.11, dt);
    self.cameraLook.x = smoothDamp(self.cameraLook.x, camPose.x, self.cameraLookVelX, 0.06, dt);
    self.cameraLook.z = smoothDamp(
      self.cameraLook.z,
      camPose.z + lookAheadZ,
      self.cameraLookVelZ,
      0.06,
      dt
    );
    self.cameraLook.y = smoothDamp(
      self.cameraLook.y,
      camPose.y + lookHeight,
      self.cameraLookVelY,
      0.1,
      dt
    );
  }
  self.camera.position.copy(self.cameraFollow);
  self.camera.lookAt(self.cameraLook.x, self.cameraLook.y, self.cameraLook.z);
}
