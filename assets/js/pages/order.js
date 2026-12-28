// Перегляд одного замовлення.
// order.html?id=ID[&key=СЕКРЕТ] — телефон і коментар бачить адміністратор або власник посилання з ключем.
// Адміністратор додатково може скопіювати «стрічку номерів» для пошуку фото і видалити замовлення.
import { mountLayout } from '../layout.js';
import { t, tv, getLang } from '../i18n.js';
import { h, icon, params, buildUrl, copyText, fmtDateShort, fmtDateLong, $ } from '../util.js';
import { api, errorText, logout } from '../api.js';
import { loadInto } from '../ui.js';
import { formatMoney } from '../pricing.js';
import { sizeLabel, kindergartenLabel } from '../domain.js';
import { confirmDialog, toast } from '../modal.js';
import { getPhotos, thumbUrl, fallbackThumbUrl } from '../drive.js';
import { openViewer } from '../viewer.js';
import { payByCard } from '../payment.js';
import { qrTile } from '../qr.js';
import { markButtons } from '../admin/marks.js';
import { rememberDeleted } from '../admin/trash.js';

mountLayout({ active: 'orders' });

const q = params();
const orderId = q.get('id') || '';
const key = q.get('key') || '';
const backFromPay = q.get('pay') === '1';

const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

const app = $('#app');
const back = h('a', { class: 'back-link', href: 'orders.html' }, icon('arrowLeft', 18), h('span', null, t('order.backList')));
const box = h('div', { class: 'ord-box' });
const titleEl = h('h1', { class: 'ord-title' }, t('order.titleAny'));
const subEl = h('p', { class: 'ord-sub' });
app.append(h('div', { class: 'container ord-wrap' },
  back,
  h('header', { class: 'ord-head' }, titleEl, subEl),
  box));

/** Телефон як «050 123 45 67» (якщо це український номер), інакше як є. */
function phoneText(p) {
  const d = String(p || '').replace(/\D/g, '');
  const n = d.length === 12 && d.startsWith('380') ? '0' + d.slice(3) : d.length === 10 && d.startsWith('0') ? d : '';
  return n ? `${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6, 8)} ${n.slice(8, 10)}` : (p || '');
}

/** Короткий номер замовлення для розмови з фотографом: перші 6 символів ідентифікатора. */
const shortNo = (id) => String(id || '').replace(/-/g, '').slice(0, 6).toUpperCase();

/** Ключ для зіставлення «номер фото в замовленні» ↔ «файл у папці»: без розширення, без урахування регістру. */
const photoKey = (name) => String(name || '').trim().replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase();

function table(order) {
  // ціни бачать лише власник і адміністратор; повна фотосесія — одна ціна на все
  const showPrice = !order.isFullSession && !!order.canSeeAll;
  const thumbs = [];
  const head = h('tr', null,
    h('th', null, t('order.colPhoto')),
    h('th', null, t('order.colType')),
    h('th', null, t('order.colSize')),
    h('th', null, t('order.colFormat')),
    h('th', null, t('order.colCount')),
    showPrice ? h('th', null, t('order.colPrice')) : null);
  const rows = order.items.map((i) => {
    let thumb = null;
    if (photoKey(i.photoNumber)) {
      thumb = h('button', { class: 'ord-thumb is-loading', type: 'button', disabled: true, 'aria-label': t('form.openPhoto') + ': ' + i.photoNumber });
      thumbs.push({ key: photoKey(i.photoNumber), btn: thumb });
    }
    return h('tr', null,
      h('td', { class: 'ord-photo', 'data-label': t('order.colPhoto') },
        h('div', { class: 'ord-pcell' }, thumb, h('span', { class: 'ord-pnum' }, i.photoNumber || '—'))),
      h('td', { 'data-label': t('order.colType') }, tv(i.photoType) || '—'),
      h('td', { 'data-label': t('order.colSize') }, i.photoSize ? sizeLabel(i.photoSize) : '—'),
      h('td', { class: 'ord-format', 'data-label': t('order.colFormat') }, tv(i.photoFormat) || '—'),
      h('td', { 'data-label': t('order.colCount') }, String(i.count)),
      showPrice ? h('td', { class: 'ord-price', 'data-label': t('order.colPrice') }, money(i.price)) : null);
  });
  const node = h('div', { class: 'ord-table-wrap' },
    order.items.length
      ? h('table', { class: 'ord-table' }, h('thead', null, head), h('tbody', null, rows))
      : h('div', { class: 'state' }, h('p', null, t('order.noItems'))));
  return { node, thumbs };
}

