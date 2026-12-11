import { BUILDINGS, RAFT_GRID_CONFIG } from '../config/buildings.ts';
import { CAPTIVE_CONFIG, CAPTIVE_FEED_ITEMS, POWER_CONFIG } from '../config/power.ts';
import { createEmptyFishCaught, fishDropsFor, rollFishSpecies } from '../config/fishCatalog.ts';
import type { AdjacencySnapshot } from '../config/adjacency.ts';
import type {
  BuildingKind,
  CaptiveState,
  CaptiveWorkKind,
  FishSpeciesId,
  ItemId,
  PlacedBuilding,
  ShelterPowerState,
  ShelterState,
  WeatherPhase
} from '../types.ts';
import { addItemToUnlimitedStacks, countItemInStacks, removeItemFromStacks } from './inventory.ts';
import { pushDefenseEvent, pushShatter } from './shelterDefense.ts';

export interface HarvestPickup {
  buildingUid: string;
  buildingKind: BuildingKind;
  itemId: ItemId;
  qty: number;
  fishSpecies?: FishSpeciesId;
  fishMutation?: 'oxygen' | 'golden' | 'storm' | null;
}

/** Shared harvest helper used by both manual collect and auto-harvest captives. */
export function harvestShelterProduction(
  shelter: ShelterState,
  adjacency: AdjacencySnapshot,
  rng: () => number = Math.random,
  opts?: { excludeKinds?: readonly BuildingKind[] }
): HarvestPickup[] {
  const collected: HarvestPickup[] = [];
  if (!shelter.fishCaught) shelter.fishCaught = { ...createEmptyFishCaught() };
  for (const b of shelter.buildings) {
    if (b.readyQty <= 0) continue;
    if (opts?.excludeKinds?.includes(b.kind)) continue;
    const def = BUILDINGS[b.kind];
    if (!def.producesItemId) continue;
    if (b.kind === 'fish_farm') {
      const buffs = {
        storm: shelter.weatherPhase === 'STORM_ACTIVE',
        oxygen: (adjacency.glowChance.get(b.uid) ?? 0) > 0,
        golden: (adjacency.koiChance.get(b.uid) ?? 0) > 0
      };
      const totals = new Map<ItemId, number>();
      let lastSpecies: FishSpeciesId | null = null;
      let lastMutation: 'oxygen' | 'golden' | 'storm' | null = null;
      for (let i = 0; i < b.readyQty; i++) {
        const roll = rollFishSpecies(buffs, rng);
        lastSpecies = roll.species;
        lastMutation = roll.mutation;
        shelter.fishCaught[roll.species] = (shelter.fishCaught[roll.species] ?? 0) + 1;
        for (const drop of fishDropsFor(roll.species)) {
          totals.set(drop.itemId, (totals.get(drop.itemId) ?? 0) + drop.qty);
        }
      }
      for (const [itemId, qty] of totals) {
        if (qty <= 0) continue;
        addItemToUnlimitedStacks(shelter.storage, itemId, qty);
        collected.push({
          buildingUid: b.uid,
          buildingKind: b.kind,
          itemId,
          qty,
          fishSpecies: lastSpecies ?? undefined,
          fishMutation: lastMutation
        });
      }
      b.readyQty = 0;
      continue;
    }
    addItemToUnlimitedStacks(shelter.storage, def.producesItemId, b.readyQty);
    collected.push({
      buildingUid: b.uid,
      buildingKind: b.kind,
      itemId: def.producesItemId,
      qty: b.readyQty
    });
    b.readyQty = 0;
    if (b.kind === 'water_purifier' && b.runState === 'OUTPUT_FULL') {
      b.runState = 'RUNNING';
    }
  }
  return collected;
}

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

