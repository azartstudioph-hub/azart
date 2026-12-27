// Адмінка: «Звіти» — нові замовлення, оплати карткою, готівка, видача, нові акаунти й збої за період.
// Звіти готуються автоматично з налаштованою частотою (щодня / щотижня / щомісяця) за обраний період
// і лежать тут же; будь-який інший період можна переглянути одразу.
import { h, icon, fmtDateShort } from '../util.js';
import { t, getLang } from '../i18n.js';
import { api, errorText } from '../api.js';
import { openModal, toast } from '../modal.js';
import { formatMoney } from '../pricing.js';

const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

function kyivToday() {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kiev', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch (e) { return new Date().toISOString().slice(0, 10); }
}
function addDays(ymd, n) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + n * 86400000);
  return d.toISOString().slice(0, 10);
}
const dayText = (ymd) => new Intl.DateTimeFormat(getLang() === 'en' ? 'en-GB' : 'uk-UA', { day: 'numeric', month: 'long' }).format(new Date(ymd + 'T12:00:00Z'));
const periodText = (from, to) => (from === to ? dayText(from) : `${dayText(from)} — ${dayText(to)}`);

/** Вигляд одного звіту. */
export function reportView(r) {
  const tile = (label, value, sub, cls = '') => h('div', { class: 'rep-tile ' + cls }, h('span', null, label), h('b', null, value), sub ? h('small', null, sub) : null);
  const ev = r.events || { error: 0, warn: 0, list: [] };
  return h('div', { class: 'rep' },
    h('p', { class: 'rep-period' }, icon('calendar', 16), h('span', null, periodText(r.from, r.to))),
    h('div', { class: 'rep-tiles' },
      tile(t('rep.orders'), String(r.orders.count), money(r.orders.sum)),
      tile(t('rep.card'), String(r.card.count), money(r.card.sum), 'is-card'),
      tile(t('rep.cash'), money(r.cash.sum), r.cash.refunds ? t('rep.refunds', { sum: money(r.cash.refunds) }) : t('rep.cashN', { n: r.cash.count }), 'is-cash'),
      tile(t('rep.issued'), String(r.issued), null),
      tile(t('rep.edited'), String(r.orders.edited), null),
      tile(t('rep.users'), String(r.users), null),
      tile(t('rep.problems'), String(ev.error + ev.warn), ev.error ? t('rep.errorsN', { n: ev.error }) : t('rep.ok'), ev.error ? 'is-bad' : '')),
    r.byAlbum && r.byAlbum.length ? h('section', { class: 'rep-sec' },
      h('h3', null, t('rep.byAlbum')),
      h('table', { class: 'rep-table' },
        h('tbody', null, r.byAlbum.map((a) => h('tr', null,
          h('td', null, a.title, a.kindergarten ? h('small', null, ' · ' + a.kindergarten) : null),
          h('td', null, String(a.count)), h('td', null, money(a.sum))))))) : null,
    h('section', { class: 'rep-sec' },
      h('h3', null, t('rep.events')),
      ev.list.length ? h('ul', { class: 'rep-events' }, ev.list.map((e) => h('li', { class: 'is-' + e.level },
        h('span', { class: 'rep-ev-dot', 'aria-hidden': 'true' }),
        h('div', null, h('b', null, e.title), h('small', null, fmtDateShort(e.at) + ' · ' + t('rep.kind.' + e.kind) )))))
        : h('p', { class: 'muted' }, t('rep.noEvents'))));
}

