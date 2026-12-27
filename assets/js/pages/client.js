// Картка клієнта за QR-кодом з кабінету (client.html?c=<id>).
// Фотограф (адміністратор) бачить клієнта й усі його замовлення; сам клієнт переходить
// у свій кабінет; іншим за кодом нічого особистого не показуємо.
import { mountLayout } from '../layout.js';
import { t, plural } from '../i18n.js';
import { h, icon, params, $, fmtDateShort } from '../util.js';
import { api, errorText, isAdminLoggedIn } from '../api.js';
import { getUser } from '../session.js';
import { phoneLabel } from '../account.js';
import { kindergartenLabel } from '../domain.js';
import { formatMoney } from '../pricing.js';
import { orderRow } from '../order-brief.js';
import { settleOf } from '../admin/marks.js';
import { scanButton } from '../qr.js';
import { loadingState } from '../ui.js';

mountLayout({ active: null });
document.title = t('cl.title') + ' — AZART';
const app = $('#app');
const code = (params().get('c') || '').trim();
const me = getUser();

if (isAdminLoggedIn() && code) load();
else if (me && code && me.id === code) location.replace('cabinet.html#orders');
else privateNote();

/** Не адміністратор: пояснюємо, що це за код, і нічого не показуємо. */
function privateNote() {
  app.replaceChildren(h('div', { class: 'container cl-wrap' },
    h('section', { class: 'cl-private' },
      h('span', { class: 'cl-private-i' }, icon('qr', 30)),
      h('h1', { class: 'page-title' }, t('cl.privateTitle')),
      h('p', { class: 'page-sub' }, t('cl.privateText')),
      h('div', { class: 'cl-private-btns' },
        h('a', { class: 'btn btn-primary', href: 'cabinet.html' }, icon('user', 18), h('span', null, t('cl.myCabinet'))),
        h('a', { class: 'btn btn-ghost', href: 'admin.html' }, icon('lock', 18), h('span', null, t('cl.adminLogin')))))));
}

async function load() {
  app.replaceChildren(h('div', { class: 'container cl-wrap' }, loadingState(t('cl.loading'))));
  try {
    render(await api('clientCard', { c: code }, { timeout: 90000 }));
  } catch (e) {
    const retry = h('button', { class: 'btn btn-ghost', type: 'button' }, t('common.retry'));
    retry.addEventListener('click', load);
    app.replaceChildren(h('div', { class: 'container cl-wrap' },
      h('a', { class: 'back-link', href: 'admin.html' }, icon('arrowLeft', 18), h('span', null, t('cl.back'))),
      h('div', { class: 'note note-error cl-err' }, icon('info', 20), h('div', null, h('p', null, errorText(e)), h('div', { class: 'cl-err-btns' }, retry, scanButton('btn btn-ghost'))))));
  }
}

function fact(label, value) {
  return value ? h('div', { class: 'cl-fact' }, h('span', null, label), h('b', null, value)) : null;
}

function render({ client: c, orders, phoneOrders = [], totals }) {
  // підсумок для видачі: скільки зібрати готівкою і скільки повернути (оновлюється після відміток)
  const stats = h('div', { class: 'cl-stats' });
  const paintStats = () => {
    const left = orders.filter((o) => !o.archived).map(settleOf);
    const collect = left.filter((x) => x > 0).reduce((a, b) => a + b, 0);
    const refund = -left.filter((x) => x < 0).reduce((a, b) => a + b, 0);
    stats.replaceChildren(...[
      h('div', { class: 'cl-stat' }, h('b', null, String(totals.count)), h('span', null, plural('cl.ordersWord', totals.count))),
      h('div', { class: 'cl-stat' }, h('b', null, `${formatMoney(totals.sum)} ${t('common.currency')}`), h('span', null, t('cl.sum'))),
      h('div', { class: 'cl-stat' }, h('b', null, `${formatMoney(totals.paid)} ${t('common.currency')}`), h('span', null, t('cl.paidCard'))),
      h('div', { class: 'cl-stat' + (collect ? ' is-collect' : '') }, h('b', null, `${formatMoney(collect)} ${t('common.currency')}`), h('span', null, t('cl.toCollect'))),
      refund ? h('div', { class: 'cl-stat is-refund' }, h('b', null, `${formatMoney(refund)} ${t('common.currency')}`), h('span', null, t('cl.toRefund'))) : null].filter(Boolean));
  };
  paintStats();
  const phone = c.phone ? h('a', { href: 'tel:' + c.phone }, phoneLabel(c.phone)) : null;
  const call = c.phone ? h('a', { class: 'btn btn-primary btn-sm', href: 'tel:' + c.phone }, icon('phone', 16), h('span', null, t('cl.call'))) : null;
  app.replaceChildren(h('div', { class: 'container cl-wrap' },
    h('a', { class: 'back-link', href: 'admin.html' }, icon('arrowLeft', 18), h('span', null, t('cl.back'))),
    h('section', { class: 'cl-head' },
      h('span', { class: 'cl-avatar', 'aria-hidden': 'true' }, (c.name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()),
      h('div', { class: 'cl-head-main' },
        h('p', { class: 'cl-kicker' }, t('cl.title')),
        h('h1', { class: 'page-title' }, c.name || '—'),
        h('div', { class: 'cl-facts' },
          phone ? h('div', { class: 'cl-fact' }, h('span', null, t('acc.phone')), h('b', null, phone)) : null,
          fact(t('acc.email'), c.email),
          fact(t('acc.kindergarten'), kindergartenLabel(c.kindergarten)),
          fact(t('acc.group'), c.groupName),
          fact(t('cl.since'), c.createdAt ? fmtDateShort(c.createdAt) : ''),
          c.status === 'blocked' ? h('div', { class: 'cl-fact' }, h('span', null, t('cl.status')), h('b', { class: 'cl-blocked' }, t('cl.blocked'))) : null),
        h('div', { class: 'cl-btns' }, call, scanButton('btn btn-ghost btn-sm')))),
    stats,
    h('section', { class: 'acc-box acc-orders' },
      h('div', { class: 'acc-box-head' }, h('h2', null, t('cl.orders'))),
      orders.length ? h('div', { class: 'acc-order-list' }, orders.map((o) => orderRow(o, { admin: true, owner: c.name, onChange: paintStats })))
        : h('p', { class: 'acc-orders-empty' }, t('cl.noOrders'))),
    // замовлення без акаунта з тим самим номером: номер не підтверджено — фотограф звіряє ім'я
    phoneOrders.length ? h('section', { class: 'acc-box acc-orders cl-phone-orders' },
      h('div', { class: 'acc-box-head' }, h('h2', null, t('cl.phoneOrders'))),
      h('p', { class: 'note note-warn cl-phone-note' }, icon('info', 18), h('span', null, t('cl.phoneOrdersHint'))),
      h('div', { class: 'acc-order-list' }, phoneOrders.map((o) => orderRow(o, { admin: true, owner: c.name })))) : null));
}