/** Підвантажує мініатюри з папки Google Диска групи (або бланка). Збій не ламає сторінку: лишаються заглушки. */
async function fillThumbs(order, album, thumbs) {
  const markMissing = (th) => {
    th.btn.classList.remove('is-loading');
    th.btn.classList.add('is-missing');
    th.btn.replaceChildren(icon('camera', 22));
    th.btn.title = t('order.thumbMissing');
  };
  if (!thumbs.length) return;
  let photos = [];
  try {
    let folderId = order.groupFolderId || '';
    if (!folderId && album) folderId = (await api('getAlbum', { id: album.id })).album.driveFolderId || '';
    if (folderId) photos = await getPhotos(folderId);
  } catch (e) { photos = []; }

  const byKey = new Map();
  photos.forEach((p) => { const k = photoKey(p.name); if (!byKey.has(k)) byKey.set(k, p); });

  // у переглядачі гортаються лише знайдені фото замовлення (без повторів, у порядку таблиці)
  const list = [];
  const indexOf = new Map();
  thumbs.forEach((th) => {
    const p = byKey.get(th.key);
    if (p && !indexOf.has(p.id)) { indexOf.set(p.id, list.length); list.push(p); }
  });

  thumbs.forEach((th) => {
    const p = byKey.get(th.key);
    if (!p) { markMissing(th); return; }
    const img = h('img', { alt: p.name, loading: 'lazy', decoding: 'async', draggable: 'false' });
    let fell = false;
    img.addEventListener('error', () => {
      if (!fell) { fell = true; img.src = fallbackThumbUrl(p, 320); } else markMissing(th);
    });
    img.addEventListener('load', () => th.btn.classList.remove('is-loading'));
    img.src = thumbUrl(p, 320);
    th.btn.replaceChildren(img);
    th.btn.disabled = false;
    th.btn.addEventListener('click', () => openViewer({ photos: list, index: indexOf.get(p.id) }));
  });
}

/** Нижня панель адміністратора: «стрічка номерів» для пошуку фото в провіднику. */
function searchBar(order) {
  const numbers = [];
  order.items.forEach((i) => {
    const n = String(i.photoNumber || '').trim();
    if (n && !numbers.includes(n)) numbers.push(n);
  });
  const str = numbers.join(' OR ');
  const out = h('button', { class: 'ord-search-out', type: 'button', hidden: true, title: t('order.copyHint') });
  const copy = async () => {
    if (await copyText(str)) toast(t('order.copied'), 'success', 1800);
    else toast(t('order.copyFail'), 'error', 5000);
  };
  const make = h('button', { class: 'btn btn-primary ord-search-btn', type: 'button' }, icon('copy', 16), h('span', null, t('order.makeSearch')));
  make.addEventListener('click', () => {
    out.hidden = false;
    if (!numbers.length) { out.textContent = t('order.noNumbers'); out.disabled = true; return; }
    out.textContent = str;
    copy();
  });
  out.addEventListener('click', () => { if (numbers.length) copy(); });
  return h('div', { class: 'ord-bar' }, make, out);
}

