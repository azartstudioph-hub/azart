// Форма замовлення (звичайні бланки та портретні з «Вся фотосесія»).
// URL: form.html?album=ID[&group=FOLDER_ID&groupName=Назва][&scrollTo=photo]
// Зміна оформленого замовлення (поки бланк відкритий): ...&edit=ID_ЗАМОВЛЕННЯ&key=КЛЮЧ
import { mountBareLayout } from '../layout.js';
import { t, getLang, tv } from '../i18n.js';
import { h, icon, params, buildUrl, $, uid, fmtDateLong, fmtDateShort, store } from '../util.js';
import { api, cachedApi, errorText, requestId, ApiError, isAdminLoggedIn } from '../api.js';
import { loadingState, errorState } from '../ui.js';
import { toast, openModal, confirmDialog } from '../modal.js';
import { FORMAT_DIGITAL, TYPE_PORTRAIT, groupKey, cleanGroupName, isPortraitAlbum, normSize, photoNumber } from '../domain.js';
import { calcOrder, formatMoney } from '../pricing.js';
import { draftKey, editDraftKey, loadDraft, saveDraft, clearDraft, clearSelection, removeFromSelection } from '../draft.js';
import { shareSelection } from '../share.js';
import { createRowsEditor } from '../rows.js';
import { openViewer } from '../viewer.js';
import { payByCard, chooseCash } from '../payment.js';
import { getUser, phoneLabel } from '../account.js';
import { getPhotos } from '../drive.js';
import { groupDeadline, isDateOpen } from '../deadlines.js';

const q = params();
const albumId = q.get('album') || '';
const groupFolderId = q.get('group') || '';
const groupName = cleanGroupName(q.get('groupName') || '');
// зміна вже оформленого замовлення
const editId = q.get('edit') || '';
const editKeyParam = q.get('key') || '';
const orderHref = (key) => buildUrl('order.html', { id: editId, key });
const money = (n) => `${formatMoney(n)} ${t('common.currency')}`;

// «Назад» — до вибору групи цього свята (або до списку свят), а не на головну
const { titleEl } = mountBareLayout({
  backHref: editId ? orderHref(editKeyParam) : groupFolderId ? buildUrl('groups.html', { album: albumId, intent: 'create' }) : 'orders.html',
  backKey: editId ? 'form.backOrder' : groupFolderId ? 'form.backGroups' : 'form.backEvents', title: ''
});
const app = $('#app');

// Повернення кнопкою «Назад» браузера може віддати стару копію сторінки — сторінка перечитується
// (theme.js), а з нею й чернетка.

async function boot() {
  app.replaceChildren(h('div', { class: 'container' }, loadingState()));
  try {
    if (!albumId) throw new Error(t('form.noAlbum'));
    const [{ album }, { prices }, found] = await Promise.all([
      cachedApi('getAlbum', { id: albumId }), cachedApi('getPrices'),
      editId ? api('getOrder', { id: editId, ...(editKeyParam ? { key: editKeyParam } : {}) }) : null
    ]);
    let edit = null;
    if (found) {
      const o = found.order;
      if (!o.canSeeAll) throw new Error(t('form.editNoAccess'));
      edit = { order: o, key: editKeyParam || o.shareKey || '', album: found.album };
      if (!o.canEdit) { showEditClosed(edit); return; }
      await seedEditDraft(album, edit);
    }
    start(album, prices, edit);
  } catch (e) {
    const msg = e instanceof ApiError ? e : (e && e.message) || t('err.generic');
    app.replaceChildren(h('div', { class: 'container' }, errorState(msg, boot)));
  }
}

/** Прийом замовлень завершено — змінювати вже не можна. */
function showEditClosed(edit) {
  const issued = !!edit.order.issuedAt;
  titleEl.textContent = t('form.editTitle');
  app.replaceChildren(h('div', { class: 'container' },
    h('div', { class: 'state fedit-closed' },
      h('div', { class: 'state-ic' }, icon('lock', 26)),
      h('h2', null, t('form.editClosedTitle')),
      h('p', null, t(issued ? 'form.editIssued' : 'form.editClosed')),
      h('a', { class: 'btn btn-primary', href: orderHref(edit.key) }, t('form.editView')))));
}

/** Ключ для зіставлення «номер фото в замовленні» ↔ «файл у папці»: без розширення, без урахування регістру. */
const photoKey = (name) => String(name || '').trim().replace(/\.[a-z0-9]{2,5}$/i, '').toLowerCase();

/**
 * Чернетка зміни замовлення: позиції з сервера + мініатюри з папки групи, щоб і форма, і галерея
 * показали вже вибрані фото. Якщо замовлення відтоді змінювали (на іншому пристрої) — чернетка нова.
 */
async function seedEditDraft(album, edit) {
  const o = edit.order;
  const key = editDraftKey(album.id, groupFolderId, o.id);
  const base = o.editedAt || o.createdAt || '';
  const d = loadDraft(key);
  if (d && d.editBase === base) return;
  const byName = new Map();
  const byKey = new Map();
  try {
    const folderId = o.groupFolderId || album.driveFolderId;
    if (folderId) (await getPhotos(folderId)).forEach((p) => {
      byName.set(p.name, p);
      if (!byKey.has(photoKey(p.name))) byKey.set(photoKey(p.name), p);
    });
  } catch (e) { /* без мініатюр — не біда */ }
  const find = (name) => byName.get(name) || byKey.get(photoKey(name)) || null;
  const names = [], photos = [], thumbnails = [];
  o.items.forEach((i) => {
    if (!i.photoNumber || names.includes(i.photoNumber)) return;
    const p = find(i.photoNumber);
    names.push(i.photoNumber); photos.push(p ? p.id : ''); thumbnails.push(p ? p.thumbnailLink || '' : '');
  });
  clearDraft(key);
  saveDraft(key, {
    customerName: o.clientName || '', phoneNumber: o.phone || '', comment: String(o.comment || '').replace(/<\/?p>/gi, '').trim(),
    isFullSession: !!o.isFullSession, albumId: album.id, editBase: base,
    orderItems: o.items.map((i) => {
      const p = find(i.photoNumber);
      return {
        _id: uid(), count: i.count, photoNumber: i.photoNumber, photoId: p ? p.id : '', photoThumbnail: p ? p.thumbnailLink || '' : '',
        photoType: i.photoType, photoSize: i.photoSize, photoFormat: i.photoFormat
      };
    }),
    photos, names, thumbnails, selectedAt: Date.now()
  });
}

