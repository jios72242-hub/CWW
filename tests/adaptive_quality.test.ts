import { describe, expect, it } from 'vitest';
import { AdaptiveQuality, hdPixelRatio } from '../src/client/render/adaptiveQuality.ts';

interface Device {
  /** Milliseconds of work that do not depend on the resolution. */
  cpu: number;
  /** Milliseconds of GPU work at ratio 1; grows with the square of the ratio. */
  gpu: number;
  /** Shortest time between two frames: 60 Hz unless the phone holds it lower. */
  interval?: number;
  /** Frames wait for the next 60 Hz refresh, so a little too slow means 30 fps. */
  vsync?: boolean;
}

/** Plays `seconds` on a simulated device and returns the ratio at the end of every second. */
function play(q: AdaptiveQuality, device: Device, seconds: number, hitchEvery = 0): number[] {
  const seen: number[] = [];
  let ms = 0;
  for (let n = 1; ms < seconds * 1000; n++) {
    const work = device.cpu + device.gpu * q.ratio ** 2 * (q.lowDetail ? 0.8 : 1);
    let frame = Math.max(device.interval ?? 1000 / 60, work);
    if (device.vsync) frame = Math.ceil((frame * 60) / 1000 - 0.01) * (1000 / 60);
    if (hitchEvery && n % hitchEvery === 0) frame = 400;
    q.frame(frame, true);
    ms += frame;
    while (seen.length < Math.floor(ms / 1000)) seen.push(q.ratio);
  }
  return seen;
}

function phone(target = 2): AdaptiveQuality {
  const q = new AdaptiveQuality();
  q.reset(target);
  return q;
}

const FAST: Device = { cpu: 5, gpu: 1.5 };

describe('sharpest HD resolution', () => {
  it('is 2x on phones, whichever way they are held, and never above the screen', () => {
    expect(hdPixelRatio(3, 390, 844)).toBe(2);
    expect(hdPixelRatio(3, 844, 390)).toBe(2);
    expect(hdPixelRatio(2.75, 412, 915)).toBe(2);
    expect(hdPixelRatio(1, 390, 844)).toBe(1);
    expect(hdPixelRatio(0, 390, 844)).toBe(1);
  });

  it('leaves large screens close to the former 1.5x', () => {
    expect(hdPixelRatio(2, 1920, 1080)).toBe(1.5);
    expect(hdPixelRatio(2, 2560, 1440)).toBe(1.5);
    expect(hdPixelRatio(1, 1920, 1080)).toBe(1);
    const tablet = hdPixelRatio(2, 1024, 1366);
    expect(tablet).toBeGreaterThan(1.5);
    expect(tablet).toBeLessThan(1.75);
  });
});

describe('loading does not cost sharpness', () => {
  it('ignores the slow first seconds of a scene', () => {
    const q = phone();
    for (let i = 0; i < 9; i++) q.frame(110, true);
    for (let i = 0; i < 41; i++) q.frame(25, true);
    expect(new Set(play(q, FAST, 30))).toEqual(new Set([2]));
    q.settle();
    for (let i = 0; i < 25; i++) q.frame(110, true);
    expect(q.ratio).toBe(2);
  });

  it('ignores single long frames later on', () => {
    expect(new Set(play(phone(), FAST, 40, 30))).toEqual(new Set([2]));
  });

  it('does not judge a phone by the time the page was in the background', () => {
    const q = phone();
    play(q, FAST, 10);
    q.frame(60_000, true);
    expect(new Set(play(q, FAST, 10))).toEqual(new Set([2]));
  });
});

describe('a frame rate held by the phone', () => {
  it.each([
    ['battery saver at 30 fps', { ...FAST, interval: 1000 / 30 }],
    ['a slow processor at 40 fps', { cpu: 25, gpu: 0.5 }]
  ])('%s keeps the sharp picture after one short trial', (_, device) => {
    const q = phone();
    const seen = play(q, device, 60);
    expect(seen.filter((r) => r < 2).length).toBeLessThanOrEqual(5);
    expect(seen.slice(12).every((r) => r === 2)).toBe(true);
    expect(q.lowDetail).toBe(false);
  });

  it('is judged anew once the phone runs at full speed again', () => {
    const q = phone();
    play(q, { ...FAST, interval: 1000 / 30 }, 30);
    play(q, FAST, 20);
    expect(q.ratio).toBe(2);
    // Now really too slow: 30 fps is no longer accepted.
    play(q, { cpu: 5, gpu: 7 }, 30);
    expect(q.ratio).toBeLessThan(1.6);
  });

  it('still gives way when the picture is too much even for 30 fps', () => {
    const q = phone();
    const saver: Device = { cpu: 5, gpu: 12, interval: 1000 / 30 };
    const seen = play(q, saver, 90);
    const drawMs = (r: number) => saver.cpu + saver.gpu * r * r;
    expect(drawMs(2)).toBeGreaterThan(50);
    // Settles near the sharpest ratio that keeps 30 fps, not at the bottom.
    expect(seen.at(-1)!).toBeGreaterThanOrEqual(1.25);
    expect(drawMs(seen.at(-1)!)).toBeLessThan(40);
  });
});

describe('a GPU that is really too slow', () => {
  it('drops quickly and ends at a smooth frame rate', () => {
    const q = phone();
    const weak: Device = { cpu: 5, gpu: 8 };
    const seen = play(q, weak, 60);
    expect(seen[8]).toBeLessThan(1.5);
    expect(weak.cpu + weak.gpu * seen.at(-1)! ** 2).toBeLessThan(1000 / 48);
  });

  it('goes to the lowest look when nothing else is enough, and stays there', () => {
    const q = phone();
    play(q, { cpu: 8, gpu: 40 }, 20);
    expect(q.ratio).toBe(0.85);
    expect(q.lowDetail).toBe(true);
    expect(new Set(play(q, { cpu: 8, gpu: 40 }, 60))).toEqual(new Set([0.85]));
  });

  it('tries a sharper picture less and less often, instead of flickering', () => {
    const q = phone();
    const seen = play(q, { cpu: 5, gpu: 5, vsync: true }, 240);
    const tries = seen.flatMap((r, i) => (i > 10 && r > seen[i - 1] ? [i] : []));
    expect(tries.length).toBeGreaterThan(2);
    expect(tries.length).toBeLessThanOrEqual(6);
    const waits = tries.slice(1).map((t, i) => t - tries[i]);
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThan(waits[i - 1] * 1.5);
    // Each try is over within three seconds.
    expect(seen.slice(10).filter((r) => r > seen[9]).length).toBeLessThanOrEqual(tries.length * 3);
  });

  it('gets sharp again when the load is gone', () => {
    const q = phone();
    play(q, { cpu: 5, gpu: 8 }, 30);
    expect(q.ratio).toBeLessThan(2);
    play(q, FAST, 120);
    expect(q.ratio).toBe(2);
    expect(q.lowDetail).toBe(false);
  });
});

describe('player settings', () => {
  it('measures but changes nothing when automatic adjustment is off', () => {
    const q = phone();
    for (let i = 0; i < 400; i++) expect(q.frame(50, false)).toBe(false);
    expect(q.ratio).toBe(2);
    expect(q.fps).toBeCloseTo(20, 0);
  });

  it('keeps a lowered resolution when the canvas changes size', () => {
    const q = phone();
    q.retarget(1.6);
    expect(q.ratio).toBe(1.6);
    q.retarget(2);
    expect(q.ratio).toBe(2);
    play(q, { cpu: 8, gpu: 40 }, 20);
    q.retarget(1.6);
    expect(q.ratio).toBe(0.85);
  });
});
