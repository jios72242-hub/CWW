/** Island power grid + captive labour tuning for the P0 gameplay upgrade. */
export const POWER_CONFIG = {
  maxCharge: 100,
  /** The 150% overload switch multiplies generator output by this. */
  overloadGeneratorMult: 1.5,
  /** Turret cooldown is divided by this while overloaded. */
  overloadTurretRateMult: 1.5,
  /** Turret damage is multiplied by this while overloaded. */
  overloadTurretDamageMult: 1.5,
  /** Charge consumed per overloaded turret shot. */
  overloadChargePerShot: 6,
  /** The switch refuses to engage below this charge. */
  overloadMinCharge: 8,
  /** Each generator can wire at most this many powered facilities. */
  maxGeneratorLinks: 3,
  /** A powered facility catches fire this often while overloaded. */
  overloadFireIntervalSec: 5,
  /** Fire damage as a share of the building's max HP per second. */
  fireDamagePerSecPct: 0.02,
  /** Fires burn out on their own after this long (players can extinguish much faster). */
  fireAutoExtinguishSec: 30,
  /** Repair/hose action restores this share of max HP when extinguishing. */
  extinguishRepairPct: 0.05,
  /** 铜丝避雷针: storm lightning cadence and battery payload. */
  lightningIntervalSec: 13,
  lightningChargeByRodLevel: { 1: 80, 2: 100, 3: 120 } as Record<1 | 2 | 3, number>,
  lightningRodHpLoss: 6,
  /** No rod: the bolt scorches a random facility. */
  lightningNoRodDamage: 14,

  captiveHungerPerSec: 0.32,
  captiveMoraleDecayPerSec: 0.07,
  captiveMoraleHungryDecayPerSec: 0.32,
  captiveMoraleMegaphoneAura: 0.08,
  captiveMoraleToiletAura: 0.05,
  captiveFeedMorale: 35,
  captiveFeedHunger: -45,
  captiveDefectMorale: 20,
  /** Work efficiency when starving. */
  captiveHungryEfficiency: 0.5,
  /** Work efficiency when morale is miserable. */
  captiveLowMoraleEfficiency: 0.55,
  /** Capacity is keyed by the best respawn beacon level (1/2/3). */
  captiveCapacityByBeaconLevel: { 1: 1, 2: 3, 3: 5 } as Record<1 | 2 | 3, number>,
  captiveCapacityByDormLevel: { 1: 2, 2: 4, 3: 6 } as Record<1 | 2 | 3, number>
} as const;

/** Food the captives accept, cheapest first. */
export const CAPTIVE_FEED_ITEMS = ['sea_greens', 'dried_fish', 'raw_fish', 'salted_fish', 'glow_fish'] as const;

/** Captive labour, disease and salvage tuning. */
export const CAPTIVE_CONFIG = {
  salvageIntervalSec: 42,
  salvageBaseYield: 1,
  /** Per salvage cycle, modified by health / disease / hunger. */
  salvageDeathChance: 0.028,
  /** A self-dispatched trip is safer than an ordered one, but the sea still takes its share. */
  autoSalvageDeathChance: 0.012,
  /** Idle captives only set out when they are this rested, fed and healthy. */
  autoDispatchMinStamina: 55,
  autoDispatchMaxHunger: 80,
  autoDispatchMinHealth: 40,
  /** Each captive on salvage slightly raises extraction failure. */
  extractionFailPerSalvager: 0.035,
  extractionFailMax: 0.32,
  diseaseChancePerMinute: 0.012,
  diseaseDurationSec: 180,
  staminaDrainWorkPerSec: 0.025,
  staminaRegenPerSec: 0.035,
  buildBaseSec: 4,
  buildCostSec: 0.55,
  specialtyEfficiency: {
    defense: 1.0,
    construction: 1.0,
    exploration: 1.0,
    technology: 1.0
  } as Record<'defense' | 'construction' | 'exploration' | 'technology', number>,
  specialtyWorkBonus: {
    defense: { defense: 1.45, turret_gunner: 1.45 },
    construction: { construction: 1.5, maintenance: 1.4, auto_harvest: 1.35 },
    exploration: { salvage: 1.55, exploration: 1.4, auto_harvest: 1.2 },
    technology: { technology: 1.45, water_purifier: 1.3, pedal_generator: 1.25 }
  } as Record<string, Record<string, number>>
} as const;

export const CAPTIVE_DISEASE_LABELS: Record<'flu' | 'gastro' | 'scurvy', string> = {
  flu: '流感',
  gastro: '肠胃病',
  scurvy: '坏血症'
};

export const CAPTIVE_SPECIALTY_LABELS: Record<
  'defense' | 'construction' | 'exploration' | 'technology',
  string
> = {
  defense: '防御',
  construction: '建设',
  exploration: '探索',
  technology: '科技'
};
