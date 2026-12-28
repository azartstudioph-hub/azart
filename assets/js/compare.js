// «Порівняти»: два фото поруч (на телефоні — одне над одним), кожне гортається окремо стрілками,
// тут же можна обрати чи зняти вибір. Esc, хрестик або системна кнопка «Назад» закривають.
import { h, icon } from './util.js';
import { t } from './i18n.js';
import { thumbUrl, fallbackThumbUrl } from './drive.js';

/** openCompare({ photos: [{ id, name, thumbnailLink }], isSel(id), onToggle(id) }) */
export function openCompare({ photos, isSel, onToggle } = {}) {
  if (!Array.isArray(photos) || photos.length < 2) return null;
  const prevFocus = document.activeElement;
  const idx = [0, 1];
  const closeBtn = h('button', { class: 'pv-ib cmp-close', type: 'button', 'aria-label': t('viewer.close'), title: t('viewer.close') }, icon('close', 22));

  function pane(side) {
    const img = h('img', { alt: '', draggable: 'false' });
    const name = h('b', { class: 'cmp-name' });
    const prev = h('button', { class: 'pv-nav cmp-nav', type: 'button', 'aria-label': t('viewer.prev') }, icon('chevronLeft', 22));
    const next = h('button', { class: 'pv-nav cmp-nav', type: 'button', 'aria-label': t('viewer.next') }, icon('chevronRight', 22));
    const pickText = h('span');
    const pick = h('button', { class: 'pv-pick cmp-pick', type: 'button', 'aria-pressed': 'false' }, h('span', { class: 'pv-ring' }, icon('checkBold', 15)), pickText);
    const paint = () => {
      const p = photos[idx[side]];
      let fell = false;
      img.onerror = () => { if (!fell) { fell = true; img.src = fallbackThumbUrl(p, 1200); } };
      img.src = thumbUrl(p, 1200);
      img.alt = p.name || '';
      name.textContent = `${p.name || ''} · ${idx[side] + 1}/${photos.length}`;
      const on = !!(isSel && isSel(p.id));
      pick.classList.toggle('is-on', on);
      pick.setAttribute('aria-pressed', String(on));
      pickText.textContent = t(on ? 'viewer.picked' : 'viewer.pick');
    };
    const go = (d) => { idx[side] = (idx[side] + d + photos.length) % photos.length; paint(); };
    prev.addEventListener('click', () => go(-1));
    next.addEventListener('click', () => go(1));
    pick.addEventListener('click', () => { if (onToggle) onToggle(photos[idx[side]].id); paint(); });
    const el = h('div', { class: 'cmp-pane' }, h('div', { class: 'cmp-img' }, img, prev, next), h('div', { class: 'cmp-bar' }, name, pick));
    return { el, paint, go };
  }

  idx[1] = 1;
  const panes = [pane(0), pane(1)];
  const root = h('div', { class: 'cmp', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('gallery.compare'), tabindex: '-1' },
    h('div', { class: 'cmp-top' }, h('span', null, t('gallery.compareHint')), closeBtn),
    h('div', { class: 'cmp-panes' }, panes[0].el, panes[1].el));
  panes.forEach((p) => p.paint());

  let closed = false;
  let pushed = false;
  const stamp = Date.now() + Math.random();
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    if (pushed && history.state && history.state.azartCompare === stamp) { try { history.back(); } catch (e) { /* ignore */ } }
    root.remove();
    document.documentElement.classList.remove('modal-open');
    if (prevFocus && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }
  function onPop() { pushed = false; close(); }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  }
  closeBtn.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  try { history.pushState({ ...(history.state || {}), azartCompare: stamp }, ''); pushed = true; } catch (e) { pushed = false; }
  window.addEventListener('popstate', onPop);
  document.body.append(root);
  document.documentElement.classList.add('modal-open');
  root.focus({ preventScroll: true });
  return { close, el: root };
}
