'use strict';
// Jarvis phone app service worker: keeps the app shell so the app opens (to its lock screen) even when the PC is unreachable.
// Network first for the shell, so an update on the PC shows at the next open. /api/* is never cached or touched.
// Push (Phase 3): the PC's ping carries no data, so the notification is a fixed line; the words are fetched after unlocking.
const CACHE = 'jarvis-shell-v7';
const SHELL = ['/', '/app.js', '/app.css', '/globe.js', '/rec-worklet.js', '/globe-earth.png', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (!SHELL.includes(url.pathname) && url.pathname !== '/index.html') return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('/'))));
});

self.addEventListener('push', e => {
  e.waitUntil(self.registration.showNotification('Jarvis', {
    body: 'Jarvis has something for you. Open the app to see it.',
    tag: 'jarvis', renotify: true, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', vibrate: [60, 40, 60],
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === self.location.origin);
    return open ? open.focus() : self.clients.openWindow('/');
  }));
});
