'use strict';
// Main-process strings (tray menu, dialogs). Uses the same dictionaries as the UI
// (public/i18n/<code>.json, keys desktop.*) and the same rules as public/i18n.js:
// 'auto' takes the first system language we have, else zh-TW; a missing key falls back
// to en, then zh-TW.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'public', 'i18n');
const REF = 'zh-TW';
const CODES = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
const dicts = {};
let cur = REF;

function dict(code) {
  if (!dicts[code]) {
    try { dicts[code] = JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8')); } catch { dicts[code] = {}; }
  }
  return dicts[code];
}

// One BCP 47 tag -> a supported code, or null (keep in step with matchLang in public/i18n.js).
function matchLang(tag) {
  const parts = String(tag || '').toLowerCase().replace(/_/g, '-').split('-');
  if (!parts[0]) return null;
  if (parts[0] === 'iw') return 'he';
  if (parts[0] === 'zh') {
    if (parts.includes('hans')) return 'zh-CN';
    if (parts.includes('hant')) return 'zh-TW';
    return parts.includes('cn') || parts.includes('sg') ? 'zh-CN' : 'zh-TW';
  }
  return CODES.find((c) => c.toLowerCase() === parts[0]) || null;
}

function resolveLang(setting, candidates = []) {
  if (CODES.includes(setting)) return setting;
  for (const tag of candidates) { const c = matchLang(tag); if (c) return c; }
  return REF;
}

// Switch language; true when it changed. Unknown codes are ignored.
function setLang(code) {
  if (!CODES.includes(code) || code === cur) return false;
  cur = code;
  return true;
}

function t(key, vars) {
  for (const c of [cur, 'en', REF]) {
    const v = dict(c)[key];
    if (typeof v !== 'string') continue;
    return vars ? v.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m)) : v;
  }
  return key;
}

module.exports = { t, setLang, resolveLang, matchLang, lang: () => cur };
