import { SW_CACHE_VERSION } from './swCachePolicy.ts';

export interface SwRegisterOptions {
  isProd?: boolean;
  swUrl?: string;
}

/**
 * After an update the previous worker still answers the first visit, out of its old cache. Emptying that
 * cache at start makes it fetch the current models instead.
 */
export async function dropOldAssetCaches(store: Pick<CacheStorage, 'keys' | 'delete'>): Promise<void> {
  const names = await store.keys();
  await Promise.all(names.filter((n) => n.startsWith('cww-assets-') && n !== SW_CACHE_VERSION).map((n) => store.delete(n)));
}

export function registerAssetServiceWorker(options?: SwRegisterOptions): void {
  const isProd = options?.isProd ?? Boolean(import.meta.env.PROD);
  if (!isProd) return;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;

  const { protocol, hostname } = window.location;
  const isSecureContext =
    protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
  if (!isSecureContext) return;

  if (typeof caches !== 'undefined') void dropOldAssetCaches(caches).catch(() => {});

  const swUrl = options?.swUrl ?? './sw.js';
  const doRegister = (): void => {
    navigator.serviceWorker.register(swUrl).catch(() => {
      // Service worker caching is strictly progressive enhancement.
    });
  };

  if (document.readyState === 'complete') {
    doRegister();
  } else {
    window.addEventListener('load', doRegister, { once: true });
  }
}
