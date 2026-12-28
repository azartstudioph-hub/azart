// Особистий кабінет батьків: QR-код клієнта, профіль, вхід, історія замовлень.
import { mountLayout } from '../layout.js';
import { t, plural } from '../i18n.js';
import { h, icon, $, buildUrl } from '../util.js';
import { api, ApiError, errorText } from '../api.js';
import { orderRow } from '../order-brief.js';
import { qrTile, scanButton } from '../qr.js';
import { kindergartenLabel } from '../domain.js';
import { confirmDialog, toast } from '../modal.js';
import { getUser, refreshMe, updateProfile, changePassword, logout, logoutAll, phoneLabel, accountError, onSessionChange } from '../account.js';
import { profileFields, passwordField } from '../account-ui.js';

mountLayout({ active: null });
document.title = t('acc.cabinet') + ' — AZART';
const app = $('#app');

function busy(btn, on) {
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.textContent; btn.replaceChildren(h('span', { class: 'spin' })); }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}

let editing = null;   // 'profile' | 'password' | null
// «Мої замовлення»: стан між перемальовуваннями кабінету
const orders = { list: null, error: null, loading: false, hasArchive: false, archive: null, archiveBusy: false, el: null };

if (!getUser()) location.replace('login.html?next=cabinet.html');
else { render(getUser()); refreshMe({ force: true }).then((u) => { if (!u) location.replace('login.html?next=cabinet.html'); else if (!editing) render(u); }); }
onSessionChange((s) => { if (!s) location.replace('login.html'); });

function render(u) {
  const first = (u.name || '').trim().split(/\s+/)[0] || '';
  app.replaceChildren(h('div', { class: 'container acc-cab' },
    h('div', { class: 'acc-cab-head' },
      h('h1', { class: 'page-title' }, first ? t('acc.hello', { name: first }) : t('acc.cabinet')),
      h('p', { class: 'page-sub' }, t('acc.cabinetSub'))),
    !u.complete && editing !== 'profile' ? h('div', { class: 'note note-warn' }, icon('info', 20), h('div', null, t('acc.incomplete'))) : null,
    // замовлення — одразу під привітанням: заради них у кабінет і заходять
    ordersBox(),
    qrCard(u),
    h('div', { class: 'acc-cab-grid' },
      editing === 'profile' ? profileEditor(u) : profileCard(u),
      h('div', { class: 'acc-cab-side' },
        editing === 'password' ? passwordEditor(u) : securityCard(u)))));
  if (!u.complete && !editing) { editing = 'profile'; render(u); }
}

// ---- QR-код клієнта ---------------------------------------------------------
// Фотограф сканує його під час видачі фото й бачить замовлення клієнта (client.html).
function qrCard(u) {
  const url = new URL(buildUrl('client.html', { c: u.id }), location.href).href;
  const opts = { url, title: u.name || t('qr.clientTitle'), subtitle: t('qr.clientSub'), hint: t('qr.clientHint'), file: `QR ${u.name || 'AZART'}`, label: t('qr.clientTitle') };
  return h('section', { class: 'acc-qr' },
    qrTile(opts),
    h('div', { class: 'acc-qr-text' },
      h('h2', null, t('qr.clientTitle')),
      h('p', null, t('qr.clientText')),
      h('div', { class: 'acc-qr-btns' }, scanButton('btn btn-ghost btn-sm'))));
}

// ---- Мої замовлення ----------------------------------------------------------

function ordersBox() {
  const box = h('section', { class: 'acc-box acc-orders', id: 'orders' });
  orders.el = box;
  paintOrders();
  if (!orders.list && !orders.error && !orders.loading) loadOrders();
  return box;
}

async function loadOrders() {
  orders.loading = true; orders.error = null;
  paintOrders();
  try {
    const d = await api('myOrders');
    orders.list = d.orders; orders.hasArchive = !!d.hasArchive;
  } catch (e) { orders.error = e; }
  orders.loading = false;
  paintOrders();
}

async function loadArchive() {
  orders.archiveBusy = true; paintOrders();
  try { orders.archive = (await api('myOrders', { archive: true }, { timeout: 90000 })).orders; } catch (e) { toast(errorText(e), 'error'); }
  orders.archiveBusy = false; paintOrders();
}

function paintOrders() {
  const box = orders.el;
  if (!box) return;
  const head = h('div', { class: 'acc-box-head' }, h('h2', null, t('acc.orders')),
    orders.list && orders.list.length ? h('span', { class: 'acc-orders-n' }, plural('admin.orders', orders.list.length)) : null);
  const kids = [head];
  if (orders.loading && !orders.list) kids.push(h('div', { class: 'acc-orders-load' }, h('span', { class: 'spin' }), h('span', null, t('common.loading'))));
  else if (orders.error) {
    const retry = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t('common.retry'));
    retry.addEventListener('click', loadOrders);
    kids.push(h('div', { class: 'note note-error' }, icon('info', 18), h('span', null, errorText(orders.error)), retry));
  } else if (orders.list) {
    if (!orders.list.length && !(orders.archive && orders.archive.length)) {
      kids.push(h('p', { class: 'acc-orders-empty' }, t('acc.ordersEmpty')), h('a', { class: 'btn btn-primary btn-sm acc-orders-new', href: 'orders.html' }, icon('plus', 16), h('span', null, t('acc.ordersNew'))));
    }
    if (orders.list.length) kids.push(h('div', { class: 'acc-order-list' }, orders.list.map(orderRow)));
    if (orders.archive && orders.archive.length) kids.push(h('h3', { class: 'acc-orders-sub' }, t('acc.ordersOld')), h('div', { class: 'acc-order-list' }, orders.archive.map(orderRow)));
    else if (orders.archive) kids.push(h('p', { class: 'acc-orders-empty' }, t('acc.ordersOldEmpty')));
    else if (orders.hasArchive) {
      const more = h('button', { class: 'btn btn-ghost btn-sm acc-orders-more', type: 'button', disabled: orders.archiveBusy },
        orders.archiveBusy ? h('span', { class: 'spin' }) : icon('archive', 16), h('span', null, t('acc.ordersShowOld')));
      more.addEventListener('click', loadArchive);
      kids.push(more);
    }
    kids.push(h('p', { class: 'acc-orders-note' }, icon('info', 15), h('span', null, t('acc.ordersNote'))));
  }
  box.replaceChildren(...kids);
}

