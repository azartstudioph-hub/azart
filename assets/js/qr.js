// QR-коди AZART: стильний код (SVG), компактна плитка, перегляд на весь екран
// з кнопками «Копіювати», «Сканувати», «Поділитися», «PDF», «PNG», і сканер камерою.
import qrcode from './vendor/qrcode-generator.js';
import { h, icon, copyText } from './util.js';
import { t } from './i18n.js';
import { toast } from './modal.js';
import { saveBlob } from './zip.js';

let seq = 0;

/** Матриця QR: n×n, dark(r, c). Рівень корекції Q — витримує логотип у центрі. */
export function qrMatrix(text, ecl = 'Q') {
  const q = qrcode(0, ecl);
  q.addData(String(text));
  q.make();
  return { n: q.getModuleCount(), dark: (r, c) => q.isDark(r, c) };
}

/** Прямокутник з окремим заокругленням кожного кута (SVG path). */
function roundRect(x, y, w, hh, tl, tr, br, bl) {
  return `M${x + tl} ${y}H${x + w - tr}${tr ? `A${tr} ${tr} 0 0 1 ${x + w} ${y + tr}` : ''}` +
    `V${y + hh - br}${br ? `A${br} ${br} 0 0 1 ${x + w - br} ${y + hh}` : ''}` +
    `H${x + bl}${bl ? `A${bl} ${bl} 0 0 1 ${x} ${y + hh - bl}` : ''}` +
    `V${y + tl}${tl ? `A${tl} ${tl} 0 0 1 ${x + tl} ${y}` : ''}Z`;
}

/**
 * SVG-розмітка коду: «рідкі» модулі із заокругленими зовнішніми кутами, м'які «очі»,
 * градієнт і монограма в центрі. Біле тло з полем навколо — щоб код читався всюди.
 */
export function qrSvg(text, { logo = true, title = '' } = {}) {
  const { n, dark } = qrMatrix(text);
  const id = 'qg' + (++seq) + Math.random().toString(36).slice(2, 6);
  const pad = 2.2;
  const size = n + pad * 2;
  const eye = (r, c) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  // місце під монограму: квадрат у центрі (≈ 16% ширини, непарний розмір)
  let L = logo ? Math.max(5, Math.round(n * 0.16)) : 0;
  if (L && L % 2 === 0) L += 1;
  const l0 = (n - L) / 2, l1 = l0 + L;
  const hole = (r, c) => L && r >= l0 - 0.5 && r < l1 + 0.5 && c >= l0 - 0.5 && c < l1 + 0.5;
  const on = (r, c) => r >= 0 && c >= 0 && r < n && c < n && dark(r, c) && !eye(r, c) && !hole(r, c);

  const R = 0.5, E = 0.02;   // радіус зовнішніх кутів; перекриття сусідів (без тонких швів)
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!on(r, c)) continue;
      const up = on(r - 1, c), dn = on(r + 1, c), lf = on(r, c - 1), rt = on(r, c + 1);
      const x = c - (lf ? E : 0), y = r - (up ? E : 0);
      const w = 1 + (lf ? E : 0) + (rt ? E : 0), hh = 1 + (up ? E : 0) + (dn ? E : 0);
      d += roundRect(x, y, w, hh, !up && !lf ? R : 0, !up && !rt ? R : 0, !dn && !rt ? R : 0, !dn && !lf ? R : 0);
    }
  }
  const eyes = [[0, 0], [0, n - 7], [n - 7, 0]].map(([r, c]) =>
    `<path fill-rule="evenodd" d="${roundRect(c, r, 7, 7, 2.3, 2.3, 2.3, 2.3)}${roundRect(c + 1, r + 1, 5, 5, 1.5, 1.5, 1.5, 1.5)}"/>` +
    `<path d="${roundRect(c + 2, r + 2, 3, 3, 1.05, 1.05, 1.05, 1.05)}"/>`).join('');
  const mono = L ? (() => {
    const m = L - 1.2, x = l0 + 0.6, y = l0 + 0.6;
    return `<rect x="${l0 - 0.3}" y="${l0 - 0.3}" width="${L + 0.6}" height="${L + 0.6}" rx="${L * 0.3}" fill="#fff"/>` +
      `<rect x="${x}" y="${y}" width="${m}" height="${m}" rx="${m * 0.28}" fill="url(#${id})"/>` +
      `<text x="${n / 2}" y="${n / 2 + m * 0.24}" text-anchor="middle" font-family="system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif" font-weight="800" font-size="${m * 0.68}" fill="#fff">A</text>`;
  })() : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${size} ${size}" role="img" aria-label="${esc(title || 'QR')}">` +
    `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${n}" y2="${n}">` +
    '<stop offset="0" stop-color="#14215a"/><stop offset=".55" stop-color="#2148c9"/><stop offset="1" stop-color="#4a2fc2"/></linearGradient></defs>' +
    `<rect x="${-pad}" y="${-pad}" width="${size}" height="${size}" rx="${size * 0.07}" fill="#fff"/>` +
    `<g fill="url(#${id})"><path d="${d}"/>${eyes}</g>${mono}</svg>`;
}

