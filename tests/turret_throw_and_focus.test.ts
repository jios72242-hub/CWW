import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createShelterBuildingModel } from '../src/client/render/buildingModels.ts';
import {
  TURRET_ARM_COCKED,
  TURRET_ARM_RELEASE,
  TURRET_BLOWER_BOOST_RAD,
  TURRET_RECOCK_SEC,
  TURRET_SETTLE_SEC,
  TURRET_SWING_SEC,
  TURRET_TESLA_DISCHARGE_SEC,
  turretArmAngle,
  turretAttackKind,
  turretBlowerSpinBoost,
  turretStoneScale,
  turretTeslaDischarge
} from '../src/client/render/turretThrow.ts';
import type { MaterialKit } from '../src/client/render/proceduralTextures.ts';
import { BUILDINGS } from '../src/shared/config/buildings.ts';
import { SHELTER_DEFENSE_CONFIG, shelterFishStats } from '../src/shared/config/shelterDefense.ts';
import { PROTOCOL_VERSION, parseClientMessage } from '../src/shared/protocol/messages.ts';
import { createInitialShelterState } from '../src/shared/save/saveMigration.ts';
import {
  setShelterFocusFish,
  stepShelterDefense,
  strikeShelterFish
} from '../src/shared/sim/shelterDefense.ts';
import type {
  PlacedBuilding,
  ShelterFishKind,
  ShelterFishState,
  ShelterState
} from '../src/shared/types.ts';

function makeMockKit(): MaterialKit {
  const toonGradient = new THREE.DataTexture(new Uint8Array([92, 165, 224, 255]), 4, 1, THREE.RedFormat);
  const toon = (color: number) => new THREE.MeshToonMaterial({ color, gradientMap: toonGradient });
  const basic = (color: number) => new THREE.MeshBasicMaterial({ color });
  return {
    textures: [],
    toonGradient,
    outlineMat: new THREE.MeshBasicMaterial({ color: 0x111827, side: THREE.BackSide }),
    woodDeck: toon(0xc29563),
    woodTrim: toon(0x9a6d3f),
    rustIron: toon(0xb45309),
    steel: toon(0xcbd5e1),
    darkSteel: toon(0x475569),
    hullRed: toon(0xef4444),
    ceramicWhite: toon(0xf1f5f9),
    brassGold: toon(0xf59e0b),
    copper: toon(0xd97706),
    hazard: toon(0xfacc15),
    glassCyan: toon(0x67e8f9),
    glowCyan: basic(0x22d3ee),
    glowYellow: basic(0xfde047),
    barrelBlue: toon(0x3b82f6),
    barrelYellow: toon(0xeab308),
    ropeTan: toon(0xd6b88d),
    seabed: toon(0x475569),
    pirateHull: toon(0x3f2e24),
    portRed: basic(0xef4444),
    portBlue: basic(0x38bdf8),
    portYellow: basic(0xfacc15),
    dispose: () => {}
  };
}

function makeShelter(): ShelterState {
  const sh = createInitialShelterState('THROW01');
  sh.buildings = [];
  sh.defense.phase = 'WAVE';
  sh.defense.wave = 1;
  sh.weatherPhase = 'CLEAR';
  return sh;
}

function addTurret(sh: ShelterState, gx = 0, gz = 0): PlacedBuilding {
  const spec = BUILDINGS.defense_turret.levels[1];
  const turret: PlacedBuilding = {
    uid: `turret_${gx}_${gz}`,
    kind: 'defense_turret',
    gx,
    gz,
    level: 1,
    rotation: 0,
    progressSec: 0,
    readyQty: 0,
    hp: spec.maxHp,
    maxHp: spec.maxHp
  };
  sh.buildings.push(turret);
  return turret;
}

function addFish(
  sh: ShelterState,
  kind: ShelterFishKind,
  x: number,
  z: number,
  uid: string,
  hp = 5000
): ShelterFishState {
  const stats = shelterFishStats(kind, sh.defense.wave, sh.weatherPhase);
  const fish: ShelterFishState = {
    uid,
    kind,
    x,
    y: 0.2,
    z,
    angle: Math.atan2(-x, -z),
    hp,
    maxHp: hp,
    speed: stats.speed,
    targetGx: 0,
    targetGz: 0,
    biteCooldownSec: 0,
    biteFlashSec: 0,
    collisionRadius: stats.collisionRadius,
    attackKind: stats.attackKind,
    attackAnimSec: 0,
    aiState: 'APPROACH',
    stateTimerSec: 0,
    chargeSec: 0,
    targetUid: null,
    scale: stats.scale
  };
  sh.defense.fish.push(fish);
  return fish;
}

