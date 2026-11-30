import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { CAPTIVE_FEED_ITEMS, POWER_CONFIG } from '../config/power.ts';
import type { AdjacencySnapshot } from '../config/adjacency.ts';
import type {
  CaptiveState,
  CaptiveWorkKind,
  ItemId,
  PlacedBuilding,
  ShelterPowerState,
  ShelterState,
  WeatherPhase
} from '../types.ts';
import { countItemInStacks, removeItemFromStacks } from './inventory.ts';
import { pushDefenseEvent, pushShatter } from './shelterDefense.ts';

export function createInitialPowerState(): ShelterPowerState {
  return {
    charge: 0,
    overload: false,
    overloadSec: 0,
    nextFireSec: POWER_CONFIG.overloadFireIntervalSec,
    fires: [],
    totalGenerated: 0,
    nextLightningSec: POWER_CONFIG.lightningIntervalSec,
    lightningSeq: 0,
    lightningX: 0,
    lightningZ: 0,
    lightningTargetUid: null
  };
}

export function normalizePowerState(raw: unknown): ShelterPowerState {
  const base = createInitialPowerState();
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<ShelterPowerState>;
  return {
    charge: typeof r.charge === 'number' && Number.isFinite(r.charge) ? Math.max(0, Math.min(100, r.charge)) : 0,
    overload: Boolean(r.overload),
    overloadSec: typeof r.overloadSec === 'number' && Number.isFinite(r.overloadSec) ? Math.max(0, r.overloadSec) : 0,
    nextFireSec:
      typeof r.nextFireSec === 'number' && Number.isFinite(r.nextFireSec)
        ? Math.max(0, r.nextFireSec)
        : POWER_CONFIG.overloadFireIntervalSec,
    fires: Array.isArray(r.fires)
      ? r.fires
          .filter((f): f is { uid: string; ageSec: number } => typeof f === 'object' && f !== null && typeof (f as { uid?: unknown }).uid === 'string')
          .map((f) => ({ uid: f.uid, ageSec: typeof f.ageSec === 'number' ? Math.max(0, f.ageSec) : 0 }))
      : [],
    totalGenerated:
      typeof r.totalGenerated === 'number' && Number.isFinite(r.totalGenerated) ? Math.max(0, r.totalGenerated) : 0,
    nextLightningSec:
      typeof r.nextLightningSec === 'number' && Number.isFinite(r.nextLightningSec)
        ? Math.max(0, r.nextLightningSec)
        : POWER_CONFIG.lightningIntervalSec,
    lightningSeq:
      typeof r.lightningSeq === 'number' && Number.isFinite(r.lightningSeq)
        ? Math.max(0, Math.floor(r.lightningSeq))
        : 0,
    lightningX: typeof r.lightningX === 'number' && Number.isFinite(r.lightningX) ? r.lightningX : 0,
    lightningZ: typeof r.lightningZ === 'number' && Number.isFinite(r.lightningZ) ? r.lightningZ : 0,
    lightningTargetUid: typeof r.lightningTargetUid === 'string' ? r.lightningTargetUid : null
  };
}

function buildingByUid(shelter: ShelterState, uid: string): PlacedBuilding | undefined {
  return shelter.buildings.find((b) => b.uid === uid);
}

/** Best respawn beacon decides how many captives the raft can hold. */
export function captiveCapacity(shelter: ShelterState): number {
  let beaconLevel = 1;
  for (const b of shelter.buildings) {
    if (b.kind === 'respawn_beacon' && b.hp > 0) beaconLevel = Math.max(beaconLevel, b.level);
  }
  return POWER_CONFIG.captiveCapacityByBeaconLevel[beaconLevel as 1 | 2 | 3] ?? 1;
}

/** Starving / miserable captives work slower. */
export function captiveEfficiency(captive: CaptiveState): number {
  let mult = 1;
  if (captive.hunger > 70) mult *= POWER_CONFIG.captiveHungryEfficiency;
  if (captive.morale < 20) mult *= POWER_CONFIG.captiveLowMoraleEfficiency;
  return mult;
}