export async function openReportsModal() {
  const body = h('div', { class: 'rep-wrap' }, h('div', { class: 'state' }, h('span', { class: 'spin' })));
  openModal({ title: t('rep.title'), size: 'lg', className: 'rep-modal', body });
  let data;
  try { data = await api('adminReports', {}, { timeout: 60000 }); }
  catch (e) { body.replaceChildren(h('div', { class: 'note note-error' }, icon('info', 18), h('span', null, errorText(e)))); return; }

  const view = h('div', { class: 'rep-view' });
  const show = async (from, to) => {
    view.replaceChildren(h('div', { class: 'state' }, h('span', { class: 'spin' })));
    try { view.replaceChildren(reportView((await api('adminReports', { from, to }, { timeout: 90000 })).report)); }
    catch (e) { view.replaceChildren(h('div', { class: 'note note-error' }, icon('info', 18), h('span', null, errorText(e)))); }
  };

  // швидкі періоди й свій період
  const today = kyivToday();
  const quick = [
    ['rep.today', today, today], ['rep.yesterday', addDays(today, -1), addDays(today, -1)],
    ['rep.week', addDays(today, -6), today], ['rep.month', addDays(today, -29), today]
  ];
  const fromIn = h('input', { class: 'input', type: 'date', value: addDays(today, -6), max: today, 'aria-label': t('rep.from') });
  const toIn = h('input', { class: 'input', type: 'date', value: today, max: today, 'aria-label': t('rep.to') });
  const go = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('rep.show'));
  go.addEventListener('click', () => { if (fromIn.value && toIn.value && fromIn.value <= toIn.value) show(fromIn.value, toIn.value); });
  const quickBar = h('div', { class: 'rep-quick' }, quick.map(([key, f, tt]) => {
    const b = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t(key));
    b.addEventListener('click', () => { fromIn.value = f; toIn.value = tt; show(f, tt); });
    return b;
  }), h('span', { class: 'rep-custom' }, fromIn, h('span', null, '—'), toIn, go));

  // збережені (автоматичні) звіти
  const saved = h('div', { class: 'rep-saved' },
    h('h3', null, t('rep.saved')),
    data.reports.length ? h('ul', null, data.reports.map((r) => {
      const b = h('button', { type: 'button', class: 'rep-saved-item' + (r.unseen ? ' is-new' : '') },
        h('span', null, periodText(r.from, r.to)),
        r.data ? h('small', null, t('rep.savedLine', { n: r.data.orders.count, sum: money(r.data.orders.sum) })) : null,
        r.unseen ? h('em', null, t('rep.new')) : null);
      b.addEventListener('click', () => { b.classList.remove('is-new'); view.replaceChildren(reportView(r.data)); });
      return h('li', null, b);
    })) : h('p', { class: 'muted' }, t('rep.savedNone')));

  // налаштування: як часто й за який період
  const every = h('select', { class: 'select', 'aria-label': t('rep.every') },
    [['off', 'rep.everyOff'], ['daily', 'rep.everyDaily'], ['weekly', 'rep.everyWeekly'], ['monthly', 'rep.everyMonthly']]
      .map(([v, k]) => h('option', { value: v, selected: data.settings.every === v }, t(k))));
  const days = h('select', { class: 'select', 'aria-label': t('rep.days') },
    [['1', 'rep.days1'], ['7', 'rep.days7'], ['30', 'rep.days30']].map(([v, k]) => h('option', { value: v, selected: data.settings.days === v }, t(k))));
  const saveCfg = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, t('common.save'));
  saveCfg.addEventListener('click', async () => {
    saveCfg.disabled = true;
    try { await api('adminSetReports', { every: every.value, days: days.value }, { retries: 0 }); toast(t('rep.cfgSaved'), 'success'); }
    catch (e) { toast(errorText(e), 'error', 6000); }
    finally { saveCfg.disabled = false; }
  });
  const cfg = h('div', { class: 'rep-cfg' },
    h('h3', null, t('rep.cfg')),
    h('div', { class: 'rep-cfg-row' },
      h('label', null, h('span', null, t('rep.every')), every),
      h('label', null, h('span', null, t('rep.days')), days), saveCfg),
    h('p', { class: 'muted' }, t('rep.cfgHint')));

  body.replaceChildren(quickBar, view, h('div', { class: 'rep-side' }, saved, cfg));
  // одразу — найсвіжіший непереглянутий звіт або останні 7 днів
  const fresh = data.reports.find((r) => r.unseen && r.data);
  if (fresh) view.replaceChildren(reportView(fresh.data)); else show(addDays(today, -6), today);
}