/** Steps the sim until every stone that is already in the air has landed and settled its damage. */
function stepUntilStonesLand(sh: ShelterState, dt = 0.05): void {
  const pending = new Set(
    sh.defense.shots.filter((s) => s.pendingDamage !== undefined && !s.landed).map((s) => s.id)
  );
  for (let i = 0; i < 40 && pending.size > 0; i++) {
    stepShelterDefense(sh, dt);
    for (const id of pending) {
      const shot = sh.defense.shots.find((s) => s.id === id);
      if (!shot || shot.landed) pending.delete(id);
    }
  }
  if (pending.size > 0) throw new Error('a thrown stone never landed');
}


describe('Turret attack modules (model + fire animation)', () => {
  it('gives the Lv1 catapult a cockable arm with a stone in its cup', () => {
    const kit = makeMockKit();
    const model = createShelterBuildingModel(kit, 'defense_turret', 1);
    const arm = model.getObjectByName('throwArm');
    expect(arm, 'Lv1 must expose a throwArm').toBeDefined();
    expect(arm!.userData.cocked).toBe(TURRET_ARM_COCKED);
    expect(arm!.userData.release).toBe(TURRET_ARM_RELEASE);
    // Rest pose is already cocked, so a turret that never fires still looks loaded.
    expect(arm!.rotation.x).toBeCloseTo(TURRET_ARM_COCKED, 5);
    const stone = model.getObjectByName('throwStone');
    expect(stone).toBeDefined();
    expect(stone!.parent).toBe(arm);
    // The cup end points behind the pivot while cocked and in front of it once released.
    const cockedTip = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(arm!.quaternion)
      .add(arm!.position);
    expect(cockedTip.z).toBeLessThan(arm!.position.z);
    arm!.rotation.x = TURRET_ARM_RELEASE;
    const releasedTip = new THREE.Vector3(0, 1, 0)
      .applyQuaternion(arm!.quaternion)
      .add(arm!.position);
    expect(releasedTip.z).toBeGreaterThan(arm!.position.z);
  });

  it('swaps the attack module to match the level name', () => {
    const kit = makeMockKit();
    const lv1 = createShelterBuildingModel(kit, 'defense_turret', 1);
    const lv2 = createShelterBuildingModel(kit, 'defense_turret', 2);
    const lv3 = createShelterBuildingModel(kit, 'defense_turret', 3);
    // Only the catapult throws stones.
    expect(lv1.getObjectByName('throwArm')).toBeDefined();
    expect(lv2.getObjectByName('throwArm')).toBeUndefined();
    expect(lv3.getObjectByName('throwArm')).toBeUndefined();
    // Lv2 彩虹暴风吹风炮 attacks with its turbine.
    expect(lv2.getObjectByName('turbine')).toBeDefined();
    expect(lv3.getObjectByName('turbine')).toBeUndefined();
    // Lv3 电鳗特斯拉塔 attacks with the arcs on its top electrode.
    expect(lv3.getObjectByName('arc')).toBeDefined();
    expect(lv2.getObjectByName('arc')).toBeUndefined();
    expect(turretAttackKind(1)).toBe('catapult');
    expect(turretAttackKind(2)).toBe('blower');
    expect(turretAttackKind(3)).toBe('tesla');
  });

  it('hands every turret its own attack module so instances animate independently', () => {
    const kit = makeMockKit();
    const a = createShelterBuildingModel(kit, 'defense_turret', 1);
    const b = createShelterBuildingModel(kit, 'defense_turret', 1);
    expect(a.getObjectByName('throwArm')).not.toBe(b.getObjectByName('throwArm'));
    expect(a.getObjectByName('throwStone')).not.toBe(b.getObjectByName('throwStone'));
    const c = createShelterBuildingModel(kit, 'defense_turret', 2);
    const d = createShelterBuildingModel(kit, 'defense_turret', 2);
    expect(c.getObjectByName('turbine')).not.toBe(d.getObjectByName('turbine'));
    const e = createShelterBuildingModel(kit, 'defense_turret', 3);
    const f = createShelterBuildingModel(kit, 'defense_turret', 3);
    expect(e.getObjectByName('arc')).not.toBe(f.getObjectByName('arc'));
  });

  it('spins the blower up after a gust and lets it settle back', () => {
    expect(turretBlowerSpinBoost(0)).toBe(0);
    expect(turretBlowerSpinBoost(99)).toBeCloseTo(TURRET_BLOWER_BOOST_RAD, 3);
    let prev = turretBlowerSpinBoost(0);
    for (let t = 0.05; t < 3; t += 0.05) {
      const next = turretBlowerSpinBoost(t);
      expect(next).toBeGreaterThan(prev);
      prev = next;
    }
  });

  it('discharges the tesla coil on the release frame and fades it out', () => {
    expect(turretTeslaDischarge(0)).toBe(1);
    expect(turretTeslaDischarge(0.2)).toBeGreaterThan(0);
    expect(turretTeslaDischarge(0.2)).toBeLessThan(1);
    expect(turretTeslaDischarge(TURRET_TESLA_DISCHARGE_SEC)).toBe(0);
    expect(turretTeslaDischarge(99)).toBe(0);
  });

  it('swings forward on release, bounces off the crossbar and winds back', () => {
    expect(turretArmAngle(0)).toBeCloseTo(TURRET_ARM_COCKED, 5);
    expect(turretArmAngle(TURRET_SWING_SEC)).toBeCloseTo(TURRET_ARM_RELEASE, 5);
    let prev = turretArmAngle(0);
    for (let t = 0.01; t < TURRET_SWING_SEC; t += 0.01) {
      const angle = turretArmAngle(t);
      expect(angle).toBeGreaterThan(prev);
      prev = angle;
    }
    for (let t = TURRET_SWING_SEC; t < TURRET_SWING_SEC + TURRET_SETTLE_SEC; t += 0.01) {
      expect(turretArmAngle(t)).toBeLessThanOrEqual(TURRET_ARM_RELEASE + 1e-9);
    }
    const reCocked = TURRET_SWING_SEC + TURRET_SETTLE_SEC + TURRET_RECOCK_SEC;
    expect(turretArmAngle(reCocked, 0)).toBeCloseTo(TURRET_ARM_COCKED, 5);
  });

  it('empties the cup while the arm throws and reloads it once re-cocked', () => {
    const loadedAt = TURRET_SWING_SEC + TURRET_SETTLE_SEC + TURRET_RECOCK_SEC;
    expect(turretStoneScale(0)).toBe(0);
    expect(turretStoneScale(TURRET_SWING_SEC)).toBe(0);
    expect(turretStoneScale(loadedAt - 0.01)).toBe(0);
    expect(turretStoneScale(loadedAt + 0.2)).toBeCloseTo(1, 5);
    expect(turretStoneScale(99)).toBe(1);
  });
});

