import * as THREE from 'three';
import { RAFT_GRID_CONFIG } from '../../shared/config/buildings.ts';
import type { UtilityReachPlan } from '../../shared/sim/utilityReach.ts';

/**
 * Placement / relocation preview of the water & power reach (docs/QOL_FEEDBACK_PLAN.md A3).
 *
 * For the hovered cell it draws an arched "cable" to the nearest partners the building could be
 * wired to, with beads flowing in the direction the utility would travel (source → consumer),
 * plus a ring on each partner. Amber = power, cyan = water, dim red = that source is already at
 * its link limit, bright + fast = an existing cable that follows a relocated building.
 *
 * Fully pooled: one LineSegments, two InstancedMeshes and one ring mesh; changing the plan only
 * rewrites typed arrays, and the per-frame update is a bead matrix pass (≤ 84 instances).
 */

const MAX_LINKS = 12;
const SEGMENTS = 18;
const BEADS_PER_LINK = 7;
const CABLE_Y = 0.95;

export const UTILITY_COLORS = {
  power: 0xfbbf24,
  water: 0x38bdf8,
  full: 0xf87171,
  none: 0x94a3b8
} as const;

interface PreviewLink {
  ax: number;
  az: number;
  cx: number;
  cy: number;
  cz: number;
  bx: number;
  bz: number;
  color: THREE.Color;
  /** +1 flows a→b, -1 flows b→a, 0 = no flow (full source). */
  flow: number;
  speed: number;
  bright: boolean;
}

function quad(a: number, c: number, b: number, t: number): number {
  const u = 1 - t;
  return u * u * a + 2 * u * t * c + t * t * b;
}

export class UtilityPreview {
  public readonly group = new THREE.Group();
  private readonly cable: THREE.LineSegments;
  private readonly cablePos: Float32Array;
  private readonly cableCol: Float32Array;
  private readonly beads: THREE.InstancedMesh;
  private readonly rings: THREE.InstancedMesh;
  private readonly originRing: THREE.Mesh;
  private readonly originMat: THREE.MeshBasicMaterial;
  private readonly links: PreviewLink[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private origin = { x: 0, z: 0 };
  private sig = '';

  constructor() {
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    this.group.name = 'utility-reach-preview';
    this.group.visible = false;

    const cableGeo = new THREE.BufferGeometry();
    this.cablePos = new Float32Array(MAX_LINKS * SEGMENTS * 2 * 3);
    this.cableCol = new Float32Array(MAX_LINKS * SEGMENTS * 2 * 3);
    cableGeo.setAttribute('position', new THREE.BufferAttribute(this.cablePos, 3).setUsage(THREE.DynamicDrawUsage));
    cableGeo.setAttribute('color', new THREE.BufferAttribute(this.cableCol, 3).setUsage(THREE.DynamicDrawUsage));
    cableGeo.setDrawRange(0, 0);
    const cableMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false
    });
    this.cable = new THREE.LineSegments(cableGeo, cableMat);
    this.cable.frustumCulled = false;
    this.cable.renderOrder = 8;

