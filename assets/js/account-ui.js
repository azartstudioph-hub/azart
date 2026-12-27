// Спільні поля форм акаунта: пароль з кнопками «показати» і «згенерувати», поля профілю.
import { CONFIG } from './config.js';
import { t } from './i18n.js';
import { h, icon, copyText } from './util.js';
import { kindergartenLabel } from './domain.js';
import { generatePassword, phoneLabel } from './account.js';

/** Телефон як на сервері: +380XXXXXXXXX або +<країна><номер>; '' якщо некоректний. */
export function normPhone(v) {
  const s = String(v || '').trim();
  if (!s || s.length > 30 || !/^[0-9+()\-.\s]+$/.test(s)) return '';
  let d = s.replace(/\D/g, '');
  if (s[0] !== '+') {
    if (d.length === 10 && d[0] === '0') d = '38' + d;
    else if (d.length === 9) d = '380' + d;
    else if (d.length === 11 && d.startsWith('80')) d = '3' + d;
  }
  if (d.startsWith('380') && d.length !== 12) return '';
  if (d.length < 10 || d.length > 15) return '';
  return '+' + d;
}

export const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim());

let seq = 0;

export function field(labelText, input, { hint, optional } = {}) {
  if (!input.id) input.id = 'acc-f' + (++seq);
  const err = h('div', { class: 'field-error', hidden: true, role: 'alert' });
  const el = h('div', { class: 'field' },
    h('label', { class: 'label', for: input.id }, labelText, optional ? h('span', { class: 'acc-opt' }, ' ' + t('acc.optional')) : null),
    input, hint ? h('div', { class: 'acc-hint' }, hint) : null, err);
  el.setError = (msg) => {
    const target = input.matches('input,select,textarea') ? input : input.querySelector('select,input');
    if (target) { target.classList.toggle('is-invalid', !!msg); target.setAttribute('aria-invalid', msg ? 'true' : 'false'); }
    err.hidden = !msg; err.textContent = msg || '';
  };
  return el;
}

/**
 * Поле пароля: око (показати/сховати) і, якщо generate, кнопка «Згенерувати» —
 * для тих, кому лінь вигадувати: ставить надійний пароль, показує його й копіює.
 */
export function passwordField({ label, autocomplete = 'current-password', generate = false, name = 'password' } = {}) {
  const input = h('input', { class: 'input acc-pass-input', type: 'password', name, autocomplete, maxlength: '200', minlength: '8', spellcheck: 'false', autocapitalize: 'off' });
  const eye = h('button', { class: 'acc-eye', type: 'button', title: t('acc.show'), 'aria-label': t('acc.show') }, icon('eye', 18));
  const setVisible = (v) => {
    input.type = v ? 'text' : 'password';
    eye.replaceChildren(icon(v ? 'eyeOff' : 'eye', 18));
    eye.title = t(v ? 'acc.hide' : 'acc.show'); eye.setAttribute('aria-label', eye.title);
  };
  eye.addEventListener('click', () => setVisible(input.type === 'password'));
  const genInfo = h('div', { class: 'acc-gen-info', hidden: true });
  const row = h('div', { class: 'acc-pass' }, h('div', { class: 'acc-pass-in' }, input, eye));
  if (generate) {
    const gen = h('button', { class: 'btn btn-ghost btn-sm acc-gen', type: 'button', title: t('acc.genTitle') }, icon('dice', 16), h('span', null, t('acc.gen')));
    gen.addEventListener('click', async () => {
      const p = generatePassword();
      input.value = p;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      setVisible(true);
      f.setError('');                       // стара помилка «не коротшим за 8 символів» більше не стосується
      const copied = await copyText(p);
      genInfo.replaceChildren(icon('check', 16), h('span', null, t(copied ? 'acc.genCopied' : 'acc.genSave')));
      genInfo.hidden = false;
    });
    row.append(gen);
  }
  input.addEventListener('input', () => { if (!input.value) genInfo.hidden = true; if (input.value.length >= 8) f.setError(''); });
  const f = field(label || t('acc.password'), row, { hint: generate ? t('acc.passHint') : null });
  f.append(genInfo);
  f.input = input;
  f.querySelector('label').setAttribute('for', input.id = 'acc-p' + (++seq));
  return f;
}

