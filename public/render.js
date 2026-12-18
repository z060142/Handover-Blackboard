// Board markdown + block renderers. Everything is escaped; no raw HTML from agents.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

import { flowSvg } from './flow.js';
import { mindmapSvg } from './mindmap.js';
import { t, fmtClock } from './i18n.js';
import { themeVars, themeFrame } from './themes.js';
import { MONITOR_RENDERERS, MONITOR_TYPES } from './monitor.js';

const COLORS = ['yellow', 'pink', 'red', 'blue', 'green', 'orange', 'muted'];

export function safeHref(u, image = false) {
  u = String(u ?? '').trim();
  if (image) return /^(https?:\/\/|\/assets\/|data:image\/(png|jpeg|gif|webp|svg\+xml);base64,)/i.test(u) ? u : null;
  if (/^(javascript|data|vbscript|file):/i.test(u)) return null;
  return /^([a-z][a-z0-9+.-]*:|\/)/i.test(u) ? u : null;
}

// ---------- inline ----------
export function inline(src) {
  const slots = [];
  const keep = (html) => `\u0001${slots.push(html) - 1}\u0002`;
  let s = String(src ?? '');
  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, u) => {
    const h = safeHref(u, true);
    return h ? keep(`<img src="${esc(h)}" alt="${esc(alt)}" class="md-img" data-zoom>`) : keep(esc(alt));
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
    const h = safeHref(u);
    return h ? keep(`<a href="${esc(h)}" target="_blank" rel="noopener noreferrer">`) + t + keep('</a>') : t;
  });
  s = s.replace(/\bhttps?:\/\/[^\s<>()\u0001\u0002]+[^\s<>()\u0001\u0002.,;:!?'"]/g, (u) =>
    keep(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https?:\/\//, ''))}</a>`));
  s = esc(s);
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  s = s.replace(/==(?=\S)([\s\S]*?\S)==/g, '<mark>$1</mark>');
  s = s.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/\(\((?=\S)([^()\n]{1,40}?)\)\)/g, '<span class="circled">$1</span>');
  for (let i = 0; i < 2; i++) {
    s = s.replace(new RegExp(`\\{(${COLORS.join('|')}):([^{}]+)\\}`, 'g'), '<span class="c-$1">$2</span>');
  }
  for (let i = 0; i < 4 && s.includes('\u0001'); i++) s = s.replace(/\u0001(\d+)\u0002/g, (_, n) => slots[n]);
  return s;
}

// ---------- block-level markdown ----------
export function md(src) {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = line.match(/^\s*```\s*([\w+-]*)\s*$/))) {
      flush();
      const buf = [];
      while (++i < lines.length && !/^\s*```\s*$/.test(lines[i])) buf.push(lines[i]);
      out.push(`<pre class="md-code"><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { flush(); out.push(`<h${m[1].length + 2} class="md-h${m[1].length}">${inline(m[2])}</h${m[1].length + 2}>`); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }
    if (/^>\s?/.test(line)) {
      flush();
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      i--;
      out.push(`<blockquote>${buf.map(inline).join('<br>')}</blockquote>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const mm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        const nested = mm[1].length >= 2;
        let text = mm[3];
        let cls = nested ? 'nested' : '';
        const t = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (t) { cls += t[1] === ' ' ? ' task' : ' task done'; text = t[2]; }
        items.push(`<li class="${cls.trim()}">${inline(text)}</li>`);
        i++;
      }
      i--;
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    para.push(line);
  }
  flush();
  return out.join('');
}

// ---------- helpers ----------
const tone = (t) => (t && t !== 'default' ? ` tone-${t}` : '');
const fmtTime = (iso) => esc(fmtClock(iso));

function responseNote(resp) {
  if (!resp) return '';
  const read = resp.read_at ? `<span class="read">${esc(t('block.resp.read', { time: fmtClock(resp.read_at) }))}</span>` : `<span class="unread">${esc(t('block.resp.unread'))}</span>`;
  return `<div class="resp-note">${esc(t('block.resp.sent', { time: fmtClock(resp.at) }))} · ${read} <button type="button" class="link" data-act="edit-response">${esc(t('block.resp.edit'))}</button></div>`;
}

