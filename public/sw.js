const CACHE_PREFIX = 'cww-assets-';
// Raise this whenever a file under assets/models or art changes but keeps its name.
const CACHE_NAME = 'cww-assets-v2';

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

function classifyRequest(request) {
  if (request.method !== 'GET') return 'bypass';
  const upgrade = request.headers.get('upgrade');
  if (upgrade && upgrade.toLowerCase() === 'websocket') return 'bypass';

  let parsed;
  try {
    parsed = new URL(request.url, self.location.origin);
  } catch {
    return 'bypass';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'bypass';
  if (parsed.origin !== self.location.origin) return 'bypass';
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

  if (request.mode === 'navigate' || pathname.endsWith('/') || pathname.endsWith('.html')) {
    return 'network-first';
  }

  return 'bypass';
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const strategy = classifyRequest(event.request);
  if (strategy === 'bypass') return;

  if (strategy === 'cache-first') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const response = await fetch(event.request);
        if (response && response.ok && response.type === 'basic') {
          void cache.put(event.request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // network-first
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      try {
        const response = await fetch(event.request);
        if (response && response.ok && response.type === 'basic') {
          void cache.put(event.request, response.clone()).catch(() => {});
        }
        return response;
      } catch (err) {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        throw err;
      }
    })
  );
});
