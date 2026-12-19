import * as THREE from 'three';

/**
 * Hit reaction for enemies (docs/QOL_FEEDBACK_PLAN.md B1): a short white flash plus a small
 * knockback away from where the blow came from, eased back with a damped spring so the model
 * never pops. Works on whole model groups (so it keeps working when entity art moves to GLB) and
 * on the instanced shelter-fish blobs (via colour + matrix offset).
 */

export const HIT_FLASH_SEC = 0.1;
export const HIT_KNOCK_SEC = 0.24;
export const HIT_KNOCK_DIST = 0.28;

export interface HitReactSample {
  /** 1 at the moment of impact, 0 when done. */
  flash: number;
  offX: number;
  offZ: number;
  /** Extra uniform scale (squash punch), 0 when done. */
  punch: number;
}

interface HitEntry {
  age: number;
  dirX: number;
  dirZ: number;
  strength: number;
}

/** Pure timing/state part: keyed by `fish:<uid>`, `pirate:<uid>`, `shark:<uid>`. */
export class HitReactState {
  private readonly entries = new Map<string, HitEntry>();

  /**
   * Registers a hit on `key` at (x, z) coming from (fromX, fromZ). `strength` 0.5–1.6 scales the
   * knockback (heavier hits shove further).
   */
  public hit(key: string, x: number, z: number, fromX: number, fromZ: number, strength = 1): void {
    let dx = x - fromX;
    let dz = z - fromZ;
    const len = Math.hypot(dx, dz);
    if (len < 0.001) {
      dx = 0;
      dz = 1;
    } else {
      dx /= len;
      dz /= len;
    }
    const s = Math.max(0.5, Math.min(1.6, strength));
    const prev = this.entries.get(key);
    if (prev && prev.age < HIT_FLASH_SEC * 0.5) {
      // Two hits in the same instant: keep one flash, add a little more shove.
      prev.strength = Math.min(1.8, prev.strength + s * 0.35);
      return;
    }
    this.entries.set(key, { age: 0, dirX: dx, dirZ: dz, strength: s });
  }

  public step(dt: number): void {
    if (this.entries.size === 0) return;
    const d = Math.max(0, Math.min(0.1, dt));
    for (const [key, e] of this.entries) {
      e.age += d;
      if (e.age >= HIT_KNOCK_SEC) this.entries.delete(key);
    }
  }

  public get activeCount(): number {
    return this.entries.size;
  }

  /** Writes the current reaction of `key` into `out`; returns false when it is idle. */
  public sample(key: string, out: HitReactSample): boolean {
    const e = this.entries.get(key);
    if (!e) {
      out.flash = 0;
      out.offX = 0;
      out.offZ = 0;
      out.punch = 0;
      return false;
    }
    const ft = e.age / HIT_FLASH_SEC;
    out.flash = ft >= 1 ? 0 : 1 - ft * ft;
    // Fast shove out (first 30%), then a damped glide back to rest.
    const t = Math.min(1, e.age / HIT_KNOCK_SEC);
    const shove = t < 0.3 ? Math.sin((t / 0.3) * Math.PI * 0.5) : Math.pow(1 - (t - 0.3) / 0.7, 2);
    const dist = HIT_KNOCK_DIST * e.strength * shove;
    out.offX = e.dirX * dist;
    out.offZ = e.dirZ * dist;
    out.punch = 0.12 * out.flash;
    return true;
  }

  public clear(): void {
    this.entries.clear();
  }
}

/**
 * Swaps every mesh of a model to one shared white material while it flashes and restores the
 * original materials afterwards. The flash material is marked `sharedMat` so disposal helpers
 * never free it, and originals are restored before a model can be disposed or reused.
 */
export class HitFlashMaterials {
  public readonly material: THREE.MeshBasicMaterial;
  private readonly flashing = new Map<THREE.Object3D, Array<{ mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }>>();

  constructor() {
    this.material = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
    this.material.name = 'hit-flash';
    this.material.userData.sharedMat = true;
  }

  /** Turns the flash on/off for `root`; cheap no-op when the state does not change. */
  public set(root: THREE.Object3D, on: boolean): void {
    const current = this.flashing.get(root);
    if (on) {
      if (current) return;
      const saved: Array<{ mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }> = [];
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || (mesh as THREE.InstancedMesh).isInstancedMesh) return;
        // Skip sprites/labels/rings that are already unlit overlays.
        if (mesh.userData.noHitFlash) return;
        saved.push({ mesh, mat: mesh.material });
        mesh.material = this.material;
      });
      this.flashing.set(root, saved);
      return;
    }
    if (current) this.restore(root, current);
  }

  public isFlashing(root: THREE.Object3D): boolean {
    return this.flashing.has(root);
  }

  /** Puts every original material back (mode switch, dispose). */
  public restoreAll(): void {
    for (const [root, saved] of this.flashing) this.restore(root, saved);
  }

  /** Restores models that left the scene graph without being switched off. */
  public sweepDetached(): void {
    for (const [root, saved] of this.flashing) {
      if (!root.parent) this.restore(root, saved);
    }
  }

  private restore(root: THREE.Object3D, saved: Array<{ mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }>): void {
    for (const s of saved) {
      if (s.mesh.material === this.material) s.mesh.material = s.mat;
    }
    this.flashing.delete(root);
  }

  public dispose(): void {
    this.restoreAll();
    this.material.dispose();
  }
}
