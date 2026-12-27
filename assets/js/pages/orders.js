// Сторінка «Замовлення».
//  • гість — пропозиція увійти або зареєструватися;
//  • батьки з профілем — садочок і група вже відомі: дві дії й відкриті бланки свого садочка;
//  • адміністратор — як раніше: обидві дії для кожного садочка.
import { mountLayout } from '../layout.js';
import { t } from '../i18n.js';
import { h, icon, buildUrl, $ } from '../util.js';
import { CONFIG } from '../config.js';
import { api, errorText, isAdminLoggedIn } from '../api.js';
import { getUser, onSessionChange, userKids } from '../session.js';
import { kindergartenLabel } from '../domain.js';
import { groupLabel } from '../account-ui.js';
import { albumTarget } from '../order-nav.js';
import { loadInto } from '../ui.js';
import { deadlineView, otherText, dateText } from '../deadlines.js';
import { toast } from '../modal.js';

mountLayout({ active: 'orders' });
document.title = t('nav.orders') + ' — ' + t('seo.suffix');

const app = $('#app');
const page = h('div', { class: 'container container-sm ord-page' });
app.append(page);

// --- адміністратор: вибір садочка, як було ------------------------------------
function adminCard({ intent, iconName, titleKey, descKey, primary }) {
  return h('section', { class: 'ocard' + (primary ? ' is-primary' : ''), 'aria-labelledby': 'oc-' + intent },
    h('div', { class: 'ocard-head' },
      h('span', { class: 'ocard-ico' + (primary ? ' is-blue' : '') }, icon(iconName, 26)),
      h('div', null,
        h('h2', { class: 'ocard-title', id: 'oc-' + intent }, t(titleKey)),
        h('p', { class: 'ocard-desc' }, t(descKey)))),
    h('ul', { class: 'ocard-list' },
      CONFIG.KINDERGARTENS.map((kg) => h('li', null,
        h('a', { class: 'ocard-row', href: buildUrl('blanks.html', { sad: kg, intent }) },
          h('span', null, kg), icon('arrowRight', 18))))));
}

function renderAdmin() {
  page.className = 'container container-sm';
  page.replaceChildren(
    h('header', { class: 'page-head orders-head' }, h('h1', { class: 'page-title' }, t('orders.title'))),
    h('div', { class: 'ocards' },
      adminCard({ intent: 'create', iconName: 'plus', titleKey: 'orders.createTitle', descKey: 'orders.createDesc', primary: true }),
      adminCard({ intent: 'view', iconName: 'eye', titleKey: 'orders.viewTitle', descKey: 'orders.viewDesc' })));
}

// --- гість і неповний профіль ---------------------------------------------------
function promo({ iconName, title, text, perks, actions }) {
  return h('section', { class: 'ord-promo' },
    h('span', { class: 'ord-promo-ico' }, icon(iconName, 28)),
    h('h2', { class: 'ord-promo-title' }, title),
    h('p', { class: 'ord-promo-text' }, text),
    perks ? h('ul', { class: 'ord-perks' }, perks.map((p) => h('li', null, icon('check', 18), h('span', null, p)))) : null,
    h('div', { class: 'ord-promo-actions' }, actions));
}

function renderGuest() {
  page.className = 'container container-sm ord-page';
  const next = encodeURIComponent('orders.html');
  // замовити можна й без акаунта (як гості за QR-кодом): одразу вибір садочка
  const guestGo = h('section', { class: 'ord-guest', 'aria-labelledby': 'ord-guest-title' },
    h('h2', { class: 'ord-guest-title', id: 'ord-guest-title' }, t('orders.guestNoAccount')),
    h('p', { class: 'ord-guest-text' }, t('orders.guestNoAccountText')),
    h('ul', { class: 'ocard-list' },
      CONFIG.KINDERGARTENS.map((kg) => h('li', null,
        h('a', { class: 'ocard-row', href: buildUrl('blanks.html', { sad: kg, intent: 'create' }) },
          h('span', null, kindergartenLabel(kg)), icon('arrowRight', 18))))),
    h('a', { class: 'ord-guest-view', href: buildUrl('blanks.html', { sad: CONFIG.KINDERGARTENS[0], intent: 'view' }) }, icon('eye', 16), h('span', null, t('orders.guestView'))));
  page.replaceChildren(
    h('header', { class: 'page-head orders-head' }, h('h1', { class: 'page-title' }, t('nav.orders'))),
    promo({
      iconName: 'user', title: t('orders.guestTitle'), text: t('orders.guestText'),
      perks: [t('orders.perk1'), t('orders.perk2'), t('orders.perk3')],
      actions: [
        h('a', { class: 'btn btn-primary btn-lg', href: 'login.html?next=' + next + '#register' }, t('orders.register')),
        h('a', { class: 'btn btn-outline btn-lg', href: 'login.html?next=' + next }, t('orders.login'))]
    }),
    guestGo);
}

function renderIncomplete() {
  page.className = 'container container-sm ord-page';
  page.replaceChildren(
    h('header', { class: 'page-head orders-head' }, h('h1', { class: 'page-title' }, t('nav.orders'))),
    promo({
      iconName: 'edit', title: t('orders.completeTitle'), text: t('orders.completeText'),
      actions: [h('a', { class: 'btn btn-primary btn-lg', href: 'cabinet.html' }, t('orders.completeBtn'))]
    }));
}