export function captiveByUid(shelter: ShelterState, uid: string): CaptiveState | undefined {
  return (shelter.captives ?? []).find((c) => c.uid === uid);
}

/** Per-building power output (before the overload multiplier). */
export function generatorOutputs(
  shelter: ShelterState,
  adjacency: AdjacencySnapshot
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of shelter.buildings) {
    if (b.kind !== 'pedal_generator' || b.hp <= 0) continue;
    const spec = BUILDINGS.pedal_generator.levels[b.level];
    const captive = (shelter.captives ?? []).find(
      (c) => c.assignmentUid === b.uid && c.workKind === 'pedal_generator'
    );
    const base = spec.powerPerSec ?? 0;
    const captivePower = captive
      ? (spec.captivePowerBonus ?? 0) * captiveEfficiency(captive)
      : 0;
    const combo = adjacency.powerMult.get(b.uid) ?? 1;
    out.set(b.uid, (base + captivePower) * combo);
  }
  return out;
}

export function totalGeneratorOutput(shelter: ShelterState, adjacency: AdjacencySnapshot): number {
  let sum = 0;
  for (const value of generatorOutputs(shelter, adjacency).values()) sum += value;
  return sum;
}

function pickFireTarget(shelter: ShelterState): PlacedBuilding | null {
  const candidates = shelter.buildings.filter(
    (b) =>
      (b.kind === 'defense_turret' || b.kind === 'pedal_generator') &&
      b.hp > 0 &&
      !shelter.power.fires.some((f) => f.uid === b.uid)
  );
  if (candidates.length === 0) return null;
  const idx = Math.floor(Math.random() * candidates.length);
  return candidates[idx];
}

/** Steps battery charging, overload ignition and fire damage. */
export function stepPowerGrid(
  shelter: ShelterState,
  dt: number,
  adjacency: AdjacencySnapshot
): void {
  if (!shelter.power) shelter.power = createInitialPowerState();
  const power = shelter.power;
  const outputs = generatorOutputs(shelter, adjacency);
  let output = 0;
  for (const value of outputs.values()) output += value;
  const overloadMult = power.overload ? POWER_CONFIG.overloadGeneratorMult : 1;
  if (output > 0) {
    power.charge = Math.min(100, power.charge + output * overloadMult * dt);
    power.totalGenerated += output * overloadMult * dt;
  }
  if (power.overload) {
    power.overloadSec += dt;
    if (output <= 0) {
      power.overload = false;
      pushDefenseEvent(shelter.defense, 'warn', '没有可用发电机，电网超载自动断开。');
    } else if (power.charge <= 0.01) {
      power.overload = false;
      pushDefenseEvent(shelter.defense, 'warn', '电池被抽干，150% 超载已自动断开。');
    }
  }

  if (power.overload) {
    power.nextFireSec -= dt;
    if (power.nextFireSec <= 0) {
      power.nextFireSec = POWER_CONFIG.overloadFireIntervalSec;
      const target = pickFireTarget(shelter);
      if (target) {
        power.fires.push({ uid: target.uid, ageSec: 0 });
        const name = BUILDINGS[target.kind]?.name ?? '设备';
        pushDefenseEvent(
          shelter.defense,
          'danger',
          `超载过流：${name} 冒火花起火！点击冒火设施立即抢修（否则会烧毁耐久）。`
        );
      }
    }
  } else if (power.nextFireSec < POWER_CONFIG.overloadFireIntervalSec) {
    // Cooldown resets quickly once the switch is turned off.
    power.nextFireSec = Math.min(
      POWER_CONFIG.overloadFireIntervalSec,
      power.nextFireSec + dt * 2
    );
  }

  // Burn damage + auto burnout.
  const survivingFires: typeof power.fires = [];
  for (const fire of power.fires) {
    fire.ageSec += dt;
    const b = buildingByUid(shelter, fire.uid);
    if (!b || b.hp <= 0) continue;
    b.hp = Math.max(0, b.hp - b.maxHp * POWER_CONFIG.fireDamagePerSecPct * dt);
    if (b.hp <= 0) {
      const idx = shelter.buildings.indexOf(b);
      if (idx >= 0) shelter.buildings.splice(idx, 1);
      const name = BUILDINGS[b.kind]?.name ?? '设备';
      pushShatter(
        shelter,
        b.gx * RAFT_GRID_CONFIG.tileSizeMeters,
        b.gz * RAFT_GRID_CONFIG.tileSizeMeters,
        'building',
        BUILDINGS[b.kind]?.color ?? '#ef4444'
      );
      pushDefenseEvent(shelter.defense, 'danger', `${name} 被超载大火烧毁了！`);
      continue;
    }
    if (fire.ageSec >= POWER_CONFIG.fireAutoExtinguishSec) {
      pushDefenseEvent(
        shelter.defense,
        'info',
        `${BUILDINGS[b.kind]?.name ?? '设备'} 的火势自行熄灭，但耐久受损。`
      );
      continue;
    }
    survivingFires.push(fire);
  }
  power.fires = survivingFires;
}

