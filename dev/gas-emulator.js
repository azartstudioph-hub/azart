'use strict';
/**
 * Мінімальний емулятор Google Apps Script для локальних тестів і dev-сервера.
 * Завантажує backend/*.gs у vm-контекст і підставляє фейкові сервіси:
 * SpreadsheetApp, PropertiesService, CacheService, LockService, Utilities,
 * ContentService, DriveApp, UrlFetchApp, MailApp. Поведінка таблиці наближена до реальної:
 *  - у звичайних клітинках рядки на кшталт "0950000001" або "2026-10-30" стають
 *    числом/датою (як при ручному введенні), а у клітинках з форматом "@" — лишаються текстом;
 *  - вихід за межі аркуша кидає виняток.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function toSigned(buf) { return Array.from(buf, (b) => (b > 127 ? b - 256 : b)); }
function toBuf(input) {
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  return Buffer.from(input.map((b) => (b + 256) % 256));
}

function fmtDate(date, tz, pattern) {
  const parts = {};
  new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
  // u — день тижня (1 = понеділок), Z — зсув часового поясу (+0200)
  const wd = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short' }).format(date);
  const u = String(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd) + 1);
  let Z = '+0000';
  if (tz !== 'UTC') {
    const off = (new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(date).find((x) => x.type === 'timeZoneName') || {}).value || 'GMT';
    const m = /GMT([+-])(\d{2}):?(\d{2})/.exec(off);
    Z = m ? m[1] + m[2] + m[3] : '+0000';
  }
  const map = { yyyy: parts.year, MM: parts.month, dd: parts.day, HH: parts.hour, mm: parts.minute, ss: parts.second, u, Z };
  let out = '';
  for (let i = 0; i < pattern.length;) {
    if (pattern[i] === "'") {
      const j = pattern.indexOf("'", i + 1);
      out += pattern.slice(i + 1, j);
      i = j + 1;
      continue;
    }
    const tok = Object.keys(map).find((t) => pattern.startsWith(t, i));
    if (tok) { out += map[tok]; i += tok.length; } else { out += pattern[i]; i++; }
  }
  return out;
}

class Range {
  constructor(sheet, r, c, nr, nc) {
    if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
    if (r + nr - 1 > sheet.maxRows || c + nc - 1 > sheet.maxCols) {
      throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
    }
    Object.assign(this, { sheet, r, c, nr, nc });
  }
  getValues() {
    this.sheet.calls++;                       // скільки разів читали аркуш (перевірка кешу читань)
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sheet.get(this.r + i, this.c + j));
      out.push(row);
    }
    return out;
  }
  setValues(values) {
    if (values.length !== this.nr || values.some((row) => row.length !== this.nc)) {
      throw new Error('The number of rows/columns in the data does not match the number in the range.');
    }
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.set(this.r + i, this.c + j, values[i][j]);
    return this;
  }
  setFontWeight() { return this; }
  setNumberFormat(f) {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.setFormat(this.r + i, this.c + j, f);
    return this;
  }
  clearContent() {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sheet.cells.delete(this.sheet.k(this.r + i, this.c + j));
    return this;
  }
}

class Sheet {
  constructor(ss, name) {
    this.ss = ss; this.name = name; this.cells = new Map(); this.formats = new Map();
    this.maxRows = 1000; this.maxCols = 26; this.calls = 0;
  }
  k(r, c) { return r + ':' + c; }
  get(r, c) { const v = this.cells.get(this.k(r, c)); return v === undefined ? '' : v; }
  setFormat(r, c, f) { this.formats.set(this.k(r, c), f); }
  set(r, c, v) {
    const fmt = this.formats.get(this.k(r, c));
    if (typeof v === 'string' && fmt !== '@') {
      if (/^[+-]?\d+(\.\d+)?$/.test(v)) v = Number(v);              // "0950000001" -> 950000001
      else if (/^(true|false)$/i.test(v)) v = v.toLowerCase() === 'true';
      else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) v = new Date(v + 'T00:00:00Z'); // дата
      else if (v.startsWith('=')) v = '#ERROR!';
    }
    if (v === '' || v === null || v === undefined) this.cells.delete(this.k(r, c));
    else this.cells.set(this.k(r, c), v);
  }
  getName() { return this.name; }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
  getLastRow() { let m = 0; for (const key of this.cells.keys()) m = Math.max(m, +key.split(':')[0]); return m; }
  getLastColumn() { let m = 0; for (const key of this.cells.keys()) m = Math.max(m, +key.split(':')[1]); return m; }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  insertRowsAfter(after, n) { this.maxRows += n; }
  insertColumnsAfter(after, n) { this.maxCols += n; }
  /** Зсуває клітинки (r/c ≥ from+n) на n назад по рядках чи колонках; самі видалені — зникають. */
  shift(axis, from, n) {
    const move = (map) => {
      const out = new Map();
      for (const [key, v] of map) {
        const [r, c] = key.split(':').map(Number);
        const x = axis === 'r' ? r : c;
        if (x >= from && x < from + n) continue;
        const nx = x >= from + n ? x - n : x;
        out.set(axis === 'r' ? this.k(nx, c) : this.k(r, nx), v);
      }
      return out;
    };
    this.cells = move(this.cells); this.formats = move(this.formats);
  }
  deleteRows(start, n) {
    if (start < 1 || n < 1 || start + n - 1 > this.maxRows || n >= this.maxRows) throw new Error('Those rows are out of bounds.');
    this.shift('r', start, n); this.maxRows -= n;
  }
  deleteColumns(start, n) {
    if (start < 1 || n < 1 || start + n - 1 > this.maxCols || n >= this.maxCols) throw new Error('Those columns are out of bounds.');
    this.shift('c', start, n); this.maxCols -= n;
  }
  setFrozenRows() {}
}

