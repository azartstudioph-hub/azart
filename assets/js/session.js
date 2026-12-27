// Вхід батьків на сайт: токен і короткий профіль у браузері (localStorage).
// Окремий маленький модуль без залежностей, щоб ним могли користуватись і api.js, і шапка.
import { store } from './util.js';

const KEY = 'azart_user';
const listeners = new Set();

/** { token, expiresAt, user } або null. Вхід зберігається між відвідинами («один раз і назавжди»). */
export function getSession() {
  const d = store.getJson(KEY);
  if (!d || !d.token) return null;
  if (d.expiresAt && d.expiresAt < Date.now()) { store.remove(KEY); return null; }
  return d;
}

export const getUserToken = () => (getSession() || {}).token || '';
export const getUser = () => (getSession() || {}).user || null;
export const isLoggedIn = () => !!getUserToken();

export function setSession({ token, expiresAt, user }) {
  const prev = getSession() || {};
  store.setJson(KEY, { token: token || prev.token, expiresAt: expiresAt || prev.expiresAt, user: user || prev.user || null, checkedAt: Date.now() });
  listeners.forEach((fn) => fn(getSession()));
}

export function setUser(user) {
  const s = getSession(); if (!s) return;
  setSession({ token: s.token, expiresAt: s.expiresAt, user });
}

export function clearSession() {
  store.remove(KEY);
  listeners.forEach((fn) => fn(null));
}

/** Коли останній раз звіряли профіль із сервером (мс). */
export const checkedAt = () => (getSession() || {}).checkedAt || 0;

export function onSessionChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// інші вкладки браузера: вхід/вихід синхронізується
window.addEventListener('storage', (e) => { if (e.key === KEY) listeners.forEach((fn) => fn(getSession())); });

/**
 * Усі діти батьків: [{ kindergarten, groupName }] — перша з профілю й решта (children).
 * Нагадування, дата прийому й «своя група» рахуються для кожної дитини окремо.
 */
export function userKids(u = getUser()) {
  if (!u) return [];
  const out = [];
  const seen = new Set();
  const add = (kg, g) => {
    kg = String(kg || '').trim(); g = String(g || '').trim();
    if (!kg || seen.has(kg.toLowerCase() + '|' + g)) return;
    seen.add(kg.toLowerCase() + '|' + g);
    out.push({ kindergarten: kg, groupName: g });
  };
  add(u.kindergarten, u.groupName);
  (Array.isArray(u.children) ? u.children : []).forEach((c) => c && add(c.kindergarten, c.groupName));
  return out;
}
