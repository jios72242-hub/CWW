import type { WorldLootNode } from '../types.ts';

export interface SmartSalvageTarget {
  uid: string;
  x: number;
  y: number;
  z: number;
  distanceMeters: number;
  clusterCount: number;
  clusterQty: number;
}

/**
 * Chooses a useful mobile auto-aim point without changing the authoritative cast rules.
 * Rich nearby clusters win over a single object; equal clusters resolve to the closest one.
 */
export function selectSmartSalvageTarget(
  nodes: readonly WorldLootNode[],
  player: { x: number; y: number; z: number },
  rangeMeters: number,
  castRadiusMeters: number,
  verticalToleranceMeters: number
): SmartSalvageTarget | null {
  const reachable = nodes.filter((node) => {
    if (node.collected || node.qty <= 0) return false;
    if (Math.hypot(node.x - player.x, node.z - player.z) > rangeMeters) return false;
    return Math.abs(node.y - player.y) <= verticalToleranceMeters;
  });
  let best: (SmartSalvageTarget & { score: number }) | null = null;
  for (const anchor of reachable) {
    const cluster = reachable.filter(
      (node) => Math.hypot(node.x - anchor.x, node.z - anchor.z) <= castRadiusMeters
    );
    const clusterQty = cluster.reduce((sum, node) => sum + node.qty, 0);
    const distanceMeters = Math.hypot(anchor.x - player.x, anchor.z - player.z);
    const score = cluster.length * 100 + clusterQty * 3 - distanceMeters;
    if (!best || score > best.score) {
      best = {
        uid: anchor.uid,
        x: anchor.x,
        y: anchor.y,
        z: anchor.z,
        distanceMeters,
        clusterCount: cluster.length,
        clusterQty,
        score
      };
    }
  }
  if (!best) return null;
  const { score: _score, ...target } = best;
  return target;
}
