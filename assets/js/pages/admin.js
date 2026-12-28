// Сторінка адміністратора: вхід за паролем і список бланків («Ваші бланки»).
import { mountLayout } from '../layout.js';
import { t, plural, getLang } from '../i18n.js';
import { h, icon, buildUrl, fmtDateLong, $ } from '../util.js';
import { api, errorText, logout, isAdminLoggedIn, ApiError } from '../api.js';
import { mountGoogleLogin } from '../google-login.js';
import { loadingState, errorState } from '../ui.js';
import { getGroups } from '../drive.js';
import { toast, confirmDialog, openModal } from '../modal.js';
import { openBlankModal } from '../admin/blank-modal.js';
import { openPricesModal } from '../admin/prices-modal.js';
import { openSettingsModal } from '../admin/settings-modal.js';
import { openUsersModal } from '../admin/users-modal.js';
import { openNotifyModal } from '../admin/notify-modal.js';
import { openDeliveryModal } from '../admin/delivery-modal.js';
import { openArchiveModal, dbPercent, warnText } from '../admin/archive-modal.js';
import { openScanner } from '../qr.js';
import { deadlineView, otherText } from '../deadlines.js';
import { photoAppButton } from '../admin/photo-app.js';
import { openReportsModal } from '../admin/reports-modal.js';
import { trashBox, restoreDeleted } from '../admin/trash.js';
import { formatMoney } from '../pricing.js';
import { CONFIG } from '../config.js';
import { SERVER_VERSION, serverOutdated } from '../version.js';

mountLayout({ active: null, account: false });
document.title = t('admin.title') + ' — AZART';

const app = $('#app');
const root = h('div', { class: 'container adm-wrap' });
app.append(root);

// ------------------------------------------------------------------ вхід (через Google)
function showLogin() {
  const host = h('div', { class: 'adm-google' });
  const card = h('div', { class: 'adm-login' },
    h('span', { class: 'adm-lock' }, icon('lock', 26)),
    h('h1', { class: 'adm-login-title' }, t('admin.loginTitle')),
    h('p', { class: 'adm-login-sub' }, t('admin.loginSubGoogle')),
    host,
    h('a', { class: 'adm-home', href: 'index.html' }, t('admin.backHome')));
  root.replaceChildren(h('div', { class: 'adm-login-wrap' }, card));
  mountGoogleLogin(host, { onSuccess: boot });
}