describe('Focus-fire mark', () => {
  it('makes turrets lock the marked fish first, hit it harder and tag the shot', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const near = addFish(sh, 'armor', 5, 0, 'near');
    const far = addFish(sh, 'armor', 9, 0, 'far');
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    // Throwing only queues the stone: the fish is untouched until it lands.
    expect(near.hp).toBe(near.maxHp);
    stepUntilStonesLand(sh);
    expect(near.hp).toBeLessThan(near.maxHp);
    expect(far.hp).toBe(far.maxHp);

    expect(setShelterFocusFish(sh, 'far').ok).toBe(true);
    expect(sh.defense.focusUid).toBe('far');
    const farBefore = far.hp;
    const nearBefore = near.hp;
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    // The stone flies at the marked fish and still carries its payload while airborne.
    const shot = sh.defense.shots.find((s) => s.fromUid === turret.uid && s.targetUid === 'far');
    expect(shot).toBeDefined();
    expect(shot!.landed).toBeFalsy();
    expect(shot!.pendingDamage).toBeCloseTo(
      SHELTER_DEFENSE_CONFIG.turretDamageBase * SHELTER_DEFENSE_CONFIG.focusDamageMult,
      5
    );
    expect(far.hp).toBe(farBefore);
    stepUntilStonesLand(sh);
    expect(near.hp).toBe(nearBefore);
    expect(farBefore - far.hp).toBeCloseTo(shot!.pendingDamage!, 5);
  });

  it('drops the mark as soon as the marked fish is gone', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    addFish(sh, 'darter', 6, 0, 'doomed', 1);
    expect(setShelterFocusFish(sh, 'ghost').ok).toBe(false);
    expect(setShelterFocusFish(sh, 'doomed').ok).toBe(true);
    turret.progressSec = 5;
    stepShelterDefense(sh, 0.05);
    // The kill lands with the stone, and the mark is dropped in the same tick.
    stepUntilStonesLand(sh);
    expect(sh.defense.fish.some((f) => f.uid === 'doomed')).toBe(false);
    expect(sh.defense.focusUid).toBeNull();
    expect(setShelterFocusFish(sh, null).ok).toBe(true);
    expect(sh.defense.focusUid).toBeNull();
  });

  it('sends the manual strike to the marked fish with the same bonus', () => {
    const sh = makeShelter();
    const near = addFish(sh, 'armor', 3, 0, 'near');
    const far = addFish(sh, 'armor', 10, 0, 'far');
    expect(strikeShelterFish(sh, 0, 0, 1).ok).toBe(true);
    expect(near.hp).toBeLessThan(near.maxHp);
    expect(far.hp).toBe(far.maxHp);
    setShelterFocusFish(sh, 'far');
    const nearBefore = near.hp;
    const farBefore = far.hp;
    expect(strikeShelterFish(sh, 0, 0, 1).ok).toBe(true);
    expect(near.hp).toBe(nearBefore);
    expect(far.hp).toBeLessThan(farBefore);
  });

  it('validates the focus-fire packets', () => {
    const set = parseClientMessage({
      type: 'DEFENSE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'SET_FOCUS',
      fishUid: 'fish_7'
    });
    expect(set.ok).toBe(true);
    if (set.ok && set.msg.type === 'DEFENSE_ACTION') {
      expect(set.msg.action).toBe('SET_FOCUS');
      expect(set.msg.fishUid).toBe('fish_7');
    }
    const clear = parseClientMessage({
      type: 'DEFENSE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'CLEAR_FOCUS'
    });
    expect(clear.ok).toBe(true);
    const wave = parseClientMessage({
      type: 'DEFENSE_ACTION',
      protocolVersion: PROTOCOL_VERSION,
      action: 'START_WAVE'
    });
    expect(wave.ok).toBe(true);
    expect(
      parseClientMessage({
        type: 'DEFENSE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SET_FOCUS'
      }).ok
    ).toBe(false);
    expect(
      parseClientMessage({
        type: 'DEFENSE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'SET_FOCUS',
        fishUid: 'x'.repeat(49)
      }).ok
    ).toBe(false);
    expect(
      parseClientMessage({
        type: 'DEFENSE_ACTION',
        protocolVersion: PROTOCOL_VERSION,
        action: 'NUKE'
      }).ok
    ).toBe(false);
  });
});

