// Нещодавно видалене: сервер добу зберігає копію свята (з усіма замовленнями) або замовлення.
// Список із кнопками «Відновити» — в адмінці поруч із бланками; одразу після видалення — ще й у тості.
import { h, icon } from '../util.js';
import { t, plural } from '../i18n.js';
import { api, errorText } from '../api.js';
import { formatMoney } from '../pricing.js';
import { kindergartenLabel } from '../domain.js';
import { toast } from '../modal.js';

const SHOW = 3;                       // більше — під кнопкою «Показати всі»
const UNDO_KEY = 'azart_deleted';     // щойно видалене замовлення: тост на сторінці списку

export const restoreDeleted = (batch) => api('restoreDeleted', { batch }, { retries: 0, timeout: 90000 });

/** «ще 23 год» / «ще 40 хв»; '' — час вийшов. */
export function timeLeft(until, now = Date.now()) {
  const min = Math.floor((Date.parse(until) - now) / 60000);
  if (!(min > 0)) return '';
  return min >= 60 ? t('trash.leftH', { n: Math.floor(min / 60) }) : t('trash.leftM', { n: min });
}

/** list — з сервера (новіші першими); onRestored(result) — оновити бланки. */
export function trashBox(list, onRestored) {
  const box = h('section', { class: 'adm-trash', 'aria-label': t('trash.title') });
  let all = false;

  function row(x) {
    const left = timeLeft(x.until);
    if (!left) return null;
    const album = x.kind === 'album';
    const title = album ? t('trash.album', { title: x.title }) : t('trash.order', { name: x.title || '—' });
    const sub = (album
      ? [kindergartenLabel(x.kindergarten), plural('admin.orders', x.orders || 0)]
      : [x.albumTitle, x.groupName, plural('acc.photos', x.photos || 0)])
      .concat(x.sum ? `${formatMoney(x.sum)} ${t('common.currency')}` : '').filter(Boolean).join(' · ');
    const btn = h('button', { class: 'btn btn-outline btn-sm adm-trash-btn', type: 'button', disabled: !!x.needAlbum }, icon('undo', 16), h('span', null, t('trash.restore')));
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.replaceChildren(h('span', { class: 'spin' }), h('span', null, t('trash.restoring')));
      try {
        onRestored(await restoreDeleted(x.batch));
      } catch (e) {
        btn.disabled = false;
        btn.replaceChildren(icon('undo', 16), h('span', null, t('trash.restore')));
        toast(errorText(e), 'error', 7000);
      }
    });
    return h('div', { class: 'adm-trash-row' },
      h('div', { class: 'adm-trash-main' }, h('b', null, title), h('span', null, sub),
        h('span', { class: 'adm-trash-left' }, x.needAlbum ? t('trash.needAlbum') : left)),
      btn);
  }

  function paint() {
    const rows = list.map(row).filter(Boolean);
    box.hidden = !rows.length;
    const more = rows.length > SHOW && !all ? h('button', { class: 'adm-link', type: 'button' }, t('trash.showAll', { n: rows.length })) : null;
    if (more) more.addEventListener('click', () => { all = true; paint(); });
    box.replaceChildren(...[
      h('div', { class: 'adm-trash-head' }, icon('trash', 18), h('h2', null, t('trash.title')), h('span', null, t('trash.hint'))),
      ...(all ? rows : rows.slice(0, SHOW)), more].filter(Boolean));
  }
  paint();
  return box;
}

/** Замовлення видалено на його сторінці — запам'ятати, щоб список запропонував «Повернути». */
export function rememberDeleted(batch, name) {
  if (!batch) return;
  try { sessionStorage.setItem(UNDO_KEY, JSON.stringify({ batch, name, at: Date.now() })); } catch (e) { /* приватний режим */ }
}

/** Список замовлень: тост «Замовлення видалено — Повернути» (раз і лише одразу після видалення). */
export function offerUndo(onRestored) {
  let u = null;
  try { u = JSON.parse(sessionStorage.getItem(UNDO_KEY) || 'null'); sessionStorage.removeItem(UNDO_KEY); } catch (e) { /* ignore */ }
  if (!u || !u.batch || Date.now() - u.at > 60000) return;
  toast(t('trash.orderDeleted', { name: u.name || '—' }), 'info', 10000, {
    action: { label: t('trash.undo'), onClick: () => { restoreDeleted(u.batch).then(onRestored).catch((e) => toast(errorText(e), 'error', 7000)); } }
  });
}