/** QR-код замовлення: відкриває його на іншому пристрої (або фотографу під час видачі). */
function orderQr(order, album) {
  if (!order.shareKey) return null;
  const url = new URL(buildUrl('order.html', { id: order.id, key: order.shareKey }), location.href).href;
  const sub = [album && album.title, order.groupName].filter(Boolean).join(' · ');
  return h('div', { class: 'ord-qr' },
    qrTile({ url, title: order.clientName || t('qr.orderTitle'), subtitle: sub, hint: t('qr.orderHint'), file: `QR ${order.clientName || ''} ${album ? album.title : ''}`.trim(), label: t('qr.orderTitle') }),
    h('div', { class: 'ord-qr-text' }, h('b', null, t('qr.orderTitle')), h('span', null, t('qr.orderText'))));
}

/** Кнопка «Змінити замовлення» — поки прийом замовлень за бланком відкритий. */
function editBlock(order, album, ownerKey) {
  if (!order.canEdit || !album) return null;
  const href = buildUrl('form.html', { album: album.id, group: order.groupFolderId, groupName: order.groupName, edit: order.id, key: ownerKey });
  return h('div', { class: 'ord-edit' },
    h('a', { class: 'btn btn-outline btn-block ord-edit-btn', href }, icon('edit', 18), h('span', null, t('order.edit'))),
    album.deadline && album.open ? h('p', { class: 'ord-edit-hint' }, t('order.editUntil', { date: fmtDateLong(album.deadline, getLang()) })) : null);
}

function sideCard(order, admin, canSeeAll, album, ownerKey) {
  const comment = String(order.comment || '').replace(/<\/?p>/gi, '').trim();
  const fact = (label, value) => (value ? h('div', { class: 'ord-fact' }, h('div', { class: 'ord-label' }, label), h('div', { class: 'ord-val' }, value)) : null);
  const phone = canSeeAll && order.phone ? h('a', { href: 'tel:' + String(order.phone).replace(/[^\d+]/g, '') }, phoneText(order.phone)) : null;
  const pay = canSeeAll ? payBlock(order, ownerKey) : null;
  return h('aside', { class: 'ord-card' },
    h('div', { class: 'ord-label' }, t('order.customer')),
    h('div', { class: 'ord-name' }, order.clientName || t('order.nameHidden')),
    h('hr', { class: 'ord-hr' }),
    h('div', { class: 'ord-facts' },
      fact(t('order.event'), album && album.title),
      fact(t('order.kindergarten'), album && kindergartenLabel(album.kindergarten)),
      fact(t('order.group'), order.groupName),
      fact(t('order.date'), order.createdAt ? fmtDateShort(order.createdAt) : ''),
      canSeeAll ? fact(t('order.number'), '№ ' + shortNo(order.id)) : null,
      phone ? fact(t('order.phone'), phone) : null,
      fact(t('order.photos'), String(order.totalPhotos)),
      order.editedAt && canSeeAll ? fact(t('order.edited'), fmtDateShort(order.editedAt)) : null),
    orderQr(order, album),
    canSeeAll ? h('div', { class: 'ord-total' },
      h('span', null, t('order.total')),
      h('b', null, money(order.totalPrice))) : null,
    pay,
    // фотограф під час видачі: «Отримано готівку» / «Повернуто» і «Видано»
    admin ? h('div', { class: 'ord-marks' }, h('div', { class: 'ord-label' }, t('mk.title')), markButtons(order, { onChange: () => pay && pay.repaint() })) : null,
    editBlock(order, album, ownerKey),
    order.photosLink ? h('a', { class: 'btn btn-primary ord-photos', href: order.photosLink }, icon('image', 18), h('span', null, t('order.photosLink'))) : null,
    order.isFullSession ? h('div', { class: 'ord-session' }, icon('camera', 18), h('span', null, t('order.fullSession'))) : null,
    comment ? h('div', { class: 'ord-label ord-label-comment' }, t('order.comment')) : null,
    comment ? h('div', { class: 'ord-comment' }, comment) : null,
    !canSeeAll ? h('p', { class: 'ord-privacy' }, icon('lock', 15), h('span', null, t('order.privacy'))) : null);
}