/** Dormitory levels decide how many captives can live on the raft. */
export function captiveCapacity(shelter: ShelterState): number {
  let dormCapacity = 0;
  let beaconLevel = 1;
  for (const b of shelter.buildings) {
    if (b.kind === 'dormitory' && b.hp > 0 && (b.constructionSec ?? 0) <= 0) {
      dormCapacity += POWER_CONFIG.captiveCapacityByDormLevel[b.level as 1 | 2 | 3] ?? 0;
    }
    if (b.kind === 'respawn_beacon' && b.hp > 0) beaconLevel = Math.max(beaconLevel, b.level);
  }
  // The beacon gives an emergency floor of one bed; the dormitory is the real housing.
  // The camp itself adds one extra bed per camp tier, representing shared quarters/space.
  const campBonusBeds = Math.max(0, (shelter.progression?.campLevel ?? 1) - 1);
  return (
    Math.max(dormCapacity, POWER_CONFIG.captiveCapacityByBeaconLevel[beaconLevel as 1 | 2 | 3] ?? 1) +
    campBonusBeds
  );
}

export function dormitoryRestingCapacity(shelter: ShelterState): number {
  return Math.max(0, captiveCapacity(shelter));
}

/** Starving / miserable / sick captives work slower; specialty matching the job is faster. */
export function captiveEfficiency(captive: CaptiveState, workKey?: string): number {
  let mult = 1;
  if (captive.hunger > 70) mult *= POWER_CONFIG.captiveHungryEfficiency;
  if (captive.morale < 20) mult *= POWER_CONFIG.captiveLowMoraleEfficiency;
  if ((captive.stamina ?? 100) < 20) mult *= 0.55;
  if (captive.disease) mult *= 0.62;
  if ((captive.health ?? 100) < 40) mult *= 0.7;
  if (workKey) {
    const bonus = CAPTIVE_CONFIG.specialtyWorkBonus[captive.specialty ?? '']?.[workKey] ?? 1;
    mult *= bonus;
  }
  return mult;
}

export function captiveExtractionFailureChance(shelter: ShelterState): number {
  const salvagers = (shelter.captives ?? []).filter(
    (c) => c.workKind === 'salvage'
  ).length;
  const sick = (shelter.captives ?? []).filter((c) => c.disease).length;
  return Math.min(
    CAPTIVE_CONFIG.extractionFailMax,
    salvagers * CAPTIVE_CONFIG.extractionFailPerSalvager + sick * 0.015
  );
}

export function assignCaptiveToSalvage(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string } {
  const c = captiveByUid(shelter, captiveUid);
  if (!c) return { ok: false, reason: '未找到该俘虏' };
  if (c.disease) return { ok: false, reason: '带病俘虏不能下海打捞，先治疗' };
  c.assignmentUid = null;
  c.workKind = 'salvage';
  c.autoSalvage = false;
  c.standby = false;
  c.salvageProgressSec = 0;
  return { ok: true };
}

export function assignCaptiveToAutoHarvest(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string } {
  const c = captiveByUid(shelter, captiveUid);
  if (!c) return { ok: false, reason: '未找到该俘虏' };
  c.assignmentUid = null;
  c.workKind = 'auto_harvest';
  c.autoSalvage = false;
  c.standby = false;
  c.salvageProgressSec = 0;
  return { ok: true };
}

export function assignCaptiveToMaintenance(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string } {
  const c = captiveByUid(shelter, captiveUid);
  if (!c) return { ok: false, reason: '未找到该俘虏' };
  c.assignmentUid = null;
  c.workKind = 'maintenance';
  c.autoSalvage = false;
  c.standby = false;
  c.salvageProgressSec = 0;
  return { ok: true };
}

export function treatCaptive(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string; disease?: string } {
  const c = captiveByUid(shelter, captiveUid);
  if (!c) return { ok: false, reason: '未找到该俘虏' };
  if (!c.disease) return { ok: false, reason: '该俘虏没有疾病' };
  if (countItemInStacks(shelter.storage, 'med_gel') <= 0) {
    return { ok: false, reason: '仓库没有医疗凝胶' };
  }
  removeItemFromStacks(shelter.storage, 'med_gel', 1);
  const disease = c.disease;
  c.disease = null;
  c.diseaseSec = 0;
  c.health = Math.min(100, (c.health ?? 60) + 30);
  c.morale = Math.min(100, c.morale + 8);
  return { ok: true, disease };
}

