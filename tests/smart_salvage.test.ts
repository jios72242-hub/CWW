import { describe, expect, it } from 'vitest';
import type { WorldLootNode } from '../src/shared/types.ts';
import { selectSmartSalvageTarget } from '../src/shared/sim/smartSalvage.ts';

function node(uid: string, x: number, z: number, y = 0, qty = 1): WorldLootNode {
  return { uid, itemId: 'driftwood', qty, x, y, z, band: 0, rarity: 'common', collected: false };
}

describe('smart salvage targeting', () => {
  it('selects the closest reachable node', () => {
    const target = selectSmartSalvageTarget([node('far', 15, 0), node('near', 5, 0)], { x: 0, y: 0, z: 0 }, 28, 4.2, 4);
    expect(target?.uid).toBe('near');
    expect(target?.clusterCount).toBe(1);
  });

  it('prefers a useful cluster and reports its area-grab size', () => {
    const target = selectSmartSalvageTarget(
      [node('single', 4, 0), node('cluster-a', 18, 0), node('cluster-b', 20, 1, 0, 2)],
      { x: 0, y: 0, z: 0 }, 28, 4.2, 4
    );
    expect(target?.uid).toBe('cluster-a');
    expect(target?.clusterCount).toBe(2);
    expect(target?.clusterQty).toBe(3);
  });

  it('never bypasses range, depth or collected-state rules', () => {
    const far = node('far', 35, 0);
    const deep = node('deep', 5, 0, -12);
    const collected = { ...node('collected', 2, 0), collected: true };
    expect(selectSmartSalvageTarget([far, deep, collected], { x: 0, y: 0, z: 0 }, 28, 4.2, 4)).toBeNull();
    expect(selectSmartSalvageTarget([far, deep, collected], { x: 0, y: -12, z: 0 }, 28, 4.2, 4)?.uid).toBe('deep');
  });

  it('returns null for an empty sea', () => {
    expect(selectSmartSalvageTarget([], { x: 0, y: 0, z: 0 }, 28, 4.2, 4)).toBeNull();
  });
});

