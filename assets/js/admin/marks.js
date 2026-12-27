// Видача замовлення (фотограф): «Отримано готівку» / «Повернуто різницю» і «Видано».
// Ті самі кнопки — на сторінці замовлення, у картці клієнта (після сканування QR) і в списку замовлень групи.
import { h, icon, fmtDateShort } from '../util.js';
import { t } from '../i18n.js';
import { api, errorText } from '../api.js';
import { formatMoney } from '../pricing.js';
import { toast, confirmDialog } from '../modal.js';

const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

/** Що лишилось розрахувати: > 0 — зібрати готівкою, < 0 — повернути, 0 — розраховано. */
export const settleOf = (o) => (o.cashAt ? 0 : Number(o.settle) || 0);

/**
 * markButtons(order, { compact, onChange }) → елемент, що сам перемальовується після відмітки.
 * order: { id, settle, cashAt, cashAmount, issuedAt }
 */
export function markButtons(order, { compact = false, onChange } = {}) {
  const box = h('div', { class: 'mk' + (compact ? ' mk-compact' : '') });

  async function mark(field, value, btn) {
    btn.disabled = true;
    try {
      const r = await api('adminOrderMark', { id: order.id, [field]: value }, { retries: 0 });
      Object.assign(order, { settle: r.order.settle, cashAt: r.order.cashAt, cashAmount: r.order.cashAmount, issuedAt: r.order.issuedAt });
      paint();
      if (onChange) onChange(order);
    } catch (e) {
      btn.disabled = false;
      toast(errorText(e), 'error', 6000);
    }
  }

  function chip(text, undoLabel, onUndo, cls) {
    const undo = h('button', { class: 'mk-undo', type: 'button', title: undoLabel, 'aria-label': undoLabel }, icon('close', 13));
    undo.addEventListener('click', onUndo);
    return h('span', { class: 'mk-chip ' + cls }, icon('checkBold', 13), h('span', null, text), undo);
  }

  function paint() {
    const parts = [];
    const left = Number(order.settle) || 0;
    if (order.cashAt) {
      const amt = Number(order.cashAmount) || 0;
      parts.push(chip(
        t(amt < 0 ? 'mk.refunded' : 'mk.cashGot', { sum: money(Math.abs(amt)), date: fmtDateShort(order.cashAt) }),
        t('mk.undo'),
        async (e) => {
          const ok = await confirmDialog({ title: t('mk.undoTitle'), text: t('mk.undoCash'), confirmText: t('mk.undoOk'), danger: true });
          if (ok) mark('cash', false, e.currentTarget);
        },
        amt < 0 ? 'is-refund' : 'is-cash'));
    } else if (left > 0) {
      const b = h('button', { class: 'btn btn-sm mk-btn mk-cash', type: 'button' }, icon('cash', 15), h('span', null, t('mk.cash', { sum: money(left) })));
      b.addEventListener('click', () => mark('cash', true, b));
      parts.push(b);
    } else if (left < 0) {
      const b = h('button', { class: 'btn btn-sm mk-btn mk-refund', type: 'button' }, icon('undo', 15), h('span', null, t('mk.refund', { sum: money(-left) })));
      b.addEventListener('click', () => mark('cash', true, b));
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
