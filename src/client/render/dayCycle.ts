import * as THREE from 'three';
import { TIME_CONFIG, evaluateDaylight } from '../../shared/config/timeAndSurvival.ts';

/**
 * Colour temperature of the in-game day: warm gold at dawn, bright cyan at noon, amber at dusk
 * and indigo at night. The simulation only exposes a scalar `daylight`, which cannot tell dawn
 * from dusk, so the renderer derives the phase from the world clock and blends key frames.
 */
export interface DayCycleSample {
  /** 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset. */
  phase: number;
  daylight: number;
  /** 0 at full day, 1 in deep night (drives lantern spill and night water). */
  night: number;
  /** -1 cold night, +1 warm dawn/dusk, 0 neutral noon. */
  warmth: number;
  /** Background + fog colour. */
  sky: THREE.Color;
  sun: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  /** Multiplier applied to the ocean colour. */
  waterTint: THREE.Color;
  skyTop: THREE.Color;
  skyHorizon: THREE.Color;
}

type Rgb = readonly [number, number, number];

interface DayKey {
  phase: number;
  sky: Rgb;
  sun: Rgb;
  sunIntensity: number;
  hemiSky: Rgb;
  hemiGround: Rgb;
  hemiIntensity: number;
  waterTint: Rgb;
  skyTop: Rgb;
  skyHorizon: Rgb;
  night: number;
  warmth: number;
}

const NIGHT: DayKey = {
  phase: 0,
  sky: [0.09, 0.12, 0.21],
  sun: [0.58, 0.68, 0.96],
  sunIntensity: 0.52,
  hemiSky: [0.32, 0.4, 0.66],
  hemiGround: [0.05, 0.09, 0.18],
  hemiIntensity: 0.68,
  waterTint: [0.62, 0.72, 0.96],
  skyTop: [0.05, 0.08, 0.16],
  skyHorizon: [0.15, 0.19, 0.29],
  night: 1,
  warmth: -1
};

const DAWN: DayKey = {
  phase: 0.23,
  sky: [0.91, 0.73, 0.53],
  sun: [1.0, 0.84, 0.58],
  sunIntensity: 1.05,
  hemiSky: [1.0, 0.86, 0.68],
  hemiGround: [0.24, 0.24, 0.24],
  hemiIntensity: 0.86,
  waterTint: [1.06, 0.97, 0.86],
  skyTop: [0.52, 0.54, 0.66],
  skyHorizon: [0.97, 0.79, 0.56],
  night: 0.28,
  warmth: 1
};

const NOON: DayKey = {
  phase: 0.5,
  sky: [0.58, 0.76, 0.82],
  sun: [1.0, 0.98, 0.92],
  sunIntensity: 1.38,
  hemiSky: [0.93, 0.99, 1.0],
  hemiGround: [0.06, 0.45, 0.56],
  hemiIntensity: 0.98,
  waterTint: [0.94, 1.0, 1.05],
  skyTop: [0.34, 0.58, 0.74],
  skyHorizon: [0.8, 0.9, 0.92],
  night: 0,
  warmth: 0
};

const DUSK: DayKey = {
  phase: 0.77,
  sky: [0.86, 0.66, 0.48],
  sun: [1.0, 0.76, 0.46],
  sunIntensity: 1.02,
  hemiSky: [0.98, 0.78, 0.58],
  hemiGround: [0.18, 0.24, 0.3],
  hemiIntensity: 0.84,
  waterTint: [1.04, 0.96, 0.88],
  skyTop: [0.62, 0.52, 0.56],
  skyHorizon: [0.95, 0.74, 0.52],
  night: 0.32,
  warmth: 1
};

const TWILIGHT: DayKey = {
  phase: 0.87,
  sky: [0.46, 0.39, 0.42],
  sun: [0.95, 0.62, 0.38],
  sunIntensity: 0.68,
  hemiSky: [0.58, 0.52, 0.58],
  hemiGround: [0.09, 0.14, 0.2],
  hemiIntensity: 0.72,
  waterTint: [0.86, 0.84, 0.88],
  skyTop: [0.22, 0.22, 0.32],
  skyHorizon: [0.66, 0.48, 0.38],
  night: 0.72,
  warmth: 0.35
};

