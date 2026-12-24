/*
 * Service worker de Courrier : coquille hors ligne minimale et notifications push.
 * L'API (/api) n'est jamais interceptée ni mise en cache : aucun courrier n'est conservé ici.
 */
// Remplacés à la construction (voir vite.config.ts) : empreinte du paquet et liste exacte de ses fichiers.
const VERSION = '__VERSION__';
const SHELL = ['/', '/icons/icon-192.png', '/icons/badge-96.png' /* __ASSETS__ */];
const CACHE = `courrier-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('courrier-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api')) return;
  if (request.mode === 'navigate') {
    // Toujours la version du serveur ; la copie ne sert que hors ligne.
    event.respondWith(fetch(request).catch(() => caches.match('/')));
    return;
  }
  if (SHELL.includes(url.pathname)) event.respondWith(caches.match(url.pathname).then((hit) => hit ?? fetch(request)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // Charge illisible : on affiche tout de même quelque chose, le navigateur l'exige.
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Courrier', {
      body: data.body || 'Nouveau message',
      tag: data.tag || undefined,
      renotify: !!data.tag && !data.silent,
      silent: !!data.silent,
      requireInteraction: !!data.requireInteraction,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      lang: 'fr',
      data: { url: typeof data.url === 'string' ? data.url : '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin);
  // Une notification n'ouvre que Courrier lui-même.
  const path = target.origin === self.location.origin ? target.pathname : '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => w.focused) ?? windows[0];
      if (!open) return self.clients.openWindow(path);
      // L'application est déjà ouverte : elle change d'écran elle-même, sans rechargement.
      open.postMessage({ type: 'courrier.open', path });
      return open.focus();
    }),
  );
});