    const beadGeo = new THREE.IcosahedronGeometry(0.11, 1);
    const beadMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      depthWrite: false
    });
    this.beads = new THREE.InstancedMesh(beadGeo, beadMat, MAX_LINKS * BEADS_PER_LINK);
    this.beads.count = 0;
    this.beads.frustumCulled = false;
    this.beads.renderOrder = 9;

    const ringGeo = new THREE.RingGeometry(step * 0.3, step * 0.42, 30);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.rings = new THREE.InstancedMesh(ringGeo, ringMat, MAX_LINKS);
    this.rings.count = 0;
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 8;

    const originGeo = new THREE.RingGeometry(step * 0.42, step * 0.5, 36);
    originGeo.rotateX(-Math.PI / 2);
    this.originMat = new THREE.MeshBasicMaterial({
      color: UTILITY_COLORS.power,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      side: THREE.DoubleSide
    });
    this.originRing = new THREE.Mesh(originGeo, this.originMat);
    this.originRing.renderOrder = 8;

    // Seed instance colours so the attribute exists before the first plan arrives.
    const white = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_LINKS * BEADS_PER_LINK; i++) this.beads.setColorAt(i, white);
    for (let i = 0; i < MAX_LINKS; i++) this.rings.setColorAt(i, white);

    this.geometries.push(cableGeo, beadGeo, ringGeo, originGeo);
    this.materials.push(cableMat, beadMat, ringMat, this.originMat);
    this.group.add(this.cable, this.beads, this.rings, this.originRing);
  }

  /** Shows the plan for one cell. `sig` lets callers skip redundant rebuilds. */
  public setPlan(plan: UtilityReachPlan | null, sig: string): void {
    if (sig === this.sig) return;
    this.sig = sig;
    this.links.length = 0;
    if (!plan) {
      this.group.visible = false;
      return;
    }
    this.origin = plan.origin;
    const list = plan.links.slice(0, MAX_LINKS);
    let segCursor = 0;
    let beadCursor = 0;
    let hasPower = false;
    let hasWater = false;
    let anyLive = false;
    for (let i = 0; i < list.length; i++) {
      const l = list[i];
      const dist = Math.hypot(l.x - plan.origin.x, l.z - plan.origin.z);
      const lift = Math.min(3.6, 0.9 + dist * 0.16);
      const colorHex = l.full ? UTILITY_COLORS.full : UTILITY_COLORS[l.kind];
      const color = new THREE.Color(colorHex);
      if (l.existing) color.lerp(new THREE.Color(0xffffff), 0.25);
      if (!l.full) {
        anyLive = true;
        if (l.kind === 'power') hasPower = true;
        else hasWater = true;
      }
      const link: PreviewLink = {
        ax: plan.origin.x,
        az: plan.origin.z,
        cx: (plan.origin.x + l.x) * 0.5,
        cy: CABLE_Y + lift,
        cz: (plan.origin.z + l.z) * 0.5,
        bx: l.x,
        bz: l.z,
        color,
        flow: l.full ? 0 : l.direction === 'out' ? 1 : -1,
        speed: (l.existing ? 0.85 : 0.55) * Math.max(0.5, Math.min(1.4, 8 / Math.max(2, dist))),
        bright: l.existing
      };
      this.links.push(link);
      // Static cable polyline.
      for (let s = 0; s < SEGMENTS; s++) {
        const t0 = s / SEGMENTS;
        const t1 = (s + 1) / SEGMENTS;
        const o = segCursor * 6;
        this.cablePos[o] = quad(link.ax, link.cx, link.bx, t0);
        this.cablePos[o + 1] = quad(CABLE_Y, link.cy, CABLE_Y, t0);
        this.cablePos[o + 2] = quad(link.az, link.cz, link.bz, t0);
        this.cablePos[o + 3] = quad(link.ax, link.cx, link.bx, t1);
        this.cablePos[o + 4] = quad(CABLE_Y, link.cy, CABLE_Y, t1);
        this.cablePos[o + 5] = quad(link.az, link.cz, link.bz, t1);
        for (let k = 0; k < 2; k++) {
          this.cableCol[o + k * 3] = color.r;
          this.cableCol[o + k * 3 + 1] = color.g;
          this.cableCol[o + k * 3 + 2] = color.b;
        }
        segCursor++;
      }
      this.rings.setColorAt(i, color);
      // Beads are packed in link order, skipping links without flow, so update() never has to
      // touch the colour buffer.
      if (link.flow !== 0) {
        for (let b = 0; b < BEADS_PER_LINK; b++) this.beads.setColorAt(beadCursor++, color);
      }
    }
    const geo = this.cable.geometry;
    geo.setDrawRange(0, segCursor * 2);
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    this.rings.count = this.links.length;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    if (this.beads.instanceColor) this.beads.instanceColor.needsUpdate = true;

    const originHex = !anyLive
      ? list.length > 0
        ? UTILITY_COLORS.full
        : UTILITY_COLORS.none
      : hasPower && hasWater
        ? 0xe0f2fe
        : hasPower
          ? UTILITY_COLORS.power
          : UTILITY_COLORS.water;
    this.originMat.color.setHex(originHex);
    this.originRing.position.set(plan.origin.x, 0.6, plan.origin.z);
    this.group.visible = true;
  }

  public clear(): void {
    this.setPlan(null, '');
  }

  /** Animates the flowing beads and the partner ring pulse. */
  public update(time: number): void {
    if (!this.group.visible) return;
    let beadCount = 0;
    for (let i = 0; i < this.links.length; i++) {
      const l = this.links[i];
      const pulse = 1 + Math.sin(time * 4.2 + i * 0.9) * 0.07;
      this.dummy.position.set(l.bx, 0.58, l.bz);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(pulse);
      this.dummy.updateMatrix();
      this.rings.setMatrixAt(i, this.dummy.matrix);
      if (l.flow === 0) continue;
      for (let b = 0; b < BEADS_PER_LINK; b++) {
        let t = (b / BEADS_PER_LINK + time * l.speed) % 1;
        if (l.flow < 0) t = 1 - t;
        // Fade-in/out at the cable ends by shrinking the bead.
        const edge = Math.min(1, Math.min(t, 1 - t) * 6);
        this.dummy.position.set(
          quad(l.ax, l.cx, l.bx, t),
          quad(CABLE_Y, l.cy, CABLE_Y, t),
          quad(l.az, l.cz, l.bz, t)
        );
        this.dummy.scale.setScalar((l.bright ? 1.25 : 1) * (0.35 + 0.65 * edge));
        this.dummy.updateMatrix();
        this.beads.setMatrixAt(beadCount++, this.dummy.matrix);
      }
    }
    this.beads.count = beadCount;
    this.beads.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
    this.originRing.scale.setScalar(1 + Math.sin(time * 3.1) * 0.05);
  }

  public dispose(): void {
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.beads.dispose();
    this.rings.dispose();
  }
}
