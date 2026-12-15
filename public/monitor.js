// Monitor components: the values come from the page's feed (pushed by the agent's scripts) or from
// the block's own `value`. Feed values are untrusted: everything here is escaped text and numbers,
// nothing is a link and nothing sends anything back.
import { t } from './i18n.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const MONITOR_TYPES = ['metric', 'gauge', 'meter', 'ring', 'lamp', 'lamps', 'stages', 'timer', 'spark', 'line',
  'tank', 'bullet', 'digits', 'area', 'bars', 'heatstrip', 'donut', 'stack', 'histogram', 'livetable', 'ticker', 'radar', 'logfeed'];

// ---------- values ----------
// { v, t, has, stale, waiting }: t is the push time (ms) or null for the block's own value.
function read(ctx, bind, fallback, staleAfter) {
  const f = ctx.feed && bind ? ctx.feed.values[bind] : undefined;
  if (f) {
    const stale = staleAfter > 0 && ctx.now - f.t > staleAfter * 1000;
    return { v: f.v, t: f.t, has: true, stale };
  }
  if (fallback !== undefined) return { v: fallback, t: null, has: true, stale: false };
  return { v: null, t: null, has: false, stale: false, waiting: true };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toNum = (v) => (isNum(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const frac = (v, min, max) => clamp01((v - min) / (max - min));

function fmt(v, decimals) {
  const n = toNum(v);
  if (n === null) return v === null || v === undefined ? '—' : String(v);
  if (decimals !== undefined) return n.toFixed(decimals);
  return String(Math.round(n * 100) / 100);
}

// Zones: [{to, tone}], each up to and including `to`; the last may leave `to` out. Without zones
// (or outside them) a component takes the block's own tone as its colour.
function zoneTone(v, zones) {
  const n = toNum(v);
  if (n === null || !zones) return null;
  for (const z of zones) if (z.to === undefined || n <= z.to) return z.tone;
  return zones[zones.length - 1].tone;
}

function zoneRanges(zones, min, max) {
  if (!zones) return [];
  let from = min;
  return zones.map((z) => {
    const to = z.to === undefined ? max : Math.min(max, z.to);
    const r = { from: Math.max(min, from), to, tone: z.tone };
    from = to;
    return r;
  }).filter((r) => r.to > r.from);
}

const toneVar = (tone) => (tone && tone !== 'default' ? `var(--${tone === 'muted' ? 'muted' : tone})` : 'var(--chalk)');

// Common shell: a class per state and a small tag when data stops coming.
function shell(kind, st, inner, tone) {
  const cls = ['mon', `mon-${kind}`, st.stale ? 'stale' : '', st.waiting ? 'waiting' : ''].filter(Boolean).join(' ');
  const tag = st.stale ? `<span class="mon-tag" title="${esc(t('monitor.staleTitle'))}">${esc(t('monitor.stale'))}</span>`
    : st.waiting ? `<span class="mon-tag">${esc(t('monitor.waiting'))}</span>` : '';
  return `<div class="${cls}" style="--mt:${toneVar(tone)}">${inner}${tag}</div>`;
}

// ---------- metric ----------
function metric(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const tone = zoneTone(st.v, b.zones) || b.tone;
  let arrow = '';
  const h = b.bind && ctx.feed && ctx.feed.history[b.bind];
  if (h && h.length > 1) {
    const a = toNum(h[h.length - 2][1]), z = toNum(h[h.length - 1][1]);
    if (a !== null && z !== null && a !== z) {
      const d = z - a;
      arrow = `<span class="mm-delta ${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${esc(fmt(Math.abs(d), b.decimals))}</span>`;
    }
  }
  return shell('metric', st, `<div class="mm-value"><span class="mm-num">${esc(fmt(st.v, b.decimals))}</span>${b.unit ? `<span class="mm-unit">${esc(b.unit)}</span>` : ''}</div>
    ${arrow}${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}`, tone);
}

// ---------- gauge ----------
const GC = { x: 100, y: 96, r: 78 }; // centre and radius; the arc spans 240 degrees
const polar = (deg, r = GC.r) => {
  const a = (deg - 90) * Math.PI / 180;
  return [GC.x + r * Math.cos(a), GC.y + r * Math.sin(a)];
};
function arc(d0, d1, r = GC.r) {
  const [x0, y0] = polar(d0, r), [x1, y1] = polar(d1, r);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${d1 - d0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}
const gdeg = (f) => -120 + 240 * f;

function gauge(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const n = toNum(st.v);
  const f = n === null ? 0 : frac(n, b.min, b.max);
  const tone = zoneTone(n, b.zones) || b.tone;
  const zonesSvg = zoneRanges(b.zones, b.min, b.max).map((z) =>
    `<path d="${arc(gdeg(frac(z.from, b.min, b.max)), gdeg(frac(z.to, b.min, b.max)), GC.r - 7)}" class="g-zone" style="stroke:${toneVar(z.tone)}"/>`).join('');
  const ticks = Array.from({ length: 11 }, (_, i) => {
    const d = gdeg(i / 10);
    const [x0, y0] = polar(d, GC.r + 2), [x1, y1] = polar(d, GC.r - (i % 5 === 0 ? 12 : 6));
    return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>`;
  }).join('');
  const [mx, my] = polar(-120, GC.r + 4), [Mx, My] = polar(120, GC.r + 4);
  const svg = `<svg class="mon-svg" viewBox="0 0 200 150" aria-hidden="true">
    <g class="ink">${zonesSvg}<path d="${arc(-120, 120)}" class="g-arc"/><g class="g-ticks">${ticks}</g></g>
    <g class="g-needle${n === null ? ' off' : ''}" style="transform:rotate(${gdeg(f).toFixed(1)}deg)"><path d="M${GC.x} ${GC.y + 9} L${GC.x} ${GC.y - GC.r + 14}"/></g>
    <circle class="g-hub" cx="${GC.x}" cy="${GC.y}" r="5"/>
    <text class="g-end" x="${mx.toFixed(1)}" y="${(my + 12).toFixed(1)}" text-anchor="middle">${esc(fmt(b.min))}</text>
    <text class="g-end" x="${Mx.toFixed(1)}" y="${(My + 12).toFixed(1)}" text-anchor="middle">${esc(fmt(b.max))}</text>
    <text class="g-val" x="${GC.x}" y="${GC.y + 34}" text-anchor="middle">${esc(fmt(st.v, b.decimals))}<tspan class="g-unit">${b.unit ? ` ${esc(b.unit)}` : ''}</tspan></text>
    ${b.label ? `<text class="g-label" x="${GC.x}" y="${GC.y + 50}" text-anchor="middle">${esc(b.label)}</text>` : ''}
  </svg>`;
  return shell('gauge', st, svg, tone);
}

// ---------- meter ----------
function meter(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const n = toNum(st.v);
  const f = n === null ? 0 : frac(n, b.min, b.max);
  const tone = zoneTone(n, b.zones) || b.tone;
  const value = `<span class="mt-num">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}</span>`;
  if (b.style === 'thermo') {
    const top = 12, bottom = 150, h = bottom - top;
    const marks = zoneRanges(b.zones, b.min, b.max).map((z) => {
      const y1 = bottom - frac(z.from, b.min, b.max) * h, y0 = bottom - frac(z.to, b.min, b.max) * h;
      return `<line class="th-zone" x1="46" y1="${y1.toFixed(1)}" x2="46" y2="${y0.toFixed(1)}" style="stroke:${toneVar(z.tone)}"/>`;
    }).join('');
    const ticks = Array.from({ length: 6 }, (_, i) => `<line x1="38" x2="${i % 5 === 0 ? 44 : 42}" y1="${(bottom - i * h / 5).toFixed(1)}" y2="${(bottom - i * h / 5).toFixed(1)}"/>`).join('');
    const svg = `<svg class="mon-svg th" viewBox="0 0 60 190" aria-hidden="true">
      <rect class="th-fill" x="25" y="${(bottom - f * h).toFixed(1)}" width="10" height="${(f * h + 20).toFixed(1)}" rx="3"/>
      <circle class="th-bulb" cx="30" cy="168" r="13"/>
      <g class="ink"><path class="th-glass" d="M22 ${top} a8 8 0 0 1 16 0 V156 a17 17 0 1 1 -16 0 Z"/><g class="th-ticks">${ticks}</g>${marks}</g>
    </svg>`;
    return shell('meter', st, `<div class="mt-thermo">${svg}<div class="mt-side">${value}${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}</div></div>`, tone);
  }
  const zonesHtml = zoneRanges(b.zones, b.min, b.max).map((z) => {
    const a = frac(z.from, b.min, b.max) * 100, w = (frac(z.to, b.min, b.max) - frac(z.from, b.min, b.max)) * 100;
    return `<span style="--a:${a.toFixed(2)}%;--w:${w.toFixed(2)}%;--zt:${toneVar(z.tone)}"></span>`;
  }).join('');
  return shell('meter', st, `<div class="mt ${b.orient}">
    <div class="mt-head">${b.label ? `<span class="mon-label">${esc(b.label)}</span>` : '<span></span>'}${value}</div>
    <div class="mt-track"><div class="mt-zones">${zonesHtml}</div><i style="--f:${f.toFixed(4)}"></i></div>
    <div class="mt-scale"><span>${esc(fmt(b.min))}</span><span>${esc(fmt(b.max))}</span></div>
  </div>`, tone);
}

// ---------- ring ----------
function ring(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const n = toNum(st.v);
  const f = n === null ? 0 : frac(n, b.min, b.max);
  const tone = zoneTone(n, b.zones) || b.tone;
  const C = 2 * Math.PI * 40;
  const unit = b.unit ?? (b.min === 0 && b.max === 100 ? '%' : '');
  const svg = `<svg class="mon-svg" viewBox="0 0 100 100" aria-hidden="true">
    <circle class="r-track ink" cx="50" cy="50" r="40"/>
    <circle class="r-fill" cx="50" cy="50" r="40" stroke-dasharray="${C.toFixed(2)}" style="stroke-dashoffset:${(C * (1 - f)).toFixed(2)}"/>
    <text class="r-val" x="50" y="${b.label ? 52 : 57}" text-anchor="middle">${esc(fmt(st.v, b.decimals))}<tspan class="r-unit">${esc(unit)}</tspan></text>
    ${b.label ? `<text class="r-label" x="50" y="67" text-anchor="middle">${esc(b.label)}</text>` : ''}
  </svg>`;
  return shell('ring', st, svg, tone);
}

// ---------- lamps ----------
const WORDS = {
  green: ['ok', 'on', 'up', 'pass', 'passed', 'success', 'healthy', 'ready', 'running', 'green', 'true', 'yes', 'online', 'done'],
  red: ['fail', 'failed', 'error', 'down', 'red', 'false', 'no', 'offline', 'dead', 'crit', 'critical'],
  yellow: ['warn', 'warning', 'yellow', 'degraded', 'slow', 'pending', 'starting'],
  blue: ['busy', 'working', 'blue', 'info'],
};
// -> { tone, label, blink, on }
function lampState(v, map, zones) {
  if (map) {
    const m = map.find((x) => x.when === v || (x.when !== null && v !== null && v !== undefined && String(x.when) === String(v)));
    if (m) return { tone: m.tone, label: m.label, blink: !!m.blink, on: m.tone !== 'muted' };
  }
  const z = zoneTone(v, zones);
  if (z) return { tone: z, on: z !== 'muted' };
  if (v === true) return { tone: 'green', on: true };
  if (v === false || v === null || v === undefined) return { tone: 'muted', on: false };
  if (isNum(v)) return v > 0 ? { tone: 'green', on: true } : { tone: 'muted', on: false };
  const w = String(v).trim().toLowerCase();
  for (const [tone, list] of Object.entries(WORDS)) if (list.includes(w)) return { tone, on: true };
  return { tone: 'default', on: true };
}

// A lamp drawn in chalk: a scribbled ball with a highlight, and when lit, chalk strokes around it
// and a grainy smudge instead of a smooth glow. Ray ends are jittered once so it looks hand-drawn.
const RAYS = [0, 45, 90, 135, 180, 225, 270, 315].map((a, i) => {
  const d = (a + [5, -7, 3, -4, 8, -2, 6, -5][i]) * Math.PI / 180, r0 = 31, r1 = [41, 38, 43, 39, 42, 37, 40, 43][i];
  return `M${(r0 * Math.cos(d)).toFixed(1)} ${(r0 * Math.sin(d)).toFixed(1)}L${(r1 * Math.cos(d)).toFixed(1)} ${(r1 * Math.sin(d)).toFixed(1)}`;
}).join('');
function bulb(ls) {
  return `<span class="bulb${ls.on ? ' on' : ''}${ls.blink ? ' blink' : ''}" style="--lt:${toneVar(ls.tone)}"><svg viewBox="-50 -50 100 100" aria-hidden="true">
    <g class="b-halo"><circle r="46" opacity=".07"/><circle r="38" opacity=".1"/><circle r="31" opacity=".14"/></g>
    <path class="b-rays" d="${RAYS}"/>
    <circle class="b-fill" r="21"/><circle class="b-ring" r="23"/>
    <path class="b-hi" d="M-14.5 -6 A15.5 15.5 0 0 1 -5 -14.7"/>
  </svg></span>`;
}

function lamp(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const ls = st.has ? lampState(st.v, b.map, b.zones) : { tone: 'muted', on: false };
  const text = ls.label ?? (st.has ? fmt(st.v) : '');
  return shell('lamp', st, `<div class="lp-one">${bulb(ls)}<div class="lp-text">${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}<div class="lp-val">${esc(text)}</div></div></div>`, ls.tone);
}

function lamps(b, ctx) {
  let stale = 0, waiting = 0;
  const cells = b.items.map((it) => {
    const st = read(ctx, it.bind, it.value, b.stale_after);
    if (st.stale) stale++;
    if (st.waiting) waiting++;
    const ls = st.has ? lampState(st.v, it.map || b.map, b.zones) : { tone: 'muted', on: false };
    const val = ls.label ?? (st.has && typeof st.v !== 'boolean' ? fmt(st.v) : '');
    return `<div class="lps-cell${st.stale ? ' stale' : ''}" title="${esc(val ? `${it.label}: ${val}` : it.label)}">${bulb(ls)}<span class="lps-name">${esc(it.label)}</span>${val ? `<span class="lps-val">${esc(val)}</span>` : ''}</div>`;
  }).join('');
  const all = b.items.length;
  return shell('lamps', { stale: stale === all, waiting: waiting === all }, `<div class="lps">${cells}</div>`);
}

// ---------- stages ----------
function stages(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const v = st.has && st.v !== null ? String(st.v).trim() : '';
  const low = v.toLowerCase();
  const allDone = ['done', 'complete', 'completed', 'finished', 'success'].includes(low);
  const fm = v.match(/^(.+?):(fail|failed|error)$/i);
  const curId = fm ? fm[1] : v;
  const cur = allDone ? b.stages.length : b.stages.findIndex((s) => s.id === curId);
  const items = b.stages.map((s, i) => {
    const state = allDone || (cur >= 0 && i < cur) ? 'done' : i === cur ? (fm ? 'failed' : 'active') : 'todo';
    const mark = state === 'done' ? '✓' : state === 'failed' ? '✕' : '';
    return `<li class="stg ${state}"><span class="stg-dot">${mark}</span><span class="stg-label">${esc(s.label)}</span></li>`;
  }).join('');
  return shell('stages', st, `${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}<ol class="stg-row">${items}</ol>`);
}

// ---------- timer ----------
function when(v) {
  if (isNum(v)) return v < 1e11 ? v * 1000 : v; // epoch seconds or milliseconds
  if (typeof v === 'string' && v.trim()) { const n = Number(v); if (Number.isFinite(n)) return when(n); const d = Date.parse(v); return Number.isFinite(d) ? d : null; }
  return null;
}
function clock(ms) {
  const s = Math.floor(Math.abs(ms) / 1000);
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60, x = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return `${d ? `${d}d ` : ''}${p(h)}:${p(m)}:${p(x)}`;
}
function timer(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const at = when(st.v);
  let text = '--:--:--', up = false, tone = b.tone;
  if (at !== null) {
    const diff = at - ctx.now;
    const mode = b.mode === 'auto' ? (diff > 0 ? 'countdown' : 'elapsed') : b.mode;
    if (mode === 'countdown') { text = clock(Math.max(0, diff)); up = diff <= 0; if (up) tone = 'red'; }
    else text = clock(Math.max(0, -diff));
  }
  return shell('timer', st, `<div class="tm-clock${up ? ' up' : ''}">${esc(text)}</div>
    ${up ? `<div class="tm-up">${esc(t('monitor.timeUp'))}</div>` : ''}${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}`, tone);
}

// ---------- charts ----------
function points(ctx, bind, windowS) {
  const h = (ctx.feed && ctx.feed.history[bind]) || [];
  const from = ctx.now - windowS * 1000;
  return h.filter(([tm, v]) => tm >= from && toNum(v) !== null).map(([tm, v]) => [tm, toNum(v)]);
}
function range(sets, min, max) {
  const all = sets.flat().map(([, v]) => v);
  let lo = min ?? (all.length ? Math.min(...all) : 0), hi = max ?? (all.length ? Math.max(...all) : 1);
  if (hi === lo) { hi += 1; lo -= min === undefined ? 1 : 0; }
  if (min === undefined || max === undefined) { const pad = (hi - lo) * 0.08; if (min === undefined) lo -= pad; if (max === undefined) hi += pad; }
  return [lo, hi];
}
// A gap in the data (the script stopped for a while) breaks the line instead of bridging it.
function path(pts, from, windowS, lo, hi, W, H) {
  const dts = pts.slice(1).map(([tm], i) => tm - pts[i][0]).sort((a, b) => a - b);
  const gap = Math.max(5000, 4 * (dts[dts.length >> 1] || 0));
  return pts.map(([tm, v], i) => `${i && tm - pts[i - 1][0] <= gap ? 'L' : 'M'}${((tm - from) / (windowS * 1000) * W).toFixed(2)} ${(H - (v - lo) / (hi - lo) * H).toFixed(2)}`).join(' ');
}

function spark(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const pts = points(ctx, b.bind, b.window);
  const [lo, hi] = range([pts], b.min, b.max);
  // A spark has no time axis: until the window fills up, the points it has use the whole width.
  const span = pts.length > 1 ? Math.min(b.window, (ctx.now - pts[0][0]) / 1000) : b.window;
  const from = ctx.now - span * 1000;
  const tone = zoneTone(st.v, b.zones) || b.tone;
  const d = path(pts, from, span, lo, hi, 100, 30);
  const area = pts.length && d.lastIndexOf('M') === 0 ? `${d} V30 H${((pts[0][0] - from) / (span * 1000) * 100).toFixed(2)} Z` : ''; // no fill across gaps
  const svg = `<svg class="sp-svg" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path class="sp-area" d="${area}"/><path class="sp-line" d="${d}"/></svg>`;
  const side = b.show_value ? `<div class="sp-side"><span class="sp-num">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}</span>${b.label ? `<span class="mon-label">${esc(b.label)}</span>` : ''}</div>` : '';
  return shell('spark', st, `<div class="sp">${svg}${side}</div>`, tone);
}

const SERIES_TONES = ['blue', 'yellow', 'pink', 'green', 'orange', 'red'];
// Stacked series: every series on one shared timeline (each holds its last value), added up.
function stackSets(sets) {
  const ts = [...new Set(sets.flat().map(([tm]) => tm))].sort((a, b) => a - b);
  const acc = ts.map(() => 0);
  return sets.map((pts) => {
    let j = 0, last = null;
    return ts.map((tm, k) => {
      while (j < pts.length && pts[j][0] <= tm) last = pts[j++][1];
      acc[k] += last ?? 0;
      return [tm, acc[k]];
    });
  });
}
const xy = (pts, from, windowS, lo, hi) => pts.map(([tm, v]) => [((tm - from) / (windowS * 1000) * 100).toFixed(2), (100 - (v - lo) / (hi - lo) * 100).toFixed(2)]);

// line and area share this: area fills under each line (or between stacked lines).
function line(b, ctx, kind = 'line') {
  const area = kind === 'area';
  const raw = b.series.map((s) => points(ctx, s.bind, b.window));
  const sets = area && b.stacked ? stackSets(raw) : raw;
  const [lo, hi] = range(sets, b.min ?? (area ? 0 : undefined), b.max);
  const from = ctx.now - b.window * 1000;
  let stale = 0, waiting = 0;
  const legend = b.series.map((s, i) => {
    const st = read(ctx, s.bind, undefined, b.stale_after);
    if (st.stale) stale++;
    if (st.waiting) waiting++;
    return `<span class="ln-key${st.stale ? ' stale' : ''}" style="--sc:${toneVar(s.tone || SERIES_TONES[i % 6])}"><i></i>${esc(s.label)} <b>${esc(fmt(st.v, b.decimals))}${b.unit ? esc(b.unit) : ''}</b></span>`;
  }).join('');
  const bands = b.min !== undefined && b.max !== undefined ? zoneRanges(b.zones, lo, hi).map((z) =>
    `<rect class="ln-band" x="0" width="100" y="${(100 - (z.to - lo) / (hi - lo) * 100).toFixed(2)}" height="${((z.to - z.from) / (hi - lo) * 100).toFixed(2)}" style="fill:${toneVar(z.tone)}"/>`).join('') : '';
  const grid = [25, 50, 75].map((y) => `<line class="ln-grid" x1="0" x2="100" y1="${y}" y2="${y}"/>`).join('');
  const lines = sets.map((pts, i) => `<path class="ln-line" style="stroke:${toneVar(b.series[i].tone || SERIES_TONES[i % 6])}" d="${path(pts, from, b.window, lo, hi, 100, 100)}"/>`).join('');
  const fills = !area ? '' : sets.map((pts, i) => {
    if (pts.length < 2) return '';
    const top = xy(pts, from, b.window, lo, hi);
    const below = b.stacked && i ? xy(sets[i - 1], from, b.window, lo, hi).reverse() : [[top[top.length - 1][0], 100], [top[0][0], 100]];
    return `<path class="ln-fill" style="fill:${toneVar(b.series[i].tone || SERIES_TONES[i % 6])}" d="M${[...top, ...below].map((q) => q.join(' ')).join(' L')} Z"/>`;
  }).join('');
  const span = b.window >= 3600 ? `${Math.round(b.window / 360) / 10}h` : b.window >= 60 ? `${Math.round(b.window / 6) / 10}m` : `${b.window}s`;
  return shell('line', { stale: stale === b.series.length, waiting: waiting === b.series.length }, `<div class="ln-legend">${legend}</div>
    <div class="ln-plot" dir="ltr">
      <span class="ln-y hi">${esc(fmt(hi, b.decimals ?? (hi - lo < 10 ? 1 : 0)))}</span><span class="ln-y lo">${esc(fmt(lo, b.decimals ?? (hi - lo < 10 ? 1 : 0)))}</span>
      <svg class="ln-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${bands}${grid}<path class="ln-axis" d="M0 0 V100 H100"/>${fills}${lines}</svg>
      <span class="ln-x from">−${esc(span)}</span><span class="ln-x to">${esc(t('monitor.now'))}</span>
    </div>`);
}

// ---------- batch 2 ----------
// tank: a liquid level, or a battery
function tank(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const n = toNum(st.v);
  const f = n === null ? 0 : frac(n, b.min, b.max);
  const tone = zoneTone(n, b.zones) || b.tone;
  const value = `<span class="mt-num">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}</span>`;
  const label = b.label ? `<div class="mon-label">${esc(b.label)}</div>` : '';
  if (b.shape === 'battery') {
    const svg = `<svg class="mon-svg tk-svg" viewBox="0 0 170 80" aria-hidden="true">
      <rect class="tk-fill" x="12" y="16" width="${(130 * f).toFixed(1)}" height="48" rx="4"/>
      <g class="ink"><rect class="tk-shell" x="4" y="8" width="146" height="64" rx="10"/><rect class="tk-nub" x="152" y="28" width="11" height="24" rx="3"/></g>
      <text class="tk-val" x="77" y="47" text-anchor="middle" dominant-baseline="middle">${esc(fmt(st.v, b.decimals))}${b.unit ? esc(b.unit) : ''}</text>
    </svg>`;
    return shell('tank', st, `<div class="tk battery">${svg}${label}</div>`, tone);
  }
  const top = 140 - f * 128;
  const wave = f > 0 ? `<path class="tk-wave" d="M14 ${top.toFixed(1)} q9 -4 18 0 t18 0 t18 0 t18 0"/>` : '';
  const ticks = [0.25, 0.5, 0.75].map((q) => `<line x1="80" x2="88" y1="${(140 - q * 128).toFixed(1)}" y2="${(140 - q * 128).toFixed(1)}"/>`).join('');
  const svg = `<svg class="mon-svg tk-svg" viewBox="0 0 100 150" aria-hidden="true">
    <rect class="tk-fill" x="14" y="${top.toFixed(1)}" width="72" height="${(f * 128).toFixed(1)}" rx="5"/>${wave}
    <g class="ink"><rect class="tk-shell" x="8" y="6" width="84" height="140" rx="12"/><g class="tk-ticks">${ticks}</g></g>
  </svg>`;
  return shell('tank', st, `<div class="tk">${svg}<div class="mt-side">${value}${label}</div></div>`, tone);
}

// bullet: a value bar against a target mark, over shaded ranges
function bullet(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const tg = read(ctx, b.target_bind, b.target, b.stale_after);
  const n = toNum(st.v), tn = toNum(tg.v);
  const tone = zoneTone(n, b.zones) || b.tone;
  const pct = (v) => (frac(v, b.min, b.max) * 100).toFixed(2);
  const bands = zoneRanges(b.zones, b.min, b.max).map((z) => `<span style="--a:${pct(z.from)}%;--w:${(pct(z.to) - pct(z.from)).toFixed(2)}%;--zt:${toneVar(z.tone)}"></span>`).join('');
  return shell('bullet', st, `<div class="bl">
    <div class="mt-head">${b.label ? `<span class="mon-label">${esc(b.label)}</span>` : '<span></span>'}<span class="mt-num">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}${tn !== null ? `<small class="bl-of"> / ${esc(fmt(tn, b.decimals))}</small>` : ''}</span></div>
    <div class="bl-track"><div class="bl-zones">${bands}</div><i class="bl-bar" style="--f:${n === null ? 0 : pct(n) / 100}"></i>${tn !== null ? `<b class="bl-target" style="--t:${pct(tn)}%"></b>` : ''}</div>
    <div class="mt-scale"><span>${esc(fmt(b.min))}</span><span>${esc(fmt(b.max))}</span></div>
  </div>`, tone);
}

// digits: a seven-segment display, or flip cards
const SEG = { a: 'M10 3H40L36 9H14Z', b: 'M43 6V44L37 40V12Z', c: 'M43 46V84L37 78V50Z', d: 'M10 87L14 81H36L40 87Z', e: 'M7 46L13 50V78L7 84Z', f: 'M7 6L13 12V40L7 44Z', g: 'M10 45L14 41H36L40 45L36 49H14Z' };
const DIGIT = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '' };
function digits(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const tone = zoneTone(st.v, b.zones) || b.tone;
  let text = st.has ? fmt(st.v, b.decimals) : '';
  if (b.pad && /^-?\d/.test(text)) { const neg = text.startsWith('-'); const [i, d] = text.replace('-', '').split('.'); text = `${neg ? '-' : ''}${i.padStart(b.pad, '0')}${d !== undefined ? `.${d}` : ''}`; }
  if (!text) text = '-'.repeat(b.pad || 2);
  const unit = b.unit ? `<span class="dg-unit">${esc(b.unit)}</span>` : '';
  const label = b.label ? `<div class="mon-label">${esc(b.label)}</div>` : '';
  if (b.style === 'flip') {
    const cards = [...text].map((ch) => (/[.:,]/.test(ch) ? `<span class="dg-sep">${esc(ch)}</span>` : `<span class="dg-card">${esc(ch)}</span>`)).join('');
    return shell('digits', st, `<div class="dg flip"><div class="dg-row" dir="ltr">${cards}${unit}</div>${label}</div>`, tone);
  }
  let x = 0;
  const cells = [...text].map((ch) => {
    if (ch === '.' || ch === ',') { const g = `<circle class="sg on" cx="${x + 6}" cy="84" r="3.6"/>`; x += 12; return g; }
    if (ch === ':') { const g = `<circle class="sg on" cx="${x + 7}" cy="30" r="3.6"/><circle class="sg on" cx="${x + 7}" cy="60" r="3.6"/>`; x += 14; return g; }
    const lit = DIGIT[ch] ?? '';
    const g = `<g transform="translate(${x} 0)">${Object.entries(SEG).map(([s, d]) => `<path class="sg${lit.includes(s) ? ' on' : ''}" d="${d}"/>`).join('')}</g>`;
    x += 54;
    return g;
  }).join('');
  return shell('digits', st, `<div class="dg"><div class="dg-row" dir="ltr"><svg class="dg-svg" viewBox="-2 0 ${x + 2} 90" aria-hidden="true">${cells}</svg>${unit}</div>${label}</div>`, tone);
}

const itemTone = (it, i, v, zones, fallback) => it.tone || zoneTone(v, zones) || fallback || SERIES_TONES[i % 6];
function readItems(ctx, items, staleAfter) {
  return items.map((it) => { const st = read(ctx, it.bind, it.value, staleAfter); return { it, st, n: toNum(st.v) }; });
}
const allState = (rows) => ({ stale: rows.length > 0 && rows.every((r) => r.st.stale), waiting: rows.length > 0 && rows.every((r) => r.st.waiting) });

// bars: one bar per item
function bars(b, ctx) {
  const rows = readItems(ctx, b.items, b.stale_after);
  const top = b.max ?? Math.max(b.min + 1, ...rows.map((r) => r.n ?? b.min));
  const cells = rows.map(({ it, st, n }, i) => {
    const f = n === null ? 0 : frac(n, b.min, top);
    return `<div class="br-item${st.stale ? ' stale' : ''}" style="--bc:${toneVar(itemTone(it, i, n, b.zones, b.tone))};--f:${f.toFixed(4)}">
      <span class="br-val">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}</span><span class="br-slot"><i></i></span><span class="br-label">${esc(it.label)}</span></div>`;
  }).join('');
  return shell('bars', allState(rows), `<div class="br ${b.orient}">${cells}</div>`);
}

// heatstrip: the recent history of one key as a row of cells, darker = higher
function heatstrip(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const pts = points(ctx, b.bind, b.window);
  const w = (b.window * 1000) / b.buckets, from = ctx.now - b.window * 1000;
  const bins = Array.from({ length: b.buckets }, () => []);
  for (const [tm, v] of pts) bins[Math.min(b.buckets - 1, Math.floor((tm - from) / w))].push(v);
  const agg = (vs) => (!vs.length ? null : b.agg === 'max' ? Math.max(...vs) : b.agg === 'min' ? Math.min(...vs) : b.agg === 'sum' ? vs.reduce((s, v) => s + v, 0) : b.agg === 'count' ? vs.length : vs.reduce((s, v) => s + v, 0) / vs.length);
  const vals = bins.map(agg);
  const known = vals.filter((v) => v !== null);
  const lo = b.min ?? (known.length ? Math.min(...known) : 0), hi = b.max ?? (known.length ? Math.max(...known) : 1);
  const span = b.window >= 3600 ? `${Math.round(b.window / 360) / 10}h` : b.window >= 60 ? `${Math.round(b.window / 6) / 10}m` : `${b.window}s`;
  const cells = vals.map((v) => {
    if (v === null) return '<i class="hs-cell empty"></i>';
    const z = zoneTone(v, b.zones);
    const k = hi > lo ? frac(v, lo, hi) : 1;
    return `<i class="hs-cell" style="--hc:${toneVar(z || b.tone)};--k:${z ? 1 : (0.15 + 0.85 * k).toFixed(3)}" title="${esc(fmt(v, b.decimals))}"></i>`;
  }).join('');
  return shell('heatstrip', st, `<div class="mt-head">${b.label ? `<span class="mon-label">${esc(b.label)}</span>` : '<span></span>'}<span class="mt-num">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}</span></div>
    <div class="hs-row" dir="ltr">${cells}</div><div class="mt-scale" dir="ltr"><span>−${esc(span)}</span><span>${esc(t('monitor.now'))}</span></div>`, b.tone);
}

// donut: how a total splits up
function legendRows(rows, b, total) {
  return rows.map(({ it, st, n }, i) => `<li class="lg-row${st.stale ? ' stale' : ''}" style="--sc:${toneVar(itemTone(it, i, null, null, null))}"><i></i><span class="lg-name">${esc(it.label)}</span><b>${esc(fmt(st.v, b.decimals))}${b.unit ? esc(b.unit) : ''}</b>${total > 0 && n !== null ? `<small>${Math.round(Math.max(0, n) / total * 100)}%</small>` : ''}</li>`).join('');
}
function donut(b, ctx) {
  const rows = readItems(ctx, b.items, b.stale_after);
  const total = rows.reduce((s, r) => s + Math.max(0, r.n ?? 0), 0);
  const C = 2 * Math.PI * 38;
  let off = 0;
  const segs = total > 0 ? rows.map(({ it, n }, i) => {
    const len = (Math.max(0, n ?? 0) / total) * C;
    const s = len > 0 ? `<circle class="dn-seg" cx="50" cy="50" r="38" stroke-dasharray="${Math.max(0, len - 1).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" style="stroke:${toneVar(itemTone(it, i, null, null, null))}"/>` : '';
    off += len;
    return s;
  }).join('') : '';
  const svg = `<svg class="mon-svg dn-svg" viewBox="0 0 100 100" aria-hidden="true"><circle class="dn-track ink" cx="50" cy="50" r="38"/><g class="dn-segs">${segs}</g>
    <text class="dn-total" x="50" y="${b.center ? 52 : 56}" text-anchor="middle">${esc(fmt(total, b.decimals))}</text>${b.center ? `<text class="dn-center" x="50" y="65" text-anchor="middle">${esc(b.center)}</text>` : ''}</svg>`;
  return shell('donut', allState(rows), `<div class="dn">${svg}<ul class="lg">${legendRows(rows, b, total)}</ul></div>`);
}

// stack: one bar split by share (of max, or of the total)
function stack(b, ctx) {
  const rows = readItems(ctx, b.items, b.stale_after);
  const total = rows.reduce((s, r) => s + Math.max(0, r.n ?? 0), 0);
  const whole = b.max ?? total;
  const segs = whole > 0 ? rows.map(({ it, n }, i) => `<i style="--w:${(Math.max(0, n ?? 0) / whole * 100).toFixed(2)}%;--sc:${toneVar(itemTone(it, i, null, null, null))}"></i>`).join('') : '';
  return shell('stack', allState(rows), `<div class="sk"><div class="sk-bar" dir="ltr">${segs}</div><ul class="lg">${legendRows(rows, b, whole)}</ul></div>`);
}

// histogram: how the recent values of one key are spread
function histogram(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const vs = points(ctx, b.bind, b.window).map(([, v]) => v);
  const lo = b.min ?? (vs.length ? Math.min(...vs) : 0);
  let hi = b.max ?? (vs.length ? Math.max(...vs) : 1);
  if (hi <= lo) hi = lo + 1;
  const counts = Array(b.bins).fill(0);
  for (const v of vs) if (v >= lo && v <= hi) counts[Math.min(b.bins - 1, Math.floor((v - lo) / (hi - lo) * b.bins))]++;
  const top = Math.max(1, ...counts);
  const bw = 100 / b.bins;
  const rects = counts.map((c, i) => `<rect class="hg-bar" x="${(i * bw + bw * 0.08).toFixed(2)}" width="${(bw * 0.84).toFixed(2)}" y="${(60 - c / top * 58).toFixed(2)}" height="${(c / top * 58).toFixed(2)}"/>`).join('');
  const n = toNum(st.v);
  const mark = n !== null && n >= lo && n <= hi ? `<line class="hg-now" x1="${frac(n, lo, hi) * 100}" x2="${frac(n, lo, hi) * 100}" y1="0" y2="60"/>` : '';
  const d = b.decimals ?? (hi - lo < 10 ? 1 : 0);
  return shell('histogram', st, `<div class="mt-head">${b.label ? `<span class="mon-label">${esc(b.label)}</span>` : '<span></span>'}<span class="mt-num">${esc(fmt(st.v, b.decimals))}${b.unit ? `<small>${esc(b.unit)}</small>` : ''}</span></div>
    <svg class="hg-svg" viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true">${rects}<path class="ln-axis" d="M0 60 H100"/>${mark}</svg>
    <div class="mt-scale" dir="ltr"><span>${esc(fmt(lo, d))}</span><span>${esc(fmt(hi, d))}</span></div>`, zoneTone(n, b.zones) || b.tone);
}

// livetable: a table whose cells are feed values
function livetable(b, ctx) {
  let stale = 0, waiting = 0, count = 0;
  const body = b.rows.map((r) => `<tr><th>${esc(r.label)}</th>${r.cells.map((cell) => {
    const st = read(ctx, cell.bind, cell.value, b.stale_after);
    count++; if (st.stale) stale++; if (st.waiting) waiting++;
    const tone = zoneTone(st.v, cell.zones || b.zones);
    const unit = cell.unit ?? b.unit;
    return `<td class="${st.stale ? 'stale' : ''}${st.waiting ? ' waiting' : ''}"${tone ? ` style="--cc:${toneVar(tone)}"` : ''}>${esc(fmt(st.v, cell.decimals ?? b.decimals))}${unit && st.has ? `<small>${esc(unit)}</small>` : ''}</td>`;
  }).join('')}</tr>`).join('');
  return shell('livetable', { stale: count > 0 && stale === count, waiting: count > 0 && waiting === count },
    `<table class="lt"><thead><tr>${b.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`);
}

// ticker: the last few values of one key, newest first
const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`; };
function ticker(b, ctx) {
  const st = read(ctx, b.bind, b.value, b.stale_after);
  const h = ((ctx.feed && ctx.feed.history[b.bind]) || []).slice(-b.count).reverse();
  const list = h.length ? h : st.has ? [[st.t, st.v]] : [];
  const items = list.map(([tm, v], i) => `<li class="tc-ev${i ? '' : ' new'}"><time>${tm ? esc(ago(ctx.now - tm)) : ''}</time><span>${esc(fmt(v, b.decimals))}${b.unit && isNum(v) ? esc(b.unit) : ''}</span></li>`).join('');
  return shell('ticker', st, `${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}<ol class="tc-list">${items}</ol>`, b.tone);
}

// logfeed: the lines pushed to one key, newest first, as many as fit; a click opens one in full (app.js).
// A leading level word (ERROR, [warn], ok: ...) colours the line.
const LEVELS = [[/^(fatal|crit|critical|err|error|fail|failed|failure)$/i, 'red'], [/^(warn|warning)$/i, 'orange'],
  [/^(ok|success|done|pass|passed)$/i, 'green'], [/^(info|notice)$/i, 'blue'], [/^(debug|trace|verbose)$/i, 'muted']];
export function logLevel(v) {
  const w = (/^\s*[[(]?([A-Za-z]{2,8})[\])]?(?=[\s:\]-]|$)/.exec(String(v ?? '')) || [])[1];
  const hit = w && LEVELS.find(([re]) => re.test(w));
  return hit ? hit[1] : null;
}
const logClock = (tm) => new Date(tm).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
function logfeed(b, ctx) {
  const st = read(ctx, b.bind, undefined, b.stale_after);
  const h = ((ctx.feed && ctx.feed.history[b.bind]) || []).slice(-b.keep).reverse();
  const rows = h.map(([tm, v]) => {
    const text = typeof v === 'string' ? v : fmt(v);
    const lines = text.split('\n');
    const lvl = logLevel(text);
    return `<li class="lf-row${lvl ? ` lv-${lvl}` : ''}"${lvl ? ` style="--lc:${toneVar(lvl)}"` : ''}><button type="button" class="lf-open" data-open="log" data-t="${tm}" title="${esc(t('block.entries.open'))}"><time>${tm ? esc(logClock(tm)) : ''}</time><span class="lf-text">${esc(lines[0])}</span>${lines.length > 1 ? `<span class="lf-more">+${lines.length - 1}</span>` : ''}</button></li>`;
  }).join('');
  return shell('logfeed', { ...st, waiting: !h.length }, `${b.label ? `<div class="mon-label">${esc(b.label)}</div>` : ''}<ol class="lf-list">${rows}</ol>`);
}

