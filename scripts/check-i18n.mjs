// Check the UI dictionaries in public/i18n/ against the zh-TW reference and the source code.
// Usage: node scripts/check-i18n.mjs            every language + source usage (exit 1 on any error)
//        node scripts/check-i18n.mjs ja de      only these dictionaries (handy while translating)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'public', 'i18n');
const require = createRequire(import.meta.url);
const REF = 'zh-TW';
const only = process.argv.slice(2);
const errors = [];
const err = (where, msg) => errors.push(`${where}: ${msg}`);

const read = (code) => JSON.parse(fs.readFileSync(path.join(dir, `${code}.json`), 'utf8'));
const forms = (v) => (typeof v === 'string' ? { other: v } : v);
const varsOf = (s) => new Set([...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
const tagsOf = (s) => [...String(s).matchAll(/<\/?[a-z][^>]*>/gi)].map((m) => m[0]).sort().join(' ');
const count = (s, ch) => String(s).split(ch).length - 1;
const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

const ref = read(REF);
const refKeys = Object.keys(ref);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));

// Plural categories a language really needs for whole numbers.
function needed(code) {
  const pr = new Intl.PluralRules(code);
  return new Set(Array.from({ length: 201 }, (_, n) => pr.select(n)));
}

function checkDict(code) {
  let d;
  try { d = read(code); } catch (e) { err(code, `cannot read: ${e.message}`); return null; }
  const keys = Object.keys(d);
  for (const k of refKeys) if (!(k in d)) err(code, `missing key ${k}`);
  for (const k of keys) if (!(k in ref)) err(code, `extra key ${k}`);
  const valid = new Set(new Intl.PluralRules(code).resolvedOptions().pluralCategories);
  for (const k of keys) {
    if (!(k in ref)) continue;
    const v = d[k];
    const where = `${code} ${k}`;
    if (typeof v !== 'string' && (!v || typeof v !== 'object' || Array.isArray(v))) { err(where, 'must be a string or an object of plural forms'); continue; }
    const refForms = forms(ref[k]);
    const refVars = new Set(Object.values(refForms).flatMap((s) => [...varsOf(s)]));
    if (typeof v === 'object') {
      if (!refVars.has('n')) err(where, 'plural forms on a key without {n}');
      if (typeof v.other !== 'string') err(where, 'plural forms need "other"');
      for (const c of Object.keys(v)) if (!valid.has(c)) err(where, `"${c}" is not a plural category of ${code} (${[...valid].join(', ')})`);
      for (const c of needed(code)) if (!(c in v)) err(where, `plural form "${c}" is missing`);
    }
    for (const [form, s] of Object.entries(forms(v))) {
      const at = typeof v === 'object' ? `${where} [${form}]` : where;
      if (typeof s !== 'string') { err(at, 'must be a string'); continue; }
      const vars = varsOf(s);
      const want = new Set(refVars);
      if (typeof v === 'object' && !vars.has('n')) want.delete('n'); // "one" forms may spell the number out
      if (!same(vars, want)) err(at, `placeholders {${[...vars].join('} {')}} differ from the reference {${[...refVars].join('} {')}}`);
      const refText = Object.values(refForms)[0];
      if (k.endsWith('Html')) {
        if (tagsOf(s) !== tagsOf(refText)) err(at, `markup differs from the reference (${tagsOf(refText)})`);
      } else if (/[<>]/.test(s)) err(at, 'only keys ending in "Html" may contain < or >');
      if (count(s, '\n') !== count(refText, '\n')) err(at, 'line breaks differ from the reference');
      const half = /(Before|After)$/.test(k); // sentence halves around an input may be empty
      if (!s.trim() && !half) err(at, 'is empty');
      if (s !== s.trim() && !/Sep$/.test(k)) err(at, 'has leading or trailing whitespace');
    }
  }
  return d;
}

const codes = only.length ? only : files;
if (!codes.includes(REF)) checkDict(REF);
const dicts = Object.fromEntries(codes.map((c) => [c, checkDict(c)]));