// ---------- block renderers: (block, ctx) -> html ----------
const R = {
  text: (b) => `<div class="md">${md(b.md)}</div>`,

  callout: (b) => `<div class="callout-inner">${b.icon ? `<span class="callout-icon">${esc(b.icon)}</span>` : ''}<div class="md">${md(b.md)}</div></div>`,

  stats: (b) => `<div class="stats n${b.items.length}">${b.items.map((it) => `
    <div class="stat${tone(it.tone)}">
      <div class="stat-value${it.circle ? ' circled' : ''}">${esc(it.value)}</div>
      <div class="stat-label">${inline(it.label)}</div>
      ${it.hint ? `<div class="stat-hint">${inline(it.hint)}</div>` : ''}
    </div>`).join('')}</div>`,

  tasks: (b) => `<ul class="tasks">${b.items.map((it) => `
    <li class="task-${it.state}"><span class="box" title="${esc(t(`task.${it.state}`))}"></span>
      <span class="task-text">${inline(it.text)}${it.note ? ` <span class="task-note">${inline(it.note)}</span>` : ''}</span></li>`).join('')}</ul>`,

  timeline: (b) => `<ol class="timeline">${b.items.map((it) => `
    <li class="${tone(it.tone).trim()}"><span class="tl-time">${esc(it.time)}</span><span class="tl-text">${inline(it.text)}</span></li>`).join('')}</ol>`,

  table: (b) => `<table class="chalk-table"><thead><tr>${b.columns.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>
    <tbody>${b.rows.map((r) => `<tr>${b.columns.map((_, i) => `<td>${inline(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`,

  kv: (b) => `<dl class="kv">${b.items.map((it) => `<dt>${inline(it.key)}</dt><dd>${inline(it.value)}</dd>`).join('')}</dl>`,

  image: (b) => {
    const src = safeHref(b.src, true);
    return `<figure class="img-fig fit-${b.fit}">${src ? `<img src="${esc(src)}" alt="${esc(b.alt)}" data-zoom>` : `<div class="img-missing">${esc(t('block.image.missing'))}</div>`}
      ${b.caption ? `<figcaption>${inline(b.caption)}</figcaption>` : ''}</figure>`;
  },

  // Inline SVG is shown as an <img>, so its scripts, event handlers and external loads never run.
  // var(--pink) etc. become the active theme's colours; the default colour is its text colour.
  svg: (b) => R.image({ src: svgDataUri(b.svg), alt: b.alt, caption: b.caption, fit: b.fit }),

  flow: (b) => flowSvg(b),
  // ctx.sid (board and page) keys the folds the user made, so each page keeps its own
  mindmap: (b, ctx) => mindmapSvg(b, ctx && ctx.sid, ctx && ctx.narrow),

  // entries: titles that open, one at a time, into a window that scrolls (app.js openDetail)
  entries: (b) => `<ul class="entries">${b.items.map((it, i) => {
    const plain = String(it.md || '').replace(/[#>*_\x60~|[\]()!-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const head = `<span class="en-title">${esc(it.title)}</span>${it.meta ? `<span class="en-meta">${esc(it.meta)}</span>` : ''}${it.summary ? `<span class="en-peek en-summary">${esc(it.summary)}</span>` : plain ? `<span class="en-peek">${esc(plain.slice(0, 160))}</span>` : ''}`;
    const tone = it.tone && it.tone !== 'default' ? ` style="--ec:var(--${it.tone === 'muted' ? 'chalk-dim' : it.tone})"` : '';
    return `<li class="en-row${it.tone && it.tone !== 'default' ? ' toned' : ''}"${tone}>${it.md ? `<button type="button" class="en-open" data-open="entry" data-i="${i}" title="${esc(t('block.entries.open'))}">${head}</button>` : `<div class="en-open">${head}</div>`}</li>`;
  }).join('')}</ul>`,

  links: (b) => `<ul class="links">${b.items.map((it) => {
    const h = safeHref(it.url);
    return `<li><a href="${esc(h || '#')}" target="_blank" rel="noopener noreferrer">${inline(it.label)}</a>${it.desc ? `<span class="link-desc">${inline(it.desc)}</span>` : ''}</li>`;
  }).join('')}</ul>`,

  code: (b) => `<pre class="code">${b.lang ? `<span class="lang">${esc(b.lang)}</span>` : ''}<code>${esc(b.code)}</code></pre>`,

  progress: (b) => `<div class="progress">${b.items.map((it) => {
    const pct = Math.round((it.value / it.max) * 100);
    return `<div class="pg${tone(it.tone)}"><div class="pg-head"><span>${inline(it.label)}</span><span class="pg-num">${it.max === 100 ? `${pct}%` : `${esc(it.value)} / ${esc(it.max)}`}</span></div>
      <div class="pg-bar"><i style="width:${pct}%"></i></div></div>`;
  }).join('')}</div>`,

  choice: (b, ctx) => {
    const resp = ctx.responses[b.id];
    const editing = ctx.editing.has(`${ctx.sid}|${b.id}`);
    const locked = resp && !editing;
    const draft = ctx.drafts.get(`${ctx.sid}|${b.id}|__sel`) || (resp ? resp.value.selected : []);
    const other = ctx.drafts.get(`${ctx.sid}|${b.id}|__other`) ?? (resp ? resp.value.other || '' : '');
    return `<form class="choice${locked ? ' locked' : ''}" data-block="${esc(b.id)}" data-kind="choice">
      ${b.question ? `<div class="md question">${md(b.question)}</div>` : ''}
      <ul class="options">${b.options.map((o) => `
        <li><label class="opt${draft.includes(o.id) ? ' on' : ''}">
          <input type="${b.multiple ? 'checkbox' : 'radio'}" name="sel" value="${esc(o.id)}" ${draft.includes(o.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}>
          <span class="opt-mark"></span><span class="opt-label">${inline(o.label)}</span>
          ${o.desc ? `<span class="opt-desc">${inline(o.desc)}</span>` : ''}</label></li>`).join('')}
      </ul>
      ${b.allow_other ? `<input class="chalk-input other" name="__other" data-draft="__other" placeholder="${esc(t('block.choice.other'))}" value="${esc(other)}" ${locked ? 'disabled' : ''}>` : ''}
      ${locked ? responseNote(resp) : `<div class="actions"><button type="submit" class="chalk-btn">${esc(b.submit_label || t('common.send'))}</button>${editing ? `<button type="button" class="link" data-act="cancel-edit">${esc(t('common.cancel'))}</button>` : ''}</div>`}
    </form>`;
  },

  form: (b, ctx) => {
    const resp = ctx.responses[b.id];
    const editing = ctx.editing.has(`${ctx.sid}|${b.id}`);
    const locked = resp && !editing;
    const dis = locked ? 'disabled' : '';
    const val = (f) => {
      const d = ctx.drafts.get(`${ctx.sid}|${b.id}|${f.id}`);
      if (d !== undefined) return d;
      if (resp && resp.value[f.id] !== undefined) return resp.value[f.id];
      return f.default ?? (f.type === 'checkbox' ? false : '');
    };
    const field = (f) => {
      const v = val(f);
      const name = esc(f.id);
      const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
      const req = f.required ? '<i class="req">*</i>' : '';
      switch (f.type) {
        case 'textarea': return `<label class="field wide"><span>${inline(f.label)}${req}</span><textarea class="chalk-input" name="${name}" data-draft="${name}" rows="2"${ph} ${dis}>${esc(v)}</textarea></label>`;
        case 'select': return `<label class="field"><span>${inline(f.label)}${req}</span><select class="chalk-input" name="${name}" data-draft="${name}" ${dis}><option value="">—</option>${f.options.map((o) => `<option value="${esc(o.value)}" ${String(v) === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
        case 'radio': return `<fieldset class="field wide"><span>${inline(f.label)}${req}</span><div class="radios">${f.options.map((o) => `<label class="opt-inline"><input type="radio" name="${name}" data-draft="${name}" value="${esc(o.value)}" ${String(v) === o.value ? 'checked' : ''} ${dis}><span class="opt-mark"></span>${esc(o.label)}</label>`).join('')}</div></fieldset>`;
        case 'checkbox': return `<label class="field check"><input type="checkbox" name="${name}" data-draft="${name}" ${v ? 'checked' : ''} ${dis}><span class="opt-mark sq"></span><span>${inline(f.label)}${req}</span></label>`;
        default: return `<label class="field"><span>${inline(f.label)}${req}</span><input class="chalk-input" type="${f.type}" name="${name}" data-draft="${name}" value="${esc(v)}"${ph} ${dis}></label>`;
      }
    };
    return `<form class="bform${locked ? ' locked' : ''}" data-block="${esc(b.id)}" data-kind="form">
      ${b.intro ? `<div class="md">${md(b.intro)}</div>` : ''}
      <div class="fields">${b.fields.map(field).join('')}</div>
      ${locked ? responseNote(resp) : `<div class="actions"><button type="submit" class="chalk-btn">${esc(b.submit_label || t('common.send'))}</button>${editing ? `<button type="button" class="link" data-act="cancel-edit">${esc(t('common.cancel'))}</button>` : ''}</div>`}
    </form>`;
  },

  // A key for the agent's commands: it goes to the board's memory only and never comes back to the page.
  secret: (b, ctx) => {
    const st = (ctx.board.secrets || {})[b.name];
    const draft = ctx.drafts.get(`${ctx.sid}|${b.id}|__secret`) || '';
    return `<form class="bform secret${st ? ' locked' : ''}" data-block="${esc(b.id)}" data-kind="secret">
      ${b.purpose ? `<div class="md">${md(b.purpose)}</div>` : ''}
      <p class="secret-name"><code>${esc(b.name)}</code></p>
      ${st
    ? `<p class="resp-note"><span class="read">${esc(t('block.secret.filled', { n: st.uses }))}</span></p>
      <div class="actions"><button type="button" class="link" data-act="secret-clear">${esc(t('block.secret.clear'))}</button></div>`
    : `<input class="chalk-input" type="text" name="__secret" data-draft="__secret" value="${esc(draft)}" autocomplete="off" spellcheck="false" placeholder="${esc(t('block.secret.placeholder'))}" aria-label="${esc(b.name)}">
      <div class="actions"><button type="submit" class="chalk-btn">${esc(t('block.secret.submit'))}</button></div>`}
      <p class="secret-note">${esc(t('block.secret.note'))}</p>
    </form>`;
  },

  // Trust mode: the agent's own HTML/JS in a sandboxed iframe (opaque origin, no network).
  html: (b, ctx) => (ctx.trust
    ? `<iframe class="html-frame" sandbox="allow-scripts" srcdoc="${esc(htmlDoc(b.html))}" title="${esc(b.title || t('block.html.frameTitle'))}"></iframe>`
    : trustOff()),

  thread: (b, ctx) => `<div class="inline-thread">
      <div class="thread-list compact">${threadHtml(ctx.board.thread.slice(-30))}</div>
      <form class="composer" data-kind="message"><input class="chalk-input" name="text" data-draft="__msg" data-block="${esc(b.id)}" placeholder="${esc(b.placeholder || t('block.thread.placeholder'))}" value="${esc(ctx.drafts.get(`${ctx.sid}|${b.id}|__msg`) || '')}"><button type="submit" class="chalk-btn small">${esc(t('common.send'))}</button></form>
    </div>`,
};

function svgDataUri(svg) {
  const CHALK = themeVars().colors;
  let s = String(svg).replace(/var\(--([a-z0-9-]+)\)/gi, (m, k) => CHALK[k] || m);
  if (!/<svg[^>]*\scolor=/i.test(s)) s = s.replace(/<svg(?=[\s>])/i, `<svg color="${CHALK.chalk}"`);
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

const trustOff = () => `<div class="trust-off">${esc(t('block.html.trustOff'))}</div>`;

// The page an agent's HTML runs in. The CSP comes first, so markup after it cannot loosen it:
// no fetch/XHR/WebSocket, no form posts, no frames; images, styles and fonts may load.
// window.blackboard.send(value) delivers value to the agent's inbox; the page also reports
// its content size so the board can tell the agent when it overflows its cell.
export function htmlDoc(html, { scroll = false } = {}) {
  const t = themeFrame(); // the active theme: fonts, colour scheme, colour variables
  const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https:; img-src data: blob: https: ${location.origin}; font-src data: https: ${location.origin}; media-src data: blob: https:; form-action 'none'`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${esc(csp)}">${t.links}
<style>${t.css}
html,body{margin:0;${scroll ? '' : 'height:100%;overflow:hidden;'}background:transparent;color:var(--chalk);font-family:${t.font};font-size:15px;line-height:1.5}</style>
<script>(()=>{const post=(m)=>parent.postMessage(Object.assign({__hb:1},m),'*');let last=0;
window.blackboard={send(value){const t=Date.now();if(t-last<400)return false;last=t;post({type:'send',value});return true;}};
const size=()=>{const d=document.documentElement;post({type:'size',w:d.scrollWidth,h:d.scrollHeight});};
addEventListener('load',()=>{size();new ResizeObserver(size).observe(document.body);});})();</script>
</head><body>${html}</body></html>`;
}

export function threadHtml(msgs) {
  if (!msgs.length) return `<div class="thread-empty">${esc(t('thread.empty'))}</div>`;
  return msgs.map((m) => `<div class="msg from-${m.from}"><div class="msg-meta">${esc(m.from === 'user' ? t('thread.you') : m.name || t('thread.agent'))} · ${fmtTime(m.at)}${m.from === 'user' ? ` · ${esc(m.read_at ? t('thread.read') : t('thread.unread'))}` : ''}</div><div class="msg-text" dir="auto">${inline(m.text).replace(/\n/g, '<br>')}</div></div>`).join('');
}

// CSS grid for a document: named areas, or an automatic grid.
export function gridStyle(doc) {
  const L = doc.layout || {};
  const gap = { tight: '0.6rem', normal: '1rem', loose: '1.6rem' }[L.gap || 'normal'];
  const tr = (t) => (/fr$/.test(t) ? `minmax(0,${t})` : t);
  if (L.areas && L.areas.length) {
    return `grid-template-areas:${L.areas.map((r) => `'${r}'`).join(' ')};grid-template-columns:${L.cols.map(tr).join(' ')};grid-template-rows:${L.rows.map(tr).join(' ')};gap:${gap};--gap:${gap}`;
  }
  const n = doc.blocks.length || 1;
  const cols = n <= 3 ? n : n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  return `grid-template-columns:repeat(${cols},minmax(0,1fr));grid-template-rows:repeat(${rows},minmax(0,1fr));gap:${gap};--gap:${gap}`;
}

export function blockHtml(b, ctx) {
  const fn = R[b.type] || MONITOR_RENDERERS[b.type];
  if (!fn) return '';
  const cls = ['blk', `blk-${b.type}`, MONITOR_TYPES.includes(b.type) ? 'blk-mon' : '', b.bare ? 'bare' : '', b.tone && b.tone !== 'default' ? `tone-${b.tone}` : ''].filter(Boolean).join(' ');
  // Named areas only exist when the agent sent layout.areas; otherwise blocks flow into the auto grid.
  // order: the block's place in reading order, used when a narrow screen stacks the blocks in one column.
  const o = ctx.order && ctx.order.get(b.id);
  const style = [ctx.useAreas ? `grid-area:${esc(b.id)}` : '', o !== undefined ? `order:${o}` : ''].filter(Boolean).join(';');
  const area = style ? ` style="${style}"` : '';
  const pop = b.popup && ctx.trust ? `<button type="button" class="popup-btn" data-act="popup">${esc(b.popup.label || t('block.popup.details'))}</button>` : '';
  // dir=auto: agent content keeps its own direction (English stays LTR in an RTL interface and
  // the other way round); only the board's grid follows the interface direction.
  return `<article class="${cls}${pop && !b.title ? ' has-pop' : ''}${ctx.order && o === undefined ? ' unplaced' : ''}" dir="auto" data-id="${esc(b.id)}"${ctx.n !== undefined ? ` data-n="${ctx.n}"` : ''}${area}>
    ${b.title ? `<h3 class="blk-title">${inline(b.title)}${pop}</h3>` : pop}
    <div class="blk-body">${fn(b, ctx)}</div>
    <button type="button" class="cut-badge" data-act="expand" title="${esc(t('block.cut.title'))}">${esc(t('block.cut.expand'))}</button>
  </article>`;
}
