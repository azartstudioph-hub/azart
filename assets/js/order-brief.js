// Рядок замовлення у списках «Мої замовлення» (кабінет) і «Картка клієнта» (фотограф).
import { t, plural } from './i18n.js';
import { h, icon, fmtDateShort } from './util.js';
import { formatMoney } from './pricing.js';
import { kindergartenLabel } from './domain.js';
import { payByCard } from './payment.js';
import { errorText } from './api.js';
import { toast } from './modal.js';
import { markButtons } from './admin/marks.js';

const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

/** «Оплатити карткою» прямо зі списку замовлень (кабінет): одразу на сторінку LiqPay. */
function payButton(o) {
  const label = o.due > 0 ? t('pay.extraPayCard', { sum: formatMoney(o.due) }) : t('acc.ordersPay');
  const btn = h('button', { class: 'btn btn-primary btn-sm acc-order-pay', type: 'button' }, icon('card', 16), h('span', null, label));
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.replaceChildren(h('span', { class: 'spin' }), h('span', null, t('pay.redirecting')));
    try {
      const r = await payByCard({ id: o.id, key: o.key });
      if (!r.checkout) location.href = o.link;              // уже оплачено — показуємо замовлення
    } catch (e) {
      btn.disabled = false;
      btn.replaceChildren(icon('card', 16), h('span', null, label));
      toast(errorText(e), 'error', 6000);
    }
  });
  return btn;
}

export function orderRow(o, { admin = false, owner = '', onChange } = {}) {
  const where = [kindergartenLabel(o.kindergarten), o.groupName].filter(Boolean).join(' · ');
  const again = () => { row.replaceWith(orderRow(o, { admin, owner, onChange })); if (onChange) onChange(o); };
  const row = h('article', { class: 'acc-order' + (o.archived ? ' is-archived' : '') },
    h('div', { class: 'acc-order-main' },
      h('b', null, o.albumTitle || t('acc.ordersNoAlbum')),
      h('span', null, [fmtDateShort(o.createdAt), where].filter(Boolean).join(' · ')),
      admin && o.clientName && o.clientName !== owner ? h('span', { class: 'acc-order-who' }, o.clientName) : null),
    h('div', { class: 'acc-order-meta' },
      h('span', null, plural('acc.photos', o.totalPhotos)),
      h('b', null, money(o.totalPrice)),
      o.paid ? h('span', { class: 'paid-badge' }, icon('checkBold', 13), h('span', null, t('pay.paid')))
        // обрана готівка — видно і батькам, і фотографу
        : !admin && o.cashAmount > 0 ? h('span', { class: 'acc-order-tag' }, icon('cash', 13), h('span', null, t('acc.ordersCashGot', { sum: money(o.cashAmount) })))
        : o.payMethod === 'cash' && !(o.paidAmount > 0) ? h('span', { class: 'acc-order-tag' }, icon('cash', 13), h('span', null, t(admin ? 'acc.ordersCash' : 'acc.ordersCashMine'))) : null,
      // змінене після оплати: доплата чи повернення різниці
      o.due > 0 ? h('span', { class: 'due-tag is-extra' }, t(o.dueMethod === 'cash' ? 'print.extraCash' : 'print.extra', { sum: money(o.due) })) : null,
      o.due < 0 ? h('span', { class: 'due-tag is-refund' }, t(admin ? 'print.refund' : 'acc.ordersRefund', { sum: money(-o.due) })) : null,
      o.archived ? h('span', { class: 'acc-order-tag' }, t('acc.ordersArchived')) : null,
      admin && o.byPhone ? h('span', { class: 'acc-order-tag is-warn', title: t('cl.byPhoneHint') }, t('cl.byPhone')) : null),
    // фотограф у картці клієнта: відмітки видачі прямо в списку
    admin && !o.archived ? markButtons(o, { compact: true, onChange: again }) : null,
    h('div', { class: 'acc-order-acts' },
      !admin && o.canPay && o.key ? payButton(o) : null,
      !admin && o.editLink ? h('a', { class: 'btn btn-ghost btn-sm acc-order-edit', href: o.editLink }, icon('edit', 15), h('span', null, t('acc.ordersEdit'))) : null,
      o.photosLink ? h('a', { class: 'btn btn-outline btn-sm', href: o.photosLink }, icon('image', 16), h('span', null, t('acc.ordersPhotos'))) : null,
      h('a', { class: 'btn btn-primary btn-sm', href: o.link }, h('span', null, t('acc.ordersOpen')))));
  return row;
}
