// Small i18n layer for the human-facing UI (board viewer, admin panel, version preview).
// Dictionaries are i18n/<code>.json, one per language with identical keys. zh-TW is the
// reference; a key missing from the current language falls back to en, then zh-TW.
// Agent-authored board content is never translated.
//
// Keys are dotted paths (area.thing.detail). A value is a string with {name} placeholders,
// or - where the wording depends on a count - an object of CLDR plural forms
// ({ one, few, many, other }) chosen by the {n} variable. Keys ending in "Html" hold markup
// and are inserted as HTML; every other value is plain text.

export const LANGS = [
  { code: 'zh-TW', name: '繁體中文' },
  { code: 'en', name: 'English' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'zh-CN', name: '简体中文' },
  { code: 'de', name: 'Deutsch' },
  { code: 'fr', name: 'Français' },
  { code: 'es', name: 'Español' },
  { code: 'it', name: 'Italiano' },
  { code: 'pl', name: 'Polski' },
  { code: 'cs', name: 'Čeština' },
  { code: 'he', name: 'עברית' },
  { code: 'ar', name: 'العربية' },
];
// Languages written right to left: the pages switch to dir="rtl" and the layout mirrors.
export const RTL = new Set(['he', 'ar']);
export const isRtl = () => RTL.has(cur);

const REF = 'zh-TW';
const CHAIN = ['en', REF]; // fallback order after the current language
const CODES = LANGS.map((l) => l.code);
const HTML_LANG = { 'zh-TW': 'zh-Hant-TW', 'zh-CN': 'zh-Hans-CN' };
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const inBrowser = typeof document !== 'undefined';
// The chalk font (LXGW WenKai TC) draws 、。，： in the middle of the line, the Taiwanese way.
// Japanese and Simplified Chinese put them low on the baseline, so for those two languages
// just these marks come from a system font: [local fonts, unicode-range].
const PUNCT = {
  ja: [['Yu Gothic UI Regular', 'Yu Gothic Regular', 'Meiryo', 'HiraginoSans-W3', 'Noto Sans CJK JP Regular', 'Noto Sans JP'], 'U+3001-3002, U+FF0C, U+FF0E'],
  'zh-CN': [['Microsoft YaHei UI', 'Microsoft YaHei', 'PingFangSC-Regular', 'Noto Sans CJK SC Regular', 'Noto Sans SC'], 'U+3001-3002, U+FF01, U+FF0C, U+FF1A-FF1B, U+FF1F'],
};

const dicts = {}; // code -> dictionary
const loading = {}; // code -> promise
const listeners = new Set();
const plurals = {};
const fmts = new Map();
let pref = 'auto';
let cur = REF;
let applied = false; // the static markup has been translated once
let seq = 0;

// One BCP 47 tag (a navigator.languages entry) -> a supported code, or null.
export function matchLang(tag) {
  const parts = String(tag || '').toLowerCase().replace(/_/g, '-').split('-');
  if (!parts[0]) return null;
  if (parts[0] === 'iw') return 'he'; // the old code for Hebrew, still sent by some systems
  if (parts[0] === 'zh') {
    if (parts.includes('hans')) return 'zh-CN';
    if (parts.includes('hant')) return 'zh-TW';
    return parts.includes('cn') || parts.includes('sg') ? 'zh-CN' : 'zh-TW';
  }
  return CODES.find((c) => c.toLowerCase() === parts[0]) || null;
}

const browserLangs = () => (typeof navigator === 'undefined' ? []
  : navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]);

// The setting ('auto' or a code) -> the language to show. 'auto' takes the first browser
// language we have, else zh-TW.
export function resolveLang(setting, candidates = browserLangs()) {
  if (CODES.includes(setting)) return setting;
  for (const tag of candidates) { const c = matchLang(tag); if (c) return c; }
  return REF;
}

