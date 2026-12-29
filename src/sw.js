// Keeps a copy of the game on the device, so it opens without internet. The build puts
// VERSION, ENTRY and FILES in front of this (see vite.config.ts).
/* global VERSION, ENTRY, FILES */

const PREFIX = 'ladera-';
const CACHE = PREFIX + VERSION;
/** How long to wait for a fresh page before opening the copy, when the signal is bad. */
const PATIENCE = 3000;

const scope = new URL(self.registration.scope);
const kept = new Set(FILES.map((file) => new URL(file, scope).href));
const fromCopy = (url) => caches.open(CACHE).then((cache) => cache.match(url, { ignoreVary: true }));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map((file) => new Request(new URL(file, scope), { cache: 'no-cache' })));
    // While a release is going out, the page and its files can be from different versions.
    // Such a copy would not open, so give up: the browser tries again on the next visit.
    const page = await (await fromCopy(scope.href)).text();
    if (!page.includes(ENTRY)) {
      await caches.delete(CACHE);
      throw new Error('The page is from another version');
    }
    // An open page already has all of its code, so there is no need to wait for it to close.
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((key) => key.startsWith(PREFIX) && key !== CACHE);
    await Promise.all(old.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

/** The newest page when there is internet: in a race, everybody needs the same code to get the same course. */
async function openPage(request) {
  const fresh = fetch(request);
  const inTime = await Promise.race([
    fresh.catch(() => null),
    new Promise((resolve) => setTimeout(resolve, PATIENCE, null)),
  ]);
  if (inTime?.ok) return inTime;
  return (await fromCopy(scope.href)) ?? fresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  if (request.mode === 'navigate') {
    if (url.pathname === scope.pathname || url.pathname === `${scope.pathname}index.html`) event.respondWith(openPage(request));
    return;
  }
  // Everything else goes straight to the network, the top 5 and the parties included.
  if (kept.has(url.href)) event.respondWith(fromCopy(url.href).then((copy) => copy ?? fetch(request)));
});
