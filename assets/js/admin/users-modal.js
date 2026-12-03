// Адміністратор: зареєстровані батьки (аркуш Users) і скидання пароля тим, хто його забув.
import { t } from '../i18n.js';
import { h, icon, debounce, copyText, fmtDateShort } from '../util.js';
import { api, errorText } from '../api.js';
import { openModal, confirmDialog, toast } from '../modal.js';
import { kindergartenLabel } from '../domain.js';
import { phoneLabel } from '../account.js';
import { groupLabel } from '../account-ui.js';
import { openNotifyModal } from './notify-modal.js';

export function openUsersModal() {
  const search = h('input', { class: 'input', type: 'search', placeholder: t('usr.search'), 'aria-label': t('usr.search'), autofocus: true });
  const count = h('div', { class: 'usr-count' });
  const list = h('div', { class: 'usr-list' }, h('div', { class: 'usr-empty' }, h('span', { class: 'spin' })));
  let seq = 0;

  async function load() {
    const my = ++seq;
    try {
      const d = await api('adminListUsers', { query: search.value.trim() });
      if (my !== seq) return;
      count.textContent = t('usr.count', { n: d.total });
      list.replaceChildren(...(d.users.length ? d.users.map(row) : [h('div', { class: 'usr-empty' }, t(search.value.trim() ? 'usr.none' : 'usr.noneYet'))]));
    } catch (e) {
      if (my === seq) list.replaceChildren(h('div', { class: 'note note-error' }, errorText(e)));
    }
  }

  function row(u) {
    const reset = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('usr.resetTitle') }, icon('key', 15), h('span', null, t('usr.reset')));
    reset.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: t('usr.reset'), text: t('usr.resetText', { name: u.name || u.phone }), confirmText: t('usr.resetBtn') });
      if (!ok) return;
      reset.disabled = true;
      try {
        const d = await api('adminResetUserPassword', { id: u.id });
        showTemp(u, d.password);
      } catch (e) { toast(errorText(e), 'error'); }
      finally { reset.disabled = false; }
    });
    const write = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('anf.writeTitle') }, icon('send', 15), h('span', null, t('anf.write')));
    write.addEventListener('click', () => openNotifyModal({ user: u }));
    return h('div', { class: 'usr-row' },
      h('div', { class: 'usr-main' },
        h('b', null, u.name || '—', u.google ? h('span', { class: 'usr-g', title: 'Google' }, 'G') : null),
        h('span', null, [phoneLabel(u.phone), u.email].filter(Boolean).join(' · ') || '—'),
        h('span', { class: 'usr-meta' }, [kindergartenLabel(u.kindergarten), groupLabel(u.groupName)].filter(Boolean).join(', ') || t('usr.noKg'),
          ' · ', t('usr.since', { date: fmtDateShort(u.createdAt) }))),
      h('div', { class: 'usr-acts' }, write, reset));
  }

  function showTemp(u, password) {
    const copy = h('button', { class: 'btn btn-primary', type: 'button' }, icon('copy', 16), h('span', null, t('usr.copy')));
    copy.addEventListener('click', async () => { if (await copyText(password)) toast(t('usr.copied'), 'success'); });
    const m = openModal({
      title: t('usr.tempTitle'), size: 'sm',
      body: h('div', { class: 'usr-temp' },
        h('p', null, t('usr.tempText', { name: u.name || phoneLabel(u.phone) })),
        h('div', { class: 'usr-pass' }, password),
        h('p', { class: 'usr-meta' }, t('usr.tempHint'))),
      actions: [copy, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, t('common.close'))]
    });
  }

  search.addEventListener('input', debounce(load, 300));
  openModal({ title: t('usr.title'), size: 'lg', body: h('div', { class: 'usr-wrap' }, h('div', { class: 'usr-top' }, search, count), list) });
  load();
}
