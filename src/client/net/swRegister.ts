export interface SwRegisterOptions {
  isProd?: boolean;
  swUrl?: string;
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
