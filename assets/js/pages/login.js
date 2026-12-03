// Вхід і реєстрація батьків: телефон або пошта + пароль, або «Увійти через Google».
// Вхід зберігається в браузері надовго й подовжується сам — заходити вдруге не потрібно.
import { mountLayout } from '../layout.js';
import { askPermissionNow, autoEnablePush } from '../push.js';
import { t } from '../i18n.js';
import { h, icon, params, $ } from '../util.js';
import { CONFIG } from '../config.js';
import { ApiError } from '../api.js';
import { getUser, register, login, resetRequest, resetConfirm, updateProfile, mountUserGoogle, accountError } from '../account.js';
import { field, passwordField, profileFields, orLine, normPhone, emailOk } from '../account-ui.js';

mountLayout({ active: null });
document.title = t('acc.pageTitle') + ' — AZART';

const app = $('#app');
const q = params();

/** Куди повернутись після входу: лише сторінки цього сайту. */
function nextUrl() {
  const n = q.get('next') || '';
  return /^[a-z0-9-]+\.html(\?[^#]*)?$/i.test(n) && !/^login\.html/i.test(n) ? n : 'cabinet.html';
}
function done(user) {
  if (user && !user.complete) return showComplete(user);
  location.href = nextUrl();
}

function busy(btn, on) {
  btn.disabled = on;
  if (on) { btn.dataset.label = btn.textContent; btn.replaceChildren(h('span', { class: 'spin' })); }
  else if (btn.dataset.label) btn.textContent = btn.dataset.label;
}

/** Фокус у перше поле лише з мишею: на телефоні клавіатура не вискакує сама. */
const autofocus = (el) => { if (window.matchMedia && matchMedia('(pointer: fine)').matches) el.focus(); };

function card(...children) {
  app.replaceChildren(h('div', { class: 'container acc-wrap' }, h('div', { class: 'acc-card' }, ...children)));
}

function tabs(active) {
  const tab = (id, key) => h('a', { class: 'acc-tab' + (active === id ? ' is-active' : ''), href: '#' + id, role: 'tab', 'aria-selected': active === id ? 'true' : 'false',
    onclick: (e) => { e.preventDefault(); route(id); } }, t(key));
  return h('div', { class: 'acc-tabs', role: 'tablist' }, tab('login', 'acc.tabLogin'), tab('register', 'acc.tabRegister'));
}

function googleBlock(msg) {
  const host = h('div', { class: 'acc-google' });
  mountUserGoogle(host, { onDone: (d) => done(d.user), onError: (e) => { msg.textContent = accountError(e); msg.hidden = false; } });
  return host;
}

// ------------------------------------------------------------------ вхід
function showLogin() {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const loginInput = h('input', { class: 'input', type: 'text', name: 'username', autocomplete: 'username', inputmode: 'email', maxlength: '120', placeholder: t('acc.loginPh'), autocapitalize: 'off', spellcheck: 'false' });
  const fLogin = field(t('acc.loginLabel'), loginInput);
  const fPass = passwordField({ autocomplete: 'current-password' });
  const submit = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, t('acc.loginBtn'));
  const form = h('form', { class: 'acc-form', novalidate: true }, fLogin, fPass,
    h('a', { class: 'acc-link acc-forgot', href: '#forgot', onclick: (e) => { e.preventDefault(); route('forgot'); } }, t('acc.forgot')),
    msg, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.hidden = true; fLogin.setError(''); fPass.setError('');
    const id = loginInput.value.trim();
    if (!id || (id.includes('@') ? !emailOk(id) : !normPhone(id))) { fLogin.setError(t('acc.errLogin')); loginInput.focus(); return; }
    if (!fPass.input.value) { fPass.setError(t('acc.errPassEmpty')); fPass.input.focus(); return; }
    busy(submit, true);
    try { const d = await login(id, fPass.input.value); done(d.user); }
    catch (err) { busy(submit, false); msg.textContent = accountError(err); msg.hidden = false; }
  });
  card(tabs('login'),
    h('h1', { class: 'acc-title' }, t('acc.loginTitle')),
    h('p', { class: 'acc-sub' }, t('acc.loginSub')),
    googleBlock(msg), orLine(), form,
    h('p', { class: 'acc-foot' }, t('acc.noAccount') + ' ', h('a', { class: 'acc-link', href: '#register', onclick: (e) => { e.preventDefault(); route('register'); } }, t('acc.tabRegister'))));
  autofocus(loginInput);
}

// ------------------------------------------------------------------ реєстрація
function showRegister() {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const pf = profileFields({});
  const fPass = passwordField({ label: t('acc.password'), autocomplete: 'new-password', generate: true, name: 'new-password' });
  // для менеджера паролів браузера: логін = телефон
  const username = h('input', { type: 'text', name: 'username', autocomplete: 'username', hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  pf.phoneInput.addEventListener('input', () => { username.value = normPhone(pf.phoneInput.value) || pf.phoneInput.value; });
  const submit = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, t('acc.registerBtn'));
  const consent = h('p', { class: 'acc-consent' }, t('acc.consent') + ' ', h('a', { href: 'privacy.html', target: '_blank' }, t('acc.consentLink')), '.');
  const form = h('form', { class: 'acc-form', novalidate: true }, username, pf.el, fPass, msg, submit, consent);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.hidden = true; fPass.setError('');
    const profile = pf.read();
    const pass = fPass.input.value;
    if (pass.length < 8) { fPass.setError(t('acc.errPass')); if (profile) fPass.input.focus(); }
    if (!profile || pass.length < 8) return;
    // сповіщення в браузері вмикаються самі після реєстрації: дозвіл питаємо зараз, поки триває натискання
    const permission = askPermissionNow();
    busy(submit, true);
    try { const d = await register(profile, pass); await autoEnablePush(permission); done(d.user); }
    catch (err) {
      busy(submit, false);
      if (err instanceof ApiError && pf.serverError(err.code, accountError(err))) return;
      if (err instanceof ApiError && err.code === 'WEAK_PASSWORD') { fPass.setError(accountError(err)); return; }
      msg.textContent = accountError(err); msg.hidden = false;
    }
  });
  card(tabs('register'),
    h('h1', { class: 'acc-title' }, t('acc.registerTitle')),
    h('p', { class: 'acc-sub' }, t('acc.registerSub')),
    googleBlock(msg), orLine(), form);
}