function start(album, prices, edit = null) {
  const portrait = isPortraitAlbum(album);
  const key = edit ? editDraftKey(album.id, groupFolderId, edit.order.id) : draftKey(album.id, groupFolderId);
  // скільки вже сплачено: карткою й готівкою, яку відмітив фотограф
  const paidBefore = edit ? Number(edit.order.received !== undefined ? edit.order.received : edit.order.paidAmount) || 0 : 0;
  const totalBefore = edit ? Number(edit.order.totalPrice) || 0 : 0;
  const defaultType = portrait ? TYPE_PORTRAIT : (album.types.length === 1 ? album.types[0] : '');
  const sessionAvailable = portrait && Number(prices.portretSessionPrice) > 0;
  // у групи може бути своя кінцева дата (групи, додані пізніше, приймають довше)
  const deadline = groupDeadline(album, groupName);
  // змінювати оформлене замовлення дозволяє сервер (canEdit) — поки прийом для групи відкритий
  const closed = !edit && !isDateOpen(album, deadline) && !isAdminLoggedIn();
  const gk = groupKey(groupName);
  const ranges = (album.typeRanges || [])
    .map((r) => ({ gk: groupKey(r.group), from: Number(r.from), to: Number(r.to), type: r.type }))
    .filter((r) => Number.isFinite(r.from) && Number.isFinite(r.to) && album.types.includes(r.type));

  document.title = `${edit ? t('form.editTitle') + ' — ' : ''}${album.title} — AZART`;
  titleEl.textContent = album.title;
  // свято й група — одразу видно, для якої групи оформлюється замовлення (і змінити, якщо не та)
  const whereBar = h('div', { class: 'fwhere' },
    h('span', { class: 'fwhere-item' }, icon('calendar', 16), h('span', null, t('form.whereEvent')), h('b', null, album.title)),
    groupName ? h('span', { class: 'fwhere-item' }, icon('user', 16), h('span', null, t('form.whereGroup')), h('b', null, groupName)) : null,
    !edit && groupFolderId ? h('a', { class: 'fwhere-change', href: buildUrl('groups.html', { album: album.id, intent: 'create' }) }, t('form.whereChange')) : null);

  let items = [];
  let fullSession = false;
  let validation = false;
  let highlight = [];
  let reqId = null;
  let submitting = false;
  let done = false;          // замовлення вже оформлено/змінено: чернетку більше не зберігаємо
  // позначка «нещодавно оформлено» для цієї групи — щоб після «Назад» не оформити те саме вдруге
  const doneKey = edit ? null : String(key).replace(/^photoSelection_/, 'orderDone_');

  /**
   * «Вся фотосесія»: ціна фіксована, а електронні версії всіх фото вже у вартості — тож розмір і формат
   * не треба заповнювати в кожному рядку: порожні рядки отримують «Електронні» (10 фото для друку — у коментарі).
   */
  function fillSession() {
    if (!fullSession || !sessionAvailable) return;
    const fmt = album.formats.includes(FORMAT_DIGITAL) ? FORMAT_DIGITAL : album.formats[0];
    items.forEach((it) => {
      if (!it.photoNumber || it.photoFormat) return;
      it.photoFormat = fmt;
      if (fmt === FORMAT_DIGITAL) { it.photoSize = ''; it.count = 1; }
      else if (!it.photoSize) it.photoSize = album.sizes[0] || '';
    });
  }

  // ---- рядки: допоміжні --------------------------------------------------
  const newRow = (extra = {}) => ({
    id: uid(), count: 1, photoNumber: '', photoId: '', photoThumbnail: '', photoType: defaultType,
    photoSize: '', photoFormat: '', price: 0, ...extra
  });

  const isEmpty = (it) => !it.photoNumber && !it.photoSize && !it.photoFormat && (!it.photoType || it.photoType === defaultType);

  const isValid = (it) => !!it.photoNumber && !!it.photoType && !!it.photoFormat && (it.photoFormat === FORMAT_DIGITAL || !!it.photoSize);

  /** Тип за номером фото: перше число в імені файлу проти діапазонів поточної групи. */
  function detectType(name) {
    const n = photoNumber(name);
    if (n === null) return null;
    const r = ranges.find((x) => x.gk === gk && n >= x.from && n <= x.to);
    return r ? r.type : null;
  }

  function normalizeRow(raw) {
    const name = typeof raw.photoNumber === 'string' ? raw.photoNumber : '';
    const type = raw.photoType && album.types.includes(raw.photoType) ? raw.photoType : (detectType(name) || defaultType);
    const size = normSize(raw.photoSize);
    const format = album.formats.includes(raw.photoFormat) ? raw.photoFormat : '';
    return {
      id: String(raw._id || raw.id || uid()),
      count: Math.min(10, Math.max(1, Number(raw.count) || 1)),
      photoNumber: name,
      photoId: typeof raw.photoId === 'string' ? raw.photoId : '',
      photoThumbnail: typeof raw.photoThumbnail === 'string' ? raw.photoThumbnail : '',
      photoType: type,
      photoSize: album.sizes.includes(size) ? size : '',
      photoFormat: format,
      price: 0
    };
  }

  // ---- розмітка -----------------------------------------------------------
  const nameInput = h('input', { class: 'input', id: 'customerName', name: 'name', type: 'text', autocomplete: 'name', maxlength: '120', placeholder: t('form.namePh') });
  const phoneInput = h('input', { class: 'input', id: 'customerPhone', name: 'tel', type: 'tel', inputmode: 'tel', autocomplete: 'tel', maxlength: '30', placeholder: t('form.phonePh') });
  const nameErr = h('div', { class: 'field-error', hidden: true });
  const phoneErr = h('div', { class: 'field-error', hidden: true });
  const commentInput = h('textarea', { class: 'textarea', id: 'orderComment', name: 'comment', maxlength: '1000', placeholder: t('form.commentPh'), 'aria-label': t('form.commentTitle') });

  const sumRows = h('b', null, '0');
  const sumPhotos = h('b', null, '0');
  const sumTotal = h('span', { class: 'fsum-total-val' }, '0 ' + t('common.currency'));
  // зміна замовлення: що було, скільки вже оплачено і яка різниця
  const diffVal = h('b');
  const diffLabel = h('span');
  const diffRow = h('div', { class: 'fsum-row fsum-diff', hidden: true }, diffLabel, diffVal);
  const editRows = edit ? [
    h('div', { class: 'fsum-row fsum-before' }, h('span', null, t('form.sumBefore')), h('b', null, money(totalBefore))),
    paidBefore > 0 ? h('div', { class: 'fsum-row fsum-paid' }, h('span', null, t('form.sumPaid')), h('b', null, money(paidBefore))) : null,
    diffRow
  ] : null;
  const discountText = h('div');
  const discountBox = h('div', { class: 'note fdiscount', role: 'status', hidden: true }, icon('gift', 20), discountText);
  // поділитися вибором з родиною: тато чи бабуся відкриють галерею з уже обраними фото й додадуть свої
  const shareBtn = edit ? null : h('button', { class: 'btn btn-ghost btn-block fshare', type: 'button', hidden: true }, icon('send', 18), h('span', null, t('share.button')));
  if (shareBtn) shareBtn.addEventListener('click', () => shareSelection({
    albumId: album.id, group: groupFolderId, groupName, title: album.title,
    names: [...new Set(items.map((i) => i.photoNumber).filter(Boolean))]
  }));
  const nextText = h('span');
  const nextBox = h('div', { class: 'fnext', role: 'status', hidden: true }, icon('gift', 18), nextText);

  /**
   * Найближчий бонус, якого ще немає: подарунок (електронні) або більший відсоток знижки.
   * До відсотка рахуємо від суми після подарунка — подаровані електронні фото клієнт не оплачує.
   */
  function nextBonus(res) {
    const opts = [];
    const base = res.discountBase;
    const gt = Number(prices.discountThreshold) || 0;
    if (album.discountEnabled && gt > 0 && !res.gift && base < gt) opts.push({ at: gt, text: (n) => t('form.nextGift', { n }) });
    [['discountPriceThreshold', 'discountPercent'], ['discountPriceThreshold2', 'discountPercent2'], ['discountPriceThreshold3', 'discountPercent3']].forEach(([a, p]) => {
      const at = Number(prices[a]) || 0, pc = Number(prices[p]) || 0;
      if (at > 0 && pc > res.percent && base < at) opts.push({ at, text: (n) => t('form.nextPercent', { n, p: pc }) });
    });
    if (!opts.length) return null;
    opts.sort((x, y) => x.at - y.at);
    const left = Math.round((opts[0].at - base) * 100) / 100;
    // підказуємо, лише коли до бонусу справді близько (до третини порогу)
    return left > 0 && left <= opts[0].at / 3 ? opts[0].text(formatMoney(left)) : null;
  }
  const submitLabel = h('span', null, t(edit ? 'form.saveEdit' : 'form.submit'));
  const submitBtn = h('button', { class: 'btn btn-primary btn-lg btn-block fsubmit', type: 'button', disabled: closed }, submitLabel);

  const rows = createRowsEditor({
    onField, onRemove: removeRow, onCopy: copyRow, onOpenPhoto: openPhoto,
    onDeleteAll: deleteAll, onPick: () => goGallery(),
    onHowTo: () => openHowTo(portrait),
    onFullSession: (v) => { fullSession = !!v; fillSession(); changed(); }
  });

  const steps = ['form.step1', 'form.step2', 'form.step3', 'form.step4'];
  const stepsCard = h('ol', { class: 'fcard fsteps' },
    steps.map((k, i) => h('li', { class: 'fstep' }, h('span', { class: 'fstep-n' }, String(i + 1)), h('span', null, t(k)))));

  const dataCard = h('section', { class: 'fcard fdata', id: 'Form' },
    h('h2', null, t('form.dataTitle')),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'customerName' }, t('form.nameLabel')), nameInput, nameErr),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'customerPhone' }, t('form.phoneLabel')), phoneInput, phoneErr),
    deadline ? h('div', { class: 'fchip' + (closed ? ' is-closed' : '') }, icon('calendar', 20),
      h('span', null, t(closed ? 'blanks.deadlineClosed' : 'form.deadline', { date: fmtDateLong(deadline, getLang()) }))) : null);

  // прийом завершено — у галерею не пускаємо: обирати фото вже немає сенсу
  const toGalleryBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: goGallery, hidden: closed }, t('form.toGallery'));
  if (closed) [nameInput, phoneInput, commentInput].forEach((el) => { el.disabled = true; });

  /** Прийом замовлень завершено: одразу вгорі, а не лише біля неактивної кнопки внизу. */
  const closedNote = closed ? h('div', { class: 'note note-warn fclosed', role: 'alert' }, icon('lock', 20),
    h('div', null,
      h('b', null, t('form.closedTitle')),
      h('span', null, deadline ? t('blanks.deadlineClosed', { date: fmtDateLong(deadline, getLang()) }) : t('form.closed')),
      h('a', { class: 'frecent-link', href: 'orders.html' }, t('form.closedOther'), icon('arrowRight', 15)))) : null;

  const side = h('aside', { class: 'fside' },
    h('section', { class: 'fcard fcomment' }, h('h2', null, t('form.commentTitle')), commentInput),
    h('section', { class: 'fcard fsum' },
      h('div', { class: 'fsum-row' }, h('span', null, t('form.sumRows')), sumRows),
      h('div', { class: 'fsum-row' }, h('span', null, t('form.sumPhotos')), sumPhotos),
      h('div', { class: 'fsum-line' }),
      h('div', { class: 'fsum-total' }, h('span', null, t(edit ? 'form.sumNew' : 'form.sumTotal')), sumTotal),
      editRows),
    discountBox,
    nextBox,
    shareBtn,
    closed ? h('div', { class: 'note note-warn' }, icon('info', 20), h('div', null, t('form.closed'))) : null,
    submitBtn);

  const photoSection = h('section', { class: 'fmain', id: 'Photo' }, h('div', { class: 'fcard frows' }, rows.el), side);

  app.replaceChildren(h('div', { class: 'container form-wrap' },
    whereBar,
    closedNote,
    edit ? editBanner() : recentNote(),
    h('section', { class: 'ftop' }, stepsCard, h('div', { class: 'fright' }, dataCard, toGalleryBtn)),
    h('hr', { class: 'form-rule' }),
    photoSection));

  /** Нещодавно (за добу) з цього браузера вже оформили замовлення в цій групі — нагадуємо й даємо посилання. */
  function recentNote() {
    const r = doneKey && store.getJson(doneKey);
    if (!r || !r.id || !(Date.now() - r.at < 24 * 3600 * 1000)) { if (doneKey) store.remove(doneKey); return null; }
    const at = new Date(r.at);
    const time = at.toLocaleTimeString(getLang() === 'en' ? 'en-GB' : 'uk-UA', { hour: '2-digit', minute: '2-digit' });
    const when = t(at.toDateString() === new Date().toDateString() ? 'form.recentToday' : 'form.recentYesterday', { time });
    return h('div', { class: 'note note-ok frecent', role: 'note' }, icon('checkBold', 20),
      h('div', null,
        h('b', null, t('form.recentTitle', { when })),
        h('span', null, [r.name, r.total ? `${formatMoney(r.total)} ${t('common.currency')}` : ''].filter(Boolean).join(' · ')),
        h('span', null, t('form.recentHint')),
        h('a', { class: 'frecent-link', href: buildUrl('order.html', { id: r.id, key: r.secret }) }, t('form.successView'), icon('arrowRight', 15))));
  }

  /** Зверху форми: що саме змінюємо і до якого часу можна. */
  function editBanner() {
    const o = edit.order;
    const lines = [h('b', null, t('form.editBanner', { date: fmtDateShort(o.createdAt) }))];
    if (deadline) lines.push(h('span', null, t('form.editUntil', { date: fmtDateLong(deadline, getLang()) })));
    if (paidBefore > 0) lines.push(h('span', null, t('form.editPaid', { sum: formatMoney(paidBefore) })));
    return h('div', { class: 'note note-info fedit-banner', role: 'note' }, icon('edit', 20), h('div', null, lines));
  }

  // ---- відновлення чернетки ---------------------------------------------------
  function restore() {
    const d = loadDraft(key);
    let list = [];
    if (d) {
      nameInput.value = d.customerName || '';
      phoneInput.value = d.phoneNumber || '';
      commentInput.value = d.comment || '';
      fullSession = !!d.isFullSession && sessionAvailable;

      list = (Array.isArray(d.orderItems) ? d.orderItems : []).map(normalizeRow).filter((r) => !isEmpty(r));
      const names = Array.isArray(d.names) ? d.names : [];
      const thumbs = Array.isArray(d.thumbnails) ? d.thumbnails : [];
      const ids = Array.isArray(d.photos) ? d.photos : [];

      // Якщо вибір у галереї вже зберігався, зняте там фото зникає й тут.
      if (d.selectedAt) list = list.filter((r) => !r.photoNumber || names.includes(r.photoNumber));

      list.forEach((r) => {
        const i = names.indexOf(r.photoNumber);
        if (i < 0) return;
        if (thumbs[i]) r.photoThumbnail = thumbs[i];
        if (ids[i]) r.photoId = ids[i];
      });

      const have = new Set(list.map((r) => r.photoNumber).filter(Boolean));
      names.forEach((name, i) => {
        if (!name || have.has(name)) return;
        have.add(name);
        const r = newRow({ photoNumber: name, photoThumbnail: thumbs[i] || '', photoId: ids[i] || '', photoType: detectType(name) || defaultType });
        list.push(r);
        highlight.push(r.id);
      });
    }
    items = list.length ? list : [newRow()];
    fillSession();
  }

  // ---- розрахунок і малювання --------------------------------------------------
  /** Зміна замовлення: фото, розміри, формати й кількість поки ті самі, що в оформленому (як sameItems_ на сервері). */
  function sameAsSaved(res) {
    const was = edit ? edit.order.items : null;
    if (!was || was.length !== res.items.length || !!edit.order.isFullSession !== res.fullSession) return false;
    return res.items.every((n, i) => {
      const o = was[i];
      return String(o.photoNumber) === String(n.photoNumber) && o.photoType === n.photoType &&
        normSize(o.photoSize) === normSize(n.photoSize) && o.photoFormat === n.savedFormat && Number(o.count) === n.count;
    });
  }

  function calc() {
    const filled = items.filter((i) => !isEmpty(i));
    const res = calcOrder(prices, album, filled.map((i) => ({
      photoNumber: i.photoNumber, photoType: i.photoType,
      photoSize: i.photoFormat === FORMAT_DIGITAL ? '' : i.photoSize,
      photoFormat: i.photoFormat, count: i.count
    })), fullSession && sessionAvailable);
    // нічого не змінено — сервер лишить суму, за якою замовлення оформлено; показуємо саме її
    if (sameAsSaved(res) && res.total !== totalBefore) {
      res.total = totalBefore;
      res.items.forEach((it, i) => { it.price = Number(edit.order.items[i].price) || 0; });
      res.kept = true;
    }
    items.forEach((i) => { i.price = 0; });
    filled.forEach((it, idx) => { it.price = res.items[idx].price; });
    return { res, filled };
  }

  function rowsPayload(res) {
    return {
      items: items.map((it, i) => {
        const showErr = validation && !isEmpty(it);
        const digital = it.photoFormat === FORMAT_DIGITAL;
        return {
          id: it.id, rowNumber: i + 1, photoNumber: it.photoNumber, photoThumbnail: it.photoThumbnail, photoId: it.photoId,
          count: it.count, photoSize: it.photoSize, photoFormat: it.photoFormat, photoType: it.photoType, price: it.price,
          disableCount: digital, disableSize: digital,
          typeLocked: !!(it.photoNumber && it.photoType && detectType(it.photoNumber) === it.photoType),
          sizeError: showErr && !digital && !it.photoSize,
          formatError: showErr && !it.photoFormat,
          typeError: showErr && !portrait && !it.photoType,
          photoError: showErr && !it.photoNumber,
          // ціна «0 грн» біля незаповненого рядка читається як «безкоштовно» — показуємо «—»
          priceReady: isValid(it)
        };
      }),
      // фото ще не обрано — замість порожньої картки підказка з кнопкою «Обрати фото»
      emptyState: !closed && items.every((i) => !i.photoNumber) && items.every(isEmpty),
      types: album.types, sizes: album.sizes, formats: album.formats,
      showTypeDropdown: !portrait,
      hidePrices: res.fullSession,
      session: { available: sessionAvailable, on: fullSession, price: Number(prices.portretSessionPrice) || 0 },
      hasPhotos: items.some((i) => !!i.photoNumber),
      howToKey: portrait ? 'form.howToSession' : 'form.howTo',
      highlightIds: highlight
    };
  }

  function refresh() {
    const { res, filled } = calc();
    sumRows.textContent = String(filled.length);
    sumPhotos.textContent = String(res.totalPhotos);
    sumTotal.textContent = `${formatMoney(res.total)} ${t('common.currency')}`;
    if (edit && paidBefore > 0) {
      const diff = Math.round((res.total - paidBefore) * 100) / 100;
      diffRow.hidden = !diff || !filled.length;
      diffRow.classList.toggle('is-extra', diff > 0);
      diffRow.classList.toggle('is-refund', diff < 0);
      diffLabel.textContent = t(diff > 0 ? 'form.sumExtra' : 'form.sumRefund');
      diffVal.textContent = money(Math.abs(diff));
    }

    const msgs = [];
    if (!res.fullSession && !res.kept) {
      if (res.gift) msgs.push(t('form.gift'));
      if (res.percent > 0) msgs.push(t('form.percent', { n: res.percent }));
    }
    discountBox.hidden = !msgs.length;
    discountText.replaceChildren(...msgs.map((m) => h('div', null, m)));
    // наступна знижка близько: «Ще 90 грн — і електронні фото в подарунок»
    const next = res.fullSession || res.kept || !filled.length ? null : nextBonus(res);
    nextBox.hidden = !next;
    if (next) nextText.textContent = next;

    rows.setData(rowsPayload(res));
    highlight = [];
    if (shareBtn) shareBtn.hidden = closed || !items.some((i) => i.photoNumber);
  }

  // Чернетку зберігаємо одразу після кожної зміни (без затримки): перезавантаження чи раптове
  // закриття браузера нічого не губить. Після оформлення — більше не зберігаємо.
  const persistNow = () => {
    if (done) return;
    saveDraft(key, {
      customerName: nameInput.value, phoneNumber: phoneInput.value, comment: commentInput.value,
      orderItems: items.map((i) => ({ _id: i.id, count: i.count, photoNumber: i.photoNumber, photoId: i.photoId, photoThumbnail: i.photoThumbnail, photoType: i.photoType, photoSize: i.photoSize, photoFormat: i.photoFormat })),
      isFullSession: fullSession, albumId: album.id
    });
  };
  const persist = persistNow;
  window.addEventListener('pagehide', persistNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persistNow(); });

  /** Оформлено: чернетка більше не потрібна; позначка «нещодавно оформлено» — на добу. */
  function finished(r) {
    done = true;
    clearDraft(key);
    if (doneKey && r && r.id) {
      store.setJson(doneKey, { id: r.id, secret: r.secret, total: r.totalPrice, name: r.clientName || nameInput.value.replace(/\s+/g, ' ').trim(), at: Date.now() });
    }
  }

  /** Будь-яка зміна замовлення: нова спроба відправки отримає новий requestId. */
  function changed() {
    reqId = null;
    refresh();
    persist();
  }

  // ---- дії над рядками -------------------------------------------------------
  function applyToAll(field, value) {
    items.forEach((it) => {
      if (isEmpty(it)) return;
      if (field === 'size') {
        if (it.photoFormat !== FORMAT_DIGITAL) it.photoSize = value;
      } else {
        it.photoFormat = value;
        if (value === FORMAT_DIGITAL) { it.count = 1; it.photoSize = ''; }
      }
    });
  }

  function onField(rowId, field, value, all) {
    const it = items.find((i) => i.id === rowId);
    if (!it) return;
    if (field === 'count') it.count = Math.min(10, Math.max(1, Number(value) || 1));
    else if (field === 'size') it.photoSize = value;
    else if (field === 'type') it.photoType = value;
    else if (field === 'format') {
      it.photoFormat = value;
      if (value === FORMAT_DIGITAL) { it.count = 1; it.photoSize = ''; }
    }
    if (all && (field === 'size' || field === 'format')) applyToAll(field, value);
    changed();
  }

  function removeRow(rowId) {
    const idx = items.findIndex((i) => i.id === rowId);
    if (idx < 0) return;
    const it = items[idx];
    const saved = { ...it };
    const draftBefore = loadDraft(key);
    const name = it.photoNumber;
    if (items.length === 1) {
      Object.assign(it, { photoNumber: '', photoId: '', photoThumbnail: '', photoType: defaultType, photoSize: '', photoFormat: '', count: 1, price: 0 });
    } else {
      items = items.filter((i) => i.id !== rowId);
    }
    // Фото, якого більше немає в жодному рядку, знімаємо з вибору в галереї.
    if (name && !items.some((i) => i.photoNumber === name)) removeFromSelection(key, name);
    changed();
    // випадковий дотик не страшний: «Видалено · Повернути»
    if (!isEmpty(saved)) {
      toast(t('form.rowRemoved', { name: saved.photoNumber || t('form.rowN', { n: idx + 1 }) }), 'info', 6000, {
        action: {
          label: t('form.undo'),
          onClick: () => {
            if (items.length === 1 && isEmpty(items[0])) items = [];
            items.splice(Math.min(idx, items.length), 0, saved);
            // повертаємо фото й у вибір галереї
            if (saved.photoNumber && draftBefore && Array.isArray(draftBefore.names) && draftBefore.names.includes(saved.photoNumber)) {
              const d = loadDraft(key) || {};
              const names = Array.isArray(d.names) ? d.names.slice() : [];
              const photos = Array.isArray(d.photos) ? d.photos.slice() : [];
              const thumbs = Array.isArray(d.thumbnails) ? d.thumbnails.slice() : [];
              if (!names.includes(saved.photoNumber)) {
                names.push(saved.photoNumber); photos.push(saved.photoId || ''); thumbs.push(saved.photoThumbnail || '');
                saveDraft(key, { names, photos, thumbnails: thumbs, selectedAt: Date.now() });
              }
            }
            changed();
          }
        }
      });
    }
  }

  function copyRow(rowId) {
    const i = items.findIndex((x) => x.id === rowId);
    if (i < 0) return;
    const copy = { ...items[i], id: uid() };
    items.splice(i + 1, 0, copy);
    highlight.push(copy.id);
    changed();
  }

  async function deleteAll() {
    const ok = await confirmDialog({ title: t('form.deleteAllTitle'), text: t('form.deleteAllText'), confirmText: t('form.remove'), danger: true });
    if (!ok) return;
    items = [newRow()];
    validation = false;
    clearSelection(key);
    changed();
  }

  function openPhoto(rowId) {
    const it = items.find((i) => i.id === rowId);
    if (!it || (!it.photoThumbnail && !it.photoId)) return;
    openViewer({ photos: [{ id: it.photoId || it.id, name: it.photoNumber, thumbnailLink: it.photoThumbnail }], selectable: false });
  }

  function goGallery() {
    persistNow();
    location.href = buildUrl('gallery.html', { album: album.id, group: groupFolderId, groupName, ...(edit ? { edit: edit.order.id, key: edit.key } : {}) });
  }

  // ---- поля клієнта ----------------------------------------------------------------
  function setFieldError(input, errEl, message) {
    input.classList.toggle('is-invalid', !!message);
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    errEl.hidden = !message;
    errEl.textContent = message || '';
  }

  const phoneOk = (v) => {
    const s = v.trim();
    const digits = s.replace(/\D/g, '');
    return /^[0-9+()\-.\s]+$/.test(s) && digits.length >= 7 && digits.length <= 15;
  };

  nameInput.addEventListener('input', () => { setFieldError(nameInput, nameErr, ''); reqId = null; persist(); });
  phoneInput.addEventListener('input', () => { setFieldError(phoneInput, phoneErr, ''); reqId = null; persist(); });
  commentInput.addEventListener('input', () => { reqId = null; persist(); });

  // ---- відправка ------------------------------------------------------------------
  function setSubmitting(on) {
    submitting = on;
    submitBtn.disabled = on || closed;
    submitBtn.replaceChildren(on ? h('span', { class: 'spin' }) : submitLabel);
  }

  function scrollToEl(el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function submit() {
    if (submitting || closed) return;
    const { res, filled } = calc();
    const rowsInvalid = !filled.length || filled.some((i) => !isValid(i));
    const name = nameInput.value.replace(/\s+/g, ' ').trim();
    const phone = phoneInput.value.trim();

    validation = rowsInvalid;
    refresh();

    setFieldError(nameInput, nameErr, name ? '' : t('form.errName'));
    setFieldError(phoneInput, phoneErr, phoneOk(phone) ? '' : t('form.errPhone'));
    const customerInvalid = !name || !phoneOk(phone);

    if (rowsInvalid) {
      toast(filled.length ? t('form.errRows') : t('form.errNothing'), 'error', 5000);
      scrollToEl(photoSection);
      return;
    }
    if (customerInvalid) {
      toast(t('form.errCustomer'), 'error', 5000);
      scrollToEl(dataCard);
      (!name ? nameInput : phoneInput).focus({ preventScroll: true });
      return;
    }

    setSubmitting(true);
    // Одна спроба оформлення — один requestId, записаний у чернетку ще ДО відправки. Якщо відповідь
    // не дійшла (перезавантаження, обрив зв'язку, тайм-аут), повтор із тим самим id поверне вже
    // створене замовлення, а не створить друге.
    let resume = false;
    if (edit) reqId = reqId || requestId();
    else {
      persistNow();
      const d = loadDraft(key);
      resume = !!(d && d.reqId);
      reqId = (d && d.reqId) || requestId();
      saveDraft(key, { reqId, reqAt: (d && d.reqAt) || Date.now() });
    }
    const order = {
      albumId: album.id, clientName: name, phone, comment: commentInput.value.trim(),
      groupFolderId, groupName, isFullSession: res.fullSession,
      items: filled.map((i) => ({
        photoNumber: i.photoNumber, photoType: i.photoType,
        photoSize: i.photoFormat === FORMAT_DIGITAL ? '' : i.photoSize,
        photoFormat: i.photoFormat, count: i.photoFormat === FORMAT_DIGITAL ? 1 : i.count
      }))
    };
    try {
      if (edit) {
        const r = await api('updateOrder', { id: edit.order.id, key: edit.key, order, requestId: reqId }, { timeout: 60000 });
        done = true;
        clearDraft(key);
        showEdited(r);
        return;
      }
      const r = await api('createOrder', { order, requestId: reqId, resume }, { timeout: 60000 });
      finished(r);
      showSuccess(r);
      // ця спроба вже була оформлена раніше (відповідь тоді не дійшла) — показуємо те замовлення
      if (r.duplicate) toast(t('form.alreadyCreated'), 'info', 9000);
    } catch (e) {
      setSubmitting(false);
      if (e instanceof ApiError && e.code === 'BAD_PHONE') {
        setFieldError(phoneInput, phoneErr, t('form.errPhone'));
        scrollToEl(dataCard);
      }
      toast(errorText(e), 'error', 8000);
    }
  }
  submitBtn.addEventListener('click', submit);

  /**
   * Вибір способу оплати: карткою зараз (сторінка LiqPay) або готівкою під час отримання фото.
   * extra — доплата за змінене оплачене замовлення (на картку йде лише різниця).
   */
  function payChooser({ id, key, test, extra, onCash }) {
    const option = (cls, ic, title, sub) => h('button', { class: `paychoice ${cls}`, type: 'button' },
      h('span', { class: 'paychoice-ic' }, icon(ic, 26)),
      h('span', { class: 'paychoice-text' }, h('b', null, title), h('span', null, sub)));
    const cardBtn = option('paychoice-card', 'card', t(extra ? 'pay.extraCard' : 'pay.cardNow'), t('pay.cardNowSub'));
    const cashBtn = option('paychoice-cash', 'cash', t(extra ? 'pay.extraCash' : 'pay.cashLater'), t('pay.cashLaterSub'));
    const status = h('p', { class: 'paychoice-status', role: 'status', 'aria-live': 'polite', hidden: true });
    const el = h('div', { class: 'paychoice-box' },
      h('p', { class: 'paychoice-q' }, t(extra ? 'pay.extraQuestion' : 'pay.question')),
      h('div', { class: 'paychoice-list' }, cardBtn, cashBtn),
      test ? h('p', { class: 'paychoice-test' }, icon('info', 16), h('span', null, t('pay.testMode'))) : null,
      status);
    const busy = (on) => { cardBtn.disabled = on; cashBtn.disabled = on; };
    cardBtn.addEventListener('click', async () => {
      busy(true);
      status.hidden = false;
      status.className = 'paychoice-status';
      status.replaceChildren(h('span', { class: 'spin' }), h('span', null, t('pay.redirecting')));
      try {
        const res = await payByCard({ id, key });
        if (!res.checkout) location.href = buildUrl('order.html', { id, key });     // уже оплачено
      } catch (e) {
        busy(false);
        status.className = 'paychoice-status is-bad';
        status.replaceChildren(h('span', null, errorText(e)));
      }
    });
    cashBtn.addEventListener('click', async () => {
      busy(true);
      await chooseCash({ id, key });
      onCash();
    });
    return { el, focus: () => cardBtn.focus() };
  }

  function showSuccess(r) {
    const viewHref = buildUrl('order.html', { id: r.id, key: r.secret });
    const sum = h('p', { class: 'osuccess-sum' }, t('form.successTotal', { sum: formatMoney(r.totalPrice) }));
    const keep = h('p', { class: 'osuccess-keep muted' }, t('form.successKeep'));
    const homeBtn = h('a', { class: 'btn btn-ghost', href: 'index.html' }, t('form.successHome'));
    const viewBtn = h('a', { class: 'btn btn-primary', href: viewHref, autofocus: true }, t('form.successView'));
    const card = !!(r.payments && r.payments.card);
    if (!card) {
      openModal({
        title: t('form.successTitle'), size: 'md', closable: false, className: 'osuccess',
        body: h('div', { class: 'osuccess-body' }, sum, keep),
        actions: [homeBtn, viewBtn]
      });
      return;
    }

    // вибір способу оплати: карткою зараз (сторінка LiqPay) або готівкою пізніше (без переходу)
    let m;
    const chooser = payChooser({
      id: r.id, key: r.secret, test: r.payments.test, extra: false,
      onCash: () => {
        // далі — звичайне вікно «Замовлення оформлене», без сторінки оплати
        body.replaceChildren(sum, h('p', { class: 'osuccess-cash' }, icon('cash', 18), h('span', null, t('pay.cashChosen'))), keep);
        m.el.querySelector('.modal-body').after(h('div', { class: 'modal-actions' }, homeBtn, viewBtn));
        viewBtn.focus();
      }
    });
    const body = h('div', { class: 'osuccess-body' }, sum, chooser.el);
    m = openModal({ title: t('form.successTitle'), size: 'md', closable: false, className: 'osuccess osuccess-pay', body, actions: [] });
    setTimeout(chooser.focus, 50);
  }

  /** Зміни збережено: нова сума і, якщо замовлення вже оплачене, — доплата чи повернення різниці. */
  function showEdited(r) {
    const key = edit.key;
    const viewHref = buildUrl('order.html', { id: r.id, key });
    const viewBtn = h('a', { class: 'btn btn-primary', href: viewHref }, t('form.editView'));
    const admin = isAdminLoggedIn();
    const lines = [h('p', { class: 'osuccess-sum' }, t('form.editTotal', { sum: formatMoney(r.totalPrice) }))];
    const got = Number(r.received !== undefined ? r.received : r.paidAmount) || 0;      // сплачено карткою й готівкою
    if (got > 0) lines.push(h('p', { class: 'osuccess-paid' }, t('form.editPaidLine', { sum: formatMoney(got) })));
    const note = (cls, ic, text) => h('div', { class: `osuccess-due ${cls}` }, icon(ic, 20), h('div', null, text));
    const finish = (extra) => openModal({
      title: t('form.editedTitle'), size: 'md', closable: false, className: 'osuccess',
      body: h('div', { class: 'osuccess-body' }, lines, extra), actions: [viewBtn]
    });

    if (got > 0 && r.due < 0) {
      finish(note('is-refund', 'undo', t('pay.refundNote', { sum: formatMoney(-r.due) })));
      return;
    }
    if (got > 0 && r.due === 0) {
      finish(note('is-ok', 'checkBold', t('pay.fullyPaid')));
      return;
    }
    const extra = got > 0 && r.due > 0;
    const cashText = () => (extra ? t('pay.extraCashChosen', { sum: formatMoney(r.due) }) : t('pay.cashChosen'));
    if (extra) lines.push(h('p', { class: 'osuccess-extra' }, t('pay.extraDue', { sum: formatMoney(r.due) })));
    const card = !admin && !!(r.payments && r.payments.card);
    // готівкою вже домовились (або картка недоступна) — питати нема про що
    if (!card || (!extra && r.method === 'cash')) {
      if (extra && !admin) chooseCash({ id: r.id, key });
      finish(extra || r.method === 'cash' ? note('', 'cash', cashText()) : null);
      return;
    }
    let m;
    const chooser = payChooser({
      id: r.id, key, test: r.payments.test, extra,
      onCash: () => {
        body.replaceChildren(lines, note('', 'cash', cashText()));
        m.el.querySelector('.modal-body').after(h('div', { class: 'modal-actions' }, viewBtn));
        viewBtn.focus();
      }
    });
    const body = h('div', { class: 'osuccess-body' }, lines, chooser.el);
    m = openModal({ title: t('form.editedTitle'), size: 'md', closable: false, className: 'osuccess osuccess-pay', body, actions: [] });
    setTimeout(chooser.focus, 50);
  }

  // ---- запуск -------------------------------------------------------------------------
  restore();
  // батьки увійшли в акаунт — ім'я й телефон уже відомі
  const me = getUser();
  if (me) {
    if (!nameInput.value.trim() && me.name) nameInput.value = me.name;
    if (!phoneInput.value.trim() && me.phone) phoneInput.value = phoneLabel(me.phone);
  }
  refresh();
  // повернулись із галереї кнопкою «Підтвердити» — одразу до списку фото
  let scrollPhoto = q.get('scrollTo') === 'photo';
  try { if (sessionStorage.getItem('azart_scroll_photo')) { scrollPhoto = true; sessionStorage.removeItem('azart_scroll_photo'); } } catch (e) { /* ignore */ }
  if (scrollPhoto) setTimeout(() => scrollToEl(photoSection), 120);

  // Минулого разу відправку почали, але відповіді не дочекались (перезавантаження, закрили браузер,
  // зник зв'язок) — питаємо сервер, чи замовлення вже створене, щоб не оформити його вдруге.
  const pending = !edit && loadDraft(key);
  if (pending && pending.reqId && !closed) checkPending(pending.reqId);

  async function checkPending(id) {
    setSubmitting(true);
    try {
      const c = await api('checkRequest', { requestId: id }, { retries: 2 });
      if (c.done && c.order) {
        finished(c.order);
        showSuccess(c.order);
        toast(t('form.alreadyCreated'), 'info', 9000);
        return;
      }
    } catch (e) { /* немає зв'язку — id лишається в чернетці, повторна відправка не створить дубля */ }
    setSubmitting(false);
  }
}

