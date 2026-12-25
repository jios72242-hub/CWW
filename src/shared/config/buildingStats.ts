import { BUILDINGS, buildingStockCap } from './buildings.ts';
import { CRAB_BINS, CRAB_FINDS, CRAB_STATION_LIMIT, SPONGE_BOOST } from './ecology.ts';
import { OTTER_HEAL, OTTER_LIMIT, OTTER_WOOD_KEPT, OTTER_WORK, SHRIMP, SHRIMP_LIMIT, shrimpWaveReach } from './guard.ts';
import { ITEMS } from './items.ts';
import { POWER_CONFIG } from './power.ts';
import { SHELTER_DEFENSE_CONFIG } from './shelterDefense.ts';
import type { BuildingKind } from '../types.ts';

export interface BuildingStatLine {
  label: string;
  value: string;
}

/**
 * Player-facing numeric progression for a facility level. Used by the build drawer so an
 * upgrade always shows exactly which numbers go up (production, storage, defence, repair).
 */
export function getBuildingStatLines(kind: BuildingKind, level: 1 | 2 | 3): BuildingStatLine[] {
  const def = BUILDINGS[kind];
  const spec = def.levels[level];
  const lines: BuildingStatLine[] = [{ label: '耐久', value: `${spec.maxHp}` }];
  if (spec.productionIntervalSec && spec.outputQty) {
    lines.push({
      label: '产出',
      value: `${spec.outputQty}件/${spec.productionIntervalSec}s`
    });
  }
  if (spec.storageBonusSlots) {
    lines.push({ label: '仓库', value: `+${spec.storageBonusSlots}格` });
  }
  if (kind === 'respawn_beacon') {
    lines.push({ label: '归航加速', value: `+${Math.round((level - 1) * 20)}%` });
  } else if (kind === 'camp_core') {
    lines.push({ label: '营地', value: '大本营升级 · 进屋睡觉回体力' }, { label: '加持', value: '每级生产+8% / 人口+1' });
  } else if (kind === 'dormitory') {
    lines.push({ label: '居住', value: `+${level * 2}人` }, { label: '休息', value: '低体力俘虏自动回屋' });
  } else if (kind === 'sea_purifier') {
    lines.push({ label: '水电连线', value: '通电+45% · 供水+30%' });
  } else if (kind === 'eel_generator') {
    lines.push(
      { label: '稳定发电', value: `${spec.powerPerSec ?? 0}/s` },
      { label: '接电加持', value: '用电+45% / 炮台+15%' },
      { label: '连线上限', value: `${POWER_CONFIG.maxGeneratorLinks}台` }
    );
  } else if (kind === 'gear_bench') {
    lines.push({ label: '修理量', value: `+${50 + (level - 1) * 15}` });
  } else if (kind === 'defense_turret') {
    const range = SHELTER_DEFENSE_CONFIG.turretRangeBase + (level - 1) * SHELTER_DEFENSE_CONFIG.turretRangePerLevel;
    const dmg = SHELTER_DEFENSE_CONFIG.turretDamageBase + (level - 1) * SHELTER_DEFENSE_CONFIG.turretDamagePerLevel;
    lines.push({ label: '射程', value: `${range}m` }, { label: '伤害', value: `${dmg}` });
    const pct = (mult: number) => `${Math.round(mult * 100)}%`;
    if (level >= 3) {
      lines.push({
        label: '连锁闪电',
        value: `跳${SHELTER_DEFENSE_CONFIG.turretChainJumps}次 / 每跳${pct(SHELTER_DEFENSE_CONFIG.turretChainMult)}`
      });
    } else if (level === 2) {
      lines.push({ label: '吹退贯穿', value: `后方${pct(SHELTER_DEFENSE_CONFIG.turretGustPierceMult)}伤害` });
    } else {
      lines.push({
        label: '落点溅射',
        value: `${SHELTER_DEFENSE_CONFIG.turretSplashRadius}m / ${pct(SHELTER_DEFENSE_CONFIG.turretSplashMult)}`
      });
    }
  } else if (kind === 'pedal_generator') {
    lines.push(
      { label: '空转发电', value: `${spec.powerPerSec ?? 0}/s` },
      { label: '俘虏发电', value: `+${spec.captivePowerBonus ?? 0}/s` },
      { label: '连线上限', value: `${POWER_CONFIG.maxGeneratorLinks}台` }
    );
  } else if (kind === 'fish_farm') {
    lines.push({ label: '变异富氧', value: '相邻造氧机 35%' });
  } else if (kind === 'puffer_oxygen') {
    lines.push({ label: '变异富氧', value: '相邻养鱼区 35%' });
  } else if (kind === 'golden_toilet') {
    lines.push({ label: '有机肥力', value: '相邻菜圃 +100%' });
  } else if (kind === 'megaphone') {
    lines.push({ label: '动感单车', value: '相邻发电机 +30%' });
  } else if (kind === 'lightning_rod') {
    lines.push({
      label: '接引闪电',
      value: `电池+${POWER_CONFIG.lightningChargeByRodLevel[level]}`
    });
  } else if (kind === 'wok_radar') {
    lines.push({ label: '雷达', value: '海雾显示海盗方向' });
  } else if (kind === 'jellyfish_lamp') {
    lines.push({ label: '夜间', value: '照亮脚下甲板' });
  } else if (kind === 'sponge_filter') {
    lines.push(
      { label: '相邻净水', value: `+${Math.round(SPONGE_BOOST[level] * 100)}%` },
      { label: '淤泥箱', value: `${buildingStockCap(kind, level)}件` }
    );
  } else if (kind === 'crab_salvage') {
    const finds = CRAB_BINS.filter((_, i) => CRAB_FINDS[level][i] > 0).map((id) => ITEMS[id].name);
    lines.push(
      { label: '捞到', value: finds.join('/') },
      { label: '存放', value: `${buildingStockCap(kind, level)}件` },
      { label: '每筏上限', value: `${CRAB_STATION_LIMIT}座` }
    );
  } else if (kind === 'oyster_farm') {
    lines.push({ label: '存放', value: `${buildingStockCap(kind, level)}颗珍珠` });
  } else if (kind === 'otter_repair') {
    const { jobSec, workers } = OTTER_WORK[level];
    lines.push(
      { label: '修补', value: `${jobSec}s +${OTTER_HEAL}耐久${workers > 1 ? ` ×${workers}处` : ''}` },
      { label: '用料', value: `浮木板×1，留${OTTER_WOOD_KEPT}块不动` },
      { label: '每筏上限', value: `${OTTER_LIMIT}座` }
    );
  } else if (kind === 'snap_cannon') {
    const s = SHRIMP[level];
    lines.push(
      { label: '冲击波', value: `${s.everySec}s一发，推开${s.push}m，伤害${s.damage}` },
      { label: '射程', value: `${s.range}m` },
      { label: '减浪', value: `前方${shrimpWaveReach(level) * 2 + 1}格 -${Math.round(s.waveCut * 100)}%` },
      { label: '每筏上限', value: `${SHRIMP_LIMIT}座` }
    );
  }
  return lines;
}

export function formatBuildingStats(kind: BuildingKind, level: 1 | 2 | 3): string {
  return getBuildingStatLines(kind, level)
    .map((s) => `${s.label}${s.value}`)
    .join(' · ');
}
