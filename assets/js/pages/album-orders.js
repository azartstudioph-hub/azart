// Список замовлень бланка (за потреби — однієї групи).
// Сторонні бачать скорочені імена (або лише кількість) і кількість фото — без сум і телефонів;
// повністю — адміністратор і власник свого замовлення. Загальну суму та «Друкувати» бачить лише адміністратор.
import { mountLayout } from '../layout.js';
import { t, plural } from '../i18n.js';
import { h, icon, params, buildUrl, initials, debounce, $ } from '../util.js';
import { api, logout, isAdminLoggedIn, ApiError, errorText } from '../api.js';
import { markButtons, settleOf } from '../admin/marks.js';
import { offerUndo } from '../admin/trash.js';
import { toast, confirmDialog } from '../modal.js';
import { loadInto } from '../ui.js';
import { formatMoney } from '../pricing.js';

mountLayout({ active: 'orders' });

const q = params();
const albumId = q.get('album') || '';
const groupId = q.get('group') || '';
const groupName = q.get('groupName') || '';

const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

const app = $('#app');
const back = h('a', { class: 'back-link', href: 'orders.html' }, icon('arrowLeft', 18), h('span', null, t('blanks.back')));
const titleEl = h('h1', { class: 'page-title' }, '…');
const subEl = h('p', { class: 'page-sub small' }, t('aorders.sub') + (groupName ? ' · ' + groupName : ''));
const box = h('div', { class: 'aord-box' });
app.append(h('div', { class: 'container aord-wrap' },
  back,
  h('header', { class: 'page-head aord-head' }, titleEl, subEl),
  box));

const DIGITAL = /електрон/i;
const phoneText = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  const n = d.length === 12 && d.startsWith('380') ? '0' + d.slice(3) : d.length === 10 && d.startsWith('0') ? d : '';
  return n ? `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6, 8)} ${n.slice(8, 10)}` : (p || '');
};
const hasDigital = (o) => (o.items || []).some((i) => DIGITAL.test(i.photoFormat || ''));

/** Картка замовлення для адміністратора: телефон, кількість фото, спосіб оплати, видача. */
function adminCard(o, onChange) {
  const pay = o.paid ? h('span', { class: 'paid-badge' }, icon('checkBold', 15), h('span', null, t('pay.paid')))
    : o.payMethod === 'cash' ? h('span', { class: 'acc-order-tag' }, icon('cash', 13), h('span', null, t('acc.ordersCash')))
      // готівку вже отримано — спосіб оплати видно з відмітки нижче
      : o.cashAt ? null : h('span', { class: 'acc-order-tag is-muted' }, t('aorders.payNone'));
  // після відмітки картка перемальовується вся: «Доплата …» зникає разом із кнопкою
  const again = () => { card.replaceWith(adminCard(o, onChange)); if (onChange) onChange(); };
  const card = h('article', { class: 'aord-card aord-card-admin' },
    h('div', { class: 'aord-who' },
      h('span', { class: 'aord-ava', 'aria-hidden': 'true' }, initials(o.clientName)),
      h('div', { class: 'aord-who-main' },
        h('h2', { class: 'aord-name' }, o.clientName || '—'),
        o.phone ? h('a', { class: 'aord-phone', href: 'tel:' + String(o.phone).replace(/[^\d+]/g, '') }, icon('phone', 13), phoneText(o.phone)) : null)),
    h('div', { class: 'aord-facts' },
      h('span', null, plural('acc.photos', o.totalPhotos || 0)),
      hasDigital(o) ? h('span', { class: 'aord-flag' }, icon('monitor', 13), t('aorders.digital')) : null,
      o.comment ? h('span', { class: 'aord-flag', title: o.comment }, icon('info', 13), t('aorders.comment')) : null,
      !groupId && o.groupName ? h('span', { class: 'aord-flag' }, o.groupName) : null),
    h('div', { class: 'aord-mid' },
      h('div', { class: 'aord-sum' }, money(o.totalPrice)),
      pay,
      o.due > 0 ? h('span', { class: 'due-tag is-extra' }, t(o.dueMethod === 'cash' ? 'print.extraCash' : 'print.extra', { sum: money(o.due) })) : null,
      o.due < 0 ? h('span', { class: 'due-tag is-refund' }, t('print.refund', { sum: money(-o.due) })) : null),
    markButtons(o, { compact: true, onChange: again }),
    h('a', { class: 'btn btn-primary btn-block aord-open', href: buildUrl('order.html', { id: o.id }) }, t('aorders.open')));
  return card;
}

