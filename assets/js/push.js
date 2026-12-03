// Push від браузера: підписка цього пристрою і дані для service worker (sw.js).
// Сервер лише «будить» браузер, а sw.js сам читає нові сповіщення з сервера —
// тому йому потрібні адреса сервера й токен входу (зберігаються в IndexedDB цього сайту).
import { CONFIG } from './config.js';
import { api } from './api.js';
import { getUserToken } from './session.js';

const DB = 'azart-sw';

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function idbSet(key, value) {
  const db = await idb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    if (value === undefined) tx.objectStore('kv').delete(key); else tx.objectStore('kv').put(value, key);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
  db.close();
}

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;

/** 'ok' | 'ios-install' (iPhone: спершу «На початковий екран») | 'unsupported' */
export function pushSupport() {
  if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext) return 'ok';
  return isIos() && !standalone() ? 'ios-install' : 'unsupported';
}

export const pushPermission = () => ('Notification' in window ? Notification.permission : 'denied');

async function registration() {
  const reg = await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  return reg;
}

export async function currentSubscription() {
  if (pushSupport() !== 'ok') return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? await reg.pushManager.getSubscription() : null;
  } catch (e) { return null; }
}

function b64ToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function sameKey(sub, key) {
  const a = sub.options && sub.options.applicationServerKey;
  if (!a) return true;
  const x = new Uint8Array(a), y = b64ToBytes(key);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/** Адреса сервера й токен для sw.js (оновлюється на кожній сторінці, поки є підписка). */
export async function syncSwConfig() {
  try {
    const token = getUserToken();
    await idbSet('cfg', token ? { api: CONFIG.API_URL, token } : undefined);
  } catch (e) { /* приватний режим тощо */ }
}

/** Увімкнути на цьому пристрої. Помилки: Error('DENIED' | 'DISMISSED' | 'UNSUPPORTED'). */
export async function enablePush() {
  if (pushSupport() !== 'ok') throw new Error('UNSUPPORTED');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'DENIED' : 'DISMISSED');
  const reg = await registration();
  const { publicKey } = await api('pushKey', {}, { auth: false });
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, publicKey)) { await sub.unsubscribe().catch(() => {}); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await syncSwConfig();
  const j = sub.toJSON();
  const d = await api('pushSubscribe', { sub: { endpoint: j.endpoint, keys: j.keys || {} }, ua: navigator.userAgent.slice(0, 120) }, { auth: false });
  return d.settings;
}

/** Вимкнути на цьому пристрої (і прибрати підписку на сервері). */
export async function disablePush() {
  const sub = await currentSubscription();
  let settings = null;
  if (sub) {
    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});
    if (getUserToken()) settings = (await api('pushUnsubscribe', { endpoint }, { auth: false, retries: 0 })).settings;
  }
  await idbSet('cfg', undefined).catch(() => {});
  return settings;
}

/**
 * Запит дозволу саме в обробнику натискання (браузери дозволяють його лише у відповідь на дію людини).
 * Повертає Promise зі станом дозволу або null, якщо push тут недоступний.
 */
export function askPermissionNow() {
  if (pushSupport() !== 'ok') return Promise.resolve(null);
  if (Notification.permission !== 'default') return Promise.resolve(Notification.permission);
  try { return Promise.resolve(Notification.requestPermission()); } catch (e) { return Promise.resolve(null); }
}

const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('timeout'), ms))]);

/** Після реєстрації: якщо людина дозволила — одразу підписати цей пристрій (не затримуючи перехід надовго). */
export async function autoEnablePush(permission) {
  try {
    const perm = await within(permission, 8000);
    if (perm !== 'granted') return false;
    const r = await within(enablePush(), 8000);
    return r !== 'timeout';
  } catch (e) { return false; }
}