/** Оновлює стан оплати замовлення з відповіді сервера (choosePayment / checkPayment). */
function applyPay(order, r) {
  ['paid', 'paidAmount', 'received', 'due', 'dueMethod', 'payments'].forEach((k) => { if (r[k] !== undefined) order[k] = r[k]; });
  if (r.method !== undefined) order.payMethod = r.method;
}

/**
 * Оплата: «Оплачено» або кнопка «Оплатити карткою» (власнику, якщо оплата карткою увімкнена).
 * Після змін оплаченого замовлення: скільки вже сплачено, доплата (карткою чи готівкою під час отримання)
 * або сума, яку повернуть під час отримання фото.
 */
function payBlock(order, ownerKey) {
  const box = h('div', { class: 'ord-pay' });
  const paint = () => {
    const due = Number(order.due) || 0;
    const paidAmount = Number(order.paidAmount) || 0;
    const parts = [];
    if (order.paid) parts.push(h('div', { class: 'paid-badge paid-badge-lg' }, icon('checkBold', 18), h('span', null, t('pay.paid'))));
    else if (paidAmount > 0) parts.push(h('div', { class: 'ord-pay-line' }, h('span', null, t('pay.paidPart')), h('b', null, money(paidAmount))));
    // обрана оплата готівкою — видно і батькам, і фотографу
    else if (order.payMethod === 'cash' && !order.cashAt) parts.push(h('div', { class: 'ord-cash' }, icon('cash', 18), h('span', null, t('order.cashMark'))));
    // фотограф уже відмітив готівку (йому самому ці відмітки видно нижче, у «Видачі»)
    const cashIn = order.admin ? 0 : Number(order.cashAmount) || 0;
    if (cashIn) parts.push(h('div', { class: 'ord-pay-line ord-pay-cash' }, h('span', null, t(cashIn > 0 ? 'pay.cashPart' : 'pay.cashBack')), h('b', null, money(Math.abs(cashIn)))));
    if (due > 0) {
      const cash = order.dueMethod === 'cash';
      parts.push(h('div', { class: 'ord-due is-extra' + (cash ? ' is-cash' : '') }, icon(cash ? 'cash' : 'info', 20),
        h('div', null, h('b', null, t('pay.extraLabel', { sum: money(due) })), h('span', null, t(cash ? 'pay.extraCashMark' : 'pay.extraHint')))));
    } else if (due < 0) {
      parts.push(h('div', { class: 'ord-due is-refund' }, icon('undo', 20),
        h('div', null, h('b', null, t('pay.refundLabel', { sum: money(-due) })), h('span', null, t('pay.refundWhen')))));
    }
    const canPay = !!(order.payments && order.payments.card) && !!ownerKey && !order.archived;
    if (canPay) {
      const label = () => (due > 0 ? t('pay.extraPayCard', { sum: formatMoney(due) }) : t('pay.payCard'));
      const btn = h('button', { class: 'btn btn-primary btn-block ord-pay-btn', type: 'button' }, icon('card', 20), h('span', null, label()));
      const err = h('p', { class: 'ord-pay-err', role: 'alert', hidden: true });
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.replaceChildren(h('span', { class: 'spin' }), h('span', null, t('pay.redirecting')));
        try {
          const r = await payByCard({ id: order.id, key: ownerKey });
          if (!r.checkout) { applyPay(order, r); paint(); }
        } catch (e) {
          btn.disabled = false;
          btn.replaceChildren(icon('card', 20), h('span', null, label()));
          err.textContent = errorText(e);
          err.hidden = false;
        }
      });
      parts.push(btn, order.payments.test ? h('p', { class: 'ord-pay-note' }, t('pay.testMode')) : null, err);
    }
    box.replaceChildren(...parts.filter(Boolean));
  };
  paint();
  box.repaint = paint;
  return box;
}