function load(code) {
  if (!loading[code]) {
    loading[code] = fetch(`/i18n/${code}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
      .then((d) => { dicts[code] = d; });
  }
  return loading[code];
}

export const lang = () => cur;
export const langSetting = () => pref;
// fn(code) runs after the language changed (static data-i18n markup is already updated by then).
export function onLangChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Switch to a setting ('auto' or a code). Resolves true when the shown language changed.
export async function setLang(setting = 'auto') {
  const my = ++seq;
  const next = resolveLang(setting);
  await Promise.all([next, ...CHAIN].map(load));
  if (my !== seq) return false; // a newer call won
  pref = setting === 'auto' || CODES.includes(setting) ? setting : 'auto';
  const changed = next !== cur;
  if (!changed && applied) return false; // nothing to do: leave the page as the app drew it
  cur = next;
  applied = true;
  fmts.clear();
  if (inBrowser) {
    document.documentElement.lang = HTML_LANG[cur] || cur;
    document.documentElement.dir = RTL.has(cur) ? 'rtl' : 'ltr';
    try { localStorage.setItem('hb.lang', cur); } catch {}
    punctuation();
    applyDom();
    document.documentElement.classList.remove('i18n-wait');
    if (window.desktop && window.desktop.setLang) window.desktop.setLang(cur); // tray menu follows
  }
  if (changed) for (const fn of listeners) fn(cur);
  return changed;
}

// Extra faces of the chalk font for the PUNCT marks. They come after the stylesheet's own
// faces, so they win for exactly those characters, whatever font stack a theme uses.
function punctuation() {
  const p = PUNCT[cur];
  let el = document.getElementById('i18n-punct');
  if (!p) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('style'); el.id = 'i18n-punct'; document.head.appendChild(el); }
  el.textContent = `@font-face { font-family: 'LXGW WenKai TC'; font-weight: 1 1000; src: ${p[0].map((n) => `local('${n}')`).join(', ')}; unicode-range: ${p[1]}; }`;
}

// Re-read the language setting from the server and apply it.
export async function syncLang() {
  let setting = pref;
  try {
    // From the public board list, so windows without the user's key (view only) follow it too.
    const r = await fetch('/api/boards');
    setting = (await r.json()).language || 'auto';
  } catch {}
  return setLang(setting);
}

const pluralOf = (code, n) => (plurals[code] || (plurals[code] = new Intl.PluralRules(code))).select(Number(n) || 0);

export function has(key) { return [cur, ...CHAIN].some((c) => dicts[c] && dicts[c][key] !== undefined); }

export function t(key, vars) {
  for (const c of [cur, ...CHAIN]) {
    let v = dicts[c] && dicts[c][key];
    if (v === undefined) continue;
    if (typeof v === 'object') v = v[pluralOf(c, vars && vars.n)] ?? v.other ?? '';
    return vars ? v.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m)) : v;
  }
  return key;
}

// Static markup: data-i18n (text), data-i18n-html (markup), data-i18n-<attr> for title,
// placeholder, aria-label and alt.
export function applyDom(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const a of ATTRS) {
    for (const el of root.querySelectorAll(`[data-i18n-${a}]`)) el.setAttribute(a, t(el.getAttribute(`data-i18n-${a}`)));
  }
}

// Message for a failed API call: the server's error code translated when we know it,
// else the server's own (English) text.
export function apiError(data, status) {
  const key = data && data.code ? `error.${data.code}` : '';
  if (key && has(key)) return t(key, data.params || {});
  return (data && data.error) || `HTTP ${status}`;
}

// ---------- dates, times, numbers (Intl) ----------
// Intl gets the browser's own variant of the shown language when it has one (en-GB, de-AT, zh-HK).
const locale = () => browserLangs().find((tag) => matchLang(tag) === cur) || cur;
const fmt = (name, make) => { if (!fmts.has(name)) fmts.set(name, make(locale())); return fmts.get(name); };

export function fmtDateTime(d) {
  return fmt('dt', (l) => new Intl.DateTimeFormat(l, { dateStyle: 'medium', timeStyle: 'medium' })).format(new Date(d));
}

// Compact 24-hour clock time for message and response stamps.
export function fmtClock(d) {
  if (!d) return '';
  return fmt('clock', (l) => new Intl.DateTimeFormat(l, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })).format(new Date(d));
}

export function relTime(iso) {
  if (!iso) return '—';
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 45) return t('time.justNow');
  const rtf = fmt('rel', (l) => new Intl.RelativeTimeFormat(l, { numeric: 'always' }));
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

// "3 days, 2 hours" - the two largest units of a duration in seconds.
export function fmtDuration(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const unit = (n, u) => fmt(`unit-${u}`, (l) => new Intl.NumberFormat(l, { style: 'unit', unit: u, unitDisplay: 'long' })).format(n);
  const parts = d ? [unit(d, 'day'), unit(h, 'hour')] : h ? [unit(h, 'hour'), unit(m, 'minute')] : [unit(m, 'minute')];
  return fmt('units', (l) => new Intl.ListFormat(l, { style: 'short', type: 'unit' })).format(parts);
}

export function fmtBytes(n) {
  const num = (v) => fmt('dec1', (l) => new Intl.NumberFormat(l, { minimumFractionDigits: 1, maximumFractionDigits: 1 })).format(v);
  return n < 1024 ? `${n} B` : n < 1048576 ? `${num(n / 1024)} KB` : `${num(n / 1048576)} MB`;
}

// Browser start-up. Modules importing this one wait here, so t() is ready when they first run.
if (inBrowser) {
  let cached = null;
  try { cached = localStorage.getItem('hb.lang'); } catch {}
  [cached, ...CHAIN].filter((c) => CODES.includes(c)).forEach(load); // warm up alongside the settings request
  await syncLang();
}
