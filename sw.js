// Service worker AZART: показує push-сповіщення (нові сповіщення з сайту).
// Сервер надсилає порожній push («є нове»), а тут ми самі читаємо нові сповіщення з сервера.
const DB = 'azart-sw';

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function idbGet(key) {
  const db = await idb();
  const v = await new Promise((resolve, reject) => {
    const q = db.transaction('kv').objectStore('kv').get(key);
    q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error);
  });
  db.close();
  return v;
}
async function idbSet(key, value) {
  const db = await idb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}

const ICON = 'assets/img/icon-192.png';
const BADGE = 'assets/img/badge-96.png';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function freshNotifications() {
  const cfg = await idbGet('cfg').catch(() => null);
  if (!cfg || !cfg.api || !cfg.token) return [];
  const res = await fetch(cfg.api, {
    method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'notifList', utoken: cfg.token, unreadOnly: true })
  });
  const json = await res.json();
  if (!json || !json.ok) return [];
  if (json.urenew && json.urenew.token) await idbSet('cfg', Object.assign({}, cfg, { token: json.urenew.token })).catch(() => {});
  return (json.data && json.data.items) || [];
}

function withId(link, id) {
  const base = link || 'index.html';
  return base + (base.includes('?') ? '&' : '?') + 'ntf=' + encodeURIComponent(id);
}

async function showFresh() {
  let items = [];
  try { items = await freshNotifications(); } catch (e) { items = []; }
  const shown = (await idbGet('shown').catch(() => null)) || [];
  const fresh = items.filter((n) => !shown.includes(n.id)).slice(0, 3);
  if (!fresh.length) {
    // браузер вимагає показати сповіщення на кожен push
    return self.registration.showNotification('AZART', { body: 'Нове сповіщення на сайті', icon: ICON, badge: BADGE, tag: 'azart-inbox', data: { url: 'index.html#inbox' } });
  }
  await idbSet('shown', shown.concat(fresh.map((n) => n.id)).slice(-200)).catch(() => {});
  await Promise.all(fresh.map((n) => self.registration.showNotification(n.title, {
    body: n.body, icon: ICON, badge: BADGE, tag: n.id, data: { url: withId(n.link, n.id) }
  })));
}

self.addEventListener('push', (event) => event.waitUntil(showFresh()));

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || 'index.html', self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url.split('#')[0] === url.split('#')[0] && 'focus' in w) return w.focus();
    }
    return self.clients.openWindow(url);
  })());
});
