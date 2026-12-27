// Адміністратор: «Сповіщення» — написати власне повідомлення (усім / садочку / групі / одній людині),
// історія надісланих (скільки прочитали), які автоматичні сповіщення надсилати і «Для мене» —
// повідомлення самому адміністратору напередодні кінця прийому (окремо для кожної групи; лист і Telegram).
import { t } from '../i18n.js';
import { h, icon, debounce, fmtDateShort } from '../util.js';
import { CONFIG } from '../config.js';
import { api, errorText } from '../api.js';
import { openModal, confirmDialog, toast } from '../modal.js';
import { kindergartenLabel } from '../domain.js';
import { groupCount } from '../account-ui.js';
import { phoneLabel } from '../account.js';

const LINKS = [
  ['', 'anf.linkNone'], ['orders.html', 'anf.linkOrders'], ['prices.html', 'anf.linkPrices'], ['__custom', 'anf.linkCustom']
];
const AUTO_TYPES = ['blank', 'dl3', 'dl0', 'photos'];
const TG_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M21.2 4.4 2.9 11.5c-1.2.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.5c.2.6.4.8.9.8.4 0 .6-.2.9-.4l2.2-2.1 4.6 3.4c.8.5 1.4.2 1.6-.8l3-14.2c.3-1.2-.5-1.8-1.2-1.3zM9.8 14.2l-.4 4.1-1.5-4.6 10.4-6.6c.5-.3.9-.1.5.2z"/></svg>';

/** Текст «кому» для історії. */
export function audienceText(a = {}) {
  if (a.kind === 'all') return t('anf.toAll');
  if (a.kind === 'kg') return kindergartenLabel(a.kindergarten);
  if (a.kind === 'group') return t('anf.toGroupLabel', { kg: kindergartenLabel(a.kindergarten), n: a.group });
  if (a.kind === 'user') return a.name || t('anf.toUser');
  return '—';
}

