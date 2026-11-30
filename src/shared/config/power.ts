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
  captiveCapacityByBeaconLevel: { 1: 1, 2: 3, 3: 5 } as Record<1 | 2 | 3, number>
} as const;

/** Food the captives accept, cheapest first. */
export const CAPTIVE_FEED_ITEMS = ['sea_greens', 'dried_fish', 'raw_fish', 'salted_fish', 'glow_fish'] as const;
