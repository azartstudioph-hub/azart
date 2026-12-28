// Модальні вікна, підтвердження та тости. Доступність: role=dialog, Esc, фокус-пастка.
import { h, icon } from './util.js';
import { t } from './i18n.js';

let openCount = 0;

/**
 * openModal({ title, body: Node, actions: [Node], size: 'sm'|'md'|'lg', closable: true, onClose, isDirty })
 * isDirty() → true, якщо у вікні є незбережені зміни: тоді Esc, хрестик і клік повз вікно спершу перепитують.
 * Повертає { close, el }; close(reason, { force: true }) — закрити без питання (наприклад, після збереження).
 */
export function openModal(opts) {
  const { title, body, actions, size = 'md', closable = true, onClose, className = '', isDirty } = opts;
  const previouslyFocused = document.activeElement;
  const titleId = 'm' + Math.random().toString(36).slice(2, 8);

  const dialog = h('div', {
    class: `modal modal-${size} ${className}`.trim(), role: 'dialog', 'aria-modal': 'true',
    'aria-labelledby': title ? titleId : null, tabindex: '-1'
  },
  closable ? h('button', { class: 'modal-x', type: 'button', 'aria-label': t('common.close'), onclick: () => tryClose('x') }, icon('close', 20)) : null,
  title ? h('h2', { class: 'modal-title', id: titleId }, title) : null,
  h('div', { class: 'modal-body' }, body),
  actions && actions.length ? h('div', { class: 'modal-actions' }, actions) : null);

  const overlay = h('div', { class: 'modal-overlay' }, dialog);
  let closed = false;
  let asking = false;

  /** Закриття користувачем (Esc, хрестик, клік повз вікно): з незбереженими змінами — спершу питаємо. */
  async function tryClose(reason) {
    if (closed || asking) return;
    let dirty = false;
    try { dirty = !!(isDirty && isDirty()); } catch (e) { dirty = false; }
    if (!dirty) { close(reason); return; }
    asking = true;
    const ok = await confirmDialog({
      title: t('modal.unsavedTitle'), text: t('modal.unsavedText'),
      confirmText: t('modal.unsavedLeave'), cancelText: t('modal.unsavedStay'), danger: true
    });
    asking = false;
    if (ok) close(reason);
  }

  function close(reason) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    overlay.classList.add('is-closing');
    setTimeout(() => overlay.remove(), 120);
    openCount = Math.max(0, openCount - 1);
    if (!openCount) document.documentElement.classList.remove('modal-open');
    if (previouslyFocused && previouslyFocused.focus) { try { previouslyFocused.focus(); } catch (e) { /* ignore */ } }
    if (onClose) onClose(reason);
  }

  function onKey(e) {
    if (asking) return;                      // відкрито питання про незбережені зміни — Esc закриє його
    if (e.key === 'Escape' && closable) { e.stopPropagation(); tryClose('esc'); return; }
    if (e.key !== 'Tab') return;
    const f = Array.from(dialog.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
      .filter((x) => x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && closable) tryClose('overlay'); });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  openCount++;
  document.documentElement.classList.add('modal-open');
  requestAnimationFrame(() => {
    overlay.classList.add('is-open');
    const auto = dialog.querySelector('[autofocus]');
    (auto || dialog).focus();
  });
  return { close, el: dialog, overlay };
}

/**
 * Підтвердження дії. Повертає Promise<boolean>.
 * Для небезпечних дій (danger) фокус стоїть на «Скасувати»: випадковий Enter нічого не видалить.
 */
export function confirmDialog({ title, text, confirmText, cancelText, danger = false }) {
  return new Promise((resolve) => {
    let decided = false;
    const done = (v) => { decided = true; m.close('btn'); resolve(v); };
    const ok = h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', onclick: () => done(true), autofocus: !danger }, confirmText || t('common.confirm'));
    const cancel = h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => done(false), autofocus: danger }, cancelText || t('common.cancel'));
    const m = openModal({
      title, size: 'sm', body: h('p', { class: 'modal-text' }, text), actions: [cancel, ok],
      onClose: () => { if (!decided) resolve(false); }
    });
  });
}

// --- тости -----------------------------------------------------------------
let toastHost;

/**
 * Коротке повідомлення внизу. opts.action — кнопка в тості, наприклад { label: 'Повернути', onClick }
 * («Видалено · Повернути»): з нею тост тримається довше й закривається після натискання.
 */
export function toast(message, type = 'info', ms = 3800, opts = {}) {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts', 'aria-live': 'polite' });
    document.body.appendChild(toastHost);
  }
  const action = opts && opts.action;
  const el = h('div', { class: `toast toast-${type}` + (action ? ' toast-has-action' : ''), role: type === 'error' ? 'alert' : 'status' }, h('span', null, message));
  let timer = 0;
  const hide = () => {
    clearTimeout(timer);
    el.classList.remove('is-in');
    setTimeout(() => el.remove(), 250);
  };
  if (action) {
    const btn = h('button', { class: 'toast-action', type: 'button' }, action.label);
    btn.addEventListener('click', () => { hide(); try { action.onClick(); } catch (e) { /* ignore */ } });
    el.append(btn);
  }
  toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-in'));
  timer = setTimeout(hide, action ? Math.max(ms, 6000) : ms);
  return { hide };
}
