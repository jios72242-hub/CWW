import type { ModelAssetManager } from '../render/modelLoader.ts';
import type { MaterialKit } from '../render/proceduralTextures.ts';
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
  globalThis.setTimeout(fn, IDLE_TIMEOUT_MS);
}

function warmImages(urls: string[]): void {
  if (typeof Image === 'undefined') return;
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
 * Prewarms cel-shaded materials, Draco WASM decoder, all 20 attack models (prioritized so first
 * fire/attack never hitches), and core shelter models during idle slices.
 */
export async function preload3DAssets(
  manager?: ModelAssetManager | null,
  kit?: MaterialKit
): Promise<{ loaded: number; skipped: number; failed: number }> {
  const [{ ATTACK_ASSET_KEYS }, { LOBBY_PREWARM_BUILDING_KEYS, getActiveModelAssetManager }] =
    await Promise.all([
      import('../render/attackModels.ts'),
      import('../render/modelLoader.ts')
    ]);
  const target = manager === undefined ? getActiveModelAssetManager() : manager;
  if (!target) {
    return { loaded: 0, skipped: 0, failed: 0 };
  }
  const keys = [...ATTACK_ASSET_KEYS, ...LOBBY_PREWARM_BUILDING_KEYS];
  return target.prewarmInIdle(keys, { kit, concurrency: 2 });
}

/**
 * Prewarms the sculpted Draco+WebP entity GLBs across idle slices after the core attack + building
 * warm-up completes. Defaults to the 12 high-priority `LOBBY_PREWARM_ENTITY_KEYS` with concurrency 1
 * so Draco WASM decoding never competes with active frame rendering.
 */
export async function preloadEntityAssets(
  manager?: ModelAssetManager | null,
  kit?: MaterialKit,
  keys?: readonly string[]
): Promise<{ loaded: number; skipped: number; failed: number }> {
  const [{ LOBBY_PREWARM_ENTITY_KEYS }, { getActiveModelAssetManager }] =
    await Promise.all([
      import('../render/entityGlb.ts'),
      import('../render/modelLoader.ts')
    ]);
  const target = manager === undefined ? getActiveModelAssetManager() : manager;
  if (!target) {
    return { loaded: 0, skipped: 0, failed: 0 };
  }
  const list = keys ?? LOBBY_PREWARM_ENTITY_KEYS;
  return target.prewarmInIdle(list, { kit, concurrency: 1, timeoutMs: 1500 });
}

/**
 * Warm the image cache and 3D model/material cache while the player is still reading the lobby,
 * so the first drawer, shelter render, or attack does not hitch. Runs at most once and only after
 * the lobby went idle, so it never competes with the hero banner.
 */
export function preloadInGameArt(): void {
  if (started) return;
  started = true;
  scheduleIdle(() => {
    const base = import.meta.env.BASE_URL || './';
    const uiButtons = HUD_ART_BUTTON_SKINS.map(([, file]) => `${base}art/ui/${file}`);
    warmImages([...getInGameArtUrls(), ...uiButtons]);
    void preload3DAssets()
      .then(() => preloadEntityAssets())
      .catch(() => {});
  });
}
