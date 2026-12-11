import * as THREE from 'three';

/**
 * Low-cost contact shadows: one instanced, soft-edged deep-cyan disc per grounded object.
 * They cost a single draw call and no shadow map, yet give facilities, the moored boat,
 * survivors and NPCs a "standing on the deck" read.
 */
function makeShadowTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size / 2;
    const g = ctx.createRadialGradient(half, half, size * 0.08, half, half, half);
    g.addColorStop(0, 'rgba(6, 44, 54, 0.85)');
    g.addColorStop(0.55, 'rgba(6, 44, 54, 0.42)');
    g.addColorStop(1, 'rgba(6, 44, 54, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ContactShadows {
  public readonly mesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly capacity: number;
  private used = 0;

  constructor(capacity = 160) {
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: makeShadowTexture(),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.capacity = capacity;
  }

  /** Starts a frame; every `add` until `end` belongs to this batch. */
  public begin(): void {
    this.used = 0;
  }

  public add(x: number, y: number, z: number, radiusX: number, radiusZ = radiusX, yaw = 0): void {
    if (this.used >= this.capacity) return;
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.set(radiusX, 1, radiusZ);
    this.dummy.updateMatrix();
    this.mesh.setMatrixAt(this.used++, this.dummy.matrix);
  }

  public end(): void {
    this.mesh.count = this.used;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    const mat = this.mesh.material as THREE.MeshBasicMaterial;
    mat.map?.dispose();
    mat.dispose();
  }
}