function seg(items, current, onPick) {
  const btns = items.map(([v, key]) => {
    const b = h('button', { type: 'button', class: 'stg-opt', role: 'radio' }, h('span', null, t(key)));
    b.dataset.value = v;
    b.addEventListener('click', () => { mark(v); onPick(v); });
    return b;
  });
  const mark = (v) => btns.forEach((b) => { const on = b.dataset.value === v; b.classList.toggle('is-active', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
  mark(current);
  return h('div', { class: 'stg-seg anf-seg', role: 'radiogroup' }, btns);
}

/** opts.user — одразу написати цій людині (з «Користувачів»). */
export function openNotifyModal(opts = {}) {
  let tab = opts.tab || 'write';
  const tabsEl = h('div', { class: 'stg-tabs anf-tabs', role: 'tablist' });
  const pane = h('div', { class: 'anf-pane' });
  // ненадісланий текст повідомлення не зникає від випадкового Esc чи кліку повз вікно
  const m = openModal({
    title: t('anf.title'), size: 'lg', className: 'anf-modal', body: h('div', { class: 'anf-wrap' }, tabsEl, pane),
    isDirty: () => !!(draft.title.trim() || draft.body.trim())
  });

  function paintTabs() {
    tabsEl.replaceChildren(...[['write', 'anf.tabWrite', 'send'], ['sent', 'anf.tabSent', 'clock'], ['types', 'anf.tabTypes', 'gear'], ['mine', 'aal.tab', 'user']].map(([id, key, ic]) => {
      const a = h('button', { type: 'button', class: 'stg-tab' + (id === tab ? ' is-active' : ''), role: 'tab', 'aria-selected': id === tab ? 'true' : 'false' }, icon(ic, 16), h('span', null, t(key)));
      a.addEventListener('click', () => { tab = id; paintTabs(); render(); });
      return a;
    }));
  }

  function render() {
    if (tab === 'write') pane.replaceChildren(writeTab());
    else if (tab === 'sent') pane.replaceChildren(sentTab());
    else if (tab === 'mine') pane.replaceChildren(mineTab());
    else pane.replaceChildren(typesTab());
  }

  // --- написати -----------------------------------------------------------------
  const draft = { kind: opts.user ? 'user' : 'all', kindergarten: CONFIG.KINDERGARTENS[0] || '', group: '', user: opts.user || null, title: '', body: '', link: '', custom: '' };

  function writeTab() {
    const who = h('div', { class: 'anf-who' });
    const count = h('div', { class: 'anf-count' });
    const refreshCount = debounce(async () => {
      const a = audience();
      if (!a) { count.textContent = ''; return; }
      count.replaceChildren(h('span', { class: 'spin spin-sm' }));
      try {
        const d = await api('adminNotify', { audience: a, dryRun: true }, { retries: 0 });
        count.replaceChildren(icon('user', 15), h('span', null, t('anf.count', { n: d.count }) + (d.muted ? ' ' + t('anf.muted', { n: d.muted }) : '')));
      } catch (e) { count.textContent = errorText(e); }
    }, 250);

    function audience() {
      if (draft.kind === 'all') return { kind: 'all' };
      if (draft.kind === 'kg') return draft.kindergarten ? { kind: 'kg', kindergarten: draft.kindergarten } : null;
      if (draft.kind === 'group') return draft.kindergarten && draft.group ? { kind: 'group', kindergarten: draft.kindergarten, group: draft.group } : null;
      return draft.user ? { kind: 'user', userId: draft.user.id } : null;
    }

    function paintWho() {
      const parts = [];
      if (draft.kind === 'kg' || draft.kind === 'group') {
        const kg = h('select', { class: 'select', 'aria-label': t('acc.kindergarten') },
          CONFIG.KINDERGARTENS.map((k) => h('option', { value: k, selected: k === draft.kindergarten }, kindergartenLabel(k))));
        kg.addEventListener('change', () => { draft.kindergarten = kg.value; draft.group = ''; paintWho(); refreshCount(); });
        parts.push(kg);
      }
      if (draft.kind === 'group') {
        const n = groupCount(draft.kindergarten);
        const gr = h('select', { class: 'select', 'aria-label': t('acc.group') },
          h('option', { value: '' }, t('acc.groupPick')),
          Array.from({ length: n }, (_, i) => h('option', { value: String(i + 1), selected: String(i + 1) === draft.group }, t('acc.groupN', { n: i + 1 }))));
        gr.addEventListener('change', () => { draft.group = gr.value; refreshCount(); });
        parts.push(gr);
      }
      if (draft.kind === 'user') {
        if (draft.user) {
          const change = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t('anf.change'));
          change.addEventListener('click', () => { draft.user = null; paintWho(); refreshCount(); });
          parts.push(h('div', { class: 'anf-picked' }, icon('user', 16),
            h('b', null, draft.user.name || '—'), h('span', null, phoneLabel(draft.user.phone)), change));
        } else {
          const q = h('input', { class: 'input', type: 'search', placeholder: t('usr.search'), 'aria-label': t('usr.search') });
          const res = h('div', { class: 'anf-results' });
          const find = debounce(async () => {
            const query = q.value.trim();
            if (query.length < 2) { res.replaceChildren(); return; }
            try {
              const d = await api('adminListUsers', { query }, { retries: 0 });
              res.replaceChildren(...(d.users.length ? d.users.slice(0, 8).map((u) => {
                const b = h('button', { type: 'button', class: 'anf-res' }, h('b', null, u.name || '—'),
                  h('span', null, [phoneLabel(u.phone), kindergartenLabel(u.kindergarten), u.groupName ? t('acc.groupN', { n: u.groupName }) : ''].filter(Boolean).join(' · ')));
                b.addEventListener('click', () => { draft.user = u; paintWho(); refreshCount(); });
                return b;
              }) : [h('div', { class: 'anf-none' }, t('usr.none'))]));
            } catch (e) { res.replaceChildren(h('div', { class: 'anf-none' }, errorText(e))); }
          }, 250);
          q.addEventListener('input', find);
          parts.push(h('div', { class: 'anf-search' }, q, res));
          setTimeout(() => q.focus(), 0);
        }
      }
      who.replaceChildren(...parts);
    }

    const kinds = seg([['all', 'anf.toAll'], ['kg', 'anf.toKg'], ['group', 'anf.toGroup'], ['user', 'anf.toUser']], draft.kind, (v) => {
      draft.kind = v; paintWho(); refreshCount();
    });

    const title = h('input', { class: 'input', type: 'text', maxlength: '120', value: draft.title, placeholder: t('anf.titlePh') });
    title.addEventListener('input', () => { draft.title = title.value; });
    const body = h('textarea', { class: 'input anf-body', rows: '4', maxlength: '1000', placeholder: t('anf.bodyPh') });
    body.value = draft.body;
    body.addEventListener('input', () => { draft.body = body.value; });
    const custom = h('input', { class: 'input', type: 'text', maxlength: '300', value: draft.custom, placeholder: 'https://…', hidden: draft.link !== '__custom' });
    custom.addEventListener('input', () => { draft.custom = custom.value; });
    const link = h('select', { class: 'select' }, LINKS.map(([v, key]) => h('option', { value: v, selected: v === draft.link }, t(key))));
    link.addEventListener('change', () => { draft.link = link.value; custom.hidden = link.value !== '__custom'; if (!custom.hidden) custom.focus(); });

    const err = h('div', { class: 'field-error', role: 'alert', hidden: true });
    const send = h('button', { class: 'btn btn-primary', type: 'button' }, icon('send', 16), h('span', null, t('anf.send')));
    send.addEventListener('click', async () => {
      err.hidden = true;
      const a = audience();
      if (!a) { err.textContent = t(draft.kind === 'user' ? 'anf.errUser' : 'anf.errGroup'); err.hidden = false; return; }
      if (!draft.title.trim()) { err.textContent = t('anf.errTitle'); err.hidden = false; title.focus(); return; }
      const ok = await confirmDialog({ title: t('anf.confirmTitle'), text: t('anf.confirmText', { who: draft.kind === 'user' ? (draft.user.name || '') : audienceText(a) }), confirmText: t('anf.send') });
      if (!ok) return;
      send.disabled = true;
      try {
        const r = await api('adminNotify', { audience: a, title: draft.title, body: draft.body, link: draft.link === '__custom' ? draft.custom.trim() : draft.link }, { retries: 0 });
        toast(t('anf.sent', { n: r.sent }), 'success');
        Object.assign(draft, { title: '', body: '', link: '', custom: '' });
        tab = 'sent'; paintTabs(); render();
      } catch (e) { err.textContent = errorText(e); err.hidden = false; }
      finally { send.disabled = false; }
    });

    paintWho();
    refreshCount();
    return h('div', { class: 'anf-form' },
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('anf.to')), kinds, who, count),
      h('label', { class: 'field' }, h('span', { class: 'label' }, t('anf.titleLabel')), title),
      h('label', { class: 'field' }, h('span', { class: 'label' }, t('anf.bodyLabel')), body),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('anf.linkLabel')), h('div', { class: 'anf-link' }, link, custom)),
      err,
      h('div', { class: 'anf-bar' }, h('p', null, t('anf.channels')), send));
  }

  // --- надіслані -------------------------------------------------------------------
  function sentTab() {
    const box = h('div', { class: 'anf-sent' }, h('div', { class: 'usr-empty' }, h('span', { class: 'spin' })));
    api('adminNotifyHistory', {}, { retries: 0 }).then(({ items }) => {
      if (!items.length) { box.replaceChildren(h('div', { class: 'usr-empty' }, t('anf.noneSent'))); return; }
      box.replaceChildren(...items.map((b) => {
        const del = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('anf.deleteTitle') }, icon('trash', 15), h('span', null, t('anf.delete')));
        del.addEventListener('click', async () => {
          const ok = await confirmDialog({ title: t('anf.delete'), text: t('anf.deleteText'), confirmText: t('anf.delete'), danger: true });
          if (!ok) return;
          del.disabled = true;
          try { await api('adminNotifyDelete', { id: b.id }, { retries: 0 }); render(); } catch (e) { del.disabled = false; toast(errorText(e), 'error'); }
        });
        return h('div', { class: 'usr-row anf-item' },
          h('div', { class: 'usr-main' },
            h('b', null, b.title),
            b.body ? h('span', { class: 'anf-item-body' }, b.body) : null,
            h('span', { class: 'usr-meta' }, [audienceText(b.audience), fmtDateShort(b.createdAt), t('anf.readOf', { read: b.read, total: b.total })].join(' · '))),
          del);
      }));
    }).catch((e) => box.replaceChildren(h('div', { class: 'note note-error' }, errorText(e))));
    return box;
  }

  // --- які автоматичні надсилати ------------------------------------------------------
  function typesTab() {
    const box = h('div', { class: 'anf-types' }, h('div', { class: 'usr-empty' }, h('span', { class: 'spin' })));
    let cfg = null;
    const save = async (patch, sw) => {
      sw.disabled = true;
      try { cfg = (await api('adminSetNotifyConfig', patch, { retries: 0 })).config; paint(); toast(t('anf.saved'), 'success'); }
      catch (e) { sw.checked = !sw.checked; sw.disabled = false; toast(errorText(e), 'error'); }
    };
    function row(title, hint, checked, onChange, disabled) {
      const sw = h('input', { type: 'checkbox', class: 'ntf-switch', role: 'switch', checked, disabled, 'aria-label': title });
      sw.addEventListener('change', () => onChange(sw));
      return h('label', { class: 'ntf-row ntf-type' + (disabled ? ' is-off' : '') },
        h('div', { class: 'ntf-main' }, h('b', null, title), h('span', { class: 'ntf-status' }, hint)),
        h('div', { class: 'ntf-act' }, sw));
    }
    function paint() {
      const off = new Set(cfg.off);
      box.replaceChildren(...[
        h('p', { class: 'anf-note' }, t('anf.typesNote', { n: cfg.users })),
        h('div', { class: 'ntf-rows' },
          row(t('anf.auto'), t('anf.autoHint'), cfg.auto, (sw) => save({ auto: sw.checked }, sw)),
          ...AUTO_TYPES.map((k) => row(t('ntf.type.' + k), t('ntf.typeHint.' + k), cfg.auto && !off.has(k), (sw) => {
            const next = new Set(cfg.off);
            if (sw.checked) next.delete(k); else next.add(k);
            save({ off: [...next] }, sw);
          }, !cfg.auto))),
        h('p', { class: 'anf-note' }, t('anf.manualAlways')),
        cfg.telegram ? null : h('div', { class: 'note note-info anf-tgnote' }, t('anf.noTelegram'))].filter(Boolean));
    }
    api('adminNotifyConfig', {}, { retries: 0 }).then((d) => { cfg = d.config; paint(); })
      .catch((e) => box.replaceChildren(h('div', { class: 'note note-error' }, errorText(e))));
    return box;
  }

  // --- для мене: повідомлення адміністратору напередодні кінця прийому ---------------------
  function mineTab() {
    const box = h('div', { class: 'anf-types aal' }, h('div', { class: 'usr-empty' }, h('span', { class: 'spin' })));
    let cfg = null;
    let tgWait = null;
    const busy = (b, on) => { b.disabled = on; b.classList.toggle('is-busy', on); };
    const set = async (patch, sw) => {
      sw.disabled = true;
      try { cfg = (await api('adminSetAlerts', patch, { retries: 0 })).alerts; paint(); toast(t('anf.saved'), 'success'); }
      catch (e) { sw.checked = !sw.checked; sw.disabled = false; toast(errorText(e), 'error'); }
    };
    const sw = (checked, label, onChange, disabled) => {
      const el = h('input', { type: 'checkbox', class: 'ntf-switch', role: 'switch', checked, disabled, 'aria-label': label });
      el.addEventListener('change', () => onChange(el));
      return el;
    };
    const channel = (ico, title, status, action) => h('div', { class: 'ntf-row' },
      h('span', { class: 'ntf-ico' }, ico), h('div', { class: 'ntf-main' }, h('b', null, title), status),
      action ? h('div', { class: 'ntf-act' }, action) : null);

    function paint() {
      if (!m.el.isConnected || tab !== 'mine') return;
      const off = !cfg.deadlines;
      // лист
      const emailStatus = !cfg.emails.length
        ? h('span', { class: 'ntf-status is-warn' }, t('aal.emailNone'))
        : h('span', { class: 'ntf-status' + (cfg.email ? ' is-on' : '') }, cfg.email ? t('aal.emailOn', { to: cfg.emails.join(', ') }) : t('aal.emailOff'));
      const emailSw = sw(cfg.email && !!cfg.emails.length, t('aal.email'), (el) => set({ email: el.checked }, el), off || !cfg.emails.length);
      // Telegram
      const tgIcon = h('span', { class: 'ntf-tg' }); tgIcon.innerHTML = TG_SVG;
      let tgStatus, tgAction = null;
      if (!cfg.telegram) tgStatus = h('span', { class: 'ntf-status' }, t('anf.noTelegram'));
      else if (cfg.tg.length) {
        tgStatus = h('span', { class: 'ntf-status is-on' }, t('aal.tgOn', { names: cfg.tg.map((c) => c.name || 'Telegram').join(', ') }));
        tgAction = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t('ntf.disconnect'));
        tgAction.addEventListener('click', async () => {
          busy(tgAction, true);
          try { cfg = (await api('adminTgUnlink', {}, { retries: 0 })).alerts; paint(); } catch (e) { busy(tgAction, false); toast(errorText(e), 'error'); }
        });
      } else if (tgWait) {
        tgStatus = h('span', { class: 'ntf-status' }, t('ntf.tgWait'));
        tgAction = h('a', { class: 'btn btn-primary btn-sm', href: tgWait.url, target: '_blank', rel: 'noopener' }, h('span', null, t('ntf.tgOpen')), icon('arrowRight', 15));
      } else {
        tgStatus = h('span', { class: 'ntf-status' }, t('aal.tgOff'));
        tgAction = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('ntf.connect'));
        tgAction.addEventListener('click', async () => {
          busy(tgAction, true);
          try {
            const d = await api('adminTgLink', {}, { retries: 0 });
            tgWait = { url: d.url, until: Date.now() + 3 * 60 * 1000 };
            paint();                                   // далі — кнопка «Відкрити Telegram» (спливні вікна після запиту блокуються)
            pollTelegram();
          } catch (e) { busy(tgAction, false); toast(errorText(e), 'error'); }
        });
      }
      // перевірка
      const testBtn = h('button', { class: 'btn btn-ghost btn-sm aal-test', type: 'button' }, icon('send', 15), h('span', null, t('aal.test')));
      testBtn.addEventListener('click', async () => {
        busy(testBtn, true);
        try {
          const r = await api('adminAlertTest', {}, { retries: 0 });
          const where = [r.mail ? t('aal.viaEmail') : '', r.tg ? t('aal.viaTg') : ''].filter(Boolean).join(', ');
          toast(where ? t('aal.testSent', { where }) : t('aal.testNone'), where ? 'success' : 'error', 6000);
        } catch (e) { toast(errorText(e), 'error', 6000); }
        busy(testBtn, false);
      });

      box.replaceChildren(
        h('p', { class: 'anf-note' }, t('aal.note')),
        h('div', { class: 'ntf-rows' },
          h('label', { class: 'ntf-row ntf-type' },
            h('div', { class: 'ntf-main' }, h('b', null, t('aal.deadlines')), h('span', { class: 'ntf-status' }, t('aal.deadlinesHint'))),
            h('div', { class: 'ntf-act' }, sw(cfg.deadlines, t('aal.deadlines'), (el) => set({ deadlines: el.checked }, el))))),
        h('h3', { class: 'aal-sub' + (off ? ' is-off' : '') }, t('aal.where')),
        h('div', { class: 'ntf-rows' + (off ? ' is-off' : '') },
          channel(icon('mail', 20), t('aal.email'), emailStatus, emailSw),
          channel(tgIcon, 'Telegram', tgStatus, tgAction)),
        h('div', { class: 'aal-foot' }, testBtn));
    }

    async function pollTelegram() {
      while (tgWait && Date.now() < tgWait.until) {
        await new Promise((r) => setTimeout(r, 4000));
        if (!tgWait || !m.el.isConnected) return;
        try {
          const d = await api('adminTgCheck', {}, { retries: 0 });
          if (d.alerts.tg.length) { cfg = d.alerts; tgWait = null; paint(); toast(t('ntf.tgDone'), 'success'); return; }
        } catch (e) { /* спробуємо ще */ }
      }
      if (tgWait) { tgWait = null; paint(); }
    }

    api('adminAlerts', {}, { retries: 0 }).then((d) => { cfg = d.alerts; paint(); })
      .catch((e) => box.replaceChildren(h('div', { class: 'note note-error' }, errorText(e))));
    return box;
  }

  paintTabs();
  render();
  return m;
}
