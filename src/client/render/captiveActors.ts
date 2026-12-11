import * as THREE from 'three';
import { RAFT_GRID_CONFIG, buildingCenter } from '../../shared/config/buildings.ts';
import type { CaptiveState, ShelterState } from '../../shared/types.ts';
import { createCaptiveModel } from './npcModels.ts';
import type { MaterialKit } from './proceduralTextures.ts';

export type CaptiveMood = 'hungry' | 'sick' | 'runaway';

/**
 * What a captive is complaining about right now. Sickness beats the urge to run, which beats
 * hunger, so the bubble always shows the most urgent problem.
 */
export function captiveMood(captive: CaptiveState): CaptiveMood | null {
  if (captive.disease) return 'sick';
  if (captive.morale <= 25) return 'runaway';
  if (captive.hunger >= 60) return 'hungry';
  return null;
}

export const CAPTIVE_MOOD_SPECS: Record<CaptiveMood, { label: string; color: string }> = {
  hungry: { label: '饿', color: '#fb923c' },
  sick: { label: '病', color: '#f87171' },
  runaway: { label: '想跑', color: '#facc15' }
};

export interface CaptiveActor {
  group: THREE.Group;
  bubble: THREE.Sprite;
  texture: THREE.Texture | null;
  sig: string;
  placed: boolean;
}

export interface CaptiveActorsHost {
  kit: MaterialKit;
  shelterGroup: THREE.Group;
  captiveActors: Map<string, CaptiveActor>;
  animTime: number;
  disposeObject3D: (obj: THREE.Object3D) => void;
}

/** Draws the overhead bubble: a rounded dark plate with a coloured rim and a short label. */
export function makeBubbleTexture(label: string, color: string): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new THREE.Texture();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(18, 4);
  ctx.lineTo(110, 4);
  ctx.quadraticCurveTo(124, 4, 124, 18);
  ctx.lineTo(124, 40);
  ctx.quadraticCurveTo(124, 54, 110, 54);
  ctx.lineTo(74, 54);
  ctx.lineTo(64, 68);
  ctx.lineTo(54, 54);
  ctx.lineTo(18, 54);
  ctx.quadraticCurveTo(4, 54, 4, 40);
  ctx.lineTo(4, 18);
  ctx.quadraticCurveTo(4, 4, 18, 4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 30px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 64, 30);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Where a captive stands: next to the facility it works, otherwise by the dormitory. */
export function captiveSpot(
  shelter: ShelterState,
  captive: CaptiveState,
  index: number
): { x: number; z: number } {
  const step = RAFT_GRID_CONFIG.tileSizeMeters;
  if (captive.assignmentUid) {
    const b = shelter.buildings.find((x) => x.uid === captive.assignmentUid);
    if (b) {
      const c = buildingCenter(b.gx, b.gz, b.kind, step);
      return { x: c.x + 0.62, z: c.z + 0.44 };
    }
  }
  const home =
    shelter.buildings.find((b) => b.kind === 'dormitory') ??
    shelter.buildings.find((b) => b.kind === 'camp_core');
  if (home) {
    const c = buildingCenter(home.gx, home.gz, home.kind, step);
    return { x: c.x - 0.7 + (index % 3) * 0.5, z: c.z + 0.95 };
  }
  const tile = shelter.tiles[index % Math.max(1, shelter.tiles.length)];
  return tile ? { x: tile.gx * step, z: tile.gz * step } : { x: 0, z: 0 };
}

/**
 * Keeps one on-deck figure per captive, walks it to its post and shows the mood bubble.
 */
export function syncCaptiveActors(
  self: CaptiveActorsHost,
  shelter: ShelterState,
  dt: number
): void {
  const captives = shelter.captives ?? [];
  const active = new Set<string>();
  captives.forEach((captive, index) => {
    active.add(captive.uid);
    let actor = self.captiveActors.get(captive.uid);
    if (!actor) {
      const group = createCaptiveModel(self.kit, captive.tier);
      const bubble = new THREE.Sprite(
        new THREE.SpriteMaterial({ transparent: true, depthTest: false })
      );
      bubble.scale.set(0.95, 0.54, 1);
      bubble.position.set(0, 1.9, 0);
      bubble.renderOrder = 10;
      bubble.visible = false;
      group.add(bubble);
      self.shelterGroup.add(group);
      actor = { group, bubble, texture: null, sig: '', placed: false };
      self.captiveActors.set(captive.uid, actor);
    }
    const mood = captiveMood(captive);
    const sig = `${captive.tier}:${mood ?? 'ok'}`;
    if (actor.sig !== sig) {
      actor.sig = sig;
      actor.texture?.dispose();
      actor.texture = null;
      const material = actor.bubble.material as THREE.SpriteMaterial;
      if (mood) {
        const spec = CAPTIVE_MOOD_SPECS[mood];
        actor.texture = makeBubbleTexture(spec.label, spec.color);
        material.map = actor.texture;
        material.needsUpdate = true;
        actor.bubble.visible = true;
      } else {
        material.map = null;
        material.needsUpdate = true;
        actor.bubble.visible = false;
      }
    }
    const spot = captiveSpot(shelter, captive, index);
    if (!actor.placed) {
      actor.group.position.set(spot.x, 0.505, spot.z);
      actor.placed = true;
    } else {
      const dx = spot.x - actor.group.position.x;
      const dz = spot.z - actor.group.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.02) {
        const move = Math.min(dist, Math.max(0.001, dt) * 1.6);
        actor.group.position.x += (dx / dist) * move;
        actor.group.position.z += (dz / dist) * move;
        actor.group.rotation.y = Math.atan2(dx, dz);
      }
    }
    actor.group.position.y = 0.505 + Math.sin(self.animTime * 4 + index) * 0.012;
    actor.bubble.position.y = 1.9 + Math.sin(self.animTime * 3 + index) * 0.04;
  });
  for (const [uid, actor] of [...self.captiveActors]) {
    if (active.has(uid)) continue;
    self.shelterGroup.remove(actor.group);
    actor.texture?.dispose();
    (actor.bubble.material as THREE.SpriteMaterial).dispose();
    self.disposeObject3D(actor.group);
    self.captiveActors.delete(uid);
  }
}
