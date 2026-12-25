import * as THREE from 'three';
import type { AdjacencyBonus, AdjacencyEffect } from '../../shared/config/adjacency.ts';
import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import type { PlacedBuilding } from '../../shared/types.ts';

const UP = new THREE.Vector3(0, 1, 0);
const TMP_DIR = new THREE.Vector3();

/**
 * One visible performance of an absurd-adjacency combo: a faint glowing link that joins the
 * supplying building to the receiving one, plus a soft pulsing ring on the receiver. Disco
 * combos also make the receiver sway to the beat.
 */
export interface AdjacencyFxActor {
  key: string;
  effect: AdjacencyEffect;
  targetUid: string;
  group: THREE.Group;
  /** Thin translucent line joining the supplier to the receiver (no travelling objects). */
  link: THREE.Mesh;
  ring: THREE.Mesh;
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Peak opacity of the link line. */
  glow: number;
  /** Ring pulses per second on the receiving building. */
  pulse: number;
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
  /** Peak opacity of the link line; the highlight stays subtle on purpose. */
  glow: number;
  /** Ring pulses per second on the receiving building. */
  pulse: number;
  /** True when the receiving building sways to the megaphone beat. */
  beat: boolean;
}

/** Every combo effect has its own performance, so no rule is numbers-only. */
export const ADJACENCY_FX_SPECS: Record<AdjacencyEffect, AdjacencyFxSpec> = {
  crop_growth: { glow: 0.34, pulse: 0.9, beat: false },
  glow_fish: { glow: 0.32, pulse: 0.85, beat: false },
  koi_mutation: { glow: 0.32, pulse: 0.8, beat: false },
  salt_speed: { glow: 0.38, pulse: 1.2, beat: false },
  power: { glow: 0.34, pulse: 1.1, beat: true },
  dorm_rest: { glow: 0.3, pulse: 0.7, beat: false },
  crop_bonus: { glow: 0.34, pulse: 1.1, beat: true },
  lightning_salt: { glow: 0.42, pulse: 1.4, beat: false },
  water_prefilter: { glow: 0.32, pulse: 0.8, beat: false }
};

function createActor(bonus: AdjacencyBonus, key: string): AdjacencyFxActor {
  const spec = ADJACENCY_FX_SPECS[bonus.rule.effect];
  const color = parseInt(bonus.rule.color.replace('#', ''), 16);
  const group = new THREE.Group();
  group.name = `adjacency-fx-${bonus.rule.id}`;
  const link = new THREE.Mesh(
    new THREE.CylinderGeometry(0.016, 0.016, 1, 6, 1, true),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: spec.glow,
      depthWrite: false
    })
  );
  link.userData.noOutline = true;
  group.add(link);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.5, 0.64, 24),
    new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.5,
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
    link,
    ring,
    from: new THREE.Vector3(),
    to: new THREE.Vector3(),
    glow: spec.glow,
    pulse: spec.pulse,
    beat: spec.beat,
    phase: Math.abs(bonus.gx * 0.37 + bonus.gz * 0.61) % 1
  };
}

/** Spans the link line across the gap between the two buildings, not through their bodies. */
function placeLink(actor: AdjacencyFxActor): void {
  TMP_DIR.subVectors(actor.to, actor.from);
  const full = TMP_DIR.length();
  if (full < 0.001) return;
  TMP_DIR.divideScalar(full);
  const trim = Math.min(0.72, full * 0.3);
  const len = Math.max(0.05, full - trim * 2);
  actor.link.position.copy(actor.from).addScaledVector(TMP_DIR, trim + len * 0.5);
  actor.link.scale.set(1, len, 1);
  actor.link.quaternion.setFromUnitVectors(UP, TMP_DIR);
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
    placeLink(actor);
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

/** Per-frame animation: the link breathes, the ring pulses, disco targets sway. */
export function animateAdjacencyFx(self: AdjacencyFxHost): void {
  const beat = Math.sin(self.animTime * Math.PI * 4);
  for (const actor of self.adjacencyFx.values()) {
    const breathe = 0.5 + 0.5 * Math.sin(self.animTime * 2.2 + actor.phase * Math.PI * 2);
    (actor.link.material as THREE.MeshBasicMaterial).opacity = actor.glow * (0.55 + 0.45 * breathe);
    const pulse = (self.animTime * actor.pulse + actor.phase) % 1;
    actor.ring.position.set(actor.to.x, 0.53, actor.to.z);
    actor.ring.scale.setScalar(0.7 + pulse * 0.9);
    (actor.ring.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - pulse);
    if (actor.beat) {
      const mesh = self.buildingMeshes.get(actor.targetUid)?.mesh;
      if (mesh) mesh.rotation.z = beat * 0.05;
    }
  }
}
