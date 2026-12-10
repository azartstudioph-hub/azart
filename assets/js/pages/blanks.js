// Сторінка садочка: список бланків (свят). intent=create → створення замовлення, intent=view → перегляд.
import { mountLayout } from '../layout.js';
import { t, getLang } from '../i18n.js';
import { h, icon, params, buildUrl, fmtDateLong, $ } from '../util.js';
import { api, errorText } from '../api.js';
import { loadInto } from '../ui.js';
import { albumTarget } from '../order-nav.js';
import { getUser } from '../session.js';
import { toast } from '../modal.js';
import { CONFIG } from '../config.js';
import { qrTile } from '../qr.js';

mountLayout({ active: 'orders' });

const q = params();

// QR-код бланка веде сюди (?album=ID): одразу відкриваємо бланк — у свою групу, якщо її видно з профілю
if (q.get('album')) {
  $('#app').append(h('div', { class: 'container' }, h('div', { class: 'state' }, h('span', { class: 'spin' }))));
  api('getAlbum', { id: q.get('album') })
    .then(({ album }) => albumTarget(album, 'create'))
    .then((url) => location.replace(url))
    .catch((e) => {
      $('#app').replaceChildren(h('div', { class: 'container' }, h('p', { class: 'state' }, errorText(e)),
        h('p', { class: 'state' }, h('a', { class: 'btn btn-primary', href: 'orders.html' }, t('blanks.back')))));
    });
}

const me = getUser();
const sad = q.get('sad') || (me && me.kindergarten) || CONFIG.KINDERGARTENS[0];
const intent = q.get('intent') === 'view' ? 'view' : 'create';
document.title = `${sad} — AZART`;

function albumCard(album) {
  const closed = !album.open;
  const blocked = closed && intent === 'create';
  const deadlineText = album.deadline
    ? t(closed ? 'blanks.deadlineClosed' : 'blanks.deadline', { date: fmtDateLong(album.deadline, getLang()) })
    : t('blanks.noDeadline');
  const tip = t(closed ? 'blanks.statusClosed' : 'blanks.statusOpen');
  const btn = h('button', { class: 'btn btn-dark btn-block bcard-open', type: 'button', disabled: blocked }, t('common.open'));
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const label = btn.textContent;
    btn.replaceChildren(h('span', { class: 'spin' }));
    try {
      location.href = await albumTarget(album, intent);
    } catch (e) {
      toast(errorText(e), 'error', 6000);
      btn.disabled = false;
      btn.textContent = label;
    }
  });
  // QR-код бланка: роздрукувати для садочка чи переслати батькам
  const qr = qrTile({
    url: new URL(buildUrl('blanks.html', { album: album.id }), location.href).href,
    title: album.title, subtitle: [album.kindergarten, deadlineText].filter(Boolean).join(' · '),
    hint: t('qr.albumHint'), file: `QR ${album.title}`, label: t('qr.albumLabel', { title: album.title }), className: 'bcard-qr'
  });
  return h('article', { class: 'bcard' },
    h('span', { class: 'bdot ' + (closed ? 'is-closed' : 'is-open'), role: 'img', tabindex: '0', 'aria-label': tip, title: tip }),
    h('h2', { class: 'bcard-title' }, album.title),
    h('div', { class: 'bcard-deadline' }, icon('calendar', 18), h('span', null, deadlineText)),
    h('div', { class: 'bcard-foot' }, btn, qr));
}

const app = $('#app');
const box = h('div', { class: 'blanks' });
if (!q.get('album')) app.append(
  h('div', { class: 'container blanks-top' },
    h('a', { class: 'back-link', href: 'orders.html' }, icon('arrowLeft', 18), h('span', null, t('blanks.back'))),
    h('header', { class: 'page-head blanks-head' },
      h('h1', { class: 'page-title' }, sad), h('p', { class: 'page-sub' }, t('blanks.pick')))),
  h('div', { class: 'container blanks-wrap' }, box));

if (!q.get('album')) loadInto(box, () => api('listAlbums', { kindergarten: sad }), ({ albums }) => {
  if (!albums.length) {
    box.append(h('p', { class: 'state' }, t('blanks.empty')));
    return;
  }
  box.append(h('div', { class: 'bgrid' }, albums.map(albumCard)));
});
