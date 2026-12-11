import * as THREE from 'three';
import type { AdjacencyPreviewHit } from '../../shared/config/adjacency.ts';
import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';

/**
 * Placement-time preview of the absurd-adjacency combos (P3-8).
 *
 * Two layers, both fully pooled so entering build mode allocates nothing per frame:
 *  - candidate rings on every legal cell that would trigger at least one combo (works on touch,
 *    where there is no hover);
 *  - a hover ring, partner rings and connecting beams for the cell under the pointer.
 * The projected text labels are emitted by the scene renderer from `hoverHits`.
 */

export interface AdjacencyCandidate {
  gx: number;
  gz: number;
  color: string;
}

const MAX_CANDIDATES = 96;
const MAX_LINKS = 8;

export class AdjacencyPreview {
  public readonly group = new THREE.Group();
  /** Hits of the currently hovered cell; empty when nothing is hovered. */
  public hoverHits: AdjacencyPreviewHit[] = [];
  public hoverGx: number | null = null;
  public hoverGz: number | null = null;

  private candidateMesh: THREE.InstancedMesh;
  private partnerMesh: THREE.InstancedMesh;
  private hoverRing: THREE.Mesh;
  private beams: THREE.Mesh[] = [];
  private beamMats: THREE.MeshBasicMaterial[] = [];
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();
  private candidateSig = '';
  private candidateCount = 0;
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];

  constructor() {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const ringGeo = new THREE.RingGeometry(step * 0.3, step * 0.44, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const hoverGeo = new THREE.RingGeometry(step * 0.4, step * 0.56, 36);
    hoverGeo.rotateX(-Math.PI / 2);
    const beamGeo = new THREE.BoxGeometry(1, 0.05, 0.16);
    this.geometries.push(ringGeo, hoverGeo, beamGeo);

    const candidateMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    const partnerMat = candidateMat.clone();
    const hoverMat = new THREE.MeshBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.materials.push(candidateMat, partnerMat, hoverMat);

    this.candidateMesh = new THREE.InstancedMesh(ringGeo, candidateMat, MAX_CANDIDATES);
    this.candidateMesh.count = 0;
    this.candidateMesh.frustumCulled = false;
    this.candidateMesh.renderOrder = 6;
    this.partnerMesh = new THREE.InstancedMesh(ringGeo, partnerMat, MAX_LINKS);
    this.partnerMesh.count = 0;
    this.partnerMesh.frustumCulled = false;
    this.partnerMesh.renderOrder = 6;
    this.hoverRing = new THREE.Mesh(hoverGeo, hoverMat);
    this.hoverRing.visible = false;
    this.hoverRing.renderOrder = 7;
    this.group.add(this.candidateMesh, this.partnerMesh, this.hoverRing);

    for (let i = 0; i < MAX_LINKS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.7,
        depthWrite: false
      });
      this.materials.push(mat);
      const beam = new THREE.Mesh(beamGeo, mat);
      beam.visible = false;
      beam.renderOrder = 7;
      this.beams.push(beam);
      this.beamMats.push(mat);
      this.group.add(beam);
    }
    this.group.visible = false;
  }

  /** Rings for every legal cell that would trigger a combo. Cheap to call every frame. */
  public setCandidates(list: readonly AdjacencyCandidate[]): void {
    const count = Math.min(list.length, MAX_CANDIDATES);
    let sig = `${count}|`;
    for (let i = 0; i < count; i++) sig += `${list[i].gx},${list[i].gz},${list[i].color};`;
    if (sig === this.candidateSig) return;
    this.candidateSig = sig;
    this.candidateCount = count;
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    for (let i = 0; i < count; i++) {
      const c = list[i];
      this.dummy.position.set(c.gx * step, 0.6, c.gz * step);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.candidateMesh.setMatrixAt(i, this.dummy.matrix);
      this.candidateMesh.setColorAt(i, this.color.set(c.color));
    }
    this.candidateMesh.count = count;
    this.candidateMesh.instanceMatrix.needsUpdate = true;
    if (this.candidateMesh.instanceColor) this.candidateMesh.instanceColor.needsUpdate = true;
    this.syncVisibility();
  }

  /** Hover layer for one cell; `null` clears it. */
  public setHover(gx: number | null, gz: number | null, hits: readonly AdjacencyPreviewHit[]): void {
    if (gx === null || gz === null) {
      this.clearHover();
      return;
    }
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    this.hoverGx = gx;
    this.hoverGz = gz;
    this.hoverHits = [...hits];
    this.hoverRing.visible = true;
    this.hoverRing.position.set(gx * step, 0.62, gz * step);
    const hx = gx * step;
    const hz = gz * step;
    let n = 0;
    for (const hit of hits) {
      if (n >= MAX_LINKS) break;
      // Every adjacency partner is a 1x1 facility, so its cell origin is its centre.
      const px = hit.partner.gx * step;
      const pz = hit.partner.gz * step;
      this.dummy.position.set(px, 0.61, pz);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1.25, 1, 1.25);
      this.dummy.updateMatrix();
      this.partnerMesh.setMatrixAt(n, this.dummy.matrix);
      this.partnerMesh.setColorAt(n, this.color.set(hit.rule.color));

      const dx = px - hx;
      const dz = pz - hz;
      const len = Math.hypot(dx, dz);
      const beam = this.beams[n];
      beam.visible = len > 0.01;
      beam.position.set((hx + px) * 0.5, 0.74, (hz + pz) * 0.5);
      beam.rotation.set(0, Math.atan2(-dz, dx), 0);
      // Level-gated combos stay thin and faint: they only show what an upgrade would unlock.
      beam.scale.set(len, 1, hit.needsLevel ? 0.5 : 1);
      this.beamMats[n].color.set(hit.rule.color);
      n++;
    }
    for (let i = n; i < MAX_LINKS; i++) this.beams[i].visible = false;
    this.partnerMesh.count = n;
    this.partnerMesh.instanceMatrix.needsUpdate = true;
    if (this.partnerMesh.instanceColor) this.partnerMesh.instanceColor.needsUpdate = true;
    this.syncVisibility();
  }

  public clearHover(): void {
    if (this.hoverGx === null && this.hoverHits.length === 0) return;
    this.hoverGx = null;
    this.hoverGz = null;
    this.hoverHits = [];
    this.hoverRing.visible = false;
    for (const beam of this.beams) beam.visible = false;
    this.partnerMesh.count = 0;
    this.syncVisibility();
  }

  /** Pulse animation; `animTime` is the renderer's seconds counter. */
  public update(animTime: number): void {
    if (!this.group.visible) return;
    const pulse = 0.5 + 0.5 * Math.sin(animTime * 5.2);
    (this.candidateMesh.material as THREE.MeshBasicMaterial).opacity = 0.3 + 0.4 * pulse;
    (this.partnerMesh.material as THREE.MeshBasicMaterial).opacity = 0.55 + 0.35 * pulse;
    this.hoverRing.scale.setScalar(1 + 0.07 * pulse);
    for (let i = 0; i < this.beams.length; i++) {
      if (!this.beams[i].visible) continue;
      this.beamMats[i].opacity = 0.5 + 0.35 * pulse;
    }
  }

  public dispose(): void {
    this.group.removeFromParent();
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials) mat.dispose();
    this.candidateMesh.dispose();
    this.partnerMesh.dispose();
  }

  private syncVisibility(): void {
    this.group.visible = this.candidateCount > 0 || this.hoverRing.visible;
  }
}
