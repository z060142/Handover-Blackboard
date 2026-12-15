// Admin history preview: renders one stored version of a page, read-only.
import { blockHtml, inline, esc, gridStyle } from './render.js';
import { t, apiError, fmtDateTime } from './i18n.js';
import { applyTheme } from './themes.js';
import { keyHeader } from './key.js';

const SCALES = [1.25, 1.15, 1.07, 1, 0.92, 0.84, 0.76, 0.7, 0.65];
const q = new URLSearchParams(location.search);
const board = document.querySelector('#board');

function fit() {
  for (const blk of board.querySelectorAll('.blk')) {
    if (/blk-(image|svg|flow|mindmap|html)/.test(blk.className)) continue;
    const body = blk.querySelector('.blk-body');
    for (const s of SCALES) {
      body.style.setProperty('--k', s);
      if (body.scrollHeight <= body.clientHeight + 2 && body.scrollWidth <= body.clientWidth + 2) break;
    }
  }
}

async function main() {
  const sid = encodeURIComponent(q.get('sid') || '');
  const [v, st] = await Promise.all([
    fetch(`/api/admin/boards/${sid}/history?page=${encodeURIComponent(q.get('page') || '')}&rev=${encodeURIComponent(q.get('rev') || '')}`, { headers: keyHeader() }).then((r) => r.json()),
    fetch('/api/admin/settings', { headers: keyHeader() }).then((r) => r.json()),
  ]);
  applyTheme(st.settings?.theme);
  if (!v.doc) { board.innerHTML = `<div class="empty"><p>${esc(v.error ? apiError(v) : t('common.loadFailed'))}</p></div>`; return; }
  const doc = v.doc;
  const ctx = { board: { thread: [] }, sid: 'preview', responses: {}, trust: !!v.trust, drafts: new Map(), editing: new Set(), useAreas: !!(doc.layout && doc.layout.areas && doc.layout.areas.length) };
  board.innerHTML = `
    <header class="board-head">
      <div class="bh-main"><h1 class="chalk-title">${inline(doc.title || '')}</h1>${doc.subtitle ? `<div class="bh-sub">${inline(doc.subtitle)}</div>` : ''}</div>
      <div class="bh-side"><span class="bh-meta">rev ${esc(v.rev)} · ${esc(fmtDateTime(v.at))}</span></div>
    </header>
    <div class="grid" style="${gridStyle(doc)}">${doc.blocks.map((x) => blockHtml(x, ctx)).join('')}</div>`;
  requestAnimationFrame(() => requestAnimationFrame(fit));
}
main();
addEventListener('resize', fit);
if (document.fonts) document.fonts.ready.then(fit);
if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', fit);