describe('Turret shots follow the level module', () => {
  it('tags each shot with its turret level and fires it from the matching module', () => {
    const sh = makeShelter();
    const turret = addTurret(sh, 0, 0);
    const fish = addFish(sh, 'armor', 4, 0, 'target');
    const seen: Array<{
      level?: number;
      fromY: number;
      arcHeight?: number;
      flightSec?: number;
    }> = [];
    for (const level of [1, 2, 3] as const) {
      turret.level = level;
      turret.progressSec = 99;
      stepShelterDefense(sh, 0.05);
      const shot = sh.defense.shots.filter((s) => s.fromUid === turret.uid).pop();
      expect(shot, 'Lv' + level + ' must fire a shot').toBeDefined();
      seen.push(shot!);
      stepUntilStonesLand(sh);
    }
    expect(seen.map((s) => s.level)).toEqual([1, 2, 3]);
    // Lv1 lobs from the throwing arm, Lv2 blows a flatter gust out of the horn and Lv3 snaps
    // a bolt off the top electrode.
    expect(seen[0]!.fromY).toBeCloseTo(1.7, 5);
    expect(seen[1]!.fromY).toBeLessThan(seen[0]!.fromY);
    expect(seen[2]!.fromY).toBeGreaterThan(2.5);
    expect(seen[1]!.arcHeight!).toBeLessThan(seen[0]!.arcHeight!);
    expect(seen[2]!.arcHeight!).toBeLessThan(0.1);
    expect(seen[2]!.flightSec!).toBeLessThan(seen[0]!.flightSec!);
    expect(fish.hp).toBeLessThan(fish.maxHp);
  });
});