/** Кількість груп у садочку (config.js → KINDERGARTEN_GROUPS; для «Іншого» — 20). */
export function groupCount(kindergarten) {
  const map = CONFIG.KINDERGARTEN_GROUPS || {};
  return Number(map[kindergarten]) || 20;
}

/** Група для показу: «група 5» (старі записи з назвою — як є). */
export const groupLabel = (g) => (/^\d+$/.test(String(g || '')) ? t('acc.groupN', { n: g }) : String(g || ''));

/** Номер групи: спадний список 1…N залежно від садочка; без садочка — неактивний. */
function groupSelect(value) {
  const sel = h('select', { class: 'select', name: 'group' });
  sel.fill = (kindergarten, keep) => {
    const n = kindergarten ? groupCount(kindergarten) : 0;
    const cur = keep !== undefined ? String(keep) : sel.value;
    sel.replaceChildren(h('option', { value: '' }, t(n ? 'acc.groupPick' : 'acc.groupFirst')));
    for (let i = 1; i <= n; i++) sel.append(h('option', { value: String(i) }, String(i)));
    sel.value = n && Number(cur) >= 1 && Number(cur) <= n ? String(Number(cur)) : '';
    sel.disabled = !n;
  };
  sel.fill('', value);
  return sel;
}

/** Садочок: список із налаштувань сайту і «Інший» з полем для назви. */
function kindergartenSelect(value) {
  const list = CONFIG.KINDERGARTENS || [];
  const other = !!value && !list.includes(value);
  const sel = h('select', { class: 'select', name: 'kindergarten' },
    h('option', { value: '' }, t('acc.kgPick')),
    list.map((k) => h('option', { value: k, selected: k === value }, kindergartenLabel(k))),
    h('option', { value: '__other', selected: other }, t('acc.kgOther')));
  const otherInput = h('input', { class: 'input acc-kg-other', type: 'text', maxlength: '60', placeholder: t('acc.kgOtherPh'), value: other ? value : '', hidden: !other });
  sel.addEventListener('change', () => { otherInput.hidden = sel.value !== '__other'; if (!otherInput.hidden) otherInput.focus(); });
  const wrap = h('div', { class: 'acc-kg' }, sel, otherInput);
  wrap.value = () => (sel.value === '__other' ? otherInput.value.trim() : sel.value);
  wrap.select = sel;
  return wrap;
}

/**
 * Поля профілю. user — початкові значення. Повертає { el, read() → {profile} | null (з помилками на полях) }.
 * emailLocked — пошта акаунта Google (змінити не можна).
 */
