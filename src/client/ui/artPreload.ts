import { getInGameArtUrls } from './comicIcons.ts';

/**
 * HUD action buttons whose skin is applied as a CSS background
 * (selector -> file under public/art/ui), see ClientHud.buildStaticDom.
 */
export const HUD_ART_BUTTON_SKINS: Array<[string, string]> = [
  ['#btn-dive-down', 'btn-dive.webp'],
  ['#btn-dive-up', 'btn-surface.webp'],
  ['#btn-pickup', 'btn-interact-green.webp'],
  ['#btn-collect-all', 'btn-interact-blue.webp'],
  ['#btn-fire-hook', 'btn-blueout.webp'],
  ['#btn-sprint', 'btn-accel.webp'],
  ['#btn-return-hold', 'btn-emergency.webp']
];

const IDLE_TIMEOUT_MS = 1500;
const CONCURRENCY = 2;

type IdleScheduler = (cb: () => void, opts: { timeout: number }) => number;

let started = false;

function scheduleIdle(fn: () => void): void {
  const requestIdle = (globalThis as { requestIdleCallback?: IdleScheduler }).requestIdleCallback;
  if (typeof requestIdle === 'function') {
    requestIdle(fn, { timeout: IDLE_TIMEOUT_MS });
    return;
  }
  window.setTimeout(fn, IDLE_TIMEOUT_MS);
}

function warmImages(urls: string[]): void {
  let next = 0;
  const pump = (): void => {
    if (next >= urls.length) return;
    const url = urls[next++];
    const img = new Image();
    img.decoding = 'async';
    // A failed warm-up is ignored: the element that really needs the image retries on its own.
    const done = (): void => pump();
    img.onload = done;
    img.onerror = done;
    img.src = url;
  };
  for (let i = 0; i < CONCURRENCY; i++) pump();
}

/**
 * Warm the image cache for the in-game HUD while the player is still reading the lobby, so the
 * first drawer / action button does not have to wait for its art. Runs at most once and only
 * after the lobby went idle, so it never competes with the hero banner.
 */
export function preloadInGameArt(): void {
  if (started) return;
  started = true;
  scheduleIdle(() => {
    const base = import.meta.env.BASE_URL || './';
    const uiButtons = HUD_ART_BUTTON_SKINS.map(([, file]) => `${base}art/ui/${file}`);
    warmImages([...getInGameArtUrls(), ...uiButtons]);
  });
}
