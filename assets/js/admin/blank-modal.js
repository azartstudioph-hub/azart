// Створення / редагування бланка (порт HTML-компонента Wix «Створити бланк»).
// Три екрани: основний (типи, розміри, формати, бонус, садок, назва, посилання на Drive, дата),
// діапазони фото та окремі дати прийому для груп.
import { h, icon, uid, fmtDateLong } from '../util.js';
import { t, tv, plural, getLang } from '../i18n.js';
import { api, errorText, ApiError } from '../api.js';
import { openModal, toast, confirmDialog } from '../modal.js';
import { CONFIG } from '../config.js';
import { TYPES, SIZES, FORMATS, TYPE_PORTRAIT, parseDriveFolderId, validateTypeRanges, compareGroups, groupKey, cleanGroupName } from '../domain.js';
import { getGroups, getPhotos } from '../drive.js';
import { scanFolderPaths, rangesFromScan, typesAfterScan, mergeRanges } from '../folder-ranges.js';
import { formatMoney } from '../pricing.js';

/** Текст помилки діапазонів (validateTypeRanges повертає { key, vars }). */
export function rangeErrorText(err) {
  const vars = { ...err.vars };
  if (vars.whereKey) vars.where = t(vars.whereKey, { group: vars.group });
  return t(err.key, vars);
}

/** Не більше стількох файлів читаємо з перетягнутої папки — на випадок, якщо перетягнули цілий диск. */
const SCAN_LIMIT = 30000;

/**
 * Шляхи всіх файлів у перетягнутих папках, відносно них самих («Свято/Група 6/Фон/IMG_1.JPG»).
 * Читаються лише назви: вміст файлів не відкривається і нікуди не передається.
 */
async function pathsFromEntries(entries) {
  const out = [];
  const readAll = (reader) => new Promise((resolve, reject) => {
    const acc = [];
    // readEntries віддає вміст папки частинами (у Chrome — по 100), тож читаємо до порожньої
    const next = () => reader.readEntries((batch) => {
      if (!batch.length) resolve(acc); else { acc.push(...batch); next(); }
    }, reject);
    next();
  });
  async function walk(entry, prefix) {
    if (out.length >= SCAN_LIMIT) return;
    if (entry.isFile) { out.push(prefix + entry.name); return; }
    if (!entry.isDirectory) return;
    const kids = await readAll(entry.createReader());
    for (const k of kids) await walk(k, prefix + entry.name + '/');
  }
  for (const e of entries) await walk(e, '');
  return out;
}

function checkGroup(title, name, values, selected, labelOf, hint) {
  return h('div', { class: 'bm-col' },
    h('h4', null, title),
    values.map((v) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', name, value: v, checked: selected.includes(v) }), h('span', null, labelOf(v)))),
    hint ? h('p', { class: 'bm-colhint' }, hint) : null);
}

/**
 * openBlankModal({ album, prices }) → Promise<album|null>
 * album — існуючий бланк (редагування) або null (створення).
 */
/** Перетини діапазонів різних груп: ['5300–5499 (Група 1) і 5400–5600 (Група 2)', …]. */
function crossOverlaps(ranges) {
  const list = (ranges || []).filter((r) => r.from !== null && r.to !== null && r.type);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (groupKey(a.group) === groupKey(b.group)) continue;
      if (a.from <= b.to && b.from <= a.to) out.push(`${a.from}–${a.to} (${a.group || '—'}) і ${b.from}–${b.to} (${b.group || '—'})`);
    }
  }
  return out;
}

