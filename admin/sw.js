// Makes the dashboard an installable app: it opens without a connection, and shows push notifications.
// Network first: online you always get the newest files; the saved copy is only the fallback.
// Only this folder's own files are kept. Nothing from the database is ever stored here.
const CACHE = 'iqp-shell-2';
const SHELL = ['./', 'app.js', 'style.css', 'config.js', 'supabase.js', 'world.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];
// saved at install, so the very first offline open already works
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || Response.error())));
});

// A push message is one dashboard notification: {title, body, link}. Sent by the Edge Function "push".
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch { }
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'IQP Dashboard', { body: d.body || 'You have something new.', icon: 'icon-192.png', data: { link: d.link || 'notes' } }),
    self.navigator.setAppBadge?.().catch(() => { }),   // a dot on the app's icon; the open dashboard replaces it with the count
  ]));
});
// Tapping it brings the dashboard forward on what the notification is about, or opens it on Notifications.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(c => c.url.startsWith(self.registration.scope) && !c.url.includes('read.html'));
    if (!c) return self.clients.openWindow(new URL('./#notes', self.registration.scope).href);
    c.postMessage({ link: e.notification.data.link }); return c.focus();
  }));
});