/** Після повернення зі сторінки LiqPay: сервер перевіряє оплату; поки банк обробляє — ще кілька спроб. */
async function checkAfterReturn(order, note, block, ownerKey) {
  const show = (kind, text) => { note.className = 'note ord-pay-result ' + kind; note.replaceChildren(icon(kind === 'note-ok' ? 'checkBold' : 'info', 20), h('div', null, text)); note.hidden = false; };
  show('note-info', t('pay.checking'));
  let last = '';
  for (let i = 0; i < 6; i++) {
    try {
      const r = await api('checkPayment', { id: order.id, key: ownerKey }, { retries: 0 });
      last = r.liqpayStatus || '';
      if (r.paid) {
        applyPay(order, r);
        block.repaint();
        show('note-ok', t('pay.success'));
        return;
      }
      if (/^(failure|error|reversed)$/.test(last)) break;
    } catch (e) { last = ''; }
    await new Promise((res) => setTimeout(res, 2500));
  }
  show('note-warn', /^(failure|error)$/.test(last) ? t('pay.failed') : t('pay.pending'));
}

async function load() {
  if (!orderId) throw new Error(t('order.noId'));
  return api('getOrder', { id: orderId, ...(key ? { key } : {}) });
}

loadInto(box, load, ({ order, album }) => {
  const admin = !!order.admin;
  if (!admin) logout();
  // заголовок: власнику — «Ваше замовлення», фотографу — з іменем, стороннім — просто «Замовлення»
  const owner = !admin && order.canSeeAll;
  titleEl.textContent = admin ? t('order.titleAdmin', { name: order.clientName || '—' }) : owner ? t('order.title') : t('order.titleAny');
  subEl.textContent = [album && album.title, album && kindergartenLabel(album.kindergarten), order.groupName].filter(Boolean).join(' · ') ||
    (owner ? t('order.sub') : '');
  document.title = `${admin || owner ? order.clientName || t('order.title') : t('order.titleAny')} — AZART`;

  // «назад» — до списку замовлень тієї ж групи (бланк з архіву — до адмінки)
  if (order.archived) {
    if (admin) back.href = 'admin.html';
  } else if (album) {
    back.href = buildUrl('album-orders.html', { album: album.id, group: order.groupFolderId, groupName: order.groupName });
  }

  // ключ власника: з посилання або (для того, хто увійшов в акаунт) — із сервера
  const ownerKey = key || (!admin && order.shareKey) || '';
  const tbl = table(order);
  const side = sideCard(order, admin, order.canSeeAll, album, ownerKey);
  const payNote = h('div', { class: 'note ord-pay-result', role: 'status', 'aria-live': 'polite', hidden: true });
  if (order.archived && admin) box.append(h('div', { class: 'note note-info ord-archived' }, icon('archive', 20), h('div', null, t('order.archived'))));
  box.append(payNote, h('div', { class: 'ord-grid' }, tbl.node, side));
  if (backFromPay && ownerKey && !order.paid) checkAfterReturn(order, payNote, side.querySelector('.ord-pay'), ownerKey);
  else if (backFromPay && order.paid) { payNote.className = 'note ord-pay-result note-ok'; payNote.replaceChildren(icon('checkBold', 20), h('div', null, t('pay.success'))); payNote.hidden = false; }
  fillThumbs(order, album, tbl.thumbs);

  if (admin && !order.archived) {
    const bar = searchBar(order);
    const del = h('button', { class: 'btn btn-ghost btn-sm ord-delete', type: 'button' }, icon('trash', 16), h('span', null, t('order.delete')));
    del.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: t('order.deleteTitle'), text: t(order.keepDeletedHours ? 'order.deleteSoft' : 'order.deleteText', { name: order.clientName }),
        confirmText: t('common.delete'), danger: true
      });
      if (!ok) return;
      del.disabled = true;
      try {
        const r = await api('deleteOrder', { id: order.id }, { retries: 0 });
        rememberDeleted(r.batch, order.clientName);         // список замовлень запропонує «Повернути»
        toast(t('order.deleted'), 'success', 1800);
        setTimeout(() => { location.href = back.href; }, 500);
      } catch (e) {
        del.disabled = false;
        toast(errorText(e), 'error', 6000);
      }
    });
    box.append(bar, h('div', { class: 'ord-admin-foot' }, del));
  }
});
