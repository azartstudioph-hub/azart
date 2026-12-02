// Особистий кабінет батьків. Поки що: профіль, пароль, вихід.
// Решта вкладок кабінету з'явиться пізніше (замовлення, фото тощо).
import { mountLayout } from '../layout.js';
import { t } from '../i18n.js';
import { h, icon, $ } from '../util.js';
import { ApiError } from '../api.js';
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
    h('div', { class: 'acc-cab-grid' },
      editing === 'profile' ? profileEditor(u) : profileCard(u),
      h('div', { class: 'acc-cab-side' },
        editing === 'password' ? passwordEditor(u) : securityCard(u),
        h('section', { class: 'acc-box acc-soon' }, icon('image', 22), h('div', null, h('b', null, t('acc.soonTitle')), h('p', null, t('acc.soonText'))))))));
  if (!u.complete && !editing) { editing = 'profile'; render(u); }
}

function row(label, value) {
  return h('div', { class: 'acc-row' }, h('span', { class: 'acc-row-l' }, label), h('span', { class: 'acc-row-v' }, value || '—'));
}

function profileCard(u) {
  return h('section', { class: 'acc-box' },
    h('div', { class: 'acc-box-head' }, h('h2', null, t('acc.profile')),
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { editing = 'profile'; render(u); } }, icon('edit', 16), h('span', null, t('acc.edit')))),
    row(t('acc.name'), u.name), row(t('acc.phone'), phoneLabel(u.phone)), row(t('acc.email'), u.email),
    row(t('acc.kindergarten'), kindergartenLabel(u.kindergarten)), row(t('acc.group'), u.groupName));
}

function profileEditor(u) {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const pf = profileFields(u, { emailLocked: !!u.google });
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
  const out = h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => { logout(); location.href = 'index.html'; } }, icon('logout', 18), h('span', null, t('acc.logout')));
  const outAll = h('button', { class: 'btn btn-ghost btn-block acc-danger', type: 'button' }, t('acc.logoutAll'));
  outAll.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: t('acc.logoutAll'), text: t('acc.logoutAllText'), confirmText: t('acc.logoutAllBtn'), danger: true });
    if (!ok) return;
    busy(outAll, true);
    try { await logoutAll(); location.href = 'index.html'; } catch (e) { busy(outAll, false); toast(accountError(e), 'error'); }
  });
  return h('section', { class: 'acc-box' },
    h('div', { class: 'acc-box-head' }, h('h2', null, t('acc.security'))),
    h('p', { class: 'acc-note' }, t('acc.staySigned')),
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