export function profileFields(user = {}, { emailLocked = false, children = false } = {}) {
  const name = h('input', { class: 'input', type: 'text', name: 'name', autocomplete: 'name', maxlength: '120', placeholder: t('acc.namePh'), value: user.name || '' });
  const phone = h('input', { class: 'input', type: 'tel', name: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: '30', placeholder: '063 123 45 67', value: phoneLabel(user.phone) });
  const email = h('input', { class: 'input', type: 'email', name: 'email', autocomplete: 'email', maxlength: '120', placeholder: 'name@gmail.com', value: user.email || '', disabled: emailLocked });
  const kg = kindergartenSelect(user.kindergarten || '');
  const group = groupSelect(user.groupName || '');
  const syncGroups = (keep) => group.fill(kg.value(), keep);
  syncGroups(user.groupName || '');
  kg.select.addEventListener('change', () => syncGroups());
  kg.querySelector('.acc-kg-other').addEventListener('input', () => syncGroups());
  const f = {
    name: field(t('acc.name'), name),
    phone: field(t('acc.phone'), phone),
    email: field(t('acc.email'), email, { optional: !emailLocked, hint: emailLocked ? t('acc.emailGoogle') : t('acc.emailHint') }),
    kg: field(t('acc.kindergarten'), kg),
    group: field(t('acc.group'), group)
  };
  f.kg.querySelector('label').setAttribute('for', kg.select.id = 'acc-kg' + (++seq));
  // ще діти в інших групах чи садочках: кожна дитина отримує нагадування й дату прийому своєї групи
  const kidRows = [];
  let kidsBox = null;
  const kidsErr = h('div', { class: 'field-error', hidden: true, role: 'alert' });
  if (children) {
    const list = h('div', { class: 'acc-kids-list' });
    const add = h('button', { class: 'btn btn-ghost btn-sm acc-kid-add', type: 'button' }, icon('plus', 16), h('span', null, t('acc.kidAdd')));
    const addRow = (c = {}) => {
      const k = kindergartenSelect(c.kindergarten || '');
      const g = groupSelect(c.groupName || '');
      const sync = (keep) => g.fill(k.value(), keep);
      sync(c.groupName || '');
      k.select.addEventListener('change', () => { sync(); kidsErr.hidden = true; });
      k.querySelector('.acc-kg-other').addEventListener('input', () => sync());
      g.addEventListener('change', () => { kidsErr.hidden = true; g.classList.remove('is-invalid'); });
      k.select.setAttribute('aria-label', t('acc.kindergarten'));
      g.setAttribute('aria-label', t('acc.group'));
      const rm = h('button', { class: 'acc-kid-rm', type: 'button', 'aria-label': t('acc.kidRemove'), title: t('acc.kidRemove') }, icon('close', 16));
      const item = { row: h('div', { class: 'acc-kid' }, h('div', { class: 'acc-two' }, k, g), rm), k, g };
      rm.addEventListener('click', () => { kidRows.splice(kidRows.indexOf(item), 1); item.row.remove(); add.hidden = kidRows.length >= 5; });
      kidRows.push(item);
      list.append(item.row);
      add.hidden = kidRows.length >= 5;
    };
    (user.children || []).forEach(addRow);
    add.addEventListener('click', () => addRow());
    kidsBox = h('div', { class: 'field acc-kids' },
      h('span', { class: 'label' }, t('acc.kids')),
      h('div', { class: 'acc-hint' }, t('acc.kidsHint')), list, add, kidsErr);
  }
  const el = h('div', { class: 'acc-fields' }, f.name, f.phone, f.email, h('div', { class: 'acc-two' }, f.kg, f.group), kidsBox);
  [name, phone, email, group, kg.select].forEach((i) => i.addEventListener('input', () => {
    Object.values(f).forEach((x) => { if (x.contains(i)) x.setError(''); });
  }));
  function read() {
    let ok = true;
    const bad = (x, key) => { x.setError(t(key)); ok = false; };
    const p = {
      name: name.value.trim().replace(/\s+/g, ' '),
      phone: normPhone(phone.value),
      email: email.value.trim().toLowerCase(),
      kindergarten: kg.value(),
      groupName: group.value
    };
    if (p.name.length < 2) bad(f.name, 'acc.errName');
    if (!p.phone) bad(f.phone, 'acc.errPhone');
    if (p.email && !emailOk(p.email)) bad(f.email, 'acc.errEmail');
    if (!p.kindergarten) bad(f.kg, 'acc.errKg');
    if (!p.groupName) bad(f.group, 'acc.errGroup');
    if (children) {
      p.children = [];
      kidRows.forEach((r) => {
        const kg2 = r.k.value(), g2 = r.g.value;
        if (!kg2 && !g2) return;
        if (!kg2 || !g2) {
          (kg2 ? r.g : r.k.select).classList.add('is-invalid');
          kidsErr.textContent = t('acc.errKid'); kidsErr.hidden = false; ok = false;
          return;
        }
        p.children.push({ kindergarten: kg2, groupName: g2 });
      });
    }
    if (emailLocked) delete p.email;
    if (!ok) { const first = el.querySelector('.is-invalid'); if (first) first.focus(); return null; }
    return p;
  }
  /** Помилку сервера показати біля потрібного поля. */
  function serverError(code, message) {
    const map = { PHONE_TAKEN: f.phone, BAD_PHONE: f.phone, EMAIL_TAKEN: f.email, BAD_EMAIL: f.email, BAD_NAME: f.name, BAD_KINDERGARTEN: f.kg, BAD_GROUP: f.group };
    if (map[code]) { map[code].setError(message); return true; }
    if (code === 'BAD_CHILD' && kidsBox) { kidsErr.textContent = message; kidsErr.hidden = false; return true; }
    return false;
  }
  return { el, read, serverError, phoneInput: phone };
}

/** Рядок «або» між кнопкою Google і формою. */
export const orLine = () => h('div', { class: 'acc-or' }, h('span', null, t('acc.or')));