// The runtime itself: every key in every language renders without leftover placeholders.
globalThis.fetch = async (url) => {
  const m = String(url).match(/\/i18n\/([\w-]+)\.json$/);
  const file = m && path.join(dir, `${m[1]}.json`);
  return file && fs.existsSync(file) ? { ok: true, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) } : { ok: false, json: async () => ({}) };
};
// Imported as a data: URL so Node takes the browser module as ESM whatever package.json says.
const i18n = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(root, 'public', 'i18n.js')).toString('base64')}`);
for (const code of codes) {
  if (!dicts[code] || !i18n.LANGS.some((l) => l.code === code)) continue;
  await i18n.setLang(code);
  if (i18n.lang() !== code) { err(code, `setLang gave ${i18n.lang()}`); continue; }
  for (const k of refKeys) {
    const vars = Object.fromEntries([...new Set(Object.values(forms(ref[k])).flatMap((s) => [...varsOf(s)]))].map((v) => [v, 'x']));
    for (const n of [0, 1, 2, 3, 4, 5, 11, 12, 21, 22, 25, 100, 101]) {
      const out = i18n.t(k, 'n' in vars ? { ...vars, n } : vars);
      if (out === k || /\{\w+\}/.test(out)) { err(`${code} ${k}`, `renders as "${out}" (n=${n})`); break; }
      if (!('n' in vars)) break;
    }
  }
}

if (!only.length) {
  // The three language lists agree: dictionary files, the UI list, the server setting.
  const ui = i18n.LANGS.map((l) => l.code);
  const server = require('../server/store.js').LANGUAGES || [];
  const list = (a) => [...a].sort().join(' ');
  if (list(ui) !== list(files)) err('languages', `public/i18n.js LANGS (${list(ui)}) and public/i18n/*.json (${list(files)}) differ`);
  if (list(ui) !== list(server)) err('languages', `public/i18n.js LANGS (${list(ui)}) and server/store.js LANGUAGES (${list(server)}) differ`);

  // 'auto' resolution: the UI and the desktop shell agree.
  const desktop = require('../desktop/i18n.js');
  const cases = { 'zh-TW': 'zh-TW', zh: 'zh-TW', 'zh-HK': 'zh-TW', 'zh-MO': 'zh-TW', 'zh-Hant': 'zh-TW', 'zh-Hant-CN': 'zh-TW', 'zh-CN': 'zh-CN', 'zh-SG': 'zh-CN',
    'zh-Hans': 'zh-CN', 'zh-Hans-HK': 'zh-CN', en: 'en', 'en-GB': 'en', 'ja-JP': 'ja', ko: 'ko', 'de-AT': 'de', 'fr-CA': 'fr', 'es-419': 'es', 'it-CH': 'it', pl: 'pl', 'cs-CZ': 'cs',
    'pt-BR': null, '': null };
  for (const [tag, want] of Object.entries(cases)) {
    if (i18n.matchLang(tag) !== want) err('resolve', `public/i18n.js maps "${tag}" to ${i18n.matchLang(tag)}, expected ${want}`);
    if (desktop.matchLang(tag) !== want) err('resolve', `desktop/i18n.js maps "${tag}" to ${desktop.matchLang(tag)}, expected ${want}`);
  }
  if (i18n.resolveLang('auto', ['pt-BR', 'nl']) !== REF) err('resolve', 'auto without a match must fall back to zh-TW');
  if (i18n.resolveLang('auto', ['pt-BR', 'de-DE', 'en']) !== 'de') err('resolve', 'auto must take the first supported browser language');
  if (i18n.resolveLang('ja', ['de']) !== 'ja') err('resolve', 'an explicit language must win over the browser');

  // Source usage: every key the code asks for exists, and every key is used somewhere.
  const sources = [
    ...fs.readdirSync(path.join(root, 'public')).filter((f) => /\.(js|html)$/.test(f)).map((f) => path.join(root, 'public', f)),
    ...fs.readdirSync(path.join(root, 'desktop')).filter((f) => f.endsWith('.js')).map((f) => path.join(root, 'desktop', f)),
    // The setup page of the ChatGPT Sites edition uses the same dictionaries.
    ...fs.readdirSync(path.join(root, 'hosted', 'sites', 'web')).filter((f) => /\.(js|html)$/.test(f)).map((f) => path.join(root, 'hosted', 'sites', 'web', f)),
  ];
  const used = new Set();
  const prefixes = new Set();
  for (const file of sources) {
    const src = fs.readFileSync(file, 'utf8');
    const name = path.relative(root, file);
    const add = (k) => { used.add(k); if (!(k in ref)) err(name, `uses unknown key ${k}`); };
    for (const m of src.matchAll(/\bt\(\s*'([^']+)'/g)) add(m[1]);
    for (const m of src.matchAll(/\bt\(\s*`([^`$]+)`/g)) add(m[1]);
    for (const m of src.matchAll(/\bt\(\s*`([\w.]+\.)\$\{/g)) prefixes.add(m[1]);
    for (const m of src.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) add(m[1]);
  }
  // The server edition's tray launcher (C#) reads desktop.* keys with T("...").
  for (const m of fs.readFileSync(path.join(root, 'server-edition', 'Launcher.cs'), 'utf8').matchAll(/\b(?:T|Item)\("([\w.]+)"/g)) {
    used.add(m[1]);
    if (!(m[1] in ref)) err('server-edition/Launcher.cs', `uses unknown key ${m[1]}`);
  }
  // Error codes the server sends ({ code: '...' }) are shown through error.<code>.
  for (const f of fs.readdirSync(path.join(root, 'server')).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(root, 'server', f), 'utf8');
    for (const m of src.matchAll(/\bcode: '([a-z_]+)'/g)) {
      used.add(`error.${m[1]}`);
      if (!(`error.${m[1]}` in ref)) err(`server/${f}`, `sends error code "${m[1]}" without an error.${m[1]} key`);
    }
  }
  prefixes.delete('error.'); // error.* must be matched by a server code or a literal, not by the prefix
  for (const k of refKeys) {
    if (!used.has(k) && ![...prefixes].some((p) => k.startsWith(p))) err(REF, `key ${k} is not used by the code`);
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  console.error(`\ni18n check failed: ${errors.length} problem(s)`);
  process.exit(1);
}
console.log(`i18n check passed: ${codes.length} ${codes.length === 1 ? 'dictionary' : 'dictionaries'} (${codes.join(', ')}), ${refKeys.length} keys`);