export function abandonCaptive(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string } {
  return removeCaptive(shelter, captiveUid) ? { ok: true } : { ok: false, reason: '未找到该俘虏' };
}

export function captiveByUid(shelter: ShelterState, uid: string): CaptiveState | undefined {
  return (shelter.captives ?? []).find((c) => c.uid === uid);
}

/** Maximum powered facilities a generator can connect to. */
export function syncGeneratorLinks(shelter: ShelterState): void {
  const consumers = shelter.buildings.filter(
    (b) =>
      b.hp > 0 &&
      (b.kind === 'defense_turret' ||
        b.kind === 'water_purifier' ||
        b.kind === 'sea_purifier' ||
        b.kind === 'crop_planter' ||
        b.kind === 'fish_farm')
  );
  for (const gen of shelter.buildings) {
    if ((gen.kind !== 'pedal_generator' && gen.kind !== 'eel_generator') || gen.hp <= 0) continue;
    const already = (gen.linkedPowerUids ?? []).filter((uid) =>
      consumers.some((b) => b.uid === uid)
    );
    const candidates = consumers
      .filter((b) => !already.includes(b.uid))
      .map((b) => ({
        uid: b.uid,
        d: Math.abs(b.gx - gen.gx) + Math.abs(b.gz - gen.gz)
      }))
      .sort((a, b) => a.d - b.d);
    const links = [...already];
    for (const c of candidates) {
      if (links.length >= POWER_CONFIG.maxGeneratorLinks) break;
      links.push(c.uid);
    }
    gen.linkedPowerUids = links.slice(0, POWER_CONFIG.maxGeneratorLinks);
  }
}

/** Counts generator links for the facility inspector. */
export function generatorLinkCount(shelter: ShelterState, generatorUid: string): number {
  const gen = shelter.buildings.find((b) => b.uid === generatorUid);
  return Math.min(POWER_CONFIG.maxGeneratorLinks, gen?.linkedPowerUids?.length ?? 0);
}