// ------------------------------------------------------------------ панель
async function openAlbum(album, btn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.replaceChildren(h('span', { class: 'spin' }));
  try {
    let target = buildUrl('album-orders.html', { album: album.id });
    if (album.driveFolderId) {
      try {
        const groups = await getGroups(album.driveFolderId, { fresh: true });
        if (groups.length) target = buildUrl('groups.html', { album: album.id, intent: 'admin' });
      } catch (e) {
        toast(t('admin.driveWarn'), 'warn', 5000);
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    location.href = target;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function deadlineLine(album) {
  // загальна дата бланка + окремі дати груп (якщо задані)
  const dl = deadlineView(album);
  const dot = () => h('i', { class: 'adm-dot', 'aria-hidden': 'true' });
  const main = !album.deadline
    ? h('span', { class: 'adm-dl' }, t('admin.noDeadline'))
    : h('span', { class: 'adm-dl ' + (dl.open ? 'is-open' : 'is-closed') }, dot(),
      t(dl.open ? 'admin.deadlineOpen' : 'admin.deadlineClosed', { date: fmtDateLong(album.deadline, getLang()) }));
  if (!dl.others.length) return main;
  return h('div', { class: 'adm-dls' }, main,
    dl.others.map((o) => h('span', { class: 'adm-dl adm-dl-group ' + (o.open ? 'is-open' : 'is-closed') }, dot(), otherText(o))));
}

/** Коротка статистика бланка: сума, оплачено карткою, зібрати готівкою, скільки батьків ще не замовили. */
function statsLine(album) {
  const st = album.stats;
  if (!st || !st.count && !st.waiting) return null;
  const m = (n) => `${formatMoney(n)} ${t('common.currency')}`;
  return h('div', { class: 'adm-stats' },
    st.count ? h('span', null, t('admin.stSum'), h('b', null, m(st.sum))) : null,
    st.card ? h('span', null, t('admin.stCard'), h('b', null, m(st.card))) : null,
    st.toCollect ? h('span', { class: 'is-collect' }, t('admin.stCollect'), h('b', null, m(st.toCollect))) : null,
    st.toRefund ? h('span', { class: 'is-refund' }, t('admin.stRefund'), h('b', null, m(st.toRefund))) : null,
    st.count ? h('span', null, t('admin.stIssued'), h('b', null, `${st.issued} / ${st.count}`)) : null,
    album.open && st.parents ? h('span', null, t('admin.stWaiting'), h('b', null, `${st.waiting} / ${st.parents}`)) : null);
}

/** Попередження вгорі адмінки (оплата карткою без даних ФОП, нещодавні збої тощо). */
function warningsBox(list, openSettings, openReports) {
  if (!list || !list.length) return null;
  return h('div', { class: 'adm-warns' }, list.map((w) => {
    if (w.code === 'FOP_MISSING') {
      const b = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('admin.fill'));
      b.addEventListener('click', openSettings);
      return h('div', { class: 'note note-warn' }, icon('info', 20), h('div', null, h('p', null, t('admin.wFop')), b));
    }
    if (w.code === 'OLD_SERVER') {
      return h('div', { class: 'note note-warn' }, icon('info', 20),
        h('div', null, h('p', null, h('b', null, t('admin.wOldServerTitle'))), h('p', null, t('admin.wOldServer', { site: SERVER_VERSION, server: w.server || '—' }))));
    }
    if (w.code === 'LIQPAY_URL') return h('div', { class: 'note note-warn' }, icon('info', 20), h('div', null, t('admin.wLiqpayUrl')));
    if (w.code === 'RECENT_ERRORS') {
      const b = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, t('admin.openReports'));
      b.addEventListener('click', openReports);
      return h('div', { class: 'note note-error adm-warn-errors' }, icon('info', 20), h('div', null, h('p', null, t('admin.wErrors', { n: w.count })), b));
    }
    return null;
  }));
}

function dashboard(data) {
  let { albums, db } = data;
  let prices = data.prices;

  const summary = h('p', { class: 'adm-summary' });
  const dbWarn = h('div', { class: 'note note-warn adm-db-warn', hidden: true });
  const grid = h('div', { class: 'adm-grid' });
  // нещодавно видалені бланки й замовлення (null — сервер ще без цієї можливості)
  let trash = data.trash;
  const trashHost = h('div', { class: 'adm-trash-host' });
  const empty = h('p', { class: 'state', hidden: true }, t('admin.none'));

  function paintSummary() {
    const orders = albums.reduce((s, a) => s + a.orderCount, 0);
    const dbBtn = db ? h('button', { class: 'adm-db' + (db.warn ? ' is-warn' : ''), type: 'button', title: t('arc.title') },
      h('i', { class: 'adm-db-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(Math.min(db.percent, 100), 3)}%` })),
      h('span', null, t('arc.dbShort', { p: dbPercent(db) }))) : null;
    if (dbBtn) dbBtn.addEventListener('click', openArchive);
    summary.replaceChildren(
      h('b', null, plural('admin.albums', albums.length)), ` ${t('admin.and')} `,
      h('b', null, plural('admin.orders', orders)), ` ${t('admin.total')}`, ...(dbBtn ? [dbBtn] : []));
    paintDbWarn();
  }

  // Таблиця бази даних заповнюється або в ній забагато замовлень — пропонуємо архів
  function paintDbWarn() {
    dbWarn.hidden = !(db && db.warn);
    if (dbWarn.hidden) return;
    const open = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, icon('archive', 16), h('span', null, t('arc.open')));
    open.addEventListener('click', openArchive);
    dbWarn.replaceChildren(icon('info', 20), h('div', null, h('p', null, warnText(db)), open));
  }

  function paintTrash() {
    trashHost.replaceChildren(...(trash && trash.length ? [trashBox(trash, onRestored)] : []));
  }

  /** Відновлено видалене: бланк повертається на своє місце, у замовлення — оновлюється лічильник. */
  function onRestored(r) {
    trash = r.trash || [];
    if (r.album) {
      albums = [r.album, ...albums.filter((a) => a.id !== r.album.id)]
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    }
    toast(r.kind === 'album' ? t(r.renamed ? 'trash.albumBackRenamed' : 'trash.albumBack', { title: r.album ? r.album.title : '' }) : t('trash.orderBack'), 'success', r.renamed ? 8000 : 4500);
    paintGrid();
    paintSummary();
    paintTrash();
  }

  function openArchive() {
    openArchiveModal({
      albums, db,
      onChange: ({ removed, restored, usage }) => {
        if (removed) albums = albums.filter((a) => !removed.includes(a.id));
        if (restored) albums = [restored, ...albums.filter((a) => a.id !== restored.id)];
        if (usage) db = usage;
        paintGrid();
        paintSummary();
      }
    });
  }

  function card(album) {
    const openBtn = h('button', { class: 'btn btn-primary adm-open', type: 'button' }, t('common.open'));
    openBtn.addEventListener('click', () => openAlbum(album, openBtn));
    const editBtn = h('button', { class: 'adm-ib adm-ib-edit', type: 'button', title: t('admin.edit'), 'aria-label': t('admin.edit') }, icon('edit', 20));
    const delBtn = h('button', { class: 'adm-ib adm-ib-del', type: 'button', title: t('admin.delete'), 'aria-label': t('admin.delete') }, icon('trash', 20));
    const photosBtn = h('button', { class: 'adm-ib adm-ib-photos', type: 'button', title: t('dlv.button'), 'aria-label': t('dlv.button') }, icon('image', 20));
    photosBtn.addEventListener('click', () => openDeliveryModal(album));
    editBtn.addEventListener('click', async () => {
      const saved = await openBlankModal({ album, prices });
      if (saved) {
        Object.assign(album, saved);
        toast(t('admin.saved'), 'success');
        paintGrid();
      }
    });
    delBtn.addEventListener('click', async () => {
      // скільки замовлень зникне — і що закритий бланк краще перенести в архів (замовлення лишаться)
      const n = album.orderCount || 0;
      const ok = await confirmDialog({
        title: t('admin.deleteTitle'),
        text: t(trash ? (n ? 'admin.deleteSoftN' : 'admin.deleteSoft') : (n ? 'admin.deleteTextN' : 'admin.deleteText'), { title: album.title, n }) +
          (n && album.archivable ? ' ' + t('admin.deleteArchive') : ''),
        confirmText: n ? t('admin.deleteOkN', { n }) : t('common.delete'), danger: true
      });
      if (!ok) return;
      delBtn.disabled = true;
      try {
        const r = await api('deleteAlbum', { id: album.id }, { retries: 0, timeout: 90000 });
        albums = albums.filter((a) => a.id !== album.id);
        if (r.trash) trash = r.trash;
        toast(t('admin.deleted'), 'success', 8000, r.batch ? {
          action: { label: t('trash.undo'), onClick: () => { restoreDeleted(r.batch).then(onRestored).catch((e) => toast(errorText(e), 'error', 7000)); } }
        } : {});
        paintGrid();
        paintSummary();
        paintTrash();
      } catch (e) {
        delBtn.disabled = false;
        toast(errorText(e), 'error', 6000);
      }
    });
    // чернетка: батьки ще не бачать — кнопка «Опублікувати»
    let draftBox = null;
    if (album.draft) {
      const pub = h('button', { class: 'btn btn-primary btn-sm', type: 'button' }, t('admin.publish'));
      pub.addEventListener('click', async () => {
        // три варіанти: опублікувати зі сповіщенням, без нього, або передумати
        const notify = await new Promise((resolve) => {
          let done = false;
          const pick = (v) => { done = true; m.close('btn'); resolve(v); };
          const yes = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => pick(true) }, t('admin.publishNotify'));
          const quiet = h('button', { class: 'btn btn-outline', type: 'button', onclick: () => pick(false) }, t('admin.publishQuiet'));
          const no = h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => pick(null), autofocus: true }, t('common.cancel'));
          const m = openModal({ title: t('admin.publishTitle'), size: 'sm', body: h('p', { class: 'modal-text' }, t('admin.publishText', { kg: album.kindergarten })), actions: [no, quiet, yes], onClose: () => { if (!done) resolve(null); } });
        });
        if (notify === null) return;
        pub.disabled = true;
        try {
          const r = await api('publishAlbum', { id: album.id, notify }, { retries: 0 });
          Object.assign(album, r.album);
          toast(r.notified ? t('blank.notified', { n: r.notified }) : t('admin.published'), 'success');
          paintGrid();
        } catch (e) { pub.disabled = false; toast(errorText(e), 'error', 6000); }
      });
      draftBox = h('div', { class: 'adm-draft' }, h('span', { class: 'adm-draft-tag' }, icon('lock', 14), t('admin.draft')), pub);
    }
    return h('article', { class: 'adm-card' + (album.draft ? ' is-draft' : '') },
      h('h2', { class: 'adm-card-title' }, `${album.title}${album.kindergarten ? ` (${album.kindergarten})` : ''}`),
      draftBox,
      deadlineLine(album),
      h('div', { class: 'adm-count' }, String(album.orderCount)),
      h('div', { class: 'adm-count-label' }, plural('admin.orderWord', album.orderCount)),
      statsLine(album),
      h('div', { class: 'adm-actions' }, openBtn, photosBtn, editBtn, delBtn));
  }

  function paintGrid() {
    grid.replaceChildren(...albums.map(card));
    empty.hidden = albums.length > 0;
  }

  const pricesBtn = h('button', { class: 'btn btn-primary adm-top-btn', type: 'button' }, icon('gear', 18), h('span', null, t('admin.prices')));
  pricesBtn.addEventListener('click', async () => {
    const saved = await openPricesModal(prices);
    if (saved) prices = saved;
  });
  const createBtn = h('button', { class: 'btn btn-primary adm-top-btn', type: 'button' }, icon('plus', 18), h('span', null, t('admin.create')));
  createBtn.addEventListener('click', async () => {
    const created = await openBlankModal({ album: null, prices });
    if (created) {
      albums = [{ ...created, orderCount: 0 }, ...albums];
      toast(t('admin.saved'), 'success');
      paintGrid();
      paintSummary();
    }
  });
  const settingsBtn = h('button', { class: 'adm-link', type: 'button' }, t('admin.settings'));
  settingsBtn.addEventListener('click', () => openSettingsModal());
  const usersBtn = h('button', { class: 'adm-link', type: 'button' }, icon('user', 16), h('span', null, t('usr.title')));
  usersBtn.addEventListener('click', () => openUsersModal());
  const notifyBtn = h('button', { class: 'adm-link', type: 'button' }, icon('bell', 16), h('span', null, t('anf.title')));
  notifyBtn.addEventListener('click', () => openNotifyModal());
  const archiveBtn = h('button', { class: 'adm-link adm-archive', type: 'button' }, icon('archive', 16), h('span', null, t('arc.link')));
  // сканувати QR-код клієнта (картка клієнта), замовлення чи бланка
  const scanBtn = h('button', { class: 'adm-link adm-scan', type: 'button' }, icon('scan', 16), h('span', null, t('qr.scan')));
  scanBtn.addEventListener('click', () => openScanner());
  archiveBtn.addEventListener('click', openArchive);
  // звіти: нові замовлення, оплати, видача й збої за період (позначка — скільки нових)
  const reportsBtn = h('button', { class: 'adm-link adm-reports', type: 'button' }, icon('chart', 16), h('span', null, t('rep.title')),
    data.reports ? h('span', { class: 'adm-badge' }, String(data.reports)) : null);
  const openReports = () => { openReportsModal(); root.querySelectorAll('.adm-reports .adm-badge, .adm-warn-errors').forEach((el) => el.remove()); };
  reportsBtn.addEventListener('click', openReports);
  const outBtn = h('button', { class: 'adm-link', type: 'button' }, icon('logout', 16), h('span', null, t('admin.logout')));
  outBtn.addEventListener('click', () => { logout(); location.reload(); });

  paintSummary();
  paintGrid();
  paintTrash();
  root.replaceChildren(...[
    h('div', { class: 'adm-top' },
      h('div', null, h('h1', { class: 'adm-title' }, t('admin.title')), summary),
      h('div', { class: 'adm-top-actions' }, pricesBtn, createBtn)),
    h('div', { class: 'adm-sub' }, photoAppButton(), scanBtn, reportsBtn, settingsBtn, usersBtn, notifyBtn, archiveBtn, outBtn),
    warningsBox(data.warnings, () => openSettingsModal(), openReports),
    dbWarn, trashHost, grid, empty].filter(Boolean));          // replaceChildren(null) дописав би текст «null»
}

async function load() {
  // apiUrl — адреса сервера з config.js: сервер запам'ятовує її для повідомлень LiqPay
  const [overview, p] = await Promise.all([api('adminOverview', { apiUrl: CONFIG.API_URL }), api('getPrices')]);
  const warnings = (overview.warnings || []).slice();
  // сайт оновлено, а файли Apps Script — ще ні: нові функції можуть не працювати
  if (serverOutdated(overview.version)) warnings.unshift({ code: 'OLD_SERVER', server: overview.version || '' });
  return { albums: overview.albums, prices: p.prices, db: overview.db || null, warnings, reports: overview.reports || 0, trash: overview.trash || null };
}

async function boot() {
  if (!isAdminLoggedIn()) { showLogin(); return; }
  root.replaceChildren(loadingState());
  try {
    dashboard(await load());
  } catch (e) {
    // сервер відхилив токен (застарів / змінено пароль) — api() вже очистив його
    if (e instanceof ApiError && e.code === 'UNAUTHORIZED') { showLogin(); return; }
    root.replaceChildren(errorState(e, boot));
  }
}

boot();