function esc(s) { return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }

function svgNode(text, opts) {
  const box = document.createElement('span');
  box.className = 'qr-svg';
  box.innerHTML = qrSvg(text, opts);
  return box;
}

/**
 * Компактна плитка з кодом. Натискання відкриває код на весь екран.
 * opts: { url, title, subtitle, file (назва файлів без розширення), label (підпис для читачів екрана) }
 */
export function qrTile(opts) {
  const btn = h('button', { class: 'qr-tile' + (opts.className ? ' ' + opts.className : ''), type: 'button', 'aria-label': opts.label || t('qr.open'), title: t('qr.open') },
    svgNode(opts.url, { title: opts.title }));
  btn.addEventListener('click', () => openQr(opts));
  return btn;
}

// ---------------------------------------------------------------------------
// Повноекранний перегляд
// ---------------------------------------------------------------------------

let current = null;

export function openQr(opts) {
  if (current) current.close();
  const prevFocus = document.activeElement;
  const closeBtn = h('button', { class: 'qr-ov-x', type: 'button', 'aria-label': t('common.close') }, icon('close', 22));
  const act = (name, ico, label, fn) => {
    const b = h('button', { class: 'qr-act qr-act-' + name, type: 'button' }, h('span', { class: 'qr-act-i' }, icon(ico, 21)), h('span', { class: 'qr-act-l' }, label));
    b.addEventListener('click', async () => {
      if (b.classList.contains('is-busy')) return;
      b.classList.add('is-busy');
      try { await fn(); } catch (e) { if (!e || e.name !== 'AbortError') toast(t('qr.failed'), 'error'); } finally { b.classList.remove('is-busy'); }
    });
    return b;
  };
  const card = h('div', { class: 'qr-ov-card' }, svgNode(opts.url, { title: opts.title }));
  const dialog = h('div', { class: 'qr-ov-in', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title || t('qr.title'), tabindex: '-1' },
    opts.title ? h('h2', { class: 'qr-ov-title' }, opts.title) : null,
    opts.subtitle ? h('p', { class: 'qr-ov-sub' }, opts.subtitle) : null,
    card,
    opts.hint ? h('p', { class: 'qr-ov-hint' }, opts.hint) : null,
    h('div', { class: 'qr-ov-acts' },
      act('copy', 'copy', t('qr.copy'), async () => { await copyText(opts.url); toast(t('qr.copied'), 'success'); }),
      // запис в історії переходить до сканера: «Назад» закриє вже сканер
      act('scan', 'scan', t('qr.scanShort'), async () => { const keep = pushed; close('handoff'); openScanner({ history: keep }); }),
      act('share', 'share', t('qr.share'), () => shareQr(opts)),
      act('pdf', 'file', 'PDF', () => downloadQr(opts, 'pdf')),
      act('png', 'image', 'PNG', () => downloadQr(opts, 'png'))));
  const ov = h('div', { class: 'qr-ov' }, closeBtn, dialog);

  let closed = false, pushed = false;
  // mode: undefined — закрили кнопкою; 'history' — «Назад»; 'handoff' — відкривається сканер
  function close(mode) {
    if (closed) return;
    closed = true;
    current = null;
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    ov.classList.remove('is-open');
    setTimeout(() => ov.remove(), 180);
    if (mode !== 'handoff') document.documentElement.classList.remove('qr-open');
    if (pushed && !mode) history.back();
    if (mode !== 'handoff' && prevFocus && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }
  function onPop() { close('history'); }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    const f = [closeBtn, ...dialog.querySelectorAll('button')];
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
  }
  closeBtn.addEventListener('click', () => close());
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  document.addEventListener('keydown', onKey, true);
  // «Назад» на телефоні закриває перегляд, а не сторінку
  try { history.pushState({ qr: 1 }, ''); pushed = true; window.addEventListener('popstate', onPop); } catch (e) { /* ignore */ }
  document.body.append(ov);
  document.documentElement.classList.add('qr-open');
  requestAnimationFrame(() => { ov.classList.add('is-open'); dialog.focus({ preventScroll: true }); });
  current = { close };
  return current;
}

