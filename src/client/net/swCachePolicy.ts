export const SW_CACHE_VERSION = 'cww-assets-v2';

export type SwStrategy = 'cache-first' | 'network-first' | 'bypass';

export interface SwRequestInfo {
  method: string;
  url: string;
  origin: string;
  mode?: string;
  upgrade?: string | null;
}

const BYPASS_PREFIXES = [
  '/@vite',
  '/@fs',
  '/@id',
  '/src/',
  '/node_modules/',
  '/api/',
  '/ws'
];

const HASHED_ASSET_RE = /\/assets\/.+-[A-Za-z0-9_-]{6,}\.(?:js|css|webp|png|svg|woff2?)$/;

export function classifySwRequest(input: SwRequestInfo): SwStrategy {
  if (input.method !== 'GET') return 'bypass';
  if (input.upgrade && input.upgrade.toLowerCase() === 'websocket') return 'bypass';

  let parsed: URL;
  try {
    parsed = new URL(input.url, input.origin);
  } catch {
    return 'bypass';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'bypass';
  if (parsed.origin !== input.origin) return 'bypass';
  if (parsed.searchParams.has('nocache')) return 'bypass';

  const pathname = parsed.pathname;
  if (pathname.endsWith('/sw.js')) return 'bypass';
  for (const prefix of BYPASS_PREFIXES) {
    if (pathname.startsWith(prefix)) return 'bypass';
  }

  // The model list says which files exist: an old copy would hide every building added since.
  if (pathname.endsWith('/manifest.json')) return 'network-first';

  if (
    pathname.endsWith('.glb') ||
    pathname.endsWith('.wasm') ||
    pathname.includes('/assets/draco/') ||
    pathname.includes('/assets/models/') ||
    pathname.includes('/art/') ||
    HASHED_ASSET_RE.test(pathname)
  ) {
    return 'cache-first';
  }

  if (input.mode === 'navigate' || pathname.endsWith('/') || pathname.endsWith('.html')) {
    return 'network-first';
  }

  return 'bypass';
}