// radar: several values on spokes, as one shape
function radar(b, ctx) {
  const rows = b.axes.map((a) => { const st = read(ctx, a.bind, a.value, b.stale_after); return { a, st, n: toNum(st.v) }; });
  const N = rows.length, R = 76, C = 100;
  const at = (i, r) => { const ang = (-90 + 360 * i / N) * Math.PI / 180; return [C + r * Math.cos(ang), C + r * Math.sin(ang)]; };
  const poly = (r) => rows.map((_, i) => at(i, r).map((v) => v.toFixed(1)).join(',')).join(' ');
  const rings = [0.25, 0.5, 0.75, 1].map((q) => `<polygon class="rd-ring" points="${poly(R * q)}"/>`).join('');
  const spokes = rows.map((_, i) => { const [x, y] = at(i, R); return `<line class="rd-spoke" x1="${C}" y1="${C}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`; }).join('');
  const shape = rows.map(({ a, n }, i) => at(i, R * (n === null ? 0 : frac(n, b.min, a.max ?? b.max))).map((v) => v.toFixed(1)).join(',')).join(' ');
  const labels = rows.map(({ a, st }, i) => {
    const [x, y] = at(i, R + 12);
    const anchor = Math.abs(x - C) < 8 ? 'middle' : x > C ? 'start' : 'end';
    return `<text class="rd-label${st.stale ? ' stale' : ''}" x="${x.toFixed(1)}" y="${(y + 6).toFixed(1)}" text-anchor="${anchor}">${esc(a.label)} <tspan class="rd-val">${esc(fmt(st.v, b.decimals))}</tspan></text>`;
  }).join('');
  const svg = `<svg class="mon-svg rd-svg" viewBox="-70 -2 340 206" aria-hidden="true"><g class="ink">${rings}${spokes}</g><polygon class="rd-shape" points="${shape}"/>${labels}</svg>`;
  return shell('radar', allState(rows), svg, b.tone);
}