// ---------------------------------------------------------------------------
// Картинка для завантаження (PNG) і друку (PDF, A5)
// ---------------------------------------------------------------------------

const PAGE_W = 1240, PAGE_H = 1754;   // A5 ≈ 212 dpi

function loadSvg(svg) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('svg'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
}

function wrapLines(ctx, text, maxW, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width <= maxW || !line) line = test;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const keep = lines.slice(0, maxLines);
    let last = keep[maxLines - 1];
    while (last && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
    keep[maxLines - 1] = last + '…';
    return keep;
  }
  return lines;
}

function rr(ctx, x, y, w, hh, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + hh, r);
  ctx.arcTo(x + w, y + hh, x, y + hh, r);
  ctx.arcTo(x, y + hh, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Аркуш A5: назва, підзаголовок, код у картці, підказка й адреса. */
export async function renderQrPage(opts) {
  const c = document.createElement('canvas');
  c.width = PAGE_W; c.height = PAGE_H;
  const ctx = c.getContext('2d');
  const font = (getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif');
  // тло: світле з м'якими кольоровими плямами
  ctx.fillStyle = '#f5f7ff';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  const blob = (x, y, r, color) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  };
  blob(140, 160, 720, 'rgba(76,120,255,0.20)');
  blob(1150, 1500, 820, 'rgba(120,80,240,0.16)');
  blob(1100, 260, 520, 'rgba(60,200,255,0.10)');

  let y = 150;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#2148c9';
  ctx.font = `800 40px ${font}`;
  ctx.fillText('A Z A R T', PAGE_W / 2, y);
  y += 120;
  ctx.fillStyle = '#12161c';
  ctx.font = `800 72px ${font}`;
  for (const line of wrapLines(ctx, opts.title || '', PAGE_W - 200, 2)) { ctx.fillText(line, PAGE_W / 2, y); y += 86; }
  if (opts.subtitle) {
    ctx.fillStyle = '#5a6272';
    ctx.font = `500 38px ${font}`;
    y += 4;
    for (const line of wrapLines(ctx, opts.subtitle, PAGE_W - 220, 2)) { ctx.fillText(line, PAGE_W / 2, y); y += 52; }
  }
  // картка з кодом
  const cardW = 860, cardX = (PAGE_W - cardW) / 2, cardY = Math.max(y + 40, 520);
  ctx.save();
  ctx.shadowColor = 'rgba(30,50,120,0.18)'; ctx.shadowBlur = 60; ctx.shadowOffsetY = 24;
  rr(ctx, cardX, cardY, cardW, cardW, 64);
  ctx.fillStyle = '#ffffff'; ctx.fill();
  ctx.restore();
  rr(ctx, cardX + 1, cardY + 1, cardW - 2, cardW - 2, 63);
  ctx.strokeStyle = 'rgba(33,72,201,0.12)'; ctx.lineWidth = 2; ctx.stroke();
  const img = await loadSvg(qrSvg(opts.url, { title: opts.title }));
  const q = cardW - 90;
  ctx.drawImage(img, cardX + 45, cardY + 45, q, q);

  y = cardY + cardW + 100;
  ctx.fillStyle = '#12161c';
  ctx.font = `600 40px ${font}`;
  for (const line of wrapLines(ctx, opts.hint || t('qr.pageHint'), PAGE_W - 220, 2)) { ctx.fillText(line, PAGE_W / 2, y); y += 54; }
  ctx.fillStyle = '#7a8291';
  ctx.font = `400 28px ${font}`;
  const short = String(opts.url).replace(/^https?:\/\//, '');
  ctx.fillText(short.length > 64 ? short.slice(0, 63) + '…' : short, PAGE_W / 2, Math.min(y + 30, PAGE_H - 70));
  return c;
}

const toBlob = (canvas, type, q) => new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('blob'))), type, q));