function orderCard(o, admin) {
  return h('article', { class: 'aord-card' },
    h('div', { class: 'aord-who' },
      h('span', { class: 'aord-ava', 'aria-hidden': 'true' }, o.clientName ? initials(o.clientName) : icon('user', 18)),
      h('h2', { class: 'aord-name' }, o.clientName || t('aorders.anon')),
      o.hidden ? h('span', { class: 'aord-hidden', title: t('aorders.hiddenMine') }, icon('lock', 14), h('span', null, t('aorders.hiddenMine'))) : null),
    h('div', { class: 'aord-mid' },
      o.totalPrice === null || o.totalPrice === undefined
        ? h('div', { class: 'aord-sum aord-sum-photos' }, plural('acc.photos', o.totalPhotos || 0))
        : h('div', { class: 'aord-sum' }, money(o.totalPrice)),
      o.paid ? h('span', { class: 'paid-badge' }, icon('checkBold', 15), h('span', null, t('pay.paid'))) : null,
      // змінене після оплати: доплата або повернення (бачить лише адміністратор)
      o.due > 0 ? h('span', { class: 'due-tag is-extra' }, t(o.dueMethod === 'cash' ? 'print.extraCash' : 'print.extra', { sum: money(o.due) })) : null,
      o.due < 0 ? h('span', { class: 'due-tag is-refund' }, t('print.refund', { sum: money(-o.due) })) : null),
    h('a', { class: 'btn btn-primary btn-block aord-open', href: buildUrl('order.html', { id: o.id }) }, t('aorders.open')));
}

async function load() {
  if (!albumId) throw new Error(t('aorders.noAlbum'));
  const scope = { albumId, ...(groupId ? { groupFolderId: groupId } : {}) };
  // адміністратору — повні замовлення (телефон, позиції, оплата, видача), іншим — публічний список
  if (isAdminLoggedIn()) {
    try {
      const [{ album }, full] = await Promise.all([api('getAlbum', { id: albumId }), api('listOrdersFull', scope)]);
      return { album, orders: full.orders || [], admin: true };
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'UNAUTHORIZED')) throw e;
    }
  }
  const [{ album }, list] = await Promise.all([api('getAlbum', { id: albumId }), api('listOrders', scope)]);
  return { album, orders: list.orders || [], admin: !!list.admin };
}

