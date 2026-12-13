import { afterEach, describe, expect, it, vi } from 'vitest';
import { BGM_DURATION_SEC } from '../src/client/audio/bgmPlayer.ts';
import { createDayCycleSample, dayPhase, sampleDayCycle } from '../src/client/render/dayCycle.ts';
import { classifyEnemyHit, classifyFishHit } from '../src/client/render/damageFeedback.ts';
import { hapticsSupported, isHapticsEnabled, setHapticsEnabled, vibrate } from '../src/client/ui/haptics.ts';
import { STORM_CONFIG } from '../src/shared/config/threatsAndWeather.ts';
import { TIME_CONFIG } from '../src/shared/config/timeAndSurvival.ts';

const at = (phase: number): number => phase * TIME_CONFIG.dayLengthGameSeconds;

describe('day cycle colour temperature (P2)', () => {
  it('maps the world clock to a 0..1 phase that repeats every in-game day', () => {
    expect(dayPhase(0)).toBeCloseTo(0, 6);
    expect(dayPhase(at(0.5))).toBeCloseTo(0.5, 6);
    expect(dayPhase(at(1.25))).toBeCloseTo(0.25, 6);
  });

  it('is warm gold at dawn, bright cyan at noon, amber at dusk and indigo at night', () => {
    const dawn = sampleDayCycle(at(0.23), 0, createDayCycleSample());
    const noon = sampleDayCycle(at(0.5), 0, createDayCycleSample());
    const dusk = sampleDayCycle(at(0.77), 0, createDayCycleSample());
    const night = sampleDayCycle(at(0), 0, createDayCycleSample());

    expect(dawn.sky.r).toBeGreaterThan(dawn.sky.b);
    expect(dawn.warmth).toBeGreaterThan(0.9);

    expect(noon.sky.b).toBeGreaterThanOrEqual(noon.sky.r);
    expect(noon.night).toBeCloseTo(0, 5);
    expect(noon.sunIntensity).toBeGreaterThan(dawn.sunIntensity);
    expect(noon.sunIntensity).toBeGreaterThan(night.sunIntensity);

    expect(dusk.sky.r).toBeGreaterThan(dusk.sky.g);
    expect(dusk.sky.g).toBeGreaterThan(dusk.sky.b);

    expect(night.sky.b).toBeGreaterThan(night.sky.r);
    expect(night.night).toBeCloseTo(1, 5);
    expect(night.sunIntensity).toBeLessThan(0.7);
    expect(night.waterTint.b).toBeGreaterThan(night.waterTint.r);
  });

  it('pulls the palette toward a flat storm grey and dims the sun', () => {
    const clear = sampleDayCycle(at(0.5), 0, createDayCycleSample());
    const storm = sampleDayCycle(at(0.5), 1, createDayCycleSample());
    expect(storm.sunIntensity).toBeLessThan(clear.sunIntensity);
    expect(storm.sky.r).toBeLessThan(clear.sky.r);
  });

  it('fills the sample in place so the render loop allocates nothing', () => {
    const out = createDayCycleSample();
    expect(sampleDayCycle(at(0.3), 0.2, out)).toBe(out);
  });

  it('matches the 3-minute BGM loop duration and keeps shelter storm duty cycle moderated', () => {
    const dayCycleRealSec = TIME_CONFIG.dayLengthGameSeconds / TIME_CONFIG.gameSecondsPerRealSecond;
    expect(dayCycleRealSec).toBe(BGM_DURATION_SEC);
    const weatherCycleSec =
      STORM_CONFIG.shelterClearDurationSec +
      STORM_CONFIG.shelterWarningDurationSec +
      STORM_CONFIG.shelterActiveDurationSec;
    expect(weatherCycleSec).toBeGreaterThanOrEqual(180);
    expect(weatherCycleSec).toBeLessThanOrEqual(300);
    expect(STORM_CONFIG.shelterActiveDurationSec / weatherCycleSec).toBeLessThanOrEqual(0.15);
  });
});

describe('damage number classification (P2)', () => {
  it('marks a fresh boat ram in range as a crit and everything else as a normal hit', () => {
    expect(classifyEnemyHit({ ramCooldownSec: 0.55, distanceToRammer: 3.2 })).toBe('crit');
    expect(classifyEnemyHit({ ramCooldownSec: 0.1, distanceToRammer: 3.2 })).toBe('hit');
    expect(classifyEnemyHit({ ramCooldownSec: 0.55, distanceToRammer: 9 })).toBe('hit');
    expect(classifyEnemyHit({ distanceToRammer: 1 })).toBe('hit');
  });

  it('marks a fish hit next to a freshly bitten wall as thorn damage', () => {
    expect(classifyFishHit({ nearestWallHitAgeSec: 0.1, nearestWallDistance: 2.1 })).toBe('thorn');
    expect(classifyFishHit({ nearestWallHitAgeSec: 1.2, nearestWallDistance: 2.1 })).toBe('hit');
    expect(classifyFishHit({ nearestWallHitAgeSec: 0.1, nearestWallDistance: 8 })).toBe('hit');
    expect(classifyFishHit({ nearestWallHitAgeSec: null, nearestWallDistance: Number.POSITIVE_INFINITY })).toBe('hit');
  });
});

describe('haptics (P2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setHapticsEnabled(true);
  });

  it('does nothing on a device without the vibration API', () => {
    expect(hapticsSupported()).toBe(false);
    expect(() => vibrate('hit')).not.toThrow();
  });

  it('vibrates only while enabled', () => {
    const vibrateSpy = vi.fn();
    vi.stubGlobal('navigator', { vibrate: vibrateSpy });
    expect(hapticsSupported()).toBe(true);

    setHapticsEnabled(true);
    vibrate('hit');
    expect(vibrateSpy).toHaveBeenCalledWith(25);

    setHapticsEnabled(false);
    vibrate('upgrade');
    expect(vibrateSpy).toHaveBeenCalledTimes(1);
    expect(isHapticsEnabled()).toBe(false);
  });

  it('swallows browsers that reject the vibration call', () => {
    vi.stubGlobal('navigator', {
      vibrate: () => {
        throw new Error('blocked');
      }
    });
    setHapticsEnabled(true);
    expect(() => vibrate('crash')).not.toThrow();
  });
});