export async function qrPngBlob(opts) { return toBlob(await renderQrPage(opts), 'image/png'); }

/** PDF A5 з картинкою сторінки (без стиснення з втратами, якщо браузер уміє deflate). */
export async function qrPdfBlob(opts) {
  const canvas = await renderQrPage(opts);
  const W = 419.53, H = 595.28;   // A5 у пунктах
  let image, filter;
  if (typeof CompressionStream === 'function') {
    const rgba = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const rgb = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
    const stream = new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'));
    image = new Uint8Array(await new Response(stream).arrayBuffer());
    filter = '/FlateDecode';
  } else {
    image = new Uint8Array(await (await toBlob(canvas, 'image/jpeg', 0.95)).arrayBuffer());
    filter = '/DCTDecode';
  }
  return pdfWithImage(image, filter, canvas.width, canvas.height, W, H);
}

function pdfWithImage(image, filter, iw, ih, W, H) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let len = 0;
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
  obj(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
  obj(4, () => {
    push(`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter} /Length ${image.length} >>\nstream\n`);
    push(image);
    push('\nendstream');
  });
  obj(5, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  const xref = len;
  let table = 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i++) table += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  push(table + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

function fileName(opts, ext) {
  const base = String(opts.file || opts.title || 'qr').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'qr';
  return `${base}.${ext}`;
}

async function downloadQr(opts, kind) {
  const blob = kind === 'pdf' ? await qrPdfBlob(opts) : await qrPngBlob(opts);
  saveBlob(blob, fileName(opts, kind));
}

async function shareQr(opts) {
  const text = [opts.title, opts.subtitle].filter(Boolean).join(' — ');
  if (navigator.share) {
    try {
      const file = new File([await qrPngBlob(opts)], fileName(opts, 'png'), { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: opts.title || 'AZART', text: text ? `${text}\n${opts.url}` : opts.url });
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    try { await navigator.share({ title: opts.title || 'AZART', text, url: opts.url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  await copyText(opts.url);
  toast(t('qr.sharedCopy'), 'success');
}

// ---------------------------------------------------------------------------
// Сканер: камера (BarcodeDetector або jsQR) чи фото з галереї
// ---------------------------------------------------------------------------

let jsqrPromise = null;
const loadJsQR = () => (jsqrPromise = jsqrPromise || import('./vendor/jsqr.js').then((m) => m.default));

async function makeDecoder() {
  if ('BarcodeDetector' in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (formats.includes('qr_code')) {
        const det = new window.BarcodeDetector({ formats: ['qr_code'] });
        return async (source) => { const r = await det.detect(source); return r.length ? r[0].rawValue : ''; };
      }
    } catch (e) { /* далі jsQR */ }
  }
  const jsQR = await loadJsQR();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return async (source) => {
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    if (!sw || !sh) return '';
    const k = Math.min(1, 900 / Math.max(sw, sh));
    canvas.width = Math.round(sw * k); canvas.height = Math.round(sh * k);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
    return r ? r.data : '';
  };
}

/** Адреса цього ж сайту — відкриваємо одразу. */
export function siteLink(text) {
  try {
    const u = new URL(String(text).trim());
    const base = location.pathname.replace(/[^/]*$/, '');
    return u.origin === location.origin && u.pathname.startsWith(base) ? u.href : '';
  } catch (e) { return ''; }
}

export function openScanner({ history: inherited = false } = {}) {
  const prevFocus = document.activeElement;
  const video = h('video', { class: 'qr-scan-video', playsinline: true, muted: true, autoplay: true });
  video.muted = true;
  const closeBtn = h('button', { class: 'qr-ov-x', type: 'button', 'aria-label': t('common.close') }, icon('close', 22));
  const status = h('p', { class: 'qr-scan-hint', role: 'status' }, t('qr.scanHint'));
  const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const pick = h('button', { class: 'qr-act', type: 'button' }, h('span', { class: 'qr-act-i' }, icon('image', 21)), h('span', { class: 'qr-act-l' }, t('qr.fromPhoto')));
  const result = h('div', { class: 'qr-scan-result', hidden: true });
  const frame = h('div', { class: 'qr-scan-frame' }, h('i'), h('i'), h('i'), h('i'));
  const ov = h('div', { class: 'qr-ov qr-scan', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('qr.scanTitle') },
    video, frame, closeBtn,
    h('div', { class: 'qr-scan-bottom' }, status, h('div', { class: 'qr-ov-acts' }, pick), fileInput, result));

  let stream = null, raf = 0, closed = false, busy = false, decode = null, last = 0, pushed = false;

  function stop() {
    cancelAnimationFrame(raf);
    if (stream) stream.getTracks().forEach((tr) => tr.stop());
    stream = null;
  }
  function close(fromHistory) {
    if (closed) return;
    closed = true;
    stop();
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    ov.classList.remove('is-open');
    setTimeout(() => ov.remove(), 180);
    document.documentElement.classList.remove('qr-open');
    if (pushed && !fromHistory) history.back();
    if (prevFocus && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
  }
  function onPop() { close(true); }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

  function found(text) {
    stop();
    if (navigator.vibrate) { try { navigator.vibrate(40); } catch (e) { /* ignore */ } }
    const link = siteLink(text);
    if (link) {
      status.textContent = t('qr.opening');
      closed = true;                    // не повертаємося в історії — одразу переходимо
      location.href = link;
      return;
    }
    const isUrl = /^https?:\/\//i.test(String(text).trim());
    const again = h('button', { class: 'btn btn-ghost', type: 'button' }, t('qr.again'));
    again.addEventListener('click', () => { result.hidden = true; start(); });
    const copy = h('button', { class: 'btn btn-ghost', type: 'button' }, icon('copy', 16), h('span', null, t('qr.copy')));
    copy.addEventListener('click', async () => { await copyText(text); toast(t('qr.copied'), 'success'); });
    result.replaceChildren(
      h('p', { class: 'qr-scan-text' }, text),
      h('div', { class: 'qr-scan-btns' },
        isUrl ? h('a', { class: 'btn btn-primary', href: text, target: '_blank', rel: 'noopener noreferrer' }, icon('external', 16), h('span', null, t('qr.openLink'))) : null,
        copy, again));
    result.hidden = false;
    status.textContent = t('qr.foundOther');
  }

  async function tick(ts) {
    if (closed || !stream) return;
    raf = requestAnimationFrame(tick);
    if (busy || ts - last < 160 || video.readyState < 2) return;
    last = ts; busy = true;
    try { const text = await decode(video); if (text && !closed) found(text); } catch (e) { /* наступний кадр */ } finally { busy = false; }
  }

  async function start() {
    status.textContent = t('qr.scanHint');
    ov.classList.remove('no-camera');
    try {
      decode = decode || await makeDecoder();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('nocam'), { name: 'NotFoundError' });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (closed) { stop(); return; }
      video.srcObject = stream;
      await video.play().catch(() => {});
      raf = requestAnimationFrame(tick);
    } catch (e) {
      ov.classList.add('no-camera');
      status.textContent = e && e.name === 'NotAllowedError' ? t('qr.camDenied') : t('qr.noCamera');
    }
  }

  pick.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    try {
      decode = decode || await makeDecoder();
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i); i.onerror = reject;
        i.src = URL.createObjectURL(f);
      });
      const text = await decode(img);
      URL.revokeObjectURL(img.src);
      if (text) found(text); else status.textContent = t('qr.notFound');
    } catch (e) { status.textContent = t('qr.notFound'); }
  });
  closeBtn.addEventListener('click', () => close());
  document.addEventListener('keydown', onKey, true);
  if (inherited) { pushed = true; window.addEventListener('popstate', onPop); }
  else { try { history.pushState({ qrScan: 1 }, ''); pushed = true; window.addEventListener('popstate', onPop); } catch (e) { /* ignore */ } }
  document.body.append(ov);
  document.documentElement.classList.add('qr-open');
  requestAnimationFrame(() => { ov.classList.add('is-open'); closeBtn.focus({ preventScroll: true }); });
  start();
  return { close };
}

/** Кнопка «Сканувати QR». */
export function scanButton(cls = 'btn btn-ghost') {
  const b = h('button', { class: cls + ' qr-scan-btn', type: 'button' }, icon('scan', 18), h('span', null, t('qr.scan')));
  b.addEventListener('click', () => openScanner());
  return b;
}