/**
 * 暴风雨接雷: with a copper lightning rod on the raft the bolt charges the battery; without
 * one it scorches a random facility.
 */
export function stepLightning(shelter: ShelterState, phase: WeatherPhase, dt: number): void {
  if (!shelter.power) shelter.power = createInitialPowerState();
  const power = shelter.power;
  if (phase !== 'STORM_ACTIVE') {
    power.nextLightningSec = POWER_CONFIG.lightningIntervalSec;
    return;
  }
  power.nextLightningSec -= dt;
  if (power.nextLightningSec > 0) return;
  power.nextLightningSec = POWER_CONFIG.lightningIntervalSec;
  power.lightningSeq += 1;
  const tile = RAFT_GRID_CONFIG.tileSizeMeters;
  const rod = shelter.buildings
    .filter((b) => b.kind === 'lightning_rod' && b.hp > 0)
    .sort((a, b) => b.level - a.level)[0];
  if (rod) {
    power.lightningX = rod.gx * tile;
    power.lightningZ = rod.gz * tile;
    power.lightningTargetUid = rod.uid;
    const gain = POWER_CONFIG.lightningChargeByRodLevel[rod.level];
    power.charge = Math.min(POWER_CONFIG.maxCharge, power.charge + gain);
    rod.hp = Math.max(1, rod.hp - POWER_CONFIG.lightningRodHpLoss);
    pushDefenseEvent(
      shelter.defense,
      'success',
      `⚡ 铜丝避雷针接引雷电，电池 +${gain}%！避雷针轻微烧蚀。`
    );
    return;
  }

  const candidates = shelter.buildings.filter((b) => b.hp > 0);
  if (candidates.length === 0) {
    power.lightningX = 0;
    power.lightningZ = 0;
    power.lightningTargetUid = null;
    pushDefenseEvent(shelter.defense, 'warn', '⚡ 雷暴在海面炸开，甲板上没有可劈的设施。');
    return;
  }
  const target = candidates[Math.floor(Math.random() * candidates.length)];
  power.lightningX = target.gx * tile;
  power.lightningZ = target.gz * tile;
  power.lightningTargetUid = target.uid;
  target.hp = Math.max(0, target.hp - POWER_CONFIG.lightningNoRodDamage);
  const name = BUILDINGS[target.kind]?.name ?? '设施';
  if (target.hp <= 0) {
    const idx = shelter.buildings.indexOf(target);
    if (idx >= 0) shelter.buildings.splice(idx, 1);
    pushDefenseEvent(
      shelter.defense,
      'danger',
      `⚡ 没有避雷针，雷电劈毁了 ${name}！建造铜丝避雷针可把雷击变成免费电力。`
    );
  } else {
    pushDefenseEvent(
      shelter.defense,
      'danger',
      `⚡ 没有避雷针，雷电击中 ${name}，耐久 -${POWER_CONFIG.lightningNoRodDamage}！`
    );
  }
}