loadInto(box, load, ({ album, orders, admin }) => {
  // токен міг застаріти на сервері — тоді поводимось як із відвідувачем
  if (!admin) logout();
  else offerUndo(() => location.reload());            // щойно видалили замовлення — «Повернути»
  titleEl.textContent = album.title;
  document.title = `${album.title} — AZART`;

  // «назад»: до вибору групи, якщо вона була, інакше — до списку бланків / адмін-панелі
  if (groupId) back.href = buildUrl('groups.html', { album: album.id, intent: admin ? 'admin' : 'view' });
  else back.href = admin ? 'admin.html' : buildUrl('blanks.html', { sad: album.kindergarten, intent: 'view' });

  const total = orders.reduce((s, o) => s + (Number(o.totalPrice) || 0), 0);
  const chips = h('div', { class: 'aord-chips' });
  // підсумок для видачі: скільки зібрати готівкою, кому повернути різницю, скільки вже видано
  const paintChips = () => {
    const left = orders.map(settleOf);
    const collect = left.filter((x) => x > 0).reduce((a, b) => a + b, 0);
    const refund = -left.filter((x) => x < 0).reduce((a, b) => a + b, 0);
    const issued = orders.filter((o) => o.issuedAt).length;
    chips.replaceChildren(...[
      h('div', { class: 'aord-chip' }, h('span', null, t('aorders.count')), h('b', null, String(orders.length))),
      admin ? h('div', { class: 'aord-chip aord-chip-total' }, h('span', null, t('aorders.total')), h('b', null, money(total))) : null,
      admin ? h('div', { class: 'aord-chip aord-chip-collect' }, h('span', null, t('aorders.toCollect')), h('b', null, money(collect))) : null,
      admin && refund ? h('div', { class: 'aord-chip aord-chip-refund' }, h('span', null, t('aorders.toRefund')), h('b', null, money(refund))) : null,
      admin ? h('div', { class: 'aord-chip' }, h('span', null, t('aorders.issued')), h('b', null, `${issued} / ${orders.length}`)) : null].filter(Boolean));
  };
  paintChips();
  const tools = h('div', { class: 'aord-tools' }, chips);
  if (admin) {
    tools.append(h('a', {
      class: 'btn btn-ghost aord-print',
      href: buildUrl('print.html', { albumId: album.id, groupFolderId: groupId, groupName })
    }, icon('printer', 20), h('span', null, t('aorders.print'))));
    tools.append(remindButton(album));
  }
  box.append(tools);

  if (!orders.length) {
    box.append(h('div', { class: 'state' }, h('p', null, t('aorders.none'))));
    return;
  }

  const grid = h('div', { class: 'aord-grid' });
  const none = h('div', { class: 'state', hidden: true }, h('p', null, t('aorders.noMatch')));
  // фільтри (адміністратор): неоплачені, з доплатою, повернути, з електронними, з коментарем, не видані
  const FILTERS = [
    ['all', 'aorders.fAll', () => true],
    ['unpaid', 'aorders.fUnpaid', (o) => settleOf(o) > 0 && !(o.paidAmount > 0) && !o.cashAt],
    ['extra', 'aorders.fExtra', (o) => o.due > 0],
    ['refund', 'aorders.fRefund', (o) => settleOf(o) < 0],
    ['digital', 'aorders.fDigital', hasDigital],
    ['comment', 'aorders.fComment', (o) => !!String(o.comment || '').trim()],
    ['notIssued', 'aorders.fNotIssued', (o) => !o.issuedAt]
  ];
  let filter = 'all', needle = '';
  const filterBar = admin ? h('div', { class: 'aord-filters', role: 'radiogroup', 'aria-label': t('aorders.filters') }) : null;
  const paintFilters = () => {
    if (!filterBar) return;
    filterBar.replaceChildren(...FILTERS.map(([id, key, fn]) => {
      const n = orders.filter(fn).length;
      const b = h('button', { type: 'button', class: 'aord-filter' + (id === filter ? ' is-active' : ''), role: 'radio', 'aria-checked': String(id === filter), disabled: !n && id !== 'all' && id !== filter },
        h('span', null, t(key)), h('b', null, String(n)));
      b.addEventListener('click', () => { filter = id; paintFilters(); paint(); });
      return b;
    }));
  };
  const paint = () => {
    const n = needle.trim().toLowerCase();
    const digits = n.replace(/\D/g, '');
    const fn = (FILTERS.find((f) => f[0] === filter) || FILTERS[0])[2];
    const shown = orders.filter((o) => fn(o) && (!n || String(o.clientName || '').toLowerCase().includes(n) ||
      (admin && digits.length >= 3 && String(o.phone || '').replace(/\D/g, '').includes(digits))));
    grid.replaceChildren(...shown.map((o) => (admin ? adminCard(o, () => { paintChips(); paintFilters(); }) : orderCard(o, admin))));
    none.hidden = shown.length > 0;
  };
  if (orders.length > 8 || admin) {
    const input = h('input', { class: 'input aord-search-input', type: 'search', placeholder: t(admin ? 'aorders.searchAdmin' : 'aorders.search'), 'aria-label': t('aorders.search'), autocomplete: 'off' });
    input.addEventListener('input', debounce(() => { needle = input.value; paint(); }, 120));
    tools.append(h('label', { class: 'aord-search' }, icon('search', 18), input));
  }
  paintFilters();
  paint();
  box.append(...(filterBar ? [filterBar] : []), grid, none);
});

/** «Нагадати тим, хто не замовив»: батьки групи (або всього садочка) з акаунтом, які ще не замовили. */
function remindButton(album) {
  const label = h('span', null, t('aorders.remind'));
  const btn = h('button', { class: 'btn btn-ghost aord-remind', type: 'button', hidden: !album.open }, icon('bell', 18), label);
  if (!album.open) return btn;
  api('adminRemindGroup', { albumId: album.id, groupName, dryRun: true }, { retries: 0 })
    .then((r) => { label.textContent = t('aorders.remindN', { n: r.count }); btn.disabled = !r.count; })
    .catch(() => {});
  btn.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: t('aorders.remindTitle'), text: t('aorders.remindText', { group: groupName || album.title }), confirmText: t('aorders.remindOk') });
    if (!ok) return;
    btn.disabled = true;
    try {
      const r = await api('adminRemindGroup', { albumId: album.id, groupName }, { retries: 0 });
      toast(t('aorders.reminded', { n: r.sent }), 'success', 5000);
    } catch (e) {
      btn.disabled = false;
      toast(errorText(e), 'error', 6000);
    }
  });
  return btn;
}
