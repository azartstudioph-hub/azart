// «Сповіщення»: дзвіночок із лічильником у шапці, бокова панель зі списком
// і смужка під шапкою «Увімкніть сповіщення», якщо жоден спосіб ще не підключено.
import { t, getLang } from './i18n.js';
import { h, icon, store } from './util.js';
import { CONFIG } from './config.js';
import { api } from './api.js';
import { getUser, getUserToken, onSessionChange } from './session.js';
import { pushSupport, pushPermission, currentSubscription, enablePush } from './push.js';
import { toast } from './modal.js';

const CACHE = 'azart_inbox';
const state = { items: [], unread: 0, tg: false, tgAvail: false, loadedAt: 0, loading: null, error: false };
const listeners = new Set();
const emit = () => listeners.forEach((fn) => fn(state));
export const onInbox = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// Останній відомий стан — щоб лічильник з'являвся одразу, ще до відповіді сервера
(function restore() {
  const u = getUser();
  const c = store.getJson(CACHE);
  if (u && c && c.userId === u.id) { state.items = c.items || []; state.unread = c.unread || 0; state.tg = !!c.tg; }
})();

function save() {
  const u = getUser();
  if (u) store.setJson(CACHE, { userId: u.id, items: state.items.slice(0, 30), unread: state.unread, tg: state.tg });
}

function apply(d) {
  state.items = d.items || [];
  state.unread = d.unread || 0;
  if ('tg' in d) state.tg = !!d.tg;
  if ('tgAvail' in d) state.tgAvail = !!d.tgAvail;
  state.loadedAt = Date.now();
  state.error = false;
  save();
  emit();
}

export function loadInbox({ force = false } = {}) {
  if (!getUserToken()) return Promise.resolve(state);
  if (state.loading) return state.loading;
  if (!force && Date.now() - state.loadedAt < 30000) return Promise.resolve(state);
  // після відповіді (і коли сповіщень немає) панель перемальовується вже без «завантаження»
  state.loading = api('notifList', {}, { auth: false, retries: 0 })
    .then(apply)
    .catch(() => { state.error = true; })
    .then(() => { state.loading = null; emit(); return state; });
  emit();
  return state.loading;
}

/** Позначити прочитаними (одразу на екрані, сервер — у фоні). */
export function markRead(ids) {
  const all = ids === 'all';
  const set = new Set(all ? [] : ids);
  let changed = 0;
  state.items.forEach((n) => { if (!n.read && (all || set.has(n.id))) { n.read = true; changed++; } });
  if (!changed && !all) return;
  state.unread = all ? 0 : Math.max(0, state.unread - changed);
  save();
  emit();
  const body = all ? { all: true } : { ids: [...set] };
  return api('notifRead', body, { auth: false, retries: 1 }).then(apply).catch(() => {});
}

/** Позначити, не чекаючи відповіді (перед переходом на іншу сторінку). */
function markReadBeacon(id) {
  const n = state.items.find((x) => x.id === id);
  if (n && !n.read) { n.read = true; state.unread = Math.max(0, state.unread - 1); save(); emit(); }
  const payload = JSON.stringify({ action: 'notifRead', ids: [id], utoken: getUserToken() });
  try { if (navigator.sendBeacon && navigator.sendBeacon(CONFIG.API_URL, new Blob([payload], { type: 'text/plain;charset=utf-8' }))) return; } catch (e) { /* далі звичайний запит */ }
  api('notifRead', { ids: [id] }, { auth: false, retries: 0 }).catch(() => {});
}

// --- вигляд ---------------------------------------------------------------------

const TYPE_ICON = { blank: 'image', deadline: 'calendar', photos: 'image', test: 'check', info: 'info' };

