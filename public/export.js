// Admin: one board with all its pages as a single HTML file that opens without the app.
// export.html loads this in a hidden frame of the admin panel. It draws every page the way the
// viewer does, puts the stylesheets, bundled fonts and board images into the file, and posts the
// finished file to the admin page, which downloads it. The file is read-only: forms show the
// answers given, nothing can be sent.
import { blockHtml, inline, esc, md, gridStyle, threadHtml } from './render.js';
import { t, fmtDateTime, apiError } from './i18n.js';
import { applyTheme, themeFrame, DEFAULT_THEME } from './themes.js';
import { keyHeader } from './key.js';

const q = new URLSearchParams(location.search);
const STATUS = ['working', 'waiting', 'blocked', 'done', 'idle'];

const getJson = async (url) => {
  const r = await fetch(url, { headers: keyHeader() });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiError(data, r.status));
  return data;
};

// A file as a data: URL (fonts and images go into the page).
async function dataUrl(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const blob = await r.blob();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

// A stylesheet with the files it points to (fonts, background pictures) put inline.
async function cssText(href) {
  const base = new URL(href, location.href);
  let css = await (await fetch(base)).text();
  const refs = new Set();
  css.replace(/url\(\s*(['"]?)([^'")]+?\.(?:woff2?|ttf|otf|jpe?g|png|gif|webp|svg))\1\s*\)/gi, (m, qt, u) => {
    if (!/^(data:|#|[a-z]+:)/i.test(u)) refs.add(u);
    return m;
  });
  for (const u of refs) {
    const inlined = await dataUrl(new URL(u, base)).catch(() => null);
    if (inlined) css = css.split(u).join(inlined);
  }
  return css;
}

// Same reading order as the viewer uses on a narrow screen (app.js readingOrder).
function readingOrder(doc) {
  const areas = doc.layout && doc.layout.areas;
  if (!areas || !areas.length) return null;
  const order = new Map();
  for (const row of areas) for (const id of row.trim().split(/\s+/)) if (id !== '.' && !order.has(id)) order.set(id, order.size);
  return order;
}

const statusOf = (doc) => (STATUS.includes(doc.status) ? doc.status : 'idle');

function pageHtml(b, pg, when) {
  const doc = pg.doc;
  const st = statusOf(doc);
  const ctx = {
    board: b, sid: `${b.session_id}#${pg.id}`, responses: pg.responses || {}, trust: !!b.trust,
    drafts: new Map(), editing: new Set(), useAreas: !!(doc.layout && doc.layout.areas && doc.layout.areas.length),
    order: readingOrder(doc), feed: pg.feed, now: Date.now(), narrow: false,
  };
  const head = `<header class="board-head">
      <div class="bh-main">
        <h1 class="chalk-title" dir="auto">${inline(doc.title || b.name)}</h1>
        ${doc.subtitle ? `<div class="bh-sub" dir="auto">${inline(doc.subtitle)}</div>` : ''}
      </div>
      <div class="bh-side">
        <span class="status st-${st}">${esc(t(`status.${st}`))}</span>
        <span class="bh-meta"><b>${esc(b.name)}</b> · ${esc(when)}</span>
      </div>
    </header>`;
  const blocks = doc.blocks.map((x, i) => blockHtml(x, { ...ctx, n: i })).join('');
  return `${head}<div class="grid" style="${gridStyle(doc)}">${blocks}</div>`;
}

// What opens from a block: entries in full, and (trust mode) a block's markdown popup.
// An HTML popup is not carried over: it would need the app around it.
function detailsHtml(b, pg, n) {
  const out = [];
  const hint = `<p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p>`;
  for (const blk of pg.doc.blocks) {
    if (blk.type === 'entries') {
      blk.items.forEach((it, i) => {
        if (!it.md) return;
        const toned = it.tone && it.tone !== 'default';
        const pc = toned ? ` style="--pc:var(--${it.tone === 'muted' ? 'chalk-dim' : it.tone})"` : '';
        out.push(`<template data-detail="${n}|${esc(blk.id)}|${i}">${hint}<div class="popup popup-detail${toned ? ' toned' : ''}" role="dialog" aria-label="${esc(it.title)}"${pc}>
          <div class="popup-head"><h2 class="popup-title">${esc(it.title)}</h2>${it.meta ? `<span class="popup-meta">${esc(it.meta)}</span>` : ''}</div>
          <div class="popup-scroll" tabindex="0"><div class="md">${md(it.md)}</div></div></div></template>`);
      });
    }
    if (b.trust && blk.popup && blk.popup.md) {
      const p = blk.popup;
      out.push(`<template data-popup="${n}|${esc(blk.id)}">${hint}<div class="popup">
        ${p.title || blk.title ? `<h2 class="popup-title">${inline(p.title || blk.title)}</h2>` : ''}<div class="md">${md(p.md)}</div></div></template>`);
    }
  }
  return out.join('');
}

// Runs in the downloaded file: page tabs, text that shrinks to fit its block (as in the viewer),
// and the windows that open from a block. Self-contained: it is copied into the file as text.
function runtime() {
  const SCALES = [1.25, 1.15, 1.07, 1, 0.92, 0.84, 0.76, 0.7, 0.65];
  const NARROW = matchMedia('(max-width: 720px), (max-height: 500px)');
  const board = document.getElementById('board');
  const pages = [...document.querySelectorAll('template[data-page]')];
  const tabs = [...document.querySelectorAll('#pages .page-tab')];
  const modal = document.getElementById('modal');
  const focus = document.getElementById('focus');
  let cur = 0;
  const fit = () => {
    for (const blk of board.querySelectorAll('.blk')) {
      if (/\bblk-(image|svg|flow|mindmap|html|mon)\b/.test(blk.className)) continue;
      const body = blk.querySelector('.blk-body');
      if (NARROW.matches) { body.style.removeProperty('--k'); blk.classList.remove('cut'); continue; }
      let over = true;
      for (const s of SCALES) {
        body.style.setProperty('--k', s);
        over = body.scrollHeight > body.clientHeight + 2 || body.scrollWidth > body.clientWidth + 2;
        if (!over) break;
      }
      blk.classList.toggle('cut', over);
    }
  };
  const later = () => requestAnimationFrame(() => requestAnimationFrame(fit));
  const show = (i) => {
    cur = Math.max(0, Math.min(pages.length - 1, i));
    board.replaceChildren(pages[cur].content.cloneNode(true));
    tabs.forEach((x, k) => x.classList.toggle('active', k === cur));
    history.replaceState(null, '', `#${pages[cur].dataset.page}`);
    later();
  };
  const open = (el, html) => { el.firstElementChild.innerHTML = html; el.hidden = false; };
  const close = () => { modal.hidden = true; focus.hidden = true; modal.firstElementChild.innerHTML = ''; focus.firstElementChild.innerHTML = ''; };
  const tpl = (sel) => { const x = document.querySelector(sel); return x ? x.innerHTML : null; };
  const hint = document.getElementById('hint').innerHTML;
  document.getElementById('pages').addEventListener('click', (e) => {
    const b = e.target.closest('.page-tab');
    if (b) show(tabs.indexOf(b));
  });
  document.getElementById('btn-thread')?.addEventListener('click', () => open(modal, tpl('template[data-thread]')));
  board.addEventListener('click', (e) => {
    const blk = e.target.closest('[data-id]');
    const id = blk ? CSS.escape(blk.dataset.id) : '';
    const entry = e.target.closest('[data-open="entry"]');
    if (entry && blk) { const h = tpl(`template[data-detail="${cur}|${id}|${entry.dataset.i}"]`); if (h) open(modal, h); return; }
    const act = e.target.closest('[data-act]');
    if (act && blk && act.dataset.act === 'popup') { const h = tpl(`template[data-popup="${cur}|${id}"]`); if (h) open(modal, h); return; }
    if (act && blk && act.dataset.act === 'expand') {
      const fill = /\bblk-(image|svg|flow|mindmap|html|mon)\b/.test(blk.className);
      focus.firstElementChild.classList.toggle('fill', fill);
      open(focus, hint + blk.outerHTML);
      const copy = focus.querySelector('.blk');
      copy.classList.remove('cut');
      copy.querySelector('.blk-body')?.style.removeProperty('--k');
      return;
    }
    const img = e.target.closest('img[data-zoom]');
    if (img) { open(modal, `${hint}<img class="hb-zoom" src="${img.getAttribute('src')}" alt="">`); return; }
    const svg = e.target.closest('svg.flow');
    if (svg && !e.target.closest('a')) { focus.firstElementChild.classList.add('fill'); open(focus, `${hint}<div class="hb-zoom-svg">${svg.outerHTML}</div>`); }
  });
  for (const el of [modal, focus]) el.addEventListener('click', (e) => { if (e.target === el) close(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  addEventListener('resize', later);
  NARROW.addEventListener('change', later);
  if (document.fonts) document.fonts.ready.then(later);
  const start = pages.findIndex((p) => `#${p.dataset.page}` === decodeURIComponent(location.hash));
  show(start < 0 ? 0 : start);
}

// Only for the downloaded file: nothing in it can be sent, so the controls that send are hidden.
const EXTRA_CSS = `
#room { grid-template-rows: minmax(0, 1fr) auto; padding-top: 14px; }
#board form { pointer-events: none; }
#board form .actions, #board .composer, #board [data-act="edit-response"], #board [data-act="cancel-edit"], .focus-inner form .actions, .focus-inner [data-act] { display: none !important; }
.hb-zoom { display: block; max-width: 92vw; max-height: 86vh; margin: auto; background: #fff; }
.hb-zoom-svg { flex: 1; min-height: 0; display: grid; }
.hb-zoom-svg > svg { width: 100%; height: 100%; }
`;

async function build() {
  const sid = q.get('sid') || '';
  const [b, st] = await Promise.all([
    getJson(`/api/boards/${encodeURIComponent(sid)}`),
    getJson('/api/admin/settings'),
  ]);
  const theme = st.settings && st.settings.theme;
  applyTheme(theme);
  const themeName = document.documentElement.dataset.theme || DEFAULT_THEME;
  const when = t('export.savedAt', { time: fmtDateTime(new Date()) });

  const pageList = b.pages.map((pg, n) => `<template data-page="${esc(pg.id)}">${pageHtml(b, pg, when)}</template>${detailsHtml(b, pg, n)}`).join('\n');
  const tabs = b.pages.length < 2 ? '' : b.pages.map((pg) => {
    const s = statusOf(pg.doc);
    return `<button type="button" class="page-tab st-${s}" title="${esc(pg.doc.title || pg.id)} · ${esc(t(`status.${s}`))}"><span class="dot"></span><span class="plate-name">${esc(pg.title || pg.doc.title || pg.id)}</span></button>`;
  }).join('');
  const thread = b.thread && b.thread.length
    ? `<template data-thread><p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p><div class="popup popup-detail" role="dialog" aria-label="${esc(t('viewer.drawer.title'))}">
        <div class="popup-head"><h2 class="popup-title">${esc(t('viewer.drawer.title'))}</h2></div>
        <div class="popup-scroll" tabindex="0"><div class="thread-list">${threadHtml(b.thread)}</div></div></div></template>`
    : '';

  let body = `<div id="room">
  <main id="frame"><section id="board" aria-live="polite"></section></main>
  <footer id="ledge">
    <div class="ledge-side">
      <div class="chalks" aria-hidden="true"><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>
      ${thread ? `<button id="btn-thread" class="ledge-btn" type="button">${esc(t('viewer.drawer.title'))} <span class="count">${b.thread.length}</span></button>` : ''}
      <div class="ledge-info">${esc(when)}</div>
    </div>
    <nav id="pages" aria-label="${esc(t('viewer.pages.aria'))}"${tabs ? '' : ' hidden'}>${tabs}</nav>
    <div class="ledge-side right"></div>
  </footer>
</div>
<div id="focus" hidden><div class="modal-inner focus-inner"></div></div>
<div id="modal" hidden><div class="modal-inner"></div></div>
<template id="hint"><p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p></template>
${pageList}
${thread}`;

  // The board's own pictures (/assets/...) go into the file; pictures from the web stay links.
  const assets = new Set();
  body.replace(/(?:src|href)="(\/assets\/[^"?#]+)"/g, (m, u) => { assets.add(u); return m; });
  for (const u of assets) {
    const inlined = await dataUrl(u).catch(() => null);
    if (inlined) body = body.split(`"${u}"`).join(`"${inlined}"`);
  }

  const sheets = ['style.css', ...(themeName !== DEFAULT_THEME ? [`themes/${themeName}.css`] : []), 'responsive.css'];
  const css = (await Promise.all(sheets.map(cssText))).join('\n');
  const filters = document.querySelector('body > svg').outerHTML;
  const root = document.documentElement;
  const title = `${b.name} · ${b.pages[0].doc.title || ''}`.replace(/ · $/, '');

  const html = `<!DOCTYPE html>
<html lang="${esc(root.lang)}" dir="${esc(root.dir || 'ltr')}" data-theme="${esc(themeName)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Handover Blackboard">
<title>${esc(title)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@300;400;700&display=swap">
${themeFrame().links}
<style>
${css}
${EXTRA_CSS}
</style>
</head>
<body>
${filters}
${body}
<script>(${runtime.toString()})();</script>
</body>
</html>
`;
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
  const name = `${String(b.name || 'board').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 60) || 'board'}-${stamp}.html`;
  return { html, name };
}

build().then(
  (r) => parent.postMessage({ hbExport: q.get('sid'), ...r }, location.origin),
  (err) => parent.postMessage({ hbExport: q.get('sid'), error: err.message || String(err) }, location.origin),
);
