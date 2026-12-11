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
  sky: [0.07, 0.1, 0.24],
  sun: [0.55, 0.66, 1.0],
  sunIntensity: 0.55,
  hemiSky: [0.3, 0.38, 0.7],
  hemiGround: [0.05, 0.1, 0.22],
  hemiIntensity: 0.7,
  waterTint: [0.55, 0.62, 0.95],
  skyTop: [0.03, 0.05, 0.16],
  skyHorizon: [0.1, 0.14, 0.32],
  night: 1,
  warmth: -1
};

const DAWN: DayKey = {
  phase: 0.23,
  sky: [0.88, 0.68, 0.46],
  sun: [1.0, 0.8, 0.52],
  sunIntensity: 1.05,
  hemiSky: [1.0, 0.86, 0.68],
  hemiGround: [0.3, 0.26, 0.22],
  hemiIntensity: 0.86,
  waterTint: [1.1, 0.98, 0.84],
  skyTop: [0.42, 0.5, 0.62],
  skyHorizon: [0.98, 0.76, 0.52],
  night: 0.35,
  warmth: 1
};

const NOON: DayKey = {
  phase: 0.5,
  sky: [0.56, 0.72, 0.74],
  sun: [1.0, 0.98, 0.92],
  sunIntensity: 1.38,
  hemiSky: [0.93, 0.99, 1.0],
  hemiGround: [0.06, 0.45, 0.56],
  hemiIntensity: 0.98,
  waterTint: [0.94, 1.0, 1.06],
  skyTop: [0.42, 0.65, 0.71],
  skyHorizon: [0.83, 0.89, 0.87],
  night: 0,
  warmth: 0
};

const DUSK: DayKey = {
  phase: 0.77,
  sky: [0.82, 0.5, 0.33],
  sun: [1.0, 0.6, 0.34],
  sunIntensity: 0.92,
  hemiSky: [1.0, 0.72, 0.52],
  hemiGround: [0.26, 0.18, 0.22],
  hemiIntensity: 0.8,
  waterTint: [1.12, 0.92, 0.76],
  skyTop: [0.36, 0.3, 0.48],
  skyHorizon: [0.98, 0.58, 0.36],
  night: 0.45,
  warmth: 1
};

const DAY_KEYS: readonly DayKey[] = [NIGHT, DAWN, NOON, DUSK, { ...NIGHT, phase: 1 }];

const STORM_SKY: Rgb = [0.33, 0.42, 0.46];
const STORM_TINT: Rgb = [0.85, 0.9, 0.95];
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
    // Storms flatten the palette toward grey-teal and dim the sun.
    tmpStorm.setRGB(STORM_SKY[0], STORM_SKY[1], STORM_SKY[2]);
    out.sky.lerp(tmpStorm, s * 0.55);
    out.skyTop.lerp(tmpStorm, s * 0.5);
    out.skyHorizon.lerp(tmpStorm, s * 0.5);
    tmpStorm.setRGB(STORM_TINT[0], STORM_TINT[1], STORM_TINT[2]);
    out.waterTint.lerp(tmpStorm, s * 0.5);
  }
  return out;
}