// --- батьки з профілем ------------------------------------------------------------
function tile({ href, iconName, title, text, primary }) {
  return h('a', { class: 'ord-tile' + (primary ? ' is-primary' : ''), href },
    h('span', { class: 'ord-tile-ico' }, icon(iconName, 26)),
    h('span', { class: 'ord-tile-body' }, h('span', { class: 'ord-tile-title' }, title), h('span', { class: 'ord-tile-text' }, text)),
    h('span', { class: 'ord-tile-go' }, icon('arrowRight', 20)));
}

function blankRow(album) {
  const dl = deadlineView(album);            // дата групи з профілю (у групи може бути своя)
  const go = h('button', { class: 'btn btn-primary btn-sm ord-blank-go', type: 'button' }, h('span', null, t('orders.orderBtn')), icon('arrowRight', 16));
  go.addEventListener('click', async () => {
    go.disabled = true;
    try { location.href = await albumTarget(album, 'create'); } catch (e) { go.disabled = false; toast(errorText(e), 'error', 6000); }
  });
  return h('li', { class: 'ord-blank' },
    h('span', { class: 'bdot is-open', 'aria-hidden': 'true' }),
    h('div', { class: 'ord-blank-main' },
      h('b', null, album.title),
      h('span', null, icon('calendar', 15), dl.date ? t('blanks.deadline', { date: dateText(dl.date) }) : t('blanks.noDeadline')),
      dl.others.map((o) => h('span', { class: 'ord-blank-extra' }, otherText(o)))),
    go);
}

function renderMember(u) {
  page.className = 'container container-sm ord-page';
  // діти в кількох садочках — перемикач; обраний садочок пам'ятаємо у вкладці
  const kids = userKids(u);
  const kgs = [...new Set(kids.map((k) => k.kindergarten))];
  let kg = u.kindergarten;
  try { const saved = sessionStorage.getItem('azart_kg'); if (saved && kgs.includes(saved)) kg = saved; } catch (e) { /* ignore */ }
  const groupsHere = kids.filter((k) => k.kindergarten === kg).map((k) => groupLabel(k.groupName)).join(', ');
  const box = h('div', { class: 'ord-open-box' });
  const switcher = kgs.length > 1 ? h('div', { class: 'ord-kids', role: 'tablist', 'aria-label': t('orders.kidsSwitch') },
    kgs.map((k) => {
      const b = h('button', { type: 'button', class: 'ord-kid' + (k === kg ? ' is-active' : ''), role: 'tab', 'aria-selected': k === kg ? 'true' : 'false' },
        h('b', null, kindergartenLabel(k)),
        h('span', null, kids.filter((x) => x.kindergarten === k).map((x) => groupLabel(x.groupName)).join(', ')));
      b.addEventListener('click', () => { try { sessionStorage.setItem('azart_kg', k); } catch (e) { /* ignore */ } shown = null; render(); });
      return b;
    })) : null;
  page.replaceChildren(
    h('header', { class: 'page-head orders-head ord-head' },
      h('h1', { class: 'page-title' }, t('nav.orders')),
      h('div', { class: 'ord-who' },
        icon('user', 16),
        h('span', null, [kindergartenLabel(kg), groupsHere].filter(Boolean).join(' · ')),
        h('a', { href: 'cabinet.html' }, t('orders.change')))),
    switcher,
    h('div', { class: 'ord-tiles' },
      tile({ href: buildUrl('blanks.html', { sad: kg, intent: 'create' }), iconName: 'plus', title: t('orders.create'), text: t('orders.createHint'), primary: true }),
      tile({ href: buildUrl('blanks.html', { sad: kg, intent: 'view' }), iconName: 'eye', title: t('orders.view'), text: t('orders.viewHint') })),
    h('section', { class: 'ord-open', 'aria-labelledby': 'ord-open-title' },
      h('h2', { class: 'ord-open-title', id: 'ord-open-title' }, t('orders.openTitle')),
      box));
  loadInto(box, () => api('listAlbums', { kindergarten: kg }), ({ albums }) => {
    // відкриті для групи користувача (якщо її дата відома), інакше — для будь-якої групи
    const open = albums.filter((a) => { const dl = deadlineView(a); return dl.own ? dl.open : a.open; });
    if (!open.length) { box.append(h('div', { class: 'ord-open-none' }, icon('calendar', 22), h('p', null, t('orders.openNone')))); return; }
    box.append(h('ul', { class: 'ord-blanks' }, open.map(blankRow)));
  });
}

let shown = null;
function render() {
  const u = getUser();
  // перемальовуємо лише коли змінилося те, що видно (подовження входу сторінку не чіпає)
  const sig = [isAdminLoggedIn(), u && u.id, u && u.kindergarten, u && u.groupName, u && u.name, u && JSON.stringify(u.children || [])].join('|');
  if (sig === shown) return;
  shown = sig;
  if (isAdminLoggedIn()) renderAdmin();
  else if (!u) renderGuest();
  else if (!u.kindergarten || !u.groupName) renderIncomplete();
  else renderMember(u);
}
render();
onSessionChange(render);
