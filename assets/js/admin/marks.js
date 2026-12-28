// Видача замовлення (фотограф): «Отримано готівку» / «Повернуто різницю» і «Видано».
// Ті самі кнопки — на сторінці замовлення, у картці клієнта (після сканування QR) і в списку замовлень групи.
import { h, icon, fmtDateShort } from '../util.js';
import { t } from '../i18n.js';
import { api, errorText } from '../api.js';
import { formatMoney } from '../pricing.js';
import { toast, confirmDialog } from '../modal.js';

const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

/** Що лишилось розрахувати (рахує сервер): > 0 — зібрати готівкою, < 0 — повернути, 0 — розраховано. */
export const settleOf = (o) => Number(o.settle) || 0;

/**
 * markButtons(order, { compact, onChange }) → елемент, що сам перемальовується після відмітки.
 * order: { id, settle, due, cashAt, cashAmount, cashLog, issuedAt }
 * Клієнт може змінити замовлення й після відмітки «Отримано готівку» — тоді поруч із нею
 * з'являється кнопка на різницю.
 */
export function markButtons(order, { compact = false, onChange } = {}) {
  const box = h('div', { class: 'mk' + (compact ? ' mk-compact' : '') });

  async function mark(field, value, btn, extra = {}) {
    btn.disabled = true;
    try {
      const r = await api('adminOrderMark', { id: order.id, [field]: value, ...extra }, { retries: 0 });
      ['settle', 'due', 'dueMethod', 'paid', 'paidAmount', 'received', 'cashAt', 'cashAmount', 'cashLog', 'issuedAt']
        .forEach((k) => { if (r.order[k] !== undefined) order[k] = r.order[k]; });
      if (r.changed) toast(t('mk.changed'), 'info', 8000);        // клієнт щойно змінив замовлення
      paint();
      if (onChange) onChange(order);
    } catch (e) {
      btn.disabled = false;
      toast(errorText(e), 'error', 6000);
    }
  }

  function chip(text, undoLabel, onUndo, cls) {
    const undo = onUndo ? h('button', { class: 'mk-undo', type: 'button', title: undoLabel, 'aria-label': undoLabel }, icon('close', 13)) : null;
    if (undo) undo.addEventListener('click', onUndo);
    return h('span', { class: 'mk-chip ' + cls + (undo ? '' : ' no-undo') }, icon('checkBold', 13), h('span', null, text), undo);
  }

  function paint() {
    const parts = [];
    const left = Number(order.settle) || 0;
    const log = Array.isArray(order.cashLog) ? order.cashLog : order.cashAt ? [{ at: order.cashAt, amount: order.cashAmount }] : [];
    log.forEach((c, i) => {
      const amt = Number(c.amount) || 0;
      parts.push(chip(
        t(amt < 0 ? 'mk.refunded' : 'mk.cashGot', { sum: money(Math.abs(amt)), date: fmtDateShort(c.at) }),
        t('mk.undo'),
        // скасувати можна лише останню відмітку
        i < log.length - 1 ? null : async (e) => {
          const btn = e.currentTarget;
          const ok = await confirmDialog({ title: t('mk.undoTitle'), text: t('mk.undoCash'), confirmText: t('mk.undoOk'), danger: true });
          if (ok) mark('cash', false, btn);
        },
        amt < 0 ? 'is-refund' : 'is-cash'));
    });
    if (left > 0) {
      const b = h('button', { class: 'btn btn-sm mk-btn mk-cash', type: 'button' }, icon('cash', 15), h('span', null, t('mk.cash', { sum: money(left) })));
      b.addEventListener('click', () => mark('cash', true, b, { amount: left }));
      parts.push(b);
    } else if (left < 0) {
      const b = h('button', { class: 'btn btn-sm mk-btn mk-refund', type: 'button' }, icon('undo', 15), h('span', null, t('mk.refund', { sum: money(-left) })));
      b.addEventListener('click', () => mark('cash', true, b, { amount: left }));
      parts.push(b);
    }
    if (order.issuedAt) {
      parts.push(chip(t('mk.issuedOn', { date: fmtDateShort(order.issuedAt) }), t('mk.undo'), (e) => mark('issued', false, e.currentTarget), 'is-issued'));
    } else {
      const b = h('button', { class: 'btn btn-sm mk-btn mk-issue', type: 'button' }, icon('package', 15), h('span', null, t('mk.issue')));
      b.addEventListener('click', () => mark('issued', true, b));
      parts.push(b);
    }
    box.replaceChildren(...parts);
  }
  paint();
  return box;
}