class Spreadsheet {
  constructor(id, name) { this.id = id; this.name = name; this.sheets = [new Sheet(this, 'Sheet1')]; }
  getId() { return this.id; }
  getName() { return this.name; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n) {
    if (this.getSheetByName(n)) throw new Error('Sheet with this name already exists');
    const s = new Sheet(this, n); this.sheets.push(s); return s;
  }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
}

const TOKENINFO = 'https://oauth2.googleapis.com/tokeninfo?id_token=';

/** Імітація «входу через Google» для розробки: credential = 'dev.' + base64url(JSON {email, aud, ...}). */
function devCredential(email, aud = 'dev-client-id', extra = {}) {
  const body = { email, aud, email_verified: 'true', iss: 'accounts.google.com', ...extra };
  return 'dev.' + Buffer.from(JSON.stringify(body)).toString('base64url');
}

/** Відповідь як у https://oauth2.googleapis.com/tokeninfo: 200 з вмістом токена або 400. */
function devTokenInfo(credential, now) {
  const reply = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });
  if (!credential.startsWith('dev.')) return reply(400, { error: 'invalid_token' });
  try {
    const t = JSON.parse(Buffer.from(credential.slice(4), 'base64url').toString('utf8'));
    return reply(200, { exp: String(Math.floor(now / 1000) + 3600), ...t });
  } catch (e) { return reply(400, { error: 'invalid_token' }); }
}