// Other callers (the admin panel's version preview) may pass no feed and no clock.
export const MONITOR_RENDERERS = Object.fromEntries(Object.entries({
  metric, gauge, meter, ring, lamp, lamps, stages, timer, spark, line,
  tank, bullet, digits, area: (b, ctx) => line(b, ctx, 'area'), bars, heatstrip, donut, stack, histogram, livetable, ticker, radar, logfeed,
})
  .map(([k, fn]) => [k, (b, ctx = {}) => fn(b, { ...ctx, now: ctx.now ?? Date.now() })]));

// ---------- live updates ----------
// Update an element in place from fresh markup, so CSS transitions (needles, fills) animate
// instead of the whole block being replaced. Falls back to replacing a subtree whose shape changed.
export function morph(el, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  const fresh = tpl.content.firstElementChild;
  if (!fresh) return;
  sync(el, fresh);
}
function sync(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { a.replaceWith(b.cloneNode(true)); return; }
  if (a.nodeType === 3) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  if (a.nodeType !== 1) return;
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  const ac = [...a.childNodes], bc = [...b.childNodes];
  if (ac.length !== bc.length) { a.replaceChildren(...bc.map((n) => n.cloneNode(true))); return; }
  for (let i = 0; i < ac.length; i++) sync(ac[i], bc[i]);
}
