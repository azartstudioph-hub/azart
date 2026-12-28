// Публічна сторінка «Ціни».
import { mountLayout } from '../layout.js';
import { t } from '../i18n.js';
import { h, icon, $ } from '../util.js';
import { cachedApi } from '../api.js';
import { loadInto } from '../ui.js';
import { formatMoney } from '../pricing.js';
import { SIZES } from '../domain.js';

mountLayout({ active: 'prices' });
document.title = t('nav.prices') + ' — ' + t('seo.suffix');

const money = (v) => `${formatMoney(v, { group: false })} ${t('common.currency')}`;

function pricesTable(p) {
  const rows = [
    ['prices.rowBackground', 'background'],
    ['prices.rowReportage', 'reportage'],
    ['prices.rowPortrait', 'portret']
  ];
  // на телефоні таблиця гортається вбік: колонка «Тип» закріплена, а підказка показує, що є ще колонки
  return h('div', { class: 'ptable-outer' },
    h('div', { class: 'ptable-wrap' },
    h('table', { class: 'ptable' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, t('prices.colType')),
        SIZES.map((s) => h('th', { scope: 'col' }, s)),
        h('th', { scope: 'col' }, t('prices.colDigital')))),
      h('tbody', null, rows.map(([labelKey, key]) => h('tr', null,
        h('th', { scope: 'row', class: 'ptype' }, t(labelKey)),
        SIZES.map((s) => h('td', null, money(p[key + s.replace('x', 'X') + 'Print']))),
        h('td', null, money(p[key + 'Digital']))))))),
    h('p', { class: 'ptable-hint' }, icon('arrowRight', 15), h('span', null, t('prices.scrollHint'))));
}

function discountCards(p) {
  const tiers = [];
  if (Number(p.discountThreshold) > 0) tiers.push({ amount: p.discountThreshold, text: t('prices.gift') });
  [['discountPriceThreshold', 'discountPercent'], ['discountPriceThreshold2', 'discountPercent2'], ['discountPriceThreshold3', 'discountPercent3']]
    .forEach(([a, pc]) => { if (Number(p[a]) > 0 && Number(p[pc]) > 0) tiers.push({ amount: p[a], text: t('prices.discount', { n: formatMoney(p[pc]) }) }); });
  tiers.sort((a, b) => a.amount - b.amount);
  return h('div', { class: 'tiers' }, tiers.map((tier, i) => h('div', { class: 'tier' },
    h('div', { class: 'tier-bars', 'aria-hidden': 'true' }, [0, 1, 2, 3].map((n) => h('span', { class: n <= i ? 'on' : '' }))),
    h('div', { class: 'tier-from' }, t('prices.from')),
    h('div', { class: 'tier-amount' }, money(tier.amount)),
    h('div', { class: 'tier-text' }, tier.text))));
}

// заголовок уже в розмітці сторінки; сюди — лише таблиця й знижки
const box = $('#prices-data') || $('#app');

loadInto(box, () => cachedApi('getPrices'), ({ prices: p }) => {
  const session = Number(p.portretSessionPrice) > 0;
  box.append(
    pricesTable(p),
    h('div', { class: 'pnote' }, h('span', { class: 'pnote-ico' }, icon('monitor', 22)), h('p', null, t('prices.extra', { n: formatMoney(p.printAndDigitalExtra) }))),
    // портретна зйомка: ціна за всю фотосесію (усі фото — однією сумою)
    session ? h('div', { class: 'pnote' }, h('span', { class: 'pnote-ico' }, icon('camera', 22)),
      h('div', null, h('b', null, t('prices.sessionTitle', { n: formatMoney(p.portretSessionPrice, { group: false }) })),
        h('p', { class: 'muted' }, t('prices.sessionText')))) : null,
    h('section', { class: 'prices-disc' },
      h('h2', null, t('prices.discTitle')), h('p', { class: 'muted' }, t('prices.discSub')), discountCards(p)));
});
