// Drift phone alerts. Shows a note when a chat finishes; a tap opens that chat.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Drift', {
    body: d.body || '',
    tag: d.tag || 'drift',
    renotify: true,
    icon: '/icon-180.png',
    badge: '/icon-180.png',
    data: { threadId: d.threadId || '' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const id = (e.notification.data || {}).threadId || '';
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if ('focus' in c) { c.postMessage({ open: id }); return c.focus(); }
    }
    return self.clients.openWindow(id ? `/#open=${encodeURIComponent(id)}` : '/');
  })());
});