function createGas(opts = {}) {
  const dir = opts.dir || path.join(__dirname, '..', 'backend');
  const clock = { t: opts.now || Date.now() };
  // DEV_PASSWORD_LOGIN: у емуляторі дозволено вхід за паролем (для тестів); на сервері його немає.
  const props = Object.assign({ DEV_PASSWORD_LOGIN: '1' }, opts.props || {});
  const owner = opts.owner || 'azartstudioph@gmail.com';
  const cache = new Map();
  const spreadsheets = new Map();
  const driveFiles = new Map();
  const logs = [];
  const mails = [];   // листи, «надіслані» через MailApp (у dev-сервері видно на /__dev/mail)
  let lockHeld = false;
  const stats = { sheetCalls: 0 };

  const FakeDate = class extends Date {
    constructor(...a) { if (a.length === 0) super(clock.t); else super(...a); }
    static now() { return clock.t; }
  };

  function newSs(name) {
    const id = 'sheet_' + crypto.randomBytes(6).toString('hex');
    const ss = new Spreadsheet(id, name); spreadsheets.set(id, ss); return ss;
  }
  let activeSs = opts.bound === false ? null : newSs('AZART test');

  const Utilities = {
    getUuid: () => crypto.randomUUID(),
    sleep: () => {},
    formatDate: (d, tz, p) => fmtDate(d, tz === 'UTC' ? 'UTC' : tz, p),
    computeHmacSha256Signature: (v, k) => toSigned(crypto.createHmac('sha256', toBuf(k)).update(toBuf(v)).digest()),
    base64Encode: (v) => toBuf(v).toString('base64'),
    base64Decode: (s) => { if (/[^A-Za-z0-9+/=\s]/.test(s)) throw new Error('Invalid base64'); return toSigned(Buffer.from(s, 'base64')); },
    base64EncodeWebSafe: (v) => toBuf(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    base64DecodeWebSafe: (s) => toSigned(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
    newBlob: (data, mime, name) => {
      const bytes = typeof data === 'string' ? toSigned(Buffer.from(data)) : data;
      return { getBytes: () => bytes, getDataAsString: () => toBuf(bytes).toString('utf8'), getContentType: () => mime, getName: () => name };
    },
    Charset: { UTF_8: 'UTF_8' },
    DigestAlgorithm: { SHA_1: 'sha1', SHA_256: 'sha256', MD5: 'md5' },
    computeDigest: (alg, v) => toSigned(crypto.createHash(alg).update(toBuf(v)).digest())
  };

  const store = (map) => ({
    get: (k) => { const e = map.get(k); if (!e) return null; if (e.exp && e.exp < clock.t) { map.delete(k); return null; } return e.v; },
    put: (k, v, sec) => { map.set(k, { v: String(v), exp: sec ? clock.t + sec * 1000 : 0 }); },
    remove: (k) => { map.delete(k); }
  });

  const triggers = [];
  // DriveApp поверх імітації Google Диска (dev/mock-drive.js), якщо її передано як opts.driveNodes
  const NODE_FOLDER = 'application/vnd.google-apps.folder';
  const iter = (arr) => { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; };
  function nodeItem(n) {
    const kids = (folder) => [...opts.driveNodes.values()].filter((x) => x.parent === n.id && (x.mimeType === NODE_FOLDER) === folder).map(nodeItem);
    return {
      getId: () => n.id, getName: () => n.name, getMimeType: () => n.mimeType, isTrashed: () => false,
      getFolders: () => iter(kids(true)), getFiles: () => iter(kids(false)),
      getSharingAccess: () => (n.shared ? 'ANYONE_WITH_LINK' : 'PRIVATE'),
      setSharing: (access) => { n.shared = access === 'ANYONE_WITH_LINK' || access === 'ANYONE'; }
    };
  }

  function urlFetch(url, o) {
    if (url.startsWith(TOKENINFO)) return devTokenInfo(decodeURIComponent(url.slice(TOKENINFO.length)), clock.t);
    return opts.fetch ? opts.fetch(url, o || {}) : (() => { throw new Error('UrlFetchApp not stubbed: ' + url); })();
  }

  const sandbox = {
    console: { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push('ERR ' + a.join(' ')), warn: (...a) => logs.push('WARN ' + a.join(' ')) },
    Date: FakeDate,
    Utilities,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => activeSs,
      flush: () => {},                          // імітація пише одразу
      openById: (id) => { const s = spreadsheets.get(id); if (!s) throw new Error('No spreadsheet ' + id); return s; },
      create: (n) => newSs(n)
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); }
      })
    },
    CacheService: { getScriptCache: () => store(cache) },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { if (lockHeld) return false; lockHeld = true; return true; },
        releaseLock: () => { lockHeld = false; }
      })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (s) => { const o = { getContent: () => s, getMimeType: () => o.mt, setMimeType(m) { o.mt = m; return o; } }; return o; }
    },
    DriveApp: {
      Access: { ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', ANYONE: 'ANYONE', PRIVATE: 'PRIVATE' }, Permission: { VIEW: 'VIEW', NONE: 'NONE' },
      createFolder: (name) => {
        const id = 'folder_' + crypto.randomBytes(5).toString('hex');
        const f = { id, name, getId: () => id, getName: () => name, getUrl: () => 'https://drive.google.com/drive/folders/' + id, setSharing() {},
          createFile: (blob) => {
            const fid = 'file_' + crypto.randomBytes(5).toString('hex');
            const file = { id: fid, blob, trashed: false, getId: () => fid, setSharing() {}, setTrashed(v) { file.trashed = v; } };
            driveFiles.set(fid, file); return file;
          } };
        driveFiles.set(id, f); return f;
      },
      getFolderById: (id) => {
        const f = driveFiles.get(id);
        if (f && f.createFile) return f;
        const n = opts.driveNodes && opts.driveNodes.get(id);
        if (n && n.mimeType === NODE_FOLDER) return nodeItem(n);
        throw new Error('No folder ' + id);
      },
      getFileById: (id) => {
        const f = driveFiles.get(id);
        if (f) return f;
        const n = opts.driveNodes && opts.driveNodes.get(id);
        if (n) return nodeItem(n);
        throw new Error('No file ' + id);
      }
    },
    ScriptApp: {
      getOAuthToken: () => 'dev-oauth-token',
      getService: () => ({ getUrl: () => opts.serviceUrl || 'https://script.google.com/macros/s/DEV/exec' }),
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: (fn) => {
        const spec = { fn };
        const b = {
          timeBased: () => b, everyDays: (n) => { spec.everyDays = n; return b; }, atHour: (h) => { spec.atHour = h; return b; },
          everyMinutes: (n) => { spec.everyMinutes = n; return b; }, everyHours: (n) => { spec.everyHours = n; return b; },
          inTimezone: (tz) => { spec.tz = tz; return b; }, nearMinute: () => b, after: (ms) => { spec.after = ms; return b; },
          create: () => { const t = { spec, getHandlerFunction: () => fn, getUniqueId: () => String(triggers.length) }; triggers.push(t); return t; }
        };
        return b;
      }
    },
    Session: { getEffectiveUser: () => ({ getEmail: () => owner }) },
    MailApp: {
      sendEmail: (m) => { if (opts.mailFails) throw new Error('Service invoked too many times for one day: email.'); mails.push(Object.assign({ at: clock.t }, m)); if (opts.onMail) opts.onMail(m); },
      getRemainingDailyQuota: () => 100 - mails.length
    },
    UrlFetchApp: {
      fetch: (url, o) => urlFetch(url, o),
      fetchAll: (reqs) => reqs.map((r) => urlFetch(r.url, r))
    }
  };
  const ctx = vm.createContext(sandbox);

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.gs')).sort();
  files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f }));

  /** Запит у форматі форми (як надсилає LiqPay): { data, signature }. Повертає текст відповіді. */
  function postForm(fields) {
    const contents = Object.entries(fields).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
    return ctx.doPost({ postData: { contents, type: 'application/x-www-form-urlencoded' }, parameter: { ...fields } }).getContent();
  }

  function post(body) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    const out = ctx.doPost({ postData: { contents: raw, type: 'text/plain' } });
    return JSON.parse(out.getContent());
  }

  return {
    ctx, props, logs, mails, clock, spreadsheets, driveFiles, post, postForm, stats, triggers,
    get ss() { return activeSs; },
    advance: (ms) => { clock.t += ms; },
    run: (name, ...args) => ctx[name](...args),
    get: () => JSON.parse(ctx.doGet({}).getContent()),
    /** Знімок усіх таблиць для збереження між перезапусками dev-сервера */
    snapshot() {
      const out = { props: Object.assign({}, props), sheets: {} };
      for (const [id, ss] of spreadsheets) {
        out.sheets[id] = { name: ss.name, tabs: ss.sheets.map((s) => ({ name: s.name, maxRows: s.maxRows, maxCols: s.maxCols,
          cells: [...s.cells.entries()].map(([k, v]) => [k, v instanceof Date ? { $d: v.toISOString() } : v]),
          formats: [...s.formats.entries()] })) };
      }
      return out;
    }
  };
}

module.exports = { devCredential, createGas };