/** Per-building power output (before the overload multiplier). */
export function generatorOutputs(
  shelter: ShelterState,
  adjacency: AdjacencySnapshot
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of shelter.buildings) {
    if (b.hp <= 0 || (b.constructionSec ?? 0) > 0) continue;
    if (b.kind === 'eel_generator') {
      const spec = BUILDINGS.eel_generator.levels[b.level];
      const base = spec.powerPerSec ?? 0;
      const combo = adjacency.powerMult.get(b.uid) ?? 1;
      out.set(b.uid, base * combo);
      continue;
    }
    if (b.kind !== 'pedal_generator') continue;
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
      (b.kind === 'defense_turret' ||
        b.kind === 'pedal_generator' ||
        b.kind === 'eel_generator') &&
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
  syncGeneratorLinks(shelter);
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
    let saltBurstCount = 0;
    for (const b of shelter.buildings) {
      if (b.kind !== 'salt_rack' || b.hp <= 0 || (b.constructionSec ?? 0) > 0) continue;
      if (Math.abs(b.gx - rod.gx) + Math.abs(b.gz - rod.gz) === 1) {
        b.readyQty = Math.min(10, b.readyQty + 3);
        saltBurstCount += 1;
      }
    }
    pushDefenseEvent(
      shelter.defense,
      'success',
      saltBurstCount > 0
        ? `⚡ 铜丝避雷针接引雷电，电池 +${gain}%！触发【雷暴焦香烤盐】，${saltBurstCount} 座晒盐架瞬间暴产海盐！`
        : `⚡ 铜丝避雷针接引雷电，电池 +${gain}%！避雷针轻微烧蚀。`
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
  const generators = shelter.buildings.filter(
    (b) => (b.kind === 'pedal_generator' || b.kind === 'eel_generator') && b.hp > 0
  );
  if (generators.length === 0) {
    return { ok: false, reason: '没有发电机，无法超载电网' };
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
  const dormCapacity = captiveCapacity(shelter);
  const autoDispatch = shelter.autoDispatch !== false;
  for (const c of captives) {
    c.hunger = Math.max(0, Math.min(100, c.hunger + POWER_CONFIG.captiveHungerPerSec * dt));
    const working = Boolean(c.workKind);
    c.stamina = Math.max(
      0,
      Math.min(
        100,
        (c.stamina ?? 70) +
          (working ? -CAPTIVE_CONFIG.staminaDrainWorkPerSec : CAPTIVE_CONFIG.staminaRegenPerSec) * dt
      )
    );
    // Exhausted workers automatically return to the dormitory to rest.
    if ((c.stamina ?? 100) < 20 && c.workKind) {
      c.assignmentUid = null;
      c.workKind = null;
      c.autoSalvage = false;
      c.morale = Math.max(0, c.morale - 1);
    }
    if (!c.workKind && dormCapacity > 0) {
      const suiteMult = adjacency.hasLuxurySuite ? 1.6 : 1.0;
      c.stamina = Math.min(100, (c.stamina ?? 70) + 0.06 * suiteMult * dt);
      c.morale = Math.min(100, c.morale + 0.05 * suiteMult * dt);
    }
    // Idle captives do not stand around: a fit one rows out to salvage on its own, the rest
    // sleep it off by the dormitory until they are fit again.
    if (
      autoDispatch &&
      !c.workKind &&
      !c.assignmentUid &&
      !c.standby &&
      (c.health ?? 100) > 0 &&
      captiveFitForSalvage(c)
    ) {
      c.workKind = 'salvage';
      c.autoSalvage = true;
      c.salvageProgressSec = 0;
    }
    const hungry = c.hunger > 70;
    let moraleDelta =
      hungry ? -POWER_CONFIG.captiveMoraleHungryDecayPerSec : -POWER_CONFIG.captiveMoraleDecayPerSec;
    if (adjacency.hasMegaphone) moraleDelta += POWER_CONFIG.captiveMoraleMegaphoneAura;
    if (adjacency.hasGoldenToilet) moraleDelta += POWER_CONFIG.captiveMoraleToiletAura;
    c.morale = Math.max(0, Math.min(100, c.morale + moraleDelta * dt));

    if (c.disease) {
      c.diseaseSec = Math.max(0, (c.diseaseSec ?? 0) - dt);
      c.health = Math.max(0, (c.health ?? 100) - 0.12 * dt);
      if (c.diseaseSec <= 0 && Math.random() < 0.3) {
        c.disease = null;
        c.health = Math.min(100, (c.health ?? 50) + 15);
      }
    } else if (Math.random() < CAPTIVE_CONFIG.diseaseChancePerMinute * (dt / 60)) {
      const roll = Math.random();
      c.disease =
        c.hunger > 65 ? (roll < 0.45 ? 'gastro' : roll < 0.75 ? 'flu' : 'scurvy') : roll < 0.5 ? 'flu' : roll < 0.8 ? 'gastro' : 'scurvy';
      c.diseaseSec = CAPTIVE_CONFIG.diseaseDurationSec;
    }

    if ((c.health ?? 100) <= 0) continue;

    if (c.workKind === 'salvage') {
      c.salvageProgressSec = (c.salvageProgressSec ?? 0) + dt * captiveEfficiency(c, 'salvage');
      if ((c.salvageProgressSec ?? 0) >= CAPTIVE_CONFIG.salvageIntervalSec) {
        c.salvageProgressSec = 0;
        const intel = c.intelligence ?? 50;
        const qty = Math.max(
          1,
          Math.round(CAPTIVE_CONFIG.salvageBaseYield + intel / 55 + (c.specialty === 'exploration' ? 1 : 0))
        );
        const loot = ['driftwood', 'polymer_scrap', 'scrap_alloy', 'raw_fish'][
          Math.floor(Math.random() * 4)
        ] as ItemId;
        addItemToUnlimitedStacks(shelter.storage, loot, qty);
        const deathChance =
          (c.autoSalvage
            ? CAPTIVE_CONFIG.autoSalvageDeathChance
            : CAPTIVE_CONFIG.salvageDeathChance) +
          (c.disease ? 0.02 : 0) +
          (c.hunger > 70 ? 0.02 : 0) +
          ((c.health ?? 100) < 40 ? 0.02 : 0);
        if (Math.random() < deathChance) {
          c.health = 0;
          pushDefenseEvent(shelter.defense!, 'danger', `☠ 俘虏 ${c.name} 在打捞中落水身亡。`);
        }
      }
    }

    if (c.workKind === 'auto_harvest') {
      c.salvageProgressSec = (c.salvageProgressSec ?? 0) + dt * captiveEfficiency(c, 'auto_harvest');
      if ((c.salvageProgressSec ?? 0) >= 12) {
        c.salvageProgressSec = 0;
        const excludeKinds: BuildingKind[] = shelter.tutorial?.completed ? [] : ['water_purifier'];
        harvestShelterProduction(shelter, adjacency, Math.random, { excludeKinds });
      }
    }

    if (c.workKind === 'maintenance') {
      c.salvageProgressSec = (c.salvageProgressSec ?? 0) + dt * captiveEfficiency(c, 'maintenance');
      if ((c.salvageProgressSec ?? 0) >= 8) {
        c.salvageProgressSec = 0;
        if (shelter.power?.fires?.length) {
          const [fire] = shelter.power.fires.splice(0, 1);
          const burned = buildingByUid(shelter, fire.uid);
          if (burned && burned.hp > 0) {
            burned.hp = Math.min(
              burned.maxHp,
              burned.hp + Math.round(burned.maxHp * POWER_CONFIG.extinguishRepairPct)
            );
          }
          if (shelter.defense) {
            pushDefenseEvent(shelter.defense, 'info', `🔧 损管俘虏 ${c.name} 扑灭了设备火情并抢修耐久！`);
          }
        } else {
          let lowestTarget: { ratio: number; heal: () => void } | null = null;
          for (const w of shelter.walls ?? []) {
            if (w.hp <= 0 || w.hp >= w.maxHp) continue;
            const ratio = w.hp / Math.max(1, w.maxHp);
            if (!lowestTarget || ratio < lowestTarget.ratio) {
              lowestTarget = { ratio, heal: () => { w.hp = Math.min(w.maxHp, w.hp + 15); } };
            }
          }
          for (const b of shelter.buildings) {
            if (b.hp <= 0 || b.hp >= b.maxHp) continue;
            const ratio = b.hp / Math.max(1, b.maxHp);
            if (!lowestTarget || ratio < lowestTarget.ratio) {
              lowestTarget = { ratio, heal: () => { b.hp = Math.min(b.maxHp, b.hp + 15); } };
            }
          }
          for (const t of shelter.tiles) {
            if (t.hp <= 0 || t.hp >= t.maxHp) continue;
            const ratio = t.hp / Math.max(1, t.maxHp);
            if (!lowestTarget || ratio < lowestTarget.ratio) {
              lowestTarget = { ratio, heal: () => { t.hp = Math.min(t.maxHp, t.hp + 15); } };
            }
          }
          lowestTarget?.heal();
        }
      }
    }

    if (c.assignmentUid) {
      const b = buildingByUid(shelter, c.assignmentUid);
      const kindOk =
        b &&
        b.hp > 0 &&
        ((c.workKind === 'pedal_generator' && b.kind === 'pedal_generator') ||
          (c.workKind === 'water_purifier' && b.kind === 'water_purifier') ||
          (c.workKind === 'turret_gunner' && b.kind === 'defense_turret') ||
          (c.workKind === 'construction' && (b.constructionSec ?? 0) > 0));
      if (!kindOk) {
        c.assignmentUid = null;
        c.workKind = null;
        c.autoSalvage = false;
      }
    }
  }
  // A captive with zero health is removed after the cycle and announced.
  for (let i = captives.length - 1; i >= 0; i--) {
    if ((captives[i].health ?? 100) > 0) continue;
    const [dead] = captives.splice(i, 1);
    if (shelter.defense) {
      pushDefenseEvent(shelter.defense, 'danger', `☠ 俘虏 ${dead.name} 因疾病/过劳死亡。`);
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
  if (b.kind !== 'pedal_generator' && b.kind !== 'water_purifier' && b.kind !== 'defense_turret') {
    return { ok: false, reason: '只有脚踏发电机、集露净水器或防御炮台可以安排俘虏驻守' };
  }
  const occupied = (shelter.captives ?? []).find(
    (c) => c.uid !== captiveUid && c.assignmentUid === buildingUid
  );
  if (occupied) return { ok: false, reason: '该设施已经有俘虏在干活了' };
  captive.assignmentUid = b.uid;
  captive.workKind = b.kind === 'defense_turret' ? 'turret_gunner' : (b.kind as CaptiveWorkKind);
  captive.autoSalvage = false;
  captive.standby = false;
  return { ok: true, workKind: captive.workKind };
}

export function unassignCaptive(shelter: ShelterState, captiveUid: string): { ok: boolean; reason?: string } {
  const captive = captiveByUid(shelter, captiveUid);
  if (!captive) return { ok: false, reason: '未找到该俘虏' };
  captive.assignmentUid = null;
  captive.workKind = null;
  captive.autoSalvage = false;
  // An explicit standby order is a player decision: auto-dispatch must not override it.
  captive.standby = true;
  return { ok: true };
}

/** Clears a player standby order so the captive is idle again (auto-dispatch may pick it up). */
export function releaseCaptiveStandby(
  shelter: ShelterState,
  captiveUid: string
): { ok: boolean; reason?: string } {
  const captive = captiveByUid(shelter, captiveUid);
  if (!captive) return { ok: false, reason: '未找到该俘虏' };
  captive.standby = false;
  return { ok: true };
}

/** Switches idle self-dispatch on or off for the whole raft. */
export function setAutoDispatch(
  shelter: ShelterState,
  enabled: boolean
): { ok: boolean; enabled: boolean } {
  shelter.autoDispatch = enabled;
  return { ok: true, enabled };
}

/** An idle captive is fit to set out when it is rested, fed, healthy and not sick. */
export function captiveFitForSalvage(captive: CaptiveState): boolean {
  if (captive.disease) return false;
  if ((captive.stamina ?? 70) < CAPTIVE_CONFIG.autoDispatchMinStamina) return false;
  if (captive.hunger > CAPTIVE_CONFIG.autoDispatchMaxHunger) return false;
  if ((captive.health ?? 100) < CAPTIVE_CONFIG.autoDispatchMinHealth) return false;
  return true;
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
    gender: Math.random() < 0.5 ? 'female' : 'male',
    tier,
    morale: 58,
    hunger: 32,
    stamina: 45 + Math.round(Math.random() * 50),
    intelligence: 20 + Math.round(Math.random() * 75),
    specialty: (['defense', 'construction', 'exploration', 'technology'] as const)[
      Math.floor(Math.random() * 4)
    ],
    health: 100,
    disease: null,
    diseaseSec: 0,
    assignmentUid: null,
    workKind: null,
    salvageProgressSec: 0,
    capturedAtSec: shelter.worldTimeSec
  };
  shelter.captives.push(captive);
  return { ok: true, captive };
}

