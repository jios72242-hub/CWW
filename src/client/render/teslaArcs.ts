import * as THREE from 'three';

/** Segments per bolt: enough kinks to read as lightning, few enough to stay one cheap draw. */
const SEGMENTS = 8;
const MAX_SEGMENTS = 256;
/** The bolt snaps to a new shape this many times a second. */
const FLICKER_HZ = 24;

function noise(seed: number, i: number): number {
  const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}

/**
 * Jagged lightning for the Lv3 turret: the main bolt and every jump of its chain, all in one
 * instanced draw. Each bolt is a white core inside a wider cyan halo. Allocation-free per frame.
 */
export class TeslaArcs {
  public readonly mesh: THREE.InstancedMesh;
  private count = 0;
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();

  constructor(parent: THREE.Object3D) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true);
    const mat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_SEGMENTS);
    this.mesh.name = 'teslaArcs';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    // After the sea: it is transparent too, and would otherwise wash out bolts just above it.
    this.mesh.renderOrder = 5;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    parent.add(this.mesh);
  }

  public begin(): void {
    this.count = 0;
  }

  /** `reach` draws only the first part of the bolt; `strength` (0..1) thins it as it dies away. */
  public bolt(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    seed: number,
    time: number,
    reach = 1,
    strength = 1
  ): void {
    if (strength <= 0 || reach <= 0) return;
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    if (len < 0.05) return;
    const shape = seed * 17 + Math.floor(time * FLICKER_HZ);
    const kink = Math.min(0.42, 0.1 + len * 0.035);
    const last = Math.max(1, Math.ceil(SEGMENTS * Math.min(1, reach)));
    this.a.set(ax, ay, az);
    for (let i = 1; i <= last; i++) {
      const t = i / SEGMENTS;
      // Pinned at both ends, so the bolt always leaves the electrode and always meets its fish.
      const amp = i === SEGMENTS ? 0 : kink;
      this.b.set(
        ax + (bx - ax) * t + noise(shape, i) * amp,
        ay + (by - ay) * t + noise(shape, i + 31) * amp,
        az + (bz - az) * t + noise(shape, i + 67) * amp
      );
      this.segment(0.1 * strength, 0x22b8ff);
      this.segment(0.04 * strength, 0xffffff);
      this.a.copy(this.b);
    }
  }

  private segment(radius: number, colorHex: number): void {
    if (this.count >= MAX_SEGMENTS) return;
    this.dir.subVectors(this.b, this.a);
    const len = this.dir.length();
    if (len < 1e-4) return;
    this.quat.setFromUnitVectors(this.up, this.dir.multiplyScalar(1 / len));
    this.scale.set(radius, len, radius);
    this.dir.addVectors(this.a, this.b).multiplyScalar(0.5);
    this.mesh.setMatrixAt(this.count, this.matrix.compose(this.dir, this.quat, this.scale));
    this.mesh.setColorAt(this.count, this.color.setHex(colorHex));
    this.count++;
  }

  public end(): void {
    if (this.count === 0 && this.mesh.count === 0) return;
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
