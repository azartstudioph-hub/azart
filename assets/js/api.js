// Клієнт до бекенду на Google Apps Script.
// POST з Content-Type: text/plain — «простий» запит, браузер не робить preflight (CORS).
import { CONFIG } from './config.js';
import { t } from './i18n.js';
import { store, sleep } from './util.js';
import { getUserToken, setSession, clearSession } from './session.js';

const TOKEN_KEY = 'azart_admin_token';

export class ApiError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code;
  }
}

// --- авторизація адміністратора --------------------------------------------
export function getToken() {
  const d = store.getJson(TOKEN_KEY);
  if (!d || !d.token) return '';
  if (d.expiresAt && d.expiresAt < Date.now()) { store.remove(TOKEN_KEY); return ''; }
  return d.token;
}

export const isAdminLoggedIn = () => !!getToken();

/** Зберегти новий вхід адміністратора (наприклад, після «Вийти на всіх пристроях»). */
export function setAdminToken(d) {
  if (d && d.token) store.setJson(TOKEN_KEY, { token: d.token, expiresAt: d.expiresAt });
}

export function logout() {
  store.remove(TOKEN_KEY);
}

/** Вхід адміністратора через Google: credential — ID-токен від кнопки Google. */
export async function loginWithGoogle(credential) {
  const d = await api('login', { credential }, { auth: false, retries: 0 });
  store.setJson(TOKEN_KEY, { token: d.token, expiresAt: d.expiresAt });
  return d;
}

/** Вхід за паролем: лише для локальної розробки (на сервері вимкнено). */
export async function login(password) {
  const d = await api('login', { password }, { auth: false });
  store.setJson(TOKEN_KEY, { token: d.token, expiresAt: d.expiresAt });
  return d;
}

// --- запити ------------------------------------------------------------------
let controllerSeq = 0;

/**
 * api('listAlbums', {kindergarten:'Сад 1'})
 * options: { auth: true (додавати токен), timeout, retries }
 */
export async function api(action, params = {}, options = {}) {
  if (!CONFIG.API_URL) {
    throw new ApiError('NOT_CONFIGURED', t('err.notConfigured'));
  }
  const { auth = true, timeout = 40000, retries = 1 } = options;
  const body = { action, ...params };
  if (auth) {
    const token = getToken();
    if (token) body.token = token;
  }
  // вхід батьків: сервер подовжує його, поки людина заходить на сайт
  const utoken = getUserToken();
  if (utoken && !body.utoken) body.utoken = utoken;
  const payload = JSON.stringify(body);

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    controllerSeq++;
    try {
      const res = await fetch(CONFIG.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: payload,
        redirect: 'follow',
        signal: ctrl.signal
      });
      clearTimeout(timer);
      let json;
      try { json = await res.json(); } catch (e) { throw new ApiError('BAD_RESPONSE', t('err.badResponse')); }
      if (json && json.ok) {
        // сервер подовжив вхід адміністратора — зберігаємо новий токен
        if (json.renew && json.renew.token && auth) store.setJson(TOKEN_KEY, { token: json.renew.token, expiresAt: json.renew.expiresAt });
        if (json.urenew && json.urenew.token && getUserToken() === body.utoken) setSession(json.urenew);
        return json.data;
      }
      const code = json && json.error ? json.error.code : 'INTERNAL';
      const msg = json && json.error ? json.error.message : t('err.server');
      if (code === 'UNAUTHORIZED') logout();
      if (code === 'UNAUTHORIZED_USER' && getUserToken() === body.utoken) clearSession();
      throw new ApiError(code, msg);
    } catch (e) {
      clearTimeout(timer);
      if (e instanceof ApiError) throw e;
      lastErr = new ApiError('NETWORK', e && e.name === 'AbortError' ? t('err.timeout') : t('err.network'));
      if (attempt < retries) await sleep(800);
    }
  }
  throw lastErr;
}

/**
 * Те саме, що api(), але відповідь кілька хвилин пам'ятається в межах вкладки (sessionStorage):
 * шлях «форма → галерея → форма» не питає сервер про бланк і ціни щоразу. Адміністратору — завжди свіже.
 */
export async function cachedApi(action, params = {}, ttlMs = 180000) {
  if (isAdminLoggedIn()) return api(action, params);
  const key = 'azart_c:' + action + ':' + JSON.stringify(params);
  try {
    const hit = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  } catch (e) { /* без кешу */ }
  const v = await api(action, params);
  try { sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), v })); } catch (e) { /* переповнено — не страшно */ }
  return v;
}

/** Людський текст помилки для показу користувачу. */
export function errorText(e) {
  if (e instanceof ApiError) return e.message;
  return t('err.generic');
}

/** Унікальний ідентифікатор запиту (ідемпотентність створення замовлення). */
export function requestId() {
  const a = new Uint8Array(12);
  (self.crypto || window.crypto).getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}