function row(label, value) {
  return h('div', { class: 'acc-row' }, h('span', { class: 'acc-row-l' }, label), h('span', { class: 'acc-row-v' }, value || '—'));
}

function profileCard(u) {
  return h('section', { class: 'acc-box' },
    h('div', { class: 'acc-box-head' }, h('h2', null, t('acc.profile')),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { editing = 'profile'; render(u); } }, icon('edit', 16), h('span', null, t('acc.edit')))),
    row(t('acc.name'), u.name), row(t('acc.phone'), phoneLabel(u.phone)), row(t('acc.email'), u.email),
    row(t('acc.kindergarten'), kindergartenLabel(u.kindergarten)), row(t('acc.group'), u.groupName),
    (u.children || []).length ? row(t('acc.kidsMore'), u.children.map((c) => `${kindergartenLabel(c.kindergarten)} · ${t('acc.groupN', { n: c.groupName })}`).join('; ')) : null);
}

function profileEditor(u) {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const pf = profileFields(u, { emailLocked: !!u.google, children: true });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, t('common.save'));
  const cancel = u.complete ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { editing = null; render(u); } }, t('common.cancel')) : null;
  const form = h('form', { class: 'acc-form', novalidate: true }, pf.el, msg, h('div', { class: 'acc-actions' }, save, cancel));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.hidden = true;
    const p = pf.read(); if (!p) return;
    busy(save, true);
    try { const nu = await updateProfile(p); editing = null; render(nu); toast(t('acc.saved'), 'success'); }
    catch (err) {
      busy(save, false);
      if (err instanceof ApiError && pf.serverError(err.code, accountError(err))) return;
      msg.textContent = accountError(err); msg.hidden = false;
    }
  });
  return h('section', { class: 'acc-box' }, h('div', { class: 'acc-box-head' }, h('h2', null, u.complete ? t('acc.profileEdit') : t('acc.completeTitle'))), form);
}

function securityCard(u) {
  const out = h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: async () => { await logout(); location.href = 'index.html'; } }, icon('logout', 18), h('span', null, t('acc.logout')));
  const outAll = h('button', { class: 'btn btn-ghost btn-block acc-danger', type: 'button' }, t('acc.logoutAll'));
  outAll.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: t('acc.logoutAll'), text: t('acc.logoutAllText'), confirmText: t('acc.logoutAllBtn'), danger: true });
    if (!ok) return;
    busy(outAll, true);
    try { await logoutAll(); location.href = 'index.html'; } catch (e) { busy(outAll, false); toast(accountError(e), 'error'); }
  });
  return h('section', { class: 'acc-box' },
    h('div', { class: 'acc-box-head' }, h('h2', null, t('acc.security'))),
    u.google ? h('p', { class: 'acc-note' }, icon('check', 16), ' ', t('acc.googleLinked')) : null,
    h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => { editing = 'password'; render(u); } }, icon('key', 18), h('span', null, u.hasPassword ? t('acc.changePass') : t('acc.setPass'))),
    out, outAll);
}

function passwordEditor(u) {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const cur = u.hasPassword ? passwordField({ label: t('acc.currentPass'), autocomplete: 'current-password' }) : null;
  const np = passwordField({ label: t('acc.newPassword'), autocomplete: 'new-password', generate: true, name: 'new-password' });
  const username = h('input', { type: 'text', name: 'username', autocomplete: 'username', value: u.phone || u.email || '', hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  const save = h('button', { class: 'btn btn-primary', type: 'submit' }, t('common.save'));
  const cancel = h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { editing = null; render(u); } }, t('common.cancel'));
  const form = h('form', { class: 'acc-form', novalidate: true }, username, cur, np, msg, h('div', { class: 'acc-actions' }, save, cancel));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.hidden = true;
    if (np.input.value.length < 8) { np.setError(t('acc.errPass')); np.input.focus(); return; }
    busy(save, true);
    try { const d = await changePassword(cur ? cur.input.value : '', np.input.value); editing = null; render(d.user); toast(t('acc.passSaved'), 'success'); }
    catch (err) {
      busy(save, false);
      if (err instanceof ApiError && err.code === 'BAD_PASSWORD' && cur) { cur.setError(accountError(err)); return; }
      msg.textContent = accountError(err); msg.hidden = false;
    }
  });
  return h('section', { class: 'acc-box' }, h('div', { class: 'acc-box-head' }, h('h2', null, u.hasPassword ? t('acc.changePass') : t('acc.setPass'))),
    !u.hasPassword ? h('p', { class: 'acc-note' }, t('acc.setPassHint')) : null, form);
}
