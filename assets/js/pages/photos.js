// Електронні фото клієнта: photos.html?k=ОСОБИСТИЙ_КЛЮЧ
// Посилання приходить у сповіщенні після того, як студія надіслала фото. Без ключа сторінка нічого не показує.
// Фото лежать у папці клієнта на Google Диску (відкрита лише за посиланням): переглянути, завантажити
// одне фото або всі одним архівом ZIP.
import { mountLayout } from '../layout.js';
import { t, plural } from '../i18n.js';
import { h, icon, params, $ } from '../util.js';
import { api, ApiError } from '../api.js';
import { loadingState, errorState } from '../ui.js';
import { getPhotosDeep, thumbUrl, fallbackThumbUrl, mediaUrl, driveDownloadUrl, folderUrl } from '../drive.js';
import { openViewer } from '../viewer.js';
import { toast } from '../modal.js';
import { makeZip, saveBlob, uniqueNames } from '../zip.js';

mountLayout({ active: null });

const key = params().get('k') || '';
const app = $('#app');
const wrap = h('div', { class: 'container ph-wrap' });
app.append(wrap);

const mb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} ${t('ph.gb')}` : `${Math.max(1, Math.round(bytes / 1e6))} ${t('ph.mb')}`);
const fileBase = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Файл цілком (через Drive API; папка відкрита за посиланням). */
async function fetchFile(photo) {
  const r = await fetch(mediaUrl(photo.id));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return new Uint8Array(await r.arrayBuffer());
}

/** Одне фото: напряму з правильною назвою, а якщо не вийшло — через Google Диск. */
async function downloadOne(photo, btn) {
  if (btn) btn.classList.add('is-busy');
  try {
    const data = await fetchFile(photo);
    saveBlob(new Blob([data], { type: 'image/jpeg' }), photo.name);
  } catch (e) {
    location.href = driveDownloadUrl(photo.id);
  } finally {
    if (btn) btn.classList.remove('is-busy');
  }
}

function header(info, photos) {
  const meta = [info.title, info.kindergarten, info.groupName].filter(Boolean).join(' · ');
  return h('header', { class: 'ph-head' },
    h('div', { class: 'ph-badge' }, icon('image', 18), h('span', null, t('ph.badge'))),
    h('h1', { class: 'ph-title' }, t('ph.title')),
    h('p', { class: 'ph-name' }, info.clientName),
    meta ? h('p', { class: 'ph-meta' }, meta) : null,
    h('p', { class: 'ph-count' }, plural('ph.photos', photos.length)));
}

function actions(info, photos) {
  const total = photos.reduce((s, p) => s + (p.size || 0), 0);
  const label = h('span', null, total ? t('ph.allSize', { size: mb(total) }) : t('ph.all'));
  const allBtn = h('button', { class: 'btn btn-primary ph-all', type: 'button' }, icon('download', 18), label);
  const bar = h('div', { class: 'ph-progress', hidden: true }, h('div', { class: 'ph-progress-fill' }));
  const status = h('div', { class: 'ph-status', role: 'status' });
  const driveLink = h('a', { class: 'btn btn-ghost', href: folderUrl(info.folderId), target: '_blank', rel: 'noopener' }, icon('folder', 18), h('span', null, t('ph.drive')));
  let busy = false;
  allBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true; allBtn.disabled = true; bar.hidden = false;
    const fill = bar.firstChild;
    const files = [];
    const names = uniqueNames(photos.map((p) => p.name));
    try {
      for (let i = 0; i < photos.length; i++) {
        status.textContent = t('ph.zipProgress', { i: i + 1, n: photos.length });
        fill.style.width = `${Math.round((i / photos.length) * 100)}%`;
        files.push({ name: names[i], data: await fetchFile(photos[i]) });
      }
      fill.style.width = '100%';
      status.textContent = t('ph.zipSaving');
      const zipName = fileBase(`${info.clientName} — ${info.title || 'AZART'}`) + '.zip';
      saveBlob(makeZip(files), zipName);
      status.textContent = t('ph.zipDone');
      toast(t('ph.zipDone'), 'success');
    } catch (e) {
      status.textContent = '';
      toast(t('ph.zipFail'), 'error', 9000);
    } finally {
      busy = false; allBtn.disabled = false;
      setTimeout(() => { bar.hidden = true; fill.style.width = '0'; }, 1500);
    }
  });
  return h('div', { class: 'ph-actions' },
    h('div', { class: 'ph-btns' }, allBtn, driveLink),
    bar, status,
    h('p', { class: 'ph-hint' }, icon('info', 16), h('span', null, t('ph.hint'))));
}

function grid(photos) {
  const g = h('div', { class: 'ph-grid' });
  photos.forEach((p, i) => {
    const img = h('img', { alt: p.name, loading: 'lazy', decoding: 'async', src: thumbUrl(p, 600) });
    img.addEventListener('error', () => { if (!img.dataset.fb) { img.dataset.fb = '1'; img.src = fallbackThumbUrl(p, 600); } }, { once: false });
    const open = h('button', { class: 'ph-open', type: 'button', 'aria-label': t('ph.open', { name: p.name }) }, img);
    open.addEventListener('click', () => openViewer({ photos, index: i, onDownload: (ph, btn) => downloadOne(ph, btn) }));
    const dl = h('button', { class: 'ph-dl', type: 'button', title: t('ph.download'), 'aria-label': t('ph.downloadName', { name: p.name }) }, icon('download', 18));
    dl.addEventListener('click', () => downloadOne(p, dl));
    const ratio = p.width && p.height ? p.width / p.height : 1.5;
    g.append(h('figure', { class: 'ph-tile', style: { aspectRatio: String(ratio) } }, open,
      h('figcaption', { class: 'ph-cap' }, h('span', null, p.name), dl)));
  });
  return g;
}

async function boot() {
  wrap.replaceChildren(loadingState(t('ph.loading')));
  if (!/^[a-f0-9]{24,64}$/.test(key)) {
    wrap.replaceChildren(errorState(t('ph.noKey')));
    return;
  }
  try {
    const info = await api('deliveryGet', { k: key });
    document.title = `${t('ph.docTitle')} — ${info.clientName}`;
    const photos = await getPhotosDeep(info.folderId);
    if (!photos.length) {
      wrap.replaceChildren(header(info, photos), h('div', { class: 'note note-warn' }, icon('info', 18), h('span', null, t('ph.empty'))));
      return;
    }
    wrap.replaceChildren(header(info, photos), actions(info, photos), grid(photos));
  } catch (e) {
    const revoked = e instanceof ApiError && (e.code === 'REVOKED' || e.code === 'NOT_FOUND');
    wrap.replaceChildren(errorState(e, revoked ? null : boot),
      h('p', { class: 'ph-help' }, h('a', { href: 'contacts.html' }, t('ph.contact'))));
  }
}

boot();