export function toggleOverload(shelter: ShelterState): { ok: boolean; reason?: string } {
  if (!shelter.power) shelter.power = createInitialPowerState();
  const power = shelter.power;
  if (power.overload) {
    power.overload = false;
    power.nextFireSec = POWER_CONFIG.overloadFireIntervalSec;
    pushDefenseEvent(shelter.defense, 'info', '已拉回 100% 正常电网，停止超载。');
    return { ok: true };
  }
  const generators = shelter.buildings.filter((b) => b.kind === 'pedal_generator' && b.hp > 0);
  if (generators.length === 0) {
    return { ok: false, reason: '没有脚踏发电机，无法超载电网' };
  }
  if (power.charge < POWER_CONFIG.overloadMinCharge) {
    return { ok: false, reason: `电池电量不足（需 ${POWER_CONFIG.overloadMinCharge}%），先让发电机充一会儿` };
  }
  power.overload = true;
  power.overloadSec = 0;
  power.nextFireSec = POWER_CONFIG.overloadFireIntervalSec;
  pushDefenseEvent(
    shelter.defense,
    'warn',
    '⚠ 电网拉闸超载 150%！炮台射速与伤害 +50%，但每 5 秒会有设备起火。'
  );
  return { ok: true };
}

export function extinguishFire(
  shelter: ShelterState,
  uid: string
): { ok: boolean; reason?: string } {
  const power = shelter.power;
  if (!power) return { ok: false, reason: '电网未初始化' };
  const idx = power.fires.findIndex((f) => f.uid === uid);
  if (idx < 0) return { ok: false, reason: '该设施没有起火' };
  const b = buildingByUid(shelter, uid);
  if (!b) {
    power.fires.splice(idx, 1);
    return { ok: false, reason: '设施已不存在' };
  }
  power.fires.splice(idx, 1);
  b.hp = Math.min(b.maxHp, b.hp + b.maxHp * POWER_CONFIG.extinguishRepairPct);
  pushDefenseEvent(
    shelter.defense,
    'success',
    `抢修成功：${BUILDINGS[b.kind]?.name ?? '设备'} 的火被扑灭并临时补强。`
  );
  return { ok: true };
}

/** Steps captive hunger / morale, assignments and the megaphone toilet aura. */
export function stepCaptives(
  shelter: ShelterState,
  dt: number,
  adjacency: AdjacencySnapshot
): void {
  const captives = shelter.captives ?? [];
  for (const c of captives) {
    c.hunger = Math.max(0, Math.min(100, c.hunger + POWER_CONFIG.captiveHungerPerSec * dt));
    const hungry = c.hunger > 70;
    let moraleDelta =
      hungry ? -POWER_CONFIG.captiveMoraleHungryDecayPerSec : -POWER_CONFIG.captiveMoraleDecayPerSec;
    if (adjacency.hasMegaphone) moraleDelta += POWER_CONFIG.captiveMoraleMegaphoneAura;
    if (adjacency.hasGoldenToilet) moraleDelta += POWER_CONFIG.captiveMoraleToiletAura;
    c.morale = Math.max(0, Math.min(100, c.morale + moraleDelta * dt));

    if (c.assignmentUid) {
      const b = buildingByUid(shelter, c.assignmentUid);
      const kindOk =
        b &&
        b.hp > 0 &&
        ((c.workKind === 'pedal_generator' && b.kind === 'pedal_generator') ||
          (c.workKind === 'water_purifier' && b.kind === 'water_purifier'));
      if (!kindOk) {
        c.assignmentUid = null;
        c.workKind = null;
      }
    }
  }
}

