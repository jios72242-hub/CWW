/**
 * M7 Numerical Balance Monte Carlo Verification Tool (`npm run balance:sim`).
 * Samples thousands of positions by return-beacon distance band and prints
 * expected loot density, average item value, and survival balance checks.
 */
import { ITEMS } from '../config/items.ts';
import { LOOT_BANDS, evaluateDistanceLootBand, SEA_MAP_CONFIG } from '../config/lootTables.ts';
import { PIRATE_TIERS } from '../config/threatsAndWeather.ts';
import { DIVING_CONFIG, SURVIVAL_CONFIG, TIME_CONFIG } from '../config/timeAndSurvival.ts';
import { SeededRng } from '../rng.ts';
import type { LootBandId } from '../types.ts';

function runBalanceSimulation(): void {
  const rng = new SeededRng(20261128);
  const beacons = [
    { x: 220, z: 0 },
    { x: -220, z: 0 },
    { x: 0, z: 220 }
  ];

  const stats: Record<LootBandId, { samples: number; spawns: number; totalValue: number; rareCount: number }> = {
    0: { samples: 0, spawns: 0, totalValue: 0, rareCount: 0 },
    1: { samples: 0, spawns: 0, totalValue: 0, rareCount: 0 },
    2: { samples: 0, spawns: 0, totalValue: 0, rareCount: 0 },
    3: { samples: 0, spawns: 0, totalValue: 0, rareCount: 0 }
  };

  for (let i = 0; i < 6000; i++) {
    const x = rng.range(-SEA_MAP_CONFIG.halfSize + 10, SEA_MAP_CONFIG.halfSize - 10);
    const z = rng.range(-SEA_MAP_CONFIG.halfSize + 10, SEA_MAP_CONFIG.halfSize - 10);
    const ev = evaluateDistanceLootBand(x, z, beacons);
    const st = stats[ev.band];
    st.samples++;
    if (rng.next() <= ev.config.densityProb) {
      st.spawns++;
      const entry = rng.pickWeighted(ev.config.entries);
      const qty = rng.int(entry.minQty, entry.maxQty);
      const def = ITEMS[entry.itemId];
      st.totalValue += def.value * qty;
      if (def.rarity === 'rare' || def.rarity === 'epic') {
        st.rareCount++;
      }
    }
  }

  console.log('=== 《海上翻身》距离-物资收益 Monte Carlo 校验 ===');
  for (const band of [0, 1, 2, 3] as LootBandId[]) {
    const st = stats[band];
    const spawnRate = st.samples > 0 ? st.spawns / st.samples : 0;
    const avgValPerSample = st.samples > 0 ? st.totalValue / st.samples : 0;
    const rareShare = st.spawns > 0 ? st.rareCount / st.spawns : 0;
    console.log(
      `Band ${band} (${LOOT_BANDS[band].name}): 样本=${st.samples}, 刷新率=${(spawnRate * 100).toFixed(1)}%, 单点期望价值=${avgValPerSample.toFixed(2)}, 稀有/史诗占比=${(rareShare * 100).toFixed(1)}%`
    );
  }

  const gameMinPerRaid = (TIME_CONFIG.raidDurationSec * TIME_CONFIG.gameSecondsPerRealSecond) / 60;
  const maxThirstLoss = gameMinPerRaid * SURVIVAL_CONFIG.thirstDecayPerGameMin * SURVIVAL_CONFIG.seaActivityDrainMult;
  const lv1DeepDiveSec = DIVING_CONFIG.oxygenMaxByLevel[1] / (DIVING_CONFIG.baseOxygenDrainPerSec + 25 * DIVING_CONFIG.depthDrainPerMeterPerSec);
  const lv3DeepDiveSec =
    DIVING_CONFIG.oxygenMaxByLevel[3] /
    ((DIVING_CONFIG.baseOxygenDrainPerSec + 25 * DIVING_CONFIG.depthDrainPerMeterPerSec) *
      DIVING_CONFIG.oxygenDrainReductionByLevel[3]);
  console.log(
    `\n=== 生存与海盗数值快照 ===\n8分钟满局累计口渴消耗: ${maxThirstLoss.toFixed(1)} (初始携带2袋净水可补 +84)\n25米深潜最长闭气: Lv1=${lv1DeepDiveSec.toFixed(1)}s, Lv3=${lv3DeepDiveSec.toFixed(1)}s\n海盗T1/T2/T3血量: ${PIRATE_TIERS[1].maxHp}/${PIRATE_TIERS[2].maxHp}/${PIRATE_TIERS[3].maxHp}`
  );
}

runBalanceSimulation();
