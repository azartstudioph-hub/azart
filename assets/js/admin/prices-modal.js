// Редактор цін (порт HTML-компонента Wix «Налаштування цін»).
// Таблиця «тип × розмір», доплата за електронну копію до друкованих (для всіх типів), бонус і знижки,
// ціна за всю фотосесію портрета. Порожнє поле не зберігається як 0 грн, нульові ціни перепитуються.
import { h } from '../util.js';
import { t } from '../i18n.js';
import { api, errorText } from '../api.js';
import { openModal, confirmDialog } from '../modal.js';
import { SIZES } from '../domain.js';

const ROWS = [
  { labelKey: 'pe.rowBackground', key: 'background' },
  { labelKey: 'pe.rowReportage', key: 'reportage' },
  { labelKey: 'pe.rowPortrait', key: 'portret' }
];

/** Ключ ціни друку: ('background', '10x15') → background10X15Print. */
export const priceField = (key, size) => `${key}${size.replace('x', 'X')}Print`;

export const PRICE_FIELDS = [
  ...ROWS.flatMap((r) => [...SIZES.map((s) => priceField(r.key, s)), r.key + 'Digital']),
  'printAndDigitalExtra', 'discountThreshold',
  'discountPriceThreshold', 'discountPercent', 'discountPriceThreshold2', 'discountPercent2',
  'discountPriceThreshold3', 'discountPercent3', 'portretSessionPrice'
];

function numInput(field, value, cls = '') {
  return h('input', {
    class: 'input pe-input ' + cls, type: 'number', min: '0', step: 'any', inputmode: 'decimal',
    id: 'pe-' + field, name: field, value: value === undefined || value === null ? '' : String(value)
  });
}

/**
 * openPricesModal(prices) → Promise<prices|null>
 * Повертає останні збережені ціни (або null, якщо нічого не зберігали).
 */
export function openPricesModal(prices) {
  return new Promise((resolve) => {
    let latest = null;
    const inputs = {};
    const reg = (field, cls) => { inputs[field] = numInput(field, prices[field], cls); return inputs[field]; };

    const head = h('div', { class: 'pe-row pe-head' },
      h('span'), SIZES.map((s) => h('span', null, s)), h('span', null, t('pe.digital')));
    const rows = ROWS.map((r) => h('div', { class: 'pe-row pe-body' },
      h('b', { class: 'pe-type' }, t(r.labelKey)),
      SIZES.map((s) => h('label', { class: 'pe-cell' }, h('span', { class: 'sr-only' }, `${t(r.labelKey)} ${s}`), reg(priceField(r.key, s)))),
      h('label', { class: 'pe-cell' }, h('span', { class: 'sr-only' }, `${t(r.labelKey)} ${t('pe.digital')}`), reg(r.key + 'Digital'))));

    const box = (...children) => h('div', { class: 'pe-box' }, ...children);
    const cur = () => h('span', null, t('common.currency'));
    const discount = (a, p) => box(t('pe.discountA'), reg(a), t('pe.discountB'), reg(p), h('span', null, '%'));

    const msg = h('div', { class: 'pe-msg', role: 'status', 'aria-live': 'polite' });
    const saveBtn = h('button', { class: 'btn btn-primary pe-save', type: 'button' }, t('pe.save'));

    const body = h('div', { class: 'pe' },
      h('div', { class: 'pe-scroll' }, h('div', { class: 'pe-table' }, head, rows)),
      // доплата за електронну копію до друкованого фото — для всіх типів однаково
      box(t('pe.both'), reg('printAndDigitalExtra'), h('span', null, t('pe.bothUnit'))),
      box(t('pe.gift'), reg('discountThreshold'), cur()),
      discount('discountPriceThreshold', 'discountPercent'),
      discount('discountPriceThreshold2', 'discountPercent2'),
      discount('discountPriceThreshold3', 'discountPercent3'),
      box(t('pe.session'), reg('portretSessionPrice'), cur()),
      h('p', { class: 'pe-help' }, t('pe.help')),
      saveBtn, msg);

    // ціни друку й електронних: 0 грн означає «безкоштовно» — такі поля підсвічуємо й перепитуємо
    const PRICE_ONLY = PRICE_FIELDS.filter((f) => /Print$|Digital$/.test(f));
    const label = (f) => {
      const r = ROWS.find((x) => f.startsWith(x.key));
      const size = SIZES.find((s) => f === priceField(r.key, s));
      return `${t(r.labelKey)} ${size || t('pe.digital')}`;
    };
    const mark = () => {
      PRICE_FIELDS.forEach((f) => {
        const v = inputs[f].value.trim();
        inputs[f].classList.toggle('is-invalid', v === '' || (PRICE_ONLY.includes(f) && Number(v) === 0) || Number(v) < 0);
      });
    };
    Object.values(inputs).forEach((i) => i.addEventListener('input', mark));
    mark();

    let timer = 0;
    saveBtn.addEventListener('click', async () => {
      const values = {};
      const empty = [];
      PRICE_FIELDS.forEach((f) => {
        const v = inputs[f].value.trim();
        // порожнє поле не зберігаємо: лишається попередня ціна, а не 0 грн
        if (v === '') { empty.push(f); return; }
        values[f] = Math.max(0, Number(v) || 0);
      });
      const zeros = PRICE_ONLY.filter((f) => values[f] === 0);
      if (zeros.length && !(await confirmDialog({
        title: t('pe.zeroTitle'), text: t('pe.zeroText', { list: zeros.map(label).join(', ') }),
        confirmText: t('pe.zeroOk'), cancelText: t('common.cancel'), danger: true
      }))) return;
      if (empty.length) {
        msg.className = 'pe-msg is-error';
        msg.textContent = t('pe.empty', { n: empty.length });
        inputs[empty[0]].focus();
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = t('pe.saving');
      msg.className = 'pe-msg';
      try {
        const r = await api('savePrices', { prices: values }, { retries: 0 });
        latest = r.prices;
        PRICE_FIELDS.forEach((f) => { inputs[f].value = String(latest[f]); });
        mark();
        saved = snapshot();
        msg.textContent = t('pe.saved');
      } catch (e) {
        msg.classList.add('is-error');
        msg.textContent = t('pe.fail') + ': ' + errorText(e);
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = t('pe.save');
        clearTimeout(timer);
        timer = setTimeout(() => { msg.textContent = ''; }, 3500);
      }
    });

    const snapshot = () => PRICE_FIELDS.map((f) => inputs[f].value.trim()).join('|');
    let saved = snapshot();
    openModal({
      title: t('pe.title'), body, size: 'xl', className: 'pe-modal',
      // незбережені зміни не зникають від випадкового Esc чи кліку повз вікно
      isDirty: () => snapshot() !== saved,
      onClose: () => { clearTimeout(timer); resolve(latest); }
    });
  });
}