/** Captives below the defection threshold; the caller decides when a raid starts. */
export function lowMoraleCaptives(shelter: ShelterState): CaptiveState[] {
  return (shelter.captives ?? []).filter((c) => c.morale < POWER_CONFIG.captiveDefectMorale);
}

export function removeCaptive(shelter: ShelterState, uid: string): CaptiveState | null {
  const idx = (shelter.captives ?? []).findIndex((c) => c.uid === uid);
  if (idx < 0) return null;
  const [removed] = shelter.captives.splice(idx, 1);
  return removed;
}

export function assignCaptive(
  shelter: ShelterState,
  captiveUid: string,
  buildingUid: string
): { ok: boolean; reason?: string; workKind?: CaptiveWorkKind } {
  const captive = captiveByUid(shelter, captiveUid);
  if (!captive) return { ok: false, reason: '未找到该俘虏' };
  const b = buildingByUid(shelter, buildingUid);
  if (!b || b.hp <= 0) return { ok: false, reason: '未找到可安排的工作设施' };
  if (b.kind !== 'pedal_generator' && b.kind !== 'water_purifier') {
    return { ok: false, reason: '只有脚踏发电机或集露净水器需要俘虏劳作' };
  }
  const occupied = (shelter.captives ?? []).find(
    (c) => c.uid !== captiveUid && c.assignmentUid === buildingUid
  );
  if (occupied) return { ok: false, reason: '该设施已经有俘虏在干活了' };
  captive.assignmentUid = b.uid;
  captive.workKind = b.kind as CaptiveWorkKind;
  return { ok: true, workKind: captive.workKind };
}

export function unassignCaptive(shelter: ShelterState, captiveUid: string): { ok: boolean; reason?: string } {
  const captive = captiveByUid(shelter, captiveUid);
  if (!captive) return { ok: false, reason: '未找到该俘虏' };
  captive.assignmentUid = null;
  captive.workKind = null;
  return { ok: true };
}

/** Feeds the cheapest suitable food from the team storage; +morale, -hunger. */
export function feedCaptive(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string; foodId?: ItemId } {
  const captive = captiveByUid(shelter, captiveUid);
  if (!captive) return { ok: false, reason: '未找到该俘虏' };
  let foodId: ItemId | null = null;
  for (const id of CAPTIVE_FEED_ITEMS) {
    if (countItemInStacks(shelter.storage, id) > 0) {
      foodId = id;
      break;
    }
  }
  if (!foodId) return { ok: false, reason: '仓库里没有可以投喂的食物（海蔬/鱼干/鲜鱼/熏鱼/发光鱼）' };
  removeItemFromStacks(shelter.storage, foodId, 1);
  captive.morale = Math.min(100, captive.morale + POWER_CONFIG.captiveFeedMorale);
  captive.hunger = Math.max(0, captive.hunger + POWER_CONFIG.captiveFeedHunger);
  return { ok: true, foodId };
}

/** Turns a hooked pirate into a raft labourer if the beacon-level capacity allows it. */
export function tryAddCaptive(
  shelter: ShelterState,
  pirateName: string,
  tier: CaptiveState['tier']
): { ok: boolean; captive?: CaptiveState; reason?: string } {
  if (!Array.isArray(shelter.captives)) shelter.captives = [];
  const capacity = captiveCapacity(shelter);
  if (shelter.captives.length >= capacity) {
    return {
      ok: false,
      reason: `俘虏工位已满（${shelter.captives.length}/${capacity}），升级电鳗归航信标可扩容`
    };
  }
  const captive: CaptiveState = {
    uid: `cap_${shelter.nextUid++}`,
    name: pirateName || '海盗俘虏',
    tier,
    morale: 58,
    hunger: 32,
    assignmentUid: null,
    workKind: null,
    capturedAtSec: shelter.worldTimeSec
  };
  shelter.captives.push(captive);
  return { ok: true, captive };
}