// ---- вікна-інструкції ---------------------------------------------------------------
function howToBody(titleKey, subKey, stepKeys, extra) {
  return h('div', { class: 'howto' },
    h('p', { class: 'howto-sub' }, t(subKey)),
    h('ol', { class: 'howto-steps' }, stepKeys.map((k, i) => h('li', { class: 'howto-step' }, h('span', { class: 'howto-n' }, String(i + 1)), h('div', { html: t(k) })))),
    extra);
}

function openHowTo(portrait) {
  let m;
  const ok = h('button', { class: 'btn btn-primary btn-lg howto-ok', type: 'button', onclick: () => m.close('btn'), autofocus: true }, t('common.understood'));
  if (portrait) {
    m = openModal({
      title: t('form.sessTitle'), size: 'md',
      body: howToBody('form.sessTitle', 'form.sessSub', ['form.sess1', 'form.sess2', 'form.sess3', 'form.sess4'],
        [h('div', { class: 'howto-box howto-box-blue', html: t('form.sessNote') }), h('div', { class: 'howto-box howto-box-warn', html: t('form.sessWarn') })]),
      actions: [ok]
    });
  } else {
    m = openModal({
      title: t('form.howTitle'), size: 'md',
      body: howToBody('form.howTitle', 'form.howSub', ['form.how1', 'form.how2', 'form.how3', 'form.how4', 'form.how5', 'form.how6', 'form.how7'],
        h('div', { class: 'howto-box howto-box-green', html: t('form.howNote') })),
      actions: [ok]
    });
  }
}

boot();