function ago(iso) {
  const ts = Date.parse(iso || '');
  if (!ts) return '';
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return t('inbox.now');
  if (min < 60) return t('inbox.min', { n: min });
  const hrs = Math.round(min / 60);
  if (hrs < 24) return t('inbox.hours', { n: hrs });
  const d = new Date(ts), y = new Date(); y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return t('inbox.yesterday');
  return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-GB' : 'uk-UA', { day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }).format(d);
}

function itemEl(n) {
  const link = n.link || '';
  const el = h(link ? 'a' : 'div', { class: 'inbox-item' + (n.read ? '' : ' is-unread'), href: link || null },
    h('span', { class: 'inbox-ico is-' + (n.type || 'info') }, icon(TYPE_ICON[n.type] || 'bell', 18)),
    h('span', { class: 'inbox-text' },
      h('b', null, n.title),
      n.body ? h('span', { class: 'inbox-body' }, n.body) : null,
      h('time', { datetime: n.createdAt }, ago(n.createdAt))),
    n.read ? null : h('span', { class: 'inbox-dot', 'aria-label': t('inbox.unread') }));
  el.addEventListener('click', () => {
    if (!n.read) { if (link) markReadBeacon(n.id); else markRead([n.id]); }
  });
  return el;
}

let openPanel = null;

export function openInbox() {
  if (openPanel) return;
  const list = h('div', { class: 'inbox-list', role: 'list' });
  const readAll = h('button', { class: 'inbox-readall', type: 'button' }, icon('checkBold', 15), h('span', null, t('inbox.readAll')));
  readAll.addEventListener('click', () => markRead('all'));
  const close = h('button', { class: 'inbox-close', type: 'button', 'aria-label': t('common.close'), title: t('common.close') }, icon('close', 20));
  const panel = h('aside', { class: 'inbox', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'inbox-title', tabindex: '-1' },
    h('header', { class: 'inbox-head' },
      h('h2', { id: 'inbox-title' }, t('inbox.title')),
      readAll, close),
    list,
    h('footer', { class: 'inbox-foot' },
      h('a', { href: 'settings.html#notify' }, icon('gear', 16), h('span', null, t('inbox.settings')))));
  const overlay = h('div', { class: 'inbox-overlay' }, panel);
  const prevFocus = document.activeElement;

  const paint = () => {
    readAll.hidden = !state.unread;
    if (!state.items.length) {
      list.replaceChildren(state.loading
        ? h('div', { class: 'inbox-empty' }, h('span', { class: 'spin' }))
        : h('div', { class: 'inbox-empty' },
          h('span', { class: 'inbox-empty-ico' }, icon(state.error ? 'info' : 'bell', 26)),
          h('b', null, t(state.error ? 'inbox.errorTitle' : 'inbox.emptyTitle')),
          h('p', null, t(state.error ? 'inbox.errorText' : 'inbox.emptyText'))));
      return;
    }
    list.replaceChildren(...state.items.map(itemEl));
  };
  const off = onInbox(paint);
  paint();

  function shut() {
    if (!openPanel) return;
    openPanel = null;
    off();
    document.removeEventListener('keydown', onKey);
    overlay.classList.remove('is-open');
    document.documentElement.classList.remove('inbox-lock');
    setTimeout(() => overlay.remove(), 220);
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  }
  function onKey(e) { if (e.key === 'Escape') shut(); }
  close.addEventListener('click', shut);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) shut(); });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  document.documentElement.classList.add('inbox-lock');
  requestAnimationFrame(() => { overlay.classList.add('is-open'); panel.focus(); });
  openPanel = { shut };
  loadInbox({ force: true });
}

export const closeInbox = () => openPanel && openPanel.shut();

