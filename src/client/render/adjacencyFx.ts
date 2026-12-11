import * as THREE from 'three';
import type { AdjacencyBonus, AdjacencyEffect } from '../../shared/config/adjacency.ts';
import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import type { PlacedBuilding } from '../../shared/types.ts';

/**
 * One visible performance of an absurd-adjacency combo: a bead stream that travels from the
 * supplying building to the receiving one, plus a pulsing ring on the receiver. Disco combos
 * also make the receiver sway to the beat.
 */
export interface AdjacencyFxActor {
  key: string;
  effect: AdjacencyEffect;
  targetUid: string;
  group: THREE.Group;
  beads: THREE.Mesh[];
  ring: THREE.Mesh;
  from: THREE.Vector3;
  to: THREE.Vector3;
  speed: number;
  arc: number;
  beat: boolean;
  phase: number;
}

export interface AdjacencyFxHost {
  shelterGroup: THREE.Group;
  adjacencyFx: Map<string, AdjacencyFxActor>;
  buildingMeshes: Map<string, { mesh: THREE.Object3D }>;
  animTime: number;
  disposeObject3D: (obj: THREE.Object3D) => void;
}

export interface AdjacencyFxSpec {
  /** Beads travelling along the combo line. */
  beads: number;
  /** Loops per second along the line (wind and lightning run fast). */
  speed: number;
  /** Apex height of the stream. */
  arc: number;
  /** True when the receiving building sways to the megaphone beat. */
  beat: boolean;
}

/** Every combo effect has its own performance, so no rule is numbers-only. */
export const ADJACENCY_FX_SPECS: Record<AdjacencyEffect, AdjacencyFxSpec> = {
  crop_growth: { beads: 5, speed: 0.5, arc: 0.35, beat: false },
  glow_fish: { beads: 5, speed: 0.45, arc: 0.3, beat: false },
  koi_mutation: { beads: 5, speed: 0.4, arc: 0.4, beat: false },
  salt_speed: { beads: 6, speed: 1.5, arc: 0.12, beat: false },
  power: { beads: 4, speed: 0.55, arc: 0.3, beat: true },
  dorm_rest: { beads: 4, speed: 0.32, arc: 0.5, beat: false },
  crop_bonus: { beads: 4, speed: 0.55, arc: 0.3, beat: true },
  lightning_salt: { beads: 6, speed: 1.9, arc: 0.2, beat: false }
};

function createActor(bonus: AdjacencyBonus, key: string): AdjacencyFxActor {
  const spec = ADJACENCY_FX_SPECS[bonus.rule.effect];
  const color = parseInt(bonus.rule.color.replace('#', ''), 16);
  const group = new THREE.Group();
  group.name = `adjacency-fx-${bonus.rule.id}`;
  const beadGeo = new THREE.SphereGeometry(0.075, 8, 6);
  const beadMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92 });
  const beads: THREE.Mesh[] = [];
  for (let i = 0; i < spec.beads; i++) {
    const bead = new THREE.Mesh(beadGeo, beadMat);
    bead.userData.noOutline = true;
    group.add(bead);
    beads.push(bead);
  }
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.5, 0.68, 24),
    new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.6,
      depthWrite: false
    })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.userData.noOutline = true;
  group.add(ring);
  return {
    key,
    effect: bonus.rule.effect,
    targetUid: bonus.targetUid,
    group,
    beads,
    ring,
    from: new THREE.Vector3(),
    to: new THREE.Vector3(),
    speed: spec.speed,
    arc: spec.arc,
    beat: spec.beat,
    phase: Math.abs(bonus.gx * 0.37 + bonus.gz * 0.61) % 1
  };
}

/** Creates, repositions and retires the performance of every currently active combo. */
export function syncAdjacencyFx(
  self: AdjacencyFxHost,
  bonuses: readonly AdjacencyBonus[],
  buildings: readonly PlacedBuilding[]
): void {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  const byUid = new Map(buildings.map((b) => [b.uid, b] as const));
  const seen = new Set<string>();
  for (const bonus of bonuses) {
    const key = `${bonus.rule.id}:${bonus.sourceUid}:${bonus.targetUid}`;
    const src = byUid.get(bonus.sourceUid);
    const dst = byUid.get(bonus.targetUid);
    if (!src || !dst) continue;
    seen.add(key);
    let actor = self.adjacencyFx.get(key);
    if (!actor) {
      actor = createActor(bonus, key);
      self.shelterGroup.add(actor.group);
      self.adjacencyFx.set(key, actor);
    }
    const a = buildingCenter(src.gx, src.gz, src.kind, step);
    const b = buildingCenter(dst.gx, dst.gz, dst.kind, step);
    actor.from.set(a.x, 0.95, a.z);
    actor.to.set(b.x, 0.95, b.z);
  }
  for (const [key, actor] of [...self.adjacencyFx]) {
    if (seen.has(key)) continue;
    if (actor.beat) {
      const mesh = self.buildingMeshes.get(actor.targetUid)?.mesh;
      if (mesh) mesh.rotation.z = 0;
    }
    self.shelterGroup.remove(actor.group);
    self.disposeObject3D(actor.group);
    self.adjacencyFx.delete(key);
  }
}

/** Per-frame animation: beads travel source -> target, the ring pulses, disco targets sway. */
export function animateAdjacencyFx(self: AdjacencyFxHost): void {
  const beat = Math.sin(self.animTime * Math.PI * 4);
  for (const actor of self.adjacencyFx.values()) {
    for (let i = 0; i < actor.beads.length; i++) {
      const t = (self.animTime * actor.speed + i / actor.beads.length) % 1;
      const bead = actor.beads[i];
      bead.position.lerpVectors(actor.from, actor.to, t);
      bead.position.y += Math.sin(Math.PI * t) * actor.arc;
      bead.scale.setScalar(0.6 + Math.min(1, t * 6, (1 - t) * 6) * 0.6);
    }
    const pulse = (self.animTime * 1.2 + actor.phase) % 1;
    actor.ring.position.set(actor.to.x, 0.53, actor.to.z);
    actor.ring.scale.setScalar(0.7 + pulse * 0.9);
    (actor.ring.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - pulse);
    if (actor.beat) {
      const mesh = self.buildingMeshes.get(actor.targetUid)?.mesh;
      if (mesh) mesh.rotation.z = beat * 0.05;
    }
  }
}
