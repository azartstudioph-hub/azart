// Акаунти батьків: дії з сервером, генератор пароля, кнопка Google, оновлення профілю у фоні.
import { CONFIG } from './config.js';
import { t, getLang } from './i18n.js';
import { h } from './util.js';
import { api, errorText, ApiError } from './api.js';
import { loadGsi } from './google-login.js';
import { getSession, setSession, setUser, clearSession, checkedAt, getUserToken } from './session.js';

export { getSession, getUser, isLoggedIn, clearSession, onSessionChange } from './session.js';

function remember(d) { setSession({ token: d.token, expiresAt: d.expiresAt, user: d.user }); return d; }

export const register = (profile, password) => api('userRegister', { profile, password }, { auth: false, retries: 0 }).then(remember);
export const login = (loginId, password) => api('userLogin', { login: loginId, password }, { auth: false, retries: 0 }).then(remember);
export const loginGoogle = (credential) => api('userGoogle', { credential }, { auth: false, retries: 0 }).then(remember);
export const resetRequest = (email) => api('userResetRequest', { email }, { auth: false, retries: 0 });
export const resetConfirm = (email, code, password) => api('userResetConfirm', { email, code, password }, { auth: false, retries: 0 }).then(remember);
export const changePassword = (current, password) => api('userPassword', { current, password }, { auth: false, retries: 0 }).then(remember);

export async function updateProfile(profile) {
  const d = await api('userUpdate', { profile }, { auth: false, retries: 0 });
  setUser(d.user);
  return d.user;
}

/** Вимкнути push цього пристрою перед виходом (щоб сповіщення не приходили після «Вийти»). */
async function dropPush() {
  try {
    if (!('serviceWorker' in navigator) || !(await navigator.serviceWorker.getRegistration())) return;
    const m = await import('./push.js');
    await m.disablePush();
  } catch (e) { /* не критично */ }
}

export async function logoutAll() {
  await dropPush();
  try { await api('userLogoutAll', {}, { auth: false, retries: 0 }); } finally { clearSession(); }
}

export async function logout() { await dropPush(); clearSession(); }

/** Звіряє профіль із сервером (і заодно подовжує вхід). Без мережі — тихо лишає як є. */
export async function refreshMe({ force = false } = {}) {
  if (!getUserToken()) return null;
  if (!force && Date.now() - checkedAt() < 6 * 3600 * 1000) return getSession().user;
  try {
    const d = await api('userMe', {}, { auth: false, retries: 0 });
    setUser(d.user);
    return d.user;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'UNAUTHORIZED_USER') return null;   // сесію вже очищено
    return (getSession() || {}).user || null;
  }
}

// ------------------------------------------------------------------ пароль
const ABC = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Надійний пароль, який легко переписати: «kM7p-Qx4z-T9ra» (без схожих 0/O, 1/l/I). */
export function generatePassword() {
  const bytes = new Uint32Array(12);
  (self.crypto || window.crypto).getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += ABC[bytes[i] % ABC.length];
    if (i === 3 || i === 7) out += '-';
  }
  // гарантуємо цифру, малу й велику літеру
  if (!/\d/.test(out) || !/[a-z]/.test(out) || !/[A-Z]/.test(out)) return generatePassword();
  return out;
}

/** Телефон для показу: +380631234567 → 063 123 45 67 (інші країни — як є). */
export function phoneLabel(p) {
  const m = /^\+380(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(p || '');
  return m ? `0${m[1]} ${m[2]} ${m[3]} ${m[4]}` : (p || '');
}

/** Людський текст помилки входу/реєстрації (повідомлення сервера вже українською). */
export function accountError(e) {
  if (e instanceof ApiError && e.code === 'NETWORK') return errorText(e);
  if (e instanceof ApiError && getLang() === 'en') {
    const key = 'acc.err.' + e.code;
    const s = t(key);
    if (s && s !== key) return s;
  }
  return errorText(e);
}

/** Кнопка «Увійти через Google» для батьків. onDone(result) — після входу. */
export function mountUserGoogle(host, { onDone, onError, text = 'continue_with' } = {}) {
  host.replaceChildren();
  if (!CONFIG.GOOGLE_CLIENT_ID) return;
  const slot = h('div', { class: 'gsi-slot' });
  host.append(slot);
  loadGsi().then(() => {
    window.google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      auto_select: false,
      callback: async (resp) => {
        slot.classList.add('is-busy');
        try { onDone && onDone(await loginGoogle(resp.credential)); }
        catch (e) { onError && onError(e); }
        finally { slot.classList.remove('is-busy'); }
      }
    });
    const dark = document.documentElement.dataset.theme === 'dark';
    const width = Math.min(360, Math.max(220, host.clientWidth || 320));
    window.google.accounts.id.renderButton(slot, { theme: dark ? 'filled_black' : 'outline', size: 'large', text, shape: 'pill', width, locale: getLang() });
  }).catch(() => { host.append(h('div', { class: 'field-error' }, t('login.gsiFail'))); });
}