/** Дзвіночок у шапці (лише для тих, хто увійшов). */
export function inboxButton() {
  const badge = h('span', { class: 'bell-badge', 'aria-hidden': 'true' });
  const btn = h('button', { class: 'theme-btn hdr-bell', type: 'button' }, icon('bell', 18), badge);
  const paint = () => {
    btn.hidden = !getUserToken();
    const n = state.unread;
    badge.hidden = !n;
    badge.textContent = n > 9 ? '9+' : String(n);
    const label = n ? t('inbox.titleN', { n }) : t('inbox.title');
    btn.title = label;
    btn.setAttribute('aria-label', label);
  };
  btn.addEventListener('click', openInbox);
  onInbox(paint);
  onSessionChange(() => {
    if (!getUserToken()) { state.items = []; state.unread = 0; store.remove(CACHE); closeInbox(); }
    paint();
    loadInbox({ force: true });
  });
  paint();
  return btn;
}

let started = false;
/** Старт на кожній сторінці: завантажити, оновлювати, позначити перехід з push/Telegram/листа. */
export function startInbox() {
  if (started) return;
  started = true;
  const params = new URLSearchParams(location.search);
  const fromNtf = params.get('ntf');
  if (fromNtf) {
    params.delete('ntf');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    if (getUserToken()) markReadBeacon(fromNtf);
  }
  if (!getUserToken()) return;
  loadInbox({ force: true });
  if (location.hash === '#inbox') { history.replaceState(null, '', location.pathname + location.search); openInbox(); }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadInbox(); });
  setInterval(() => { if (document.visibilityState === 'visible') loadInbox(); }, 5 * 60 * 1000);
  // service worker push бере токен з IndexedDB — тримаємо його свіжим
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg) import('./push.js').then((m) => m.syncSwConfig());
    }).catch(() => {});
  }
}

// --- смужка «Увімкніть сповіщення» ---------------------------------------------------

const PROMPT_OFF = 'azart_ntf_prompt_off';

/** Під шапкою: якщо ні push на цьому пристрої, ні Telegram не підключено. Хрестик ховає назавжди (для цього акаунта тут). */
export async function mountNotifyPrompt(headerEl) {
  const u = getUser();
  if (!u || !headerEl || /settings\.html$/.test(location.pathname)) return;
  const off = store.getJson(PROMPT_OFF) || {};
  if (off[u.id]) return;
  await loadInbox();
  if (state.error || state.tg || !getUserToken()) return;
  if (await currentSubscription()) return;
  const support = pushSupport();
  const canPush = support === 'ok' && pushPermission() !== 'denied';
  let text, action;
  if (canPush) {
    text = t('prompt.text');
    action = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('prompt.enable'));
    action.addEventListener('click', async () => {
      action.disabled = true;
      try {
        await enablePush();
        bar.remove();
        toast(t('ntf.pushDone'), 'success');
      } catch (e) {
        action.disabled = false;
        const m = e && e.message;
        if (m === 'DENIED') { location.href = 'settings.html#notify'; return; }
        toast(m === 'DISMISSED' ? t('ntf.pushDismissed') : t('ntf.pushFail'), 'error', 6000);
      }
    });
  } else if (state.tgAvail || support === 'ios-install') {
    text = t(support === 'ios-install' ? 'prompt.textIos' : 'prompt.textTg');
    action = h('a', { class: 'btn btn-primary btn-sm', href: 'settings.html#notify' }, t('prompt.setup'));
  } else return;
  const close = h('button', { class: 'ntf-prompt-x', type: 'button', 'aria-label': t('prompt.hide'), title: t('prompt.hide') }, icon('close', 18));
  close.addEventListener('click', () => {
    const o = store.getJson(PROMPT_OFF) || {};
    o[u.id] = Date.now();
    store.setJson(PROMPT_OFF, o);
    bar.remove();
  });
  const bar = h('div', { class: 'ntf-prompt', role: 'region', 'aria-label': t('inbox.title') },
    h('div', { class: 'container ntf-prompt-in' },
      h('span', { class: 'ntf-prompt-ico' }, icon('bell', 18)),
      h('p', null, text),
      action, close));
  if (document.contains(headerEl) && !document.querySelector('.ntf-prompt')) headerEl.after(bar);
}
