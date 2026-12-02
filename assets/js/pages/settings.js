// Налаштування сайту: сповіщення (для тих, хто увійшов), тема й мова.
import { mountLayout } from '../layout.js';
import { t, getLang, setLang } from '../i18n.js';
import { h, icon, $ } from '../util.js';
import { getMode, setMode } from '../theme.js';
import { api, errorText, ApiError } from '../api.js';
import { getUser, onSessionChange } from '../session.js';
import { toast } from '../modal.js';
import { openInbox } from '../inbox.js';
import { pushSupport, pushPermission, currentSubscription, enablePush, disablePush } from '../push.js';

mountLayout({ active: null });
document.title = t('nav.settings') + ' — AZART';

/** Група кнопок-перемикачів (одна обрана). */
function choice(label, items, current, onPick) {
  const opts = items.map(([value, text, ic]) => {
    const b = h('button', { type: 'button', class: 'stg-opt', role: 'radio' }, ic ? icon(ic, 18) : null, h('span', null, text));
    b.dataset.value = value;
    return b;
  });
  const mark = (v) => opts.forEach((b) => {
    const on = b.dataset.value === v;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  opts.forEach((b) => b.addEventListener('click', () => { mark(b.dataset.value); onPick(b.dataset.value); }));
  mark(current);
  window.addEventListener('azart-theme', (e) => { if (items.some(([v]) => v === e.detail)) mark(e.detail); });
  return h('div', { class: 'stg-seg', role: 'radiogroup', 'aria-label': label }, opts);
}

function section(title, desc, control) {
  return h('section', { class: 'stg-card' },
    h('div', { class: 'stg-text' }, h('h2', null, title), desc ? h('p', null, desc) : null),
    control);
}

// --- сповіщення ---------------------------------------------------------------------

const TG_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M21.2 4.4 2.9 11.5c-1.2.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.5c.2.6.4.8.9.8.4 0 .6-.2.9-.4l2.2-2.1 4.6 3.4c.8.5 1.4.2 1.6-.8l3-14.2c.3-1.2-.5-1.8-1.2-1.3zM9.8 14.2l-.4 4.1-1.5-4.6 10.4-6.6c.5-.3.9-.1.5.2z"/></svg>';

function notifyRow(iconEl, title, statusEl, actionEl) {
  return h('div', { class: 'ntf-row' },
    h('span', { class: 'ntf-ico' }, iconEl),
    h('div', { class: 'ntf-main' }, h('b', null, title), statusEl),
    actionEl ? h('div', { class: 'ntf-act' }, actionEl) : null);
}

function busy(btn, on) { btn.disabled = on; btn.classList.toggle('is-busy', on); }

function notifySection() {
  const box = h('section', { class: 'stg-card stg-notify', id: 'notify' });
  const head = h('div', { class: 'stg-text' }, h('h2', null, t('ntf.title')), h('p', null, t('ntf.sub')));
  const rows = h('div', { class: 'ntf-rows' }, h('div', { class: 'ntf-loading' }, h('span', { class: 'spin' })));
  box.append(head, rows);

  if (!getUser()) {
    rows.replaceChildren(h('div', { class: 'ntf-guest' },
      h('p', null, t('ntf.guest')),
      h('a', { class: 'btn btn-primary btn-sm', href: 'login.html?next=' + encodeURIComponent('settings.html#notify') }, t('acc.login'))));
    return box;
  }

  let settings = null;
  let tgWait = null;

  async function render() {
    const s = settings;
    // 1. Скринька на сайті — завжди
    const inboxBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: openInbox }, t('ntf.open'));
    const list = [notifyRow(icon('bell', 20), t('ntf.inbox'), h('span', { class: 'ntf-status is-on' }, t('ntf.always')), inboxBtn)];

    // 2. Telegram (лише якщо бот налаштовано)
    if (s.telegram.available) {
      let status, action;
      if (s.telegram.linked) {
        status = h('span', { class: 'ntf-status is-on' }, t('ntf.tgOn', { name: s.telegram.name || 'Telegram' }));
        action = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t('ntf.disconnect'));
        action.addEventListener('click', async () => {
          busy(action, true);
          try { settings = (await api('tgUnlink', {}, { auth: false })).settings; render(); } catch (e) { busy(action, false); toast(errorText(e), 'error'); }
        });
      } else if (tgWait) {
        status = h('span', { class: 'ntf-status' }, t('ntf.tgWait'));
        action = h('a', { class: 'btn btn-primary btn-sm', href: tgWait.url, target: '_blank', rel: 'noopener' }, h('span', null, t('ntf.tgOpen')), icon('arrowRight', 15));
      } else {
        status = h('span', { class: 'ntf-status' }, t('ntf.tgOff'));
        action = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('ntf.connect'));
        action.addEventListener('click', async () => {
          busy(action, true);
          try {
            const d = await api('tgLink', {}, { auth: false, retries: 0 });
            tgWait = { url: d.url, until: Date.now() + 3 * 60 * 1000 };
            render();
            pollTelegram();
          } catch (e) { busy(action, false); toast(errorText(e), 'error'); }
        });
      }
      const tgIcon = h('span', { class: 'ntf-tg' }); tgIcon.innerHTML = TG_SVG;
      list.push(notifyRow(tgIcon, 'Telegram', status, action));
    }

    // 3. Push від браузера на цьому пристрої
    const support = pushSupport();
    const sub = support === 'ok' ? await currentSubscription() : null;
    let pStatus, pAction = null;
    if (support === 'ios-install') pStatus = h('span', { class: 'ntf-status' }, t('ntf.pushIos'));
    else if (support !== 'ok') pStatus = h('span', { class: 'ntf-status' }, t('ntf.pushNo'));
    else if (pushPermission() === 'denied') pStatus = h('span', { class: 'ntf-status is-warn' }, t('ntf.pushDenied'));
    else if (sub) {
      pStatus = h('span', { class: 'ntf-status is-on' }, t('ntf.pushOn'));
      pAction = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t('ntf.turnOff'));
      pAction.addEventListener('click', async () => {
        busy(pAction, true);
        try { const st = await disablePush(); if (st) settings = st; render(); } catch (e) { busy(pAction, false); toast(errorText(e), 'error'); }
      });
    } else {
      pStatus = h('span', { class: 'ntf-status' }, t('ntf.pushOff'));
      pAction = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('ntf.turnOn'));
      pAction.addEventListener('click', async () => {
        busy(pAction, true);
        try { settings = await enablePush(); render(); toast(t('ntf.pushDone'), 'success'); } catch (e) {
          busy(pAction, false);
          const m = e && e.message;
          toast(m === 'DENIED' ? t('ntf.pushDenied') : m === 'DISMISSED' ? t('ntf.pushDismissed') : e instanceof ApiError ? errorText(e) : t('ntf.pushFail'), 'error', 6000);
          if (m === 'DENIED') render();
        }
      });
    }
    list.push(notifyRow(icon('monitor', 20), t('ntf.push'), pStatus, pAction));

    // 4. Email
    let eStatus, eAction = null;
    if (!s.email.address) {
      eStatus = h('span', { class: 'ntf-status' }, t('ntf.emailNone'), ' ', h('a', { href: 'cabinet.html' }, t('ntf.emailAdd')));
    } else {
      eStatus = h('span', { class: 'ntf-status' + (s.email.on ? ' is-on' : '') }, s.email.address);
      const sw = h('input', { type: 'checkbox', class: 'ntf-switch', role: 'switch', checked: s.email.on, 'aria-label': t('ntf.email') });
      sw.addEventListener('change', async () => {
        sw.disabled = true;
        try { settings = (await api('notifPrefs', { email: sw.checked }, { auth: false })).settings; render(); } catch (e) { sw.checked = !sw.checked; sw.disabled = false; toast(errorText(e), 'error'); }
      });
      eAction = sw;
    }
    list.push(notifyRow(icon('mail', 20), t('ntf.email'), eStatus, eAction));

    // перевірка
    const test = h('button', { class: 'btn btn-outline btn-sm ntf-test', type: 'button' }, icon('send', 16), h('span', null, t('ntf.test')));
    test.addEventListener('click', async () => {
      busy(test, true);
      try { await api('notifTest', {}, { auth: false, retries: 0 }); toast(t('ntf.testSent'), 'success'); openInbox(); } catch (e) { toast(errorText(e), 'error'); }
      finally { busy(test, false); }
    });
    rows.replaceChildren(...list, h('div', { class: 'ntf-foot' }, h('p', null, t('ntf.note')), test));
  }

  async function pollTelegram() {
    while (tgWait && Date.now() < tgWait.until) {
      await new Promise((r) => setTimeout(r, 4000));
      if (!tgWait) return;
      try {
        const d = await api('tgCheck', {}, { auth: false, retries: 0 });
        if (d.settings.telegram.linked) { settings = d.settings; tgWait = null; render(); toast(t('ntf.tgDone'), 'success'); return; }
      } catch (e) { /* спробуємо ще */ }
    }
    if (tgWait) { tgWait = null; render(); }
  }

  api('notifSettings', {}, { auth: false })
    .then((d) => { settings = d.settings; return render(); })
    .catch((e) => rows.replaceChildren(h('div', { class: 'note note-error' }, errorText(e))));
  return box;
}

