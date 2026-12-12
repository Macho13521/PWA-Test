/* Service worker Pokazu PWA */
importScripts('./idb.js');

const VERSION = 'v1.0.0';
const SHELL = `pokaz-shell-${VERSION}`;
const RUNTIME = `pokaz-runtime-${VERSION}`;
const SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './idb.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/badge-96.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => ![SHELL, RUNTIME].includes(k)).map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
  if (event.data === 'version') event.source.postMessage({ type: 'version', version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Nawigacje: najpierw sieć (z navigation preload), awaryjnie cache.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const preload = await event.preloadResponse;
        if (preload) return preload;
        const res = await fetch(request);
        const cache = await caches.open(SHELL);
        cache.put('./index.html', res.clone());
        return res;
      } catch {
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // Fonty Google: cache-first.
  if (url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com')) {
    event.respondWith(caches.open(RUNTIME).then(async (cache) => {
      const hit = await cache.match(request);
      if (hit) return hit;
      const res = await fetch(request);
      if (res.ok || res.type === 'opaque') cache.put(request, res.clone());
      return res;
    }));
    return;
  }

  // Własne zasoby: stale-while-revalidate.
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const hit = await cache.match(request, { ignoreSearch: true });
      const network = fetch(request).then((res) => {
        if (res.ok) cache.put(request, res.clone());
        return res;
      }).catch(() => hit);
      return hit || network;
    })());
  }
});

async function broadcast(msg) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  clients.forEach((c) => c.postMessage(msg));
}

// Background Sync: "wysyłamy" notatki z kolejki, gdy wróci połączenie.
self.addEventListener('sync', (event) => {
  if (event.tag !== 'outbox') return;
  event.waitUntil((async () => {
    const items = await PokazDB.all();
    if (!items.length) return;
    // Tu normalnie byłby fetch POST do API – symulujemy wysyłkę.
    await new Promise((r) => setTimeout(r, 600));
    await PokazDB.clear();
    await broadcast({ type: 'synced', count: items.length });
    await self.registration.showNotification('Notatki wysłane w tle', {
      body: `Background Sync dostarczył ${items.length} ${items.length === 1 ? 'notatkę' : 'notatki'}.`,
      icon: './icons/icon-192.png',
      badge: './icons/badge-96.png',
      tag: 'sync',
    }).catch(() => {});
  })());
});

// Periodic Background Sync: odświeżenie treści w tle.
self.addEventListener('periodicsync', (event) => {
  if (event.tag !== 'refresh-content') return;
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll(['./', './styles.css', './app.js']);
    await broadcast({ type: 'periodic', at: Date.now() });
  })());
});

// Push z serwera (gdyby był skonfigurowany).
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : { title: 'Pokaz PWA', body: 'Wiadomość push' };
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body,
    icon: './icons/icon-192.png',
    badge: './icons/badge-96.png',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.action === 'badge' ? './?action=badge' : './';
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = clients.find((c) => new URL(c.url).origin === self.location.origin);
    if (client) {
      await client.focus();
      client.postMessage({ type: 'notification-click', action: event.action || 'default' });
    } else {
      await self.clients.openWindow(target);
    }
  })());
});
