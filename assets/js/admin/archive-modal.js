// Адміністратор: заповненість таблиці бази даних і архів старих бланків.
// Бланк з архіву зникає зі списків на сайті, але посилання клієнтів на замовлення
// й електронні фото працюють; повернути можна однією кнопкою.
import { t, plural, getLang } from '../i18n.js';
import { h, icon, fmtDateShort, fmtDateLong } from '../util.js';
import { api, errorText } from '../api.js';
import { openModal, confirmDialog, toast } from '../modal.js';

const MONTHS = [1, 3, 6, 12];
const fill = (el, ...kids) => el.replaceChildren(...kids.filter(Boolean));
const num = (n, digits = 1) => Number(n || 0).toLocaleString(getLang() === 'en' ? 'en-US' : 'uk-UA', { maximumFractionDigits: digits });

/** Кількість клітинок: «640 тис.» / «12,4 млн». */
function cellsText(n) { return n >= 1e6 ? t('arc.mln', { n: num(n / 1e6, 1) }) : t('arc.thousand', { n: num(n / 1000, 0) }); }

/** Відсоток заповнення: «3,2%». */
export function dbPercent(db) { return num(db && db.percent) + '%'; }

/** Смужка заповнення з підписом і (за потреби) попередженням. */
export function usageView(db) {
  const p = Math.min(Number(db.percent) || 0, 100);
  return h('div', { class: 'arc-usage' + (db.warn ? ' is-' + db.warn : '') },
    h('div', { class: 'arc-usage-head' },
      h('b', null, t('arc.dbTitle')),
      h('span', { class: 'arc-usage-p' }, t('arc.percent', { p: dbPercent(db) }))),
    h('div', { class: 'arc-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(p), 'aria-label': t('arc.dbTitle') },
      h('i', { style: `width:${Math.max(p, 0.6)}%` })),
    h('p', { class: 'arc-usage-text' },
      t('arc.cells', { used: cellsText(db.cells), limit: cellsText(db.limit) }), ' · ',
      plural('admin.orders', db.orders || 0)),
    db.warn ? h('div', { class: 'note note-warn arc-warn' }, icon('info', 18), h('span', null, warnText(db))) : null);
}

export function warnText(db) {
  return db.warn === 'full' ? t('arc.warnFull', { p: dbPercent(db) }) : t('arc.warnSlow', { n: num(db.orders, 0) });
}

/**
 * albums — бланки з адмінки (з archivable, idleDays, orderCount).
 * onChange({ removed: [id], restored: album, usage }) — щоб адмінка оновила список.
 */
export function openArchiveModal({ albums, db, onChange }) {
  let list = albums.slice();
  let usage = db;
  let months = 6;
  let busy = false;

  const usageBox = h('div');
  const moveBox = h('section', { class: 'arc-sec' });
  const archBox = h('section', { class: 'arc-sec' });
  const closeBtn = h('button', { class: 'btn btn-ghost', type: 'button' }, t('common.close'));
  const m = openModal({
    title: t('arc.title'), size: 'lg', className: 'arc-modal',
    body: h('div', { class: 'arc' }, usageBox, moveBox, archBox),
    actions: [closeBtn]
  });
  closeBtn.addEventListener('click', () => m.close('btn'));

  const paintUsage = () => { if (usage) usageBox.replaceChildren(usageView(usage)); };
  paintUsage();
  paintMove();
  loadArchive();

  // ---- перенесення в архів ---------------------------------------------------
  function paintMove() {
    const ready = list.filter((a) => a.archivable);
    const cand = ready.filter((a) => a.idleDays >= months * 30);
    const select = h('select', { class: 'input arc-months', 'aria-label': t('arc.olderThan') },
      ...MONTHS.map((n) => h('option', { value: String(n), selected: n === months }, plural('arc.months', n))));
    select.addEventListener('change', () => { months = Number(select.value); paintMove(); });

    const checks = [];
    const rows = cand.map((a) => {
      const box = h('input', { type: 'checkbox', checked: true });
      box.addEventListener('change', count);
      checks.push({ box, album: a });
      return h('label', { class: 'arc-item' }, box,
        h('span', { class: 'arc-name' }, h('b', null, a.title), a.kindergarten ? h('span', null, a.kindergarten) : null),
        h('span', { class: 'arc-meta' }, plural('admin.orders', a.orderCount)),
        h('span', { class: 'arc-meta' }, a.deadline ? t('arc.closedOn', { date: fmtDateLong(a.deadline, getLang()) }) : t('arc.idle', { n: a.idleDays })));
    });
    const moveBtn = h('button', { class: 'btn btn-primary arc-move', type: 'button' }, icon('archive', 17), h('span'));
    function count() {
      const n = checks.filter((c) => c.box.checked).length;
      moveBtn.lastChild.textContent = t('arc.move', { n });
      moveBtn.disabled = !n || busy;
    }
    count();
    moveBtn.addEventListener('click', () => move(checks.filter((c) => c.box.checked).map((c) => c.album)));

    fill(moveBox,
      h('h3', null, t('arc.moveTitle')),
      h('p', { class: 'arc-hint' }, t('arc.moveHint')),
      h('div', { class: 'arc-filter' }, h('span', null, t('arc.olderThan')), select),
      rows.length ? h('div', { class: 'arc-list' }, ...rows)
        : h('p', { class: 'arc-empty' }, ready.length ? t('arc.noneOlder') : t('arc.noneReady')),
      // закриті, але ще «свіжі» бланки: коли саме їх можна буде перенести (і чому не зараз)
      !rows.length && !ready.length ? waitingList() : null,
      rows.length ? h('div', { class: 'arc-foot' }, moveBtn) : null);
  }

  function waitingList() {
    const waiting = list.filter((a) => !a.archivable && !a.open);
    if (!waiting.length) return null;
    return h('ul', { class: 'arc-wait' }, ...waiting.map((a) => h('li', null,
      h('b', null, a.title), ' — ',
      t('arc.waitDays', { n: Math.max(1, 14 - (Number(a.idleDays) || 0)) }))));
  }

  async function move(sel) {
    if (!sel.length || busy) return;
    const orders = sel.reduce((s, a) => s + a.orderCount, 0);
    const ok = await confirmDialog({
      title: t('arc.confirmTitle'),
      text: t('arc.confirmText', { albums: plural('admin.albums', sel.length), orders: plural('admin.orders', orders) }),
      confirmText: t('arc.confirmBtn')
    });
    if (!ok) return;
    busy = true;
    moveBox.querySelectorAll('button, input, select').forEach((el) => { el.disabled = true; });
    const btn = moveBox.querySelector('.arc-move');
    if (btn) btn.replaceChildren(h('span', { class: 'spin' }), h('span', null, t('arc.moving')));
    try {
      const ids = sel.map((a) => a.id);
      const r = await api('archiveAlbums', { ids }, { timeout: 330000, retries: 0 });
      usage = r.usage;
      list = list.filter((a) => !ids.includes(a.id));
      toast(t('arc.moved', { albums: plural('admin.albums', r.albums), orders: plural('admin.orders', r.orders) }), 'success', 4000);
      if (onChange) onChange({ removed: ids, usage });
    } catch (e) {
      toast(errorText(e), 'error', 7000);
    } finally {
      busy = false;
      paintUsage();
      paintMove();
      loadArchive();
    }
  }

  // ---- що вже в архіві -------------------------------------------------------
  async function loadArchive() {
    archBox.replaceChildren(h('h3', null, t('arc.inArchive')), h('div', { class: 'dlv-loading' }, h('span', { class: 'spin' }), h('span', null, t('arc.loading'))));
    try {
      const d = await api('archiveList', {}, { timeout: 120000 });
      usage = d.usage;
      paintUsage();
      paintArchive(d);
    } catch (e) {
      archBox.replaceChildren(h('h3', null, t('arc.inArchive')), h('div', { class: 'note note-error' }, icon('info', 18), h('span', null, errorText(e))));
    }
  }

  function paintArchive(d) {
    const files = d.files.map((f) => h('a', { class: 'adm-link arc-file', href: f.url, target: '_blank', rel: 'noopener' },
      icon('external', 15), h('span', null, f.name), h('span', { class: 'arc-file-p' }, num(f.percent) + '%')));
    const rows = d.albums.map((a) => {
      const back = h('button', { class: 'btn btn-ghost btn-sm arc-restore', type: 'button' }, icon('undo', 15), h('span', null, t('arc.restore')));
      back.addEventListener('click', () => restore(a, back));
      return h('div', { class: 'arc-item' },
        h('span', { class: 'arc-name' }, h('b', null, a.title), a.kindergarten ? h('span', null, a.kindergarten) : null),
        h('span', { class: 'arc-meta' }, plural('admin.orders', a.orderCount)),
        h('span', { class: 'arc-meta' }, a.archivedAt ? t('arc.archivedOn', { date: fmtDateShort(a.archivedAt) }) : ''),
        back);
    });
    fill(archBox,
      h('h3', null, t('arc.inArchive'), d.albums.length ? h('span', null, plural('admin.albums', d.albums.length)) : null),
      rows.length ? h('p', { class: 'arc-hint' }, t('arc.archiveHint')) : null,
      rows.length ? h('div', { class: 'arc-list' }, ...rows) : h('p', { class: 'arc-empty' }, t('arc.emptyArchive')),
      files.length ? h('div', { class: 'arc-files' }, ...files) : null);
  }

  async function restore(a, btn) {
    if (busy) return;
    busy = true;
    btn.disabled = true;
    btn.replaceChildren(h('span', { class: 'spin' }));
    try {
      const r = await api('archiveRestore', { id: a.id }, { timeout: 180000, retries: 0 });
      usage = r.usage;
      list = [r.album, ...list];
      toast(t('arc.restored', { title: a.title }), 'success');
      if (onChange) onChange({ restored: r.album, usage });
    } catch (e) {
      toast(errorText(e), 'error', 7000);
    } finally {
      busy = false;
      paintUsage();
      paintMove();
      loadArchive();
    }
  }
}