// --- сторінка -----------------------------------------------------------------------

function renderPage() {
  $('#app').replaceChildren(h('div', { class: 'container stg-wrap' },
    h('header', { class: 'page-head' },
      h('h1', { class: 'page-title' }, t('stg.title')),
      h('p', { class: 'page-sub' }, t('stg.sub'))),
    notifySection(),
    section(t('stg.theme'), t('stg.themeHint'), choice(t('stg.theme'),
      [['system', t('stg.themeSystem'), 'auto'], ['light', t('stg.themeLight'), 'sun'], ['dark', t('stg.themeDark'), 'moon']],
      getMode(), (m) => setMode(m))),
    section(t('stg.lang'), null, choice(t('stg.lang'),
      [['uk', 'Українська'], ['en', 'English']],
      getLang(), (l) => { if (l !== getLang()) setLang(l); })),
    h('div', { class: 'acc-box acc-soon stg-soon' }, icon('gear', 22),
      h('div', null, h('b', null, t('stg.soonTitle')), h('p', null, t('stg.soonText'))))));
  if (location.hash === '#notify') requestAnimationFrame(() => document.getElementById('notify').scrollIntoView({ block: 'start' }));
}

renderPage();
let who = getUser() && getUser().id;
onSessionChange(() => { const now = getUser() && getUser().id; if (now !== who) { who = now; renderPage(); } });