const DAY_KEYS: readonly DayKey[] = [NIGHT, DAWN, NOON, DUSK, TWILIGHT, { ...NIGHT, phase: 1 }];

const STORM_SKY: Rgb = [0.22, 0.26, 0.33];
const STORM_SKY_TOP: Rgb = [0.13, 0.16, 0.23];
const STORM_SKY_HORIZON: Rgb = [0.28, 0.32, 0.39];
const STORM_TINT: Rgb = [0.78, 0.84, 0.92];
const tmpStorm = new THREE.Color();

export function createDayCycleSample(): DayCycleSample {
  return {
    phase: 0,
    daylight: 1,
    night: 0,
    warmth: 0,
    sky: new THREE.Color(),
    sun: new THREE.Color(),
    sunIntensity: 1,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color(),
    hemiIntensity: 1,
    waterTint: new THREE.Color(1, 1, 1),
    skyTop: new THREE.Color(),
    skyHorizon: new THREE.Color()
  };
}

/** Position in the in-game day, 0..1, repeating every `TIME_CONFIG.dayLengthGameSeconds`. */
export function dayPhase(worldTimeSec: number): number {
  const len = TIME_CONFIG.dayLengthGameSeconds;
  return (((worldTimeSec % len) + len) % len) / len;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function setLerp(target: THREE.Color, a: Rgb, b: Rgb, t: number): void {
  target.setRGB(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t));
}

/** Fills `out` (no allocation) with the lighting of `worldTimeSec`, pulled toward storm grey. */
export function sampleDayCycle(worldTimeSec: number, storm: number, out: DayCycleSample): DayCycleSample {
  const phase = dayPhase(worldTimeSec);
  let i = 0;
  while (i < DAY_KEYS.length - 2 && phase > DAY_KEYS[i + 1].phase) i++;
  const a = DAY_KEYS[i];
  const b = DAY_KEYS[i + 1];
  const span = b.phase - a.phase;
  const raw = span > 0 ? (phase - a.phase) / span : 0;
  const t = raw * raw * (3 - 2 * raw);
  const s = THREE.MathUtils.clamp(storm, 0, 1);

  out.phase = phase;
  out.daylight = evaluateDaylight(worldTimeSec);
  out.night = lerp(a.night, b.night, t);
  out.warmth = lerp(a.warmth, b.warmth, t);
  setLerp(out.sky, a.sky, b.sky, t);
  setLerp(out.sun, a.sun, b.sun, t);
  out.sunIntensity = lerp(a.sunIntensity, b.sunIntensity, t) * (1 - s * 0.4);
  setLerp(out.hemiSky, a.hemiSky, b.hemiSky, t);
  setLerp(out.hemiGround, a.hemiGround, b.hemiGround, t);
  out.hemiIntensity = lerp(a.hemiIntensity, b.hemiIntensity, t);
  setLerp(out.waterTint, a.waterTint, b.waterTint, t);
  setLerp(out.skyTop, a.skyTop, b.skyTop, t);
  setLerp(out.skyHorizon, a.skyHorizon, b.skyHorizon, t);

  if (s > 0) {
    // Storms flatten the palette toward charcoal-slate and dim the sun.
    tmpStorm.setRGB(STORM_SKY[0], STORM_SKY[1], STORM_SKY[2]);
    out.sky.lerp(tmpStorm, s * 0.68);
    tmpStorm.setRGB(STORM_SKY_TOP[0], STORM_SKY_TOP[1], STORM_SKY_TOP[2]);
    out.skyTop.lerp(tmpStorm, s * 0.68);
    tmpStorm.setRGB(STORM_SKY_HORIZON[0], STORM_SKY_HORIZON[1], STORM_SKY_HORIZON[2]);
    out.skyHorizon.lerp(tmpStorm, s * 0.68);
    tmpStorm.setRGB(STORM_TINT[0], STORM_TINT[1], STORM_TINT[2]);
    out.waterTint.lerp(tmpStorm, s * 0.55);
  }
  return out;
}
