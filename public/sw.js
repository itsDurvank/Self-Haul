const CACHE_PREFIX = 'self-haul-';
const CACHE_NAME = CACHE_PREFIX + 'v3';
const development = new URL(self.location.href).searchParams.get('dev') === '1';
const PUBLIC_ASSETS = new Set([
  '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png',
  '/media/audio/button-sound.mp3', '/media/audio/soundbutton2.mp3',
  '/media/audio/soundbutton3.mp3', '/media/audio/soundbutton4.mp3',
]);

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(CACHE_PREFIX) && (development || name !== CACHE_NAME)) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

function offlineResponse(navigation) {
  return new Response(navigation ? '<h1>Self-Haul is offline</h1><p>Reconnect and reload to continue your ritual.</p>' : 'Offline', {
    status: 503,
    headers: { 'Content-Type': navigation ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' },
  });
}

async function serve(request, navigation) {
  const cache = await caches.open(CACHE_NAME);
  if (!navigation) {
    const saved = await cache.match(request);
    if (saved) return saved;
  }

  try {
    const response = await fetch(request);
    if (response.ok && !response.redirected && response.type === 'basic') {
      try {
        await cache.put(request, response.clone());
      } catch {
        // Quota exhaustion should never hide an otherwise successful page.
      }
    }
    return response;
  } catch {
    return await cache.match(request) ?? offlineResponse(navigation);
  }
}

self.addEventListener('fetch', (event) => {
  if (development) return;
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search) return;
  const navigation = request.mode === 'navigate' && url.pathname === '/';
  const publicAsset = url.pathname.startsWith('/_next/static/') || PUBLIC_ASSETS.has(url.pathname);
  if (navigation || publicAsset) event.respondWith(serve(request, navigation));
});
