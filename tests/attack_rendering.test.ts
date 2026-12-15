import { describe, expect, it } from 'vitest';
import { AttackRendering } from '../src/client/render/attackRendering.ts';
import type { AttackModelPool } from '../src/client/render/attackModels.ts';
import { RAFT_GRID_CONFIG } from '../src/shared/config/buildings.ts';
import type { ProjectileState, ShelterDefenseShot, ShelterDefenseState, ShelterFishState } from '../src/shared/types.ts';

function fakePool() {
  const pushes: Array<{ key: string; x: number; y: number; z: number }> = [];
  const effects: Array<{ key: string; x: number; z: number }> = [];
  const pool = {
    pushInstance: (key: string, x: number, y: number, z: number) => pushes.push({ key, x, y, z }),
    spawnEffect: (key: string, o: { x: number; z: number }) => effects.push({ key, x: o.x, z: o.z }),
    clearEffects: () => {}
  } as unknown as AttackModelPool;
  const pools = { spawnBurst: () => {}, spawnRing: () => {} };
  return { r: new AttackRendering(pool, pools), pushes, effects };
}

function shot(p: Partial<ShelterDefenseShot>): ShelterDefenseShot {
  return { id: 1, fromX: 0, fromY: 1, fromZ: 0, toX: 6, toY: 0.5, toZ: 0, ageSec: 0.2, flightSec: 0.4, ...p };
}

function fish(p: Partial<ShelterFishState>): ShelterFishState {
  return {
    uid: 'f1', kind: 'mutant', x: 10, y: 0, z: 0, angle: 0, hp: 10, maxHp: 10, speed: 1, scale: 1,
    targetGx: 2, targetGz: 0, attackKind: 'bite', attackAnimSec: 0, biteFlashSec: 0, ...p
  } as ShelterFishState;
}

const defWith = (d: Partial<ShelterDefenseState>) => ({ fish: [], shots: [], ...d }) as unknown as ShelterDefenseState;

describe('attack models in the live game', () => {
  it('turret shots fly the model of the module that fired them', () => {
    const { r, pushes } = fakePool();
    r.pushDefenseShots(defWith({ shots: [shot({ id: 1, level: 1 }), shot({ id: 2, level: 2 }), shot({ id: 3, level: 3 })] }));
    expect(pushes.map((p) => p.key)).toEqual(['attack:turret:catapult', 'attack:turret:blower', 'attack:turret:tesla']);
    // Mid-flight on the arc, between muzzle and mark.
    expect(pushes[0].x).toBeCloseTo(3, 5);
    expect(pushes[0].y).toBeGreaterThan(0.75);
  });

  it('enemy spit uses its attack kind, and landed shots draw nothing', () => {
    const { r, pushes } = fakePool();
    r.pushDefenseShots(defWith({ shots: [
      shot({ id: 1, hostile: true, attackKind: 'acid' }),
      shot({ id: 2, hostile: true }),
      shot({ id: 3, level: 1, ageSec: 0.5 }),
      shot({ id: 4, level: 1, landed: true })
    ] }));
    expect(pushes.map((p) => p.key)).toEqual(['attack:enemy:acid', 'attack:enemy:ranged']);
  });

  it('fires one cue per enemy attack, at the right place, never for a fish first seen mid-attack', () => {
    const { r, effects } = fakePool();
    const step = RAFT_GRID_CONFIG.tileSizeMeters;
    const f = fish({ attackKind: 'bite', attackAnimSec: 0.3 });
    r.syncEnemyAttackCues(defWith({ fish: [f] }));
    expect(effects).toHaveLength(0); // first sighting
    f.attackAnimSec = 0.1;
    r.syncEnemyAttackCues(defWith({ fish: [f] }));
    expect(effects).toHaveLength(0); // same attack winding down
    f.attackAnimSec = 0.42; // new bite
    r.syncEnemyAttackCues(defWith({ fish: [f] }));
    r.syncEnemyAttackCues(defWith({ fish: [f] })); // same snapshot again
    expect(effects).toHaveLength(1);
    expect(effects[0].key).toBe('attack:enemy:bite');
    expect(effects[0].x).toBeCloseTo(10 + (2 * step - 10) * 0.35, 5);

    const area = fish({ uid: 'f2', attackKind: 'lightning', attackAnimSec: 0 });
    r.syncEnemyAttackCues(defWith({ fish: [area] }));
    area.attackAnimSec = 0.42;
    r.syncEnemyAttackCues(defWith({ fish: [area] }));
    expect(effects[1]).toMatchObject({ key: 'attack:enemy:lightning', x: 2 * step, z: 0 });

    // Spitters show their model on the shot instead of a cue at the mouth.
    const spit = fish({ uid: 'f3', attackKind: 'acid', attackAnimSec: 0 });
    r.syncEnemyAttackCues(defWith({ fish: [spit] }));
    spit.attackAnimSec = 0.5;
    r.syncEnemyAttackCues(defWith({ fish: [spit] }));
    expect(effects).toHaveLength(2);
  });

  it('every one of the 10 attack kinds gets a model on screen', () => {
    const { r, effects, pushes } = fakePool();
    const kinds: ShelterFishState['attackKind'][] = ['bite', 'ranged', 'lunge', 'ram', 'saw', 'explode', 'acid', 'lightning', 'waterspout', 'frost'];
    const fishes = kinds.map((k, i) => fish({ uid: `k${i}`, attackKind: k, attackAnimSec: 0 }));
    r.syncEnemyAttackCues(defWith({ fish: fishes }));
    for (const f of fishes) f.attackAnimSec = 0.45;
    r.syncEnemyAttackCues(defWith({ fish: fishes }));
    r.pushDefenseShots(defWith({ shots: [shot({ id: 1, hostile: true, attackKind: 'acid' }), shot({ id: 2, hostile: true, attackKind: 'ranged' })] }));
    const shown = new Set([...effects, ...pushes].map((e) => e.key));
    for (const k of kinds) expect(shown.has(`attack:enemy:${k}`)).toBe(true);
  });

  it('sea projectiles use their own weapon level, pirates their shell, muzzle flash only once', () => {
    const { r, pushes, effects } = fakePool();
    const proj = (p: Partial<ProjectileState>): ProjectileState => ({
      uid: 'p', ownerId: 'a', teamId: 't', isPirate: false, x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 30, damage: 22, ttlSec: 1, ...p
    });
    const projs = [proj({ uid: 'mine', level: 3 }), proj({ uid: 'mate', level: 1 }), proj({ uid: 'old' }), proj({ uid: 'pir', isPirate: true })];
    r.pushProjectiles(projs, 2, 0);
    expect(pushes.map((p) => p.key)).toEqual(['attack:weapon:lv3', 'attack:weapon:lv1', 'attack:weapon:lv2', 'attack:pirate:shot']);
    expect(effects).toHaveLength(3); // pirates get the pools' muzzle burst, not a weapon model
    r.pushProjectiles(projs, 2, 0.016);
    expect(effects).toHaveLength(3);
  });
});