export function openBlankModal({ album = null, prices = {} } = {}) {
  return new Promise((resolve) => {
    const editing = !!album;
    let result = null;

    const state = {
      types: album ? [...album.types] : ['Репортаж', 'На фоні'],
      sizes: album ? [...album.sizes] : [...SIZES],
      formats: album ? [...album.formats] : [...FORMATS],
      // новий бланк: садочок обирається свідомо (а не «Сад 1» за замовчуванням) — інакше сповіщення
      // про новий бланк легко надіслати батькам не того садочка
      kindergarten: (album && album.kindergarten) || '',
      ranges: (album && album.typeRanges ? album.typeRanges : []).map((r) => ({ _id: uid(), from: r.from, to: r.to, type: r.type, group: r.group || '' })),
      // окремі кінцеві дати груп: [{ group, deadline }]
      groupDeadlines: (album && album.groupDeadlines ? album.groupDeadlines : []).map((g) => ({ group: g.group, deadline: g.deadline })),
      notifyGroups: true
    };

    // ---------- основний екран ----------
    const main = h('div', { class: 'bm-screen' });
    const rangesScreen = h('div', { class: 'bm-screen', hidden: true });
    const groupsScreen = h('div', { class: 'bm-screen', hidden: true });

    const typeCol = checkGroup(t('blank.types'), 'type', TYPES, state.types, tv, t('blank.portraitHint'));
    const sizeCol = checkGroup(t('blank.sizes'), 'size', SIZES, state.sizes, (s) => s);
    const formatCol = checkGroup(t('blank.formats'), 'format', FORMATS, state.formats, tv);
    const discountInput = h('input', { type: 'checkbox', id: 'bm-discount', checked: album ? !!album.discountEnabled : true });
    const bonusCol = h('div', { class: 'bm-col' },
      h('h4', null, t('blank.bonus', { n: formatMoney(prices.discountThreshold || 0, { group: false }) })),
      h('label', { class: 'check' }, discountInput, h('span', null, t('blank.bonusYes'))));
    const kgCol = h('div', { class: 'bm-col' },
      h('h4', null, t('blank.kindergarten')),
      CONFIG.KINDERGARTENS.map((k) => h('label', { class: 'check' },
        h('input', { type: 'radio', name: 'kindergarten', value: k, checked: state.kindergarten === k }), h('span', null, k))));

    // Тип «Портрет» виключає інші типи (як у Wix)
    let prevTypes = [...state.types];
    typeCol.addEventListener('change', () => {
      const boxes = [...typeCol.querySelectorAll('input')];
      const current = boxes.filter((b) => b.checked).map((b) => b.value);
      const added = current.filter((v) => !prevTypes.includes(v));
      let finalValue = current;
      if (added.includes(TYPE_PORTRAIT)) finalValue = [TYPE_PORTRAIT];
      else if (added.length) finalValue = current.filter((v) => v !== TYPE_PORTRAIT);
      boxes.forEach((b) => { b.checked = finalValue.includes(b.value); });
      prevTypes = finalValue;
      state.types = finalValue;
      // діапазони для типів, яких більше немає, втрачають сенс
      state.ranges.forEach((r) => { if (r.type && !finalValue.includes(r.type)) r.type = ''; });
      paintRangesBtn();
    });
    sizeCol.addEventListener('change', () => { state.sizes = [...sizeCol.querySelectorAll('input:checked')].map((b) => b.value); });
    formatCol.addEventListener('change', () => { state.formats = [...formatCol.querySelectorAll('input:checked')].map((b) => b.value); });
    kgCol.addEventListener('change', () => {
      state.kindergarten = kgCol.querySelector('input:checked').value;
      kgCol.classList.remove('is-invalid');
      cardErr.hidden = true;
      paintNotify();
    });

    const titleInput = h('input', { class: 'input bm-lg', type: 'text', id: 'bm-title', maxlength: '120', autocomplete: 'off', value: album ? album.title : '' });
    const titleErr = h('div', { class: 'field-error bm-err', hidden: true, role: 'alert' });
    // помилки — поруч із полем, якого вони стосуються
    const cardErr = h('div', { class: 'field-error bm-err', hidden: true, role: 'alert' });
    const driveErr = h('div', { class: 'field-error bm-err', hidden: true, role: 'alert' });

    const driveInput = h('input', {
      class: 'input bm-lg', type: 'text', id: 'bm-drive', autocomplete: 'off', spellcheck: 'false',
      placeholder: 'https://drive.google.com/drive/folders/…', value: album ? album.driveFolderId : ''
    });
    const driveStatus = h('div', { class: 'bm-drive-status', role: 'status', hidden: true });
    const driveBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, icon('folder', 16), h('span', null, t('blank.driveCheck')));
    driveBtn.addEventListener('click', async () => {
      const id = parseDriveFolderId(driveInput.value);
      driveStatus.hidden = false;
      driveStatus.className = 'bm-drive-status';
      if (!id) { driveStatus.classList.add('is-bad'); driveStatus.textContent = t('blank.errDriveBad'); return; }
      driveBtn.disabled = true;
      driveStatus.textContent = t('blank.driveChecking');
      try {
        const groups = await getGroups(id, { fresh: true });
        const photos = await getPhotos(id);
        driveStatus.classList.add('is-ok');
        driveStatus.textContent = t('blank.driveOk', { g: groups.length, p: photos.length });
      } catch (e) {
        driveStatus.classList.add('is-bad');
        driveStatus.textContent = e && e.message ? e.message : t('err.generic');
      } finally {
        driveBtn.disabled = false;
      }
    });

    const deadlineInput = h('input', { class: 'input bm-lg', type: 'date', id: 'bm-deadline', value: album && album.deadline ? album.deadline : '' });
    // окремі дати для груп (наприклад, групи, додані пізніше, приймають замовлення довше)
    const groupsBtn = h('button', { class: 'btn btn-ghost btn-sm bm-gdl-btn', type: 'button' });
    function paintGroupsBtn() {
      const n = state.groupDeadlines.length;
      groupsBtn.replaceChildren(icon('calendar', 16), h('span', null, n ? t('gdl.btnN', { n }) : t('gdl.btn')));
    }
    paintGroupsBtn();
    // новий бланк — сповістити батьків цього садочка (на сайті, Telegram, push, email)
    const notifyInput = h('input', { type: 'checkbox', id: 'bm-notify', checked: true });
    const notifyText = h('span', null, t('blank.notify'));
    const notifyRow = editing ? null : h('label', { class: 'check bm-notify' }, notifyInput, notifyText);
    // чернетка: створити зараз, а батькам показати (і сповістити) пізніше — кнопкою «Опублікувати»
    const draftInput = h('input', { type: 'checkbox', id: 'bm-draft', checked: !!(album && album.draft) });
    const draftRow = !editing || (album && album.draft) ? h('label', { class: 'check bm-notify' }, draftInput, h('span', null, t('blank.draft'))) : null;
    draftInput.addEventListener('change', () => paintNotify());
    // у підписі — саме той садочок, батькам якого піде сповіщення
    function paintNotify() {
      if (!notifyRow) return;
      notifyText.textContent = state.kindergarten ? t('blank.notifyKg', { kg: state.kindergarten }) : t('blank.notifyPick');
      notifyInput.disabled = !state.kindergarten || (typeof draftInput !== 'undefined' && draftInput.checked);
    }
    paintNotify();
    const submitErr = h('div', { class: 'field-error bm-err', hidden: true, role: 'alert' });

    const rangesBtn = h('button', { class: 'btn btn-outline', type: 'button' });
    const submitBtn = h('button', { class: 'btn btn-primary', type: 'button' }, t(editing ? 'blank.save' : 'blank.create'));
    const filledRanges = () => state.ranges.filter((r) => r.from !== null || r.to !== null || r.type).length;
    function paintRangesBtn() { const n = filledRanges(); rangesBtn.textContent = n ? t('blank.editRanges', { n }) : t('blank.addRange'); }
    paintRangesBtn();

    main.append(
      h('div', { class: 'bm-card' }, typeCol, sizeCol, formatCol, bonusCol, kgCol),
      cardErr,
      h('div', { class: 'bm-field' }, h('label', { class: 'bm-label', for: 'bm-title' }, t('blank.name')), titleInput, titleErr),
      h('div', { class: 'bm-two' },
        h('div', { class: 'bm-field' },
          h('label', { class: 'bm-label', for: 'bm-drive' }, t('blank.drive')), driveInput, driveErr,
          h('p', { class: 'bm-hint' }, t('blank.driveHint')),
          h('div', { class: 'bm-drive-row' }, driveBtn, driveStatus)),
        h('div', { class: 'bm-field' }, h('label', { class: 'bm-label', for: 'bm-deadline' }, t('blank.deadline')), deadlineInput,
          h('div', { class: 'bm-gdl-row-main' }, groupsBtn, h('span', { class: 'bm-hint' }, t('gdl.btnHint'))))),
      ...(draftRow ? [draftRow] : []),
      ...(notifyRow ? [notifyRow] : []),          // append(null) дописав би текст «null»
      submitErr,
      h('div', { class: 'bm-bar' }, rangesBtn, submitBtn));

    // ---------- екран діапазонів ----------
    const rangesList = h('div', { class: 'bm-ranges' });
    const rangesErr = h('div', { class: 'field-error bm-err', hidden: true, role: 'alert' });
    let backup = [];
    let backupTypes = [];

    function renderRanges() {
      rangesList.replaceChildren(...state.ranges.map((r) => {
        const from = h('input', { class: 'input', type: 'number', min: '1', step: '1', inputmode: 'numeric', value: r.from !== null ? String(r.from) : '', 'aria-label': t('ranges.first') });
        const to = h('input', { class: 'input', type: 'number', min: '1', step: '1', inputmode: 'numeric', value: r.to !== null ? String(r.to) : '', 'aria-label': t('ranges.last') });
        const type = h('select', { class: 'select', 'aria-label': t('ranges.type') },
          h('option', { value: '' }, '—'),
          state.types.map((x) => h('option', { value: x, selected: r.type === x }, tv(x))));
        // назва групи — зі списку папок на Диску (можна й вписати), щоб не помилитися в написанні
        const group = h('input', { class: 'input', type: 'text', maxlength: '60', value: r.group || '', 'aria-label': t('ranges.group'), autocomplete: 'off', list: 'bm-groups-dl' });
        const gWarn = h('small', { class: 'bm-rf-warn', hidden: true }, t('ranges.notOnDrive'));
        const checkGroup = () => { gWarn.hidden = !driveGroups.length || !r.group || driveGroups.some((g) => groupKey(g) === groupKey(r.group)); };
        group.addEventListener('input', checkGroup);
        setTimeout(checkGroup, 0);
        from.addEventListener('input', () => { r.from = from.value === '' ? null : Number(from.value); });
        to.addEventListener('input', () => { r.to = to.value === '' ? null : Number(to.value); });
        type.addEventListener('change', () => { r.type = type.value; });
        group.addEventListener('input', () => { r.group = group.value.trim(); });
        const del = h('button', { class: 'btn btn-primary bm-range-del', type: 'button', title: t('ranges.remove'), 'aria-label': t('ranges.remove') }, icon('close', 16));
        del.addEventListener('click', () => {
          if (state.ranges.length === 1) { Object.assign(r, { from: null, to: null, type: '', group: '' }); }
          else state.ranges = state.ranges.filter((x) => x._id !== r._id);
          renderRanges();
        });
        const f = (label, input) => h('label', { class: 'bm-rf' }, h('span', null, label), input);
        return h('div', { class: 'bm-range' }, f(t('ranges.first'), from), f(t('ranges.last'), to), f(t('ranges.type'), type), h('label', { class: 'bm-rf' }, h('span', null, t('ranges.group')), group, gWarn), del);
      }));
    }
    // групи бланка з Google Диска — для підказок у полі «Група»
    let driveGroups = [];
    const groupsDl = h('datalist', { id: 'bm-groups-dl' });
    async function loadDriveGroups() {
      const id = parseDriveFolderId(driveInput.value);
      if (!id) return;
      try {
        driveGroups = (await getGroups(id)).map((g) => g.name).sort(compareGroups);
        groupsDl.replaceChildren(...driveGroups.map((n) => h('option', { value: n })));
        renderRanges();
      } catch (e) { /* без підказок — не біда */ }
    }

    const newRange = () => ({ _id: uid(), from: null, to: null, type: '', group: '' });
    const addRangeBtn = h('button', { class: 'btn btn-outline', type: 'button' }, t('ranges.add'));
    const saveRangesBtn = h('button', { class: 'btn btn-primary', type: 'button' }, t('ranges.save'));
    const cancelRangesBtn = h('button', { class: 'btn btn-ghost', type: 'button' }, t('common.cancel'));
    // ---------- діапазони з папки на комп'ютері ----------
    // Адміністратор перетягує папку свята з Провідника: групи → підпапки «Репортаж», «Фон», «Портрет».
    // Сайт читає лише назви файлів і сам складає діапазони; фото нікуди не завантажуються.
    const scanInput = h('input', { type: 'file', webkitdirectory: true, multiple: true, class: 'bm-scan-input', tabindex: '-1', 'aria-hidden': 'true' });
    const scanPick = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, icon('folder', 16), h('span', null, t('ranges.scanPick')));
    const scanStatus = h('div', { class: 'bm-scan-status', role: 'status', 'aria-live': 'polite', hidden: true });
    const scanReport = h('ul', { class: 'bm-scan-report', hidden: true });
    const scanZone = h('div', { class: 'bm-scan' },
      h('div', { class: 'bm-scan-head' }, icon('folder', 20), h('strong', null, t('ranges.scanTitle'))),
      h('p', { class: 'bm-scan-text' }, t('ranges.scanDrop')),
      h('div', { class: 'bm-scan-row' }, scanPick, h('span', { class: 'bm-scan-note' }, t('ranges.scanNote'))),
      scanInput, scanStatus, scanReport);

    function setScanStatus(text, kind = '') {
      scanStatus.hidden = !text;
      scanStatus.className = 'bm-scan-status' + (kind ? ' is-' + kind : '');
      scanStatus.textContent = text || '';
    }

    /** Типи бланка змінюємо так само, як це зробили б галочки. */
    function setTypes(list) {
      state.types = [...list];
      prevTypes = [...list];
      typeCol.querySelectorAll('input').forEach((b) => { b.checked = list.includes(b.value); });
      state.ranges.forEach((r) => { if (r.type && !list.includes(r.type)) r.type = ''; });
    }

    let scanning = false;
    async function applyScan(paths) {
      if (scanning) return;
      scanning = true;
      scanPick.disabled = true;
      scanReport.hidden = true;
      setScanStatus(t('ranges.scanning'));
      try {
        // назви груп беремо з Google Drive, щоб вони збіглися з тими, що бачать батьки
        let driveGroups = null;
        let driveNote = '';
        const folderId = parseDriveFolderId(driveInput.value);
        if (folderId) {
          try { driveGroups = (await getGroups(folderId)).map((g) => g.name); }
          catch (e) { driveNote = t('ranges.scanDriveFail'); }
        } else driveNote = t('ranges.scanNoDrive');

        const scan = scanFolderPaths(paths, { driveGroups });
        if (!scan.groups.length || !scan.groups.some((g) => g.items.length)) {
          setScanStatus(t('ranges.scanEmpty'), 'bad');
          return;
        }
        const tt = typesAfterScan(state.types, scan.foundTypes);
        setTypes(tt.types);
        const { ranges, perGroup } = rangesFromScan(scan, state.types);
        state.ranges = mergeRanges(state.ranges, ranges.map((r) => ({ _id: uid(), ...r })), scan.groups.map((g) => g.name))
          .sort((a, b) => compareGroups(a.group, b.group) || (a.from || 0) - (b.from || 0));
        if (!state.ranges.length) state.ranges.push(newRange());
        rangesErr.hidden = true;
        renderRanges();
        paintRangesBtn();

        // звіт: що знайдено і на що звернути увагу
        const li = (text, warn) => h('li', { class: warn ? 'is-warn' : '' }, text);
        const items = [];
        if (tt.switchedToPortrait) items.push(li(t('ranges.scanPortraitOnly'), true));
        tt.enabled.forEach((tp) => items.push(li(t('ranges.scanTypeOn', { type: tv(tp) }), true)));
        if (driveNote) items.push(li(driveNote, true));
        let photos = 0;
        for (const g of perGroup) {
          const counts = TYPES.filter((tp) => g.counts[tp]).map((tp) => `${tv(tp)} ${g.counts[tp]}`).join(', ');
          photos += Object.values(g.counts).reduce((a, b) => a + b, 0);
          const sub = [];
          if (g.matched === false) sub.push(t('ranges.scanUnmatched'));
          if (g.unsorted) sub.push(t('ranges.scanUnsorted', { n: g.unsorted }));
          if (g.noNumber) sub.push(t('ranges.scanNoNumber', { n: g.noNumber }));
          if (g.conflicts.length) sub.push(t('ranges.scanConflicts', { list: g.conflicts.slice(0, 12).join(', ') + (g.conflicts.length > 12 ? '…' : '') }));
          Object.entries(g.skipped).forEach(([tp, n]) => sub.push(t('ranges.scanSkipped', { type: tv(tp), n })));
          items.push(h('li', { class: sub.length ? 'is-warn' : '' },
            h('b', null, g.name || t('ranges.scanNoGroup')), ': ',
            counts || '—', ' → ', plural('ranges.n', g.ranges),
            sub.length ? h('span', { class: 'bm-scan-sub' }, sub.join('; ')) : null));
        }
        scanReport.replaceChildren(...items);
        scanReport.hidden = false;
        const err = validateTypeRanges(state.ranges);
        if (err && err.key === 'ranges.errTooMany') setScanStatus(rangeErrorText(err), 'bad');
        else setScanStatus(t('ranges.scanDone', { n: photos, ranges: plural('ranges.n', ranges.length) }), 'ok');
      } finally {
        scanning = false;
        scanPick.disabled = false;
      }
    }

    scanPick.addEventListener('click', () => scanInput.click());
    scanInput.addEventListener('change', () => {
      const list = [...(scanInput.files || [])].map((f) => f.webkitRelativePath || f.name);
      scanInput.value = '';
      if (list.length) applyScan(list);
    });
    // приймаємо папку будь-де на екрані діапазонів: інакше браузер, промахнувшись повз рамку,
    // відкрив би перетягнуте фото замість сайту і незбережений бланк пропав би
    rangesScreen.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer && e.dataTransfer.types || [])].includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      scanZone.classList.add('is-over');
    });
    rangesScreen.addEventListener('dragleave', (e) => {
      if (!rangesScreen.contains(e.relatedTarget)) scanZone.classList.remove('is-over');
    });
    rangesScreen.addEventListener('drop', async (e) => {
      if (![...(e.dataTransfer && e.dataTransfer.types || [])].includes('Files')) return;
      e.preventDefault();
      scanZone.classList.remove('is-over');
      // записи треба взяти до першого await: після нього браузер їх уже не віддає
      const entries = [...(e.dataTransfer.items || [])]
        .map((it) => (it.kind === 'file' && it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
        .filter(Boolean);
      if (!entries.some((x) => x.isDirectory)) { setScanStatus(t('ranges.scanNotFolder'), 'bad'); return; }
      setScanStatus(t('ranges.scanning'));
      let paths;
      try { paths = await pathsFromEntries(entries); }
      catch (err) { setScanStatus(t('ranges.scanReadFail'), 'bad'); return; }
      applyScan(paths);
    });

    // обидва підекрани однакові: угорі «Скасувати» (сіра) і «Зберегти», «Додати» — під списком
    rangesScreen.append(
      h('div', { class: 'bm-ranges-top' }, h('div', { class: 'bm-ranges-actions' }, cancelRangesBtn, saveRangesBtn)),
      scanZone,
      h('p', { class: 'bm-hint' }, t('ranges.hint')),
      rangesErr, rangesList, groupsDl,
      h('div', { class: 'bm-gdl-foot' }, addRangeBtn));

    // ---------- екран «Окремі дати для груп» ----------
    // Групи беремо з папки Google Drive бланка; порожня дата — група приймає до загальної дати бланка.
    const gdlList = h('div', { class: 'bm-gdl' });
    const gdlStatus = h('div', { class: 'bm-gdl-status', role: 'status', 'aria-live': 'polite', hidden: true });
    const gdlErr = h('div', { class: 'field-error bm-err', hidden: true, role: 'alert' });
    const gdlHint = h('p', { class: 'bm-hint' });
    const gdlSave = h('button', { class: 'btn btn-primary', type: 'button' }, t('ranges.save'));
    const gdlCancel = h('button', { class: 'btn btn-ghost', type: 'button' }, t('common.cancel'));
    const gdlAdd = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, icon('plus', 16), h('span', null, t('gdl.addManual')));
    const gdlNotify = h('input', { type: 'checkbox', id: 'bm-gdl-notify', checked: state.notifyGroups });
    const gdlNotifyRow = editing ? h('label', { class: 'check bm-notify' }, gdlNotify, h('span', null, t('gdl.notify'))) : null;
    let gdlRows = [];

    function gdlRow({ group = '', deadline = '', fromDrive = false, missing = false } = {}) {
      const row = { group, deadline, fromDrive };
      const date = h('input', { class: 'input', type: 'date', value: deadline, 'aria-label': t('gdl.dateFor', { group: group || '—' }) });
      date.addEventListener('input', () => { row.deadline = date.value; gdlErr.hidden = true; });
      const clear = h('button', { class: 'btn btn-ghost btn-sm bm-gdl-clear', type: 'button', title: t('gdl.clear'), 'aria-label': t('gdl.clear') }, icon('close', 15));
      let name;
      if (fromDrive || missing) {
        name = h('div', { class: 'bm-gdl-name' }, h('b', null, group), missing ? h('span', { class: 'bm-gdl-missing' }, t('gdl.missing')) : null);
        clear.addEventListener('click', () => {
          if (missing) { gdlRows = gdlRows.filter((r) => r !== row); row.el.remove(); return; }
          row.deadline = ''; date.value = '';
        });
      } else {
        const input = h('input', { class: 'input', type: 'text', maxlength: '60', value: group, placeholder: t('gdl.namePh'), 'aria-label': t('ranges.group'), autocomplete: 'off' });
        input.addEventListener('input', () => { row.group = cleanGroupName(input.value); gdlErr.hidden = true; });
        name = h('div', { class: 'bm-gdl-name' }, input);
        clear.addEventListener('click', () => { gdlRows = gdlRows.filter((r) => r !== row); row.el.remove(); });
      }
      row.el = h('div', { class: 'bm-gdl-item' + (missing ? ' is-missing' : '') }, name, date, clear);
      return row;
    }

    async function openGroups() {
      submitErr.hidden = true;
      gdlErr.hidden = true;
      gdlNotify.checked = state.notifyGroups;
      gdlHint.textContent = deadlineInput.value
        ? t('gdl.hint', { date: fmtDateLong(deadlineInput.value, getLang()) })
        : t('gdl.hintNoDate');
      gdlList.replaceChildren();
      gdlRows = [];
      showScreen('groups');
      const saved = new Map(state.groupDeadlines.map((g) => [groupKey(g.group), g]));
      const folderId = parseDriveFolderId(driveInput.value);
      let driveGroups = [];
      gdlStatus.hidden = false;
      gdlStatus.className = 'bm-gdl-status';
      if (!folderId) {
        gdlStatus.textContent = t('gdl.noDrive');
      } else {
        gdlStatus.replaceChildren(h('span', { class: 'spin' }), h('span', null, t('gdl.loading')));
        try {
          driveGroups = (await getGroups(folderId, { fresh: true })).map((g) => g.name).sort(compareGroups);
          gdlStatus.hidden = !!driveGroups.length;
          if (!driveGroups.length) gdlStatus.textContent = t('gdl.noGroups');
        } catch (e) {
          gdlStatus.classList.add('is-bad');
          gdlStatus.textContent = t('gdl.driveFail');
        }
      }
      if (groupsScreen.hidden) return;                      // поки вантажили, адміністратор уже вийшов
      const inDrive = new Set(driveGroups.map(groupKey));
      driveGroups.forEach((name) => {
        const s = saved.get(groupKey(name));
        gdlRows.push(gdlRow({ group: name, deadline: s ? s.deadline : '', fromDrive: true }));
      });
      // дати груп, яких (уже або ще) немає в папці, — не губимо: їх видно, їх можна прибрати
      state.groupDeadlines.filter((g) => !inDrive.has(groupKey(g.group)))
        .forEach((g) => gdlRows.push(gdlRow({ ...g, missing: driveGroups.length > 0, fromDrive: false })));
      gdlList.replaceChildren(...gdlRows.map((r) => r.el));
    }

    gdlAdd.addEventListener('click', () => {
      const r = gdlRow();
      gdlRows.push(r);
      gdlList.append(r.el);
      r.el.querySelector('input').focus();
    });
    gdlSave.addEventListener('click', () => {
      const out = [];
      const seen = new Set();
      for (const r of gdlRows) {
        const name = cleanGroupName(r.group);
        if (!name && !r.deadline) continue;
        if (!name) { showError(gdlErr, t('gdl.errName')); return; }
        if (!r.deadline) { if (r.fromDrive) continue; showError(gdlErr, t('gdl.errDate', { group: name })); return; }
        if (seen.has(groupKey(name))) { showError(gdlErr, t('gdl.errDup', { group: name })); return; }
        seen.add(groupKey(name));
        out.push({ group: name, deadline: r.deadline });
      }
      state.groupDeadlines = out;
      state.notifyGroups = gdlNotify.checked;
      paintGroupsBtn();
      showScreen('main');
    });
    gdlCancel.addEventListener('click', () => showScreen('main'));
    groupsBtn.addEventListener('click', openGroups);

    groupsScreen.append(
      h('div', { class: 'bm-ranges-top' }, h('div', { class: 'bm-ranges-actions' }, gdlCancel, gdlSave)),
      gdlHint, gdlStatus, gdlErr,
      h('div', { class: 'bm-gdl-head' }, h('span', null, t('ranges.group')), h('span', null, t('gdl.date'))),
      gdlList,
      h('div', { class: 'bm-gdl-foot' }, gdlAdd),
      ...(gdlNotifyRow ? [gdlNotifyRow] : []));

    function showScreen(name) {
      main.hidden = name !== 'main';
      rangesScreen.hidden = name !== 'ranges';
      groupsScreen.hidden = name !== 'groups';
      m.el.querySelector('.modal-title').textContent = name === 'ranges' ? t('ranges.title')
        : name === 'groups' ? t('gdl.title') : t(editing ? 'blank.titleEdit' : 'blank.titleCreate');
      m.el.scrollTop = 0;
    }

    rangesBtn.addEventListener('click', () => {
      if (!state.types.length) { showError(submitErr, t('blank.errTypesFirst')); return; }
      submitErr.hidden = true;
      backup = state.ranges.map((r) => ({ ...r }));
      backupTypes = [...state.types];
      if (!state.ranges.length) state.ranges.push(newRange());
      rangesErr.hidden = true;
      setScanStatus('');
      scanReport.hidden = true;
      renderRanges();
      showScreen('ranges');
      loadDriveGroups();
    });
    addRangeBtn.addEventListener('click', () => { state.ranges.push(newRange()); renderRanges(); });
    saveRangesBtn.addEventListener('click', async () => {
      const err = validateTypeRanges(state.ranges);
      if (err) { showError(rangesErr, rangeErrorText(err)); return; }
      rangesErr.hidden = true;
      // діапазони РІЗНИХ груп перетинаються — швидше за все, помилка в номерах; перепитуємо
      const cross = crossOverlaps(state.ranges);
      if (cross.length && !(await confirmDialog({
        title: t('ranges.crossTitle'), text: t('ranges.crossText', { list: cross.slice(0, 3).join('; ') }),
        confirmText: t('ranges.crossOk'), danger: true
      }))) return;
      state.ranges = state.ranges.filter((r) => r.from !== null || r.to !== null || r.type);
      paintRangesBtn();
      showScreen('main');
    });
    cancelRangesBtn.addEventListener('click', () => {
      // «Скасувати» повертає і діапазони, і типи, якщо їх увімкнула папка
      setTypes(backupTypes);
      state.ranges = backup;
      paintRangesBtn();
      showScreen('main');
    });

    function showError(el, text) { el.textContent = text; el.hidden = false; }

    // ---------- збереження ----------
    submitBtn.addEventListener('click', async () => {
      [titleErr, submitErr, cardErr, driveErr].forEach((x) => { x.hidden = true; });
      titleInput.classList.remove('is-invalid');
      driveInput.classList.remove('is-invalid');
      kgCol.classList.remove('is-invalid');
      const near = (el, input, text) => {
        if (input) { input.classList.add('is-invalid'); input.focus(); }
        showError(el, text);
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      };

      const title = titleInput.value.replace(/\s+/g, ' ').trim();
      if (!state.types.length) { near(cardErr, null, t('blank.errTypes')); return; }
      if (!state.sizes.length) { near(cardErr, null, t('blank.errSizes')); return; }
      if (!state.formats.length) { near(cardErr, null, t('blank.errFormats')); return; }
      if (!state.kindergarten) { kgCol.classList.add('is-invalid'); near(cardErr, null, t('blank.errKindergarten')); return; }
      if (!title) { near(titleErr, titleInput, t('blank.errTitle')); return; }
      const raw = driveInput.value.trim();
      if (!raw) { near(driveErr, driveInput, t('blank.errDrive')); return; }
      const folder = parseDriveFolderId(raw);
      if (!folder) { near(driveErr, driveInput, t('blank.errDriveBad')); return; }
      const rangesErrObj = validateTypeRanges(state.ranges);
      if (rangesErrObj) { showError(submitErr, rangeErrorText(rangesErrObj)); return; }

      submitBtn.disabled = true;
      rangesBtn.disabled = true;
      submitBtn.textContent = t('blank.saving');
      try {
        const payload = {
          ...(editing ? { id: album.id } : {}),
          title, kindergarten: state.kindergarten, deadline: deadlineInput.value || '',
          driveFolderId: folder, types: state.types, sizes: state.sizes, formats: state.formats,
          discountEnabled: discountInput.checked,
          draft: draftRow ? draftInput.checked : !!(album && album.draft),
          groupDeadlines: state.groupDeadlines,
          typeRanges: state.ranges.filter((r) => r.from !== null && r.to !== null && r.type).map((r) => ({ from: r.from, to: r.to, type: r.type, group: r.group || '' }))
        };
        const r = await api('saveAlbum', {
          album: payload, notify: !editing && notifyInput.checked && !payload.draft,
          notifyGroups: editing && state.notifyGroups && state.groupDeadlines.length > 0
        }, { retries: 0 });
        if (r.notified) toast(t('blank.notified', { n: r.notified }), 'success');
        if (r.groupNotified) toast(t('gdl.notified', { n: r.groupNotified }), 'success');
        else if (r.notifyDisabled) toast(t('blank.notifyOff'), 'info', 6000);
        result = r.album;
        m.close('saved');
      } catch (e) {
        submitBtn.disabled = false;
        rangesBtn.disabled = false;
        submitBtn.textContent = t(editing ? 'blank.save' : 'blank.create');
        if (e instanceof ApiError && e.code === 'DUPLICATE') {
          titleInput.classList.add('is-invalid');
          showError(titleErr, t('blank.exists', { title }));
          titleInput.focus();
        } else {
          showError(submitErr, errorText(e));
        }
      }
    });

    // незбережені зміни: Esc, хрестик чи клік повз вікно спершу перепитують
    const snapshot = () => JSON.stringify([titleInput.value, driveInput.value, deadlineInput.value, discountInput.checked,
      state.types, state.sizes, state.formats, state.kindergarten, state.groupDeadlines,
      state.ranges.map((r) => [r.from, r.to, r.type, r.group])]);
    const initial = snapshot();
    const m = openModal({
      title: t(editing ? 'blank.titleEdit' : 'blank.titleCreate'),
      body: h('div', { class: 'bm' }, main, rangesScreen, groupsScreen), size: 'xl', className: 'bm-modal',
      isDirty: () => !result && snapshot() !== initial,
      onClose: () => resolve(result)
    });
  });
}
