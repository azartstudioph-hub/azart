// Налаштування сайту. Поки що — тема й мова; інші розділи додамо згодом.
import { mountLayout } from '../layout.js';
import { t, getLang, setLang } from '../i18n.js';
import { h, icon, $ } from '../util.js';
import { getMode, setMode } from '../theme.js';

mountLayout({ active: null });
document.title = t('nav.settings') + ' — AZART';

/** Група кнопок-перемикачів (одна обрана). */
function choice(label, items, current, onPick) {
  const opts = items.map(([value, text, ic]) => {
    const b = h('button', { type: 'button', class: 'stg-opt', role: 'radio' }, ic ? icon(ic, 18) : null, h('span', null, text));
    b.dataset.value = value;
    return b;
  });
  const mark = (v) => opts.forEach((b) => {
    const on = b.dataset.value === v;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  opts.forEach((b) => b.addEventListener('click', () => { mark(b.dataset.value); onPick(b.dataset.value); }));
  mark(current);
  window.addEventListener('azart-theme', (e) => { if (items.some(([v]) => v === e.detail)) mark(e.detail); });
  return h('div', { class: 'stg-seg', role: 'radiogroup', 'aria-label': label }, opts);
}

function section(title, desc, control) {
  return h('section', { class: 'stg-card' },
    h('div', { class: 'stg-text' }, h('h2', null, title), desc ? h('p', null, desc) : null),
    control);
}

$('#app').append(h('div', { class: 'container stg-wrap' },
  h('header', { class: 'page-head' },
    h('h1', { class: 'page-title' }, t('stg.title')),
    h('p', { class: 'page-sub' }, t('stg.sub'))),
  section(t('stg.theme'), t('stg.themeHint'), choice(t('stg.theme'),
    [['system', t('stg.themeSystem'), 'auto'], ['light', t('stg.themeLight'), 'sun'], ['dark', t('stg.themeDark'), 'moon']],
    getMode(), (m) => setMode(m))),
  section(t('stg.lang'), null, choice(t('stg.lang'),
    [['uk', 'Українська'], ['en', 'English']],
    getLang(), (l) => { if (l !== getLang()) setLang(l); })),
  h('div', { class: 'acc-box acc-soon stg-soon' }, icon('gear', 22),
    h('div', null, h('b', null, t('stg.soonTitle')), h('p', null, t('stg.soonText'))))));
