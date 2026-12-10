// Рядок замовлення у списках «Мої замовлення» (кабінет) і «Картка клієнта» (фотограф).
import { t, plural } from './i18n.js';
import { h, icon, fmtDateShort } from './util.js';
import { formatMoney } from './pricing.js';

export function orderRow(o, { admin = false, owner = '' } = {}) {
  const where = [o.kindergarten, o.groupName].filter(Boolean).join(' · ');
  return h('article', { class: 'acc-order' + (o.archived ? ' is-archived' : '') },
    h('div', { class: 'acc-order-main' },
      h('b', null, o.albumTitle || t('acc.ordersNoAlbum')),
      h('span', null, [fmtDateShort(o.createdAt), where].filter(Boolean).join(' · ')),
      admin && o.clientName && o.clientName !== owner ? h('span', { class: 'acc-order-who' }, o.clientName) : null),
    h('div', { class: 'acc-order-meta' },
      h('span', null, plural('acc.photos', o.totalPhotos)),
      h('b', null, `${formatMoney(o.totalPrice)} ${t('common.currency')}`),
      o.paid ? h('span', { class: 'paid-badge' }, icon('checkBold', 13), h('span', null, t('pay.paid')))
        : admin && o.payMethod === 'cash' ? h('span', { class: 'acc-order-tag' }, t('acc.ordersCash')) : null,
      o.archived ? h('span', { class: 'acc-order-tag' }, t('acc.ordersArchived')) : null,
      admin && o.byPhone ? h('span', { class: 'acc-order-tag is-warn', title: t('cl.byPhoneHint') }, t('cl.byPhone')) : null),
    h('div', { class: 'acc-order-acts' },
      o.photosLink ? h('a', { class: 'btn btn-outline btn-sm', href: o.photosLink }, icon('image', 16), h('span', null, t('acc.ordersPhotos'))) : null,
      h('a', { class: 'btn btn-primary btn-sm', href: o.link }, h('span', null, t('acc.ordersOpen')))));
}