// ------------------------------------------------------------------ після Google: дозаповнити профіль
function showComplete(user) {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const pf = profileFields(user, { emailLocked: !!user.google });
  const submit = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, t('acc.completeBtn'));
  const form = h('form', { class: 'acc-form', novalidate: true }, pf.el, msg, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.hidden = true;
    const profile = pf.read(); if (!profile) return;
    const permission = askPermissionNow();
    busy(submit, true);
    try { await updateProfile(profile); await autoEnablePush(permission); location.href = nextUrl(); }
    catch (err) {
      busy(submit, false);
      if (err instanceof ApiError && pf.serverError(err.code, accountError(err))) return;
      msg.textContent = accountError(err); msg.hidden = false;
    }
  });
  card(h('span', { class: 'acc-ico' }, icon('user', 26)),
    h('h1', { class: 'acc-title' }, t('acc.completeTitle')),
    h('p', { class: 'acc-sub' }, t('acc.completeSub')), form);
}

// ------------------------------------------------------------------ забули пароль
function showForgot() {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const email = h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'email', maxlength: '120', placeholder: 'name@gmail.com' });
  const fEmail = field(t('acc.email'), email);
  const send = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, t('acc.sendCode'));
  const c = CONFIG.CONTACT;
  const noEmail = h('div', { class: 'note acc-noemail' }, icon('info', 20),
    h('div', null, t('acc.noEmail') + ' ',
      h('a', { href: c.viber }, 'Viber'), ', ', h('a', { href: c.telegram, target: '_blank', rel: 'noopener' }, 'Telegram'), ' ' + t('acc.or2') + ' ',
      h('a', { href: 'tel:' + c.phone }, c.phoneLabel), '.'));
  const step1 = h('form', { class: 'acc-form', novalidate: true }, fEmail, msg, send);
  step1.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.hidden = true;
    const v = email.value.trim();
    if (!emailOk(v)) { fEmail.setError(t('acc.errEmail')); email.focus(); return; }
    busy(send, true);
    try { await resetRequest(v); showCode(v); }
    catch (err) { busy(send, false); msg.textContent = accountError(err); msg.hidden = false; }
  });
  card(h('span', { class: 'acc-ico' }, icon('key', 26)),
    h('h1', { class: 'acc-title' }, t('acc.forgotTitle')),
    h('p', { class: 'acc-sub' }, t('acc.forgotSub')), step1, noEmail,
    h('p', { class: 'acc-foot' }, h('a', { class: 'acc-link', href: '#login', onclick: (e) => { e.preventDefault(); route('login'); } }, t('acc.backLogin'))));
  autofocus(email);
}

function showCode(email) {
  const msg = h('div', { class: 'note note-error acc-msg', role: 'alert', hidden: true });
  const code = h('input', { class: 'input acc-code', type: 'text', name: 'one-time-code', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: '6', placeholder: '••••••' });
  const fCode = field(t('acc.code'), code);
  const fPass = passwordField({ label: t('acc.newPassword'), autocomplete: 'new-password', generate: true, name: 'new-password' });
  const username = h('input', { type: 'text', name: 'username', autocomplete: 'username', value: email, hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  const submit = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, t('acc.saveLogin'));
  const form = h('form', { class: 'acc-form', novalidate: true }, username, fCode, fPass, msg, submit);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.hidden = true;
    const c = code.value.replace(/\D/g, '');
    if (c.length !== 6) { fCode.setError(t('acc.errCode')); code.focus(); return; }
    if (fPass.input.value.length < 8) { fPass.setError(t('acc.errPass')); fPass.input.focus(); return; }
    busy(submit, true);
    try { const d = await resetConfirm(email, c, fPass.input.value); done(d.user); }
    catch (err) { busy(submit, false); msg.textContent = accountError(err); msg.hidden = false; }
  });
  card(h('span', { class: 'acc-ico' }, icon('key', 26)),
    h('h1', { class: 'acc-title' }, t('acc.codeTitle')),
    h('p', { class: 'acc-sub' }, t('acc.codeSub', { email })), form,
    h('p', { class: 'acc-foot' }, h('a', { class: 'acc-link', href: '#forgot', onclick: (e) => { e.preventDefault(); route('forgot'); } }, t('acc.resend'))));
  autofocus(code);
}

// ------------------------------------------------------------------ маршрути
function route(id) {
  if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id + '');
  if (id === 'register') showRegister();
  else if (id === 'forgot') showForgot();
  else showLogin();
}

const me = getUser();
if (me && !me.complete) showComplete(me);
else if (me) location.replace(nextUrl());
else route((location.hash || '').slice(1) || q.get('tab') || 'login');
window.addEventListener('hashchange', () => route((location.hash || '').slice(1)));
