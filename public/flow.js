// Flowchart block: lays out nodes in ranks (longest path, cycles broken by DFS back edges),
// orders each rank by barycenter sweeps, and draws chalk-style SVG inline so it can use the
// board's font and colours. All text is escaped; nothing from the agent is inserted as markup.
import { esc } from './render.js';
import { t } from './i18n.js';
import { flowStyle } from './themes.js';

const FS = 14;            // label font size
const LH = 18;            // label line height
const PAD_X = 14;
const PAD_Y = 9;
const MAX_TEXT_W = 150;   // wrap labels wider than this
const NODE_GAP = 24;
const CJK = /[⺀-鿿가-힯豈-﫿＀-￯]/;
const TONES = ['yellow', 'pink', 'red', 'blue', 'green', 'orange', 'muted'];

export const color = (tone, def = 'var(--chalk)') => (tone === 'muted' ? 'var(--chalk-dim)' : TONES.includes(tone) ? `var(--${tone})` : def);
const charW = (ch) => (CJK.test(ch) ? FS : FS * 0.58);
export const textW = (s) => [...s].reduce((w, ch) => w + charW(ch), 0);

// Greedy wrap: CJK may break anywhere, latin breaks at the last space when possible.
export function wrap(label, maxW = MAX_TEXT_W) {
  const out = [];
  for (const para of String(label).split('\n')) {
    let line = '';
    for (const ch of para) {
      if (line && textW(line + ch) > maxW) {
        const sp = line.lastIndexOf(' ');
        if (!CJK.test(ch) && sp > 0) { out.push(line.slice(0, sp)); line = line.slice(sp + 1) + ch; }
        else { out.push(line); line = ch.trim() ? ch : ''; }
      } else line += ch;
    }
    out.push(line);
  }
  return out.slice(0, 6);
}

function measure(n) {
  const lines = wrap(n.label || n.id);
  const tw = Math.max(...lines.map(textW), FS * 2);
  let w = Math.max(64, tw + PAD_X * 2);
  let h = Math.max(36, lines.length * LH + PAD_Y * 2);
  if (n.shape === 'diamond') { w = w * 1.45 + 10; h = h * 1.5 + 6; }
  if (n.shape === 'circle') { w = h = Math.max(w, h) + 6; }
  if (n.shape === 'cylinder') h += 12;
  return { ...n, lines, w: Math.round(w), h: Math.round(h) };
}

function layout(doc) {
  const nodes = doc.nodes.map(measure);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = doc.edges.filter((e) => byId.has(e.from) && byId.has(e.to));

  // Break cycles: DFS in declaration order, edges into the current stack are back edges.
  const out = new Map(nodes.map((n) => [n.id, []]));
  edges.forEach((e, i) => out.get(e.from).push(i));
  const st = new Map();
  const back = new Set();
  const dfs = (id) => {
    st.set(id, 1);
    for (const i of out.get(id)) {
      const t = edges[i].to;
      if (t === id || st.get(t) === 1) back.add(i);
      else if (!st.get(t)) dfs(t);
    }
    st.set(id, 2);
  };
  nodes.forEach((n) => { if (!st.get(n.id)) dfs(n.id); });

  // Longest-path ranks over forward edges.
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    edges.forEach((e, i) => {
      if (back.has(i)) return;
      const r = rank.get(e.from) + 1;
      if (r > rank.get(e.to)) { rank.set(e.to, r); changed = true; }
    });
    if (!changed) break;
  }
  const maxRank = Math.max(0, ...rank.values());
  const layers = Array.from({ length: maxRank + 1 }, () => []);
  nodes.forEach((n) => layers[rank.get(n.id)].push(n));

  // Forward edges spanning several ranks get a dummy point in every rank they cross, so they
  // are ordered and spaced like nodes and route around the nodes in between instead of
  // through them. A labelled edge's first dummy reserves room for its label.
  const tb = doc.direction === 'TB';
  const segs = []; // [from, to] pairs used for ordering
  const dummies = new Map(); // edge index -> dummy nodes
  edges.forEach((e, i) => {
    if (back.has(i)) return;
    const r0 = rank.get(e.from);
    const r1_ = rank.get(e.to);
    if (r1_ - r0 <= 1) { if (r1_ > r0) segs.push([e.from, e.to]); return; }
    const chain = [];
    for (let r = r0 + 1; r < r1_; r++) {
      const lw = e.label && r === r0 + 1 ? textW(e.label) * 0.86 + 10 : 0;
      const d = { id: `\u0000d${i}_${r}`, dummy: true, w: tb ? (lw || 12) : lw, h: tb ? (lw ? 22 : 0) : (lw ? 22 : 12) };
      layers[r].push(d);
      chain.push(d);
    }
    dummies.set(i, chain);
    [e.from, ...chain.map((d) => d.id), e.to].reduce((a, b) => { segs.push([a, b]); return b; });
  });

  // Barycenter ordering, a few down/up sweeps.
  const pos = new Map();
  const index = () => layers.forEach((L) => L.forEach((n, i) => pos.set(n.id, i)));
  index();
  const neighbours = (id, dir) => segs.filter(([f, t]) => (dir < 0 ? t === id : f === id)).map(([f, t]) => (dir < 0 ? f : t));
  for (let sweep = 0; sweep < 4; sweep++) {
    const dir = sweep % 2 ? 1 : -1;
    const order = dir < 0 ? layers.slice(1) : layers.slice(0, -1).reverse();
    for (const L of order) {
      const bc = new Map(L.map((n) => {
        const nb = neighbours(n.id, dir);
        return [n.id, nb.length ? nb.reduce((s, id) => s + pos.get(id), 0) / nb.length : pos.get(n.id)];
      }));
      L.sort((a, b) => bc.get(a.id) - bc.get(b.id) || pos.get(a.id) - pos.get(b.id));
      L.forEach((n, i) => pos.set(n.id, i));
    }
  }

  // Coordinates. "main" runs along the ranks, "cross" across them.
  const mainSize = (n) => (tb ? n.h : n.w);
  const crossSize = (n) => (tb ? n.w : n.h);
  const labelW = Math.max(0, ...edges.map((e) => (e.label ? textW(e.label) * 0.86 : 0)));
  const rankGap = tb ? Math.max(56, edges.some((e) => e.label) ? 70 : 0) : Math.max(64, labelW + 64);
  const crossTotal = (L) => L.reduce((s, n) => s + crossSize(n), 0) + NODE_GAP * (L.length - 1);
  const maxCross = Math.max(...layers.map(crossTotal));
  let main = 0;
  for (const L of layers) {
    const thick = Math.max(...L.map(mainSize));
    let cross = (maxCross - crossTotal(L)) / 2;
    for (const n of L) {
      const m = main + thick / 2;
      const c = cross + crossSize(n) / 2;
      n.x = tb ? c : m;
      n.y = tb ? m : c;
      cross += crossSize(n) + NODE_GAP;
    }
    main += thick + rankGap;
  }

  // Edge geometry: forward edges leave the far side and enter the near side; same-rank and
  // back edges arc around the side of the ranks.
  const side = (n, s) => ({
    r: { x: n.x + n.w / 2, y: n.y }, l: { x: n.x - n.w / 2, y: n.y },
    b: { x: n.x, y: n.y + n.h / 2 }, t: { x: n.x, y: n.y - n.h / 2 },
  }[s]);
  const paths = edges.map((e, i) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    const dr = rank.get(b.id) - rank.get(a.id);
    let p1, p2, c1, c2;
    if (a === b) {
      p1 = side(a, tb ? 'r' : 't'); p2 = side(a, tb ? 'b' : 'r');
      const o = 30;
      c1 = tb ? { x: p1.x + o, y: p1.y } : { x: p1.x, y: p1.y - o };
      c2 = tb ? { x: p2.x, y: p2.y + o } : { x: p2.x + o, y: p2.y };
    } else if (dummies.has(i)) {
      // Through the dummy points: horizontal (LR) / vertical (TB) tangents at every joint.
      const pts = [side(a, tb ? 'b' : 'r'), ...dummies.get(i).map((d) => ({ x: d.x, y: d.y })), side(b, tb ? 't' : 'l')];
      const segsOut = [];
      for (let k = 0; k < pts.length - 1; k++) {
        const q1 = pts[k], q2 = pts[k + 1];
        const kk = Math.max(20, (tb ? q2.y - q1.y : q2.x - q1.x) / 2);
        segsOut.push({ p1: q1, c1: tb ? { x: q1.x, y: q1.y + kk } : { x: q1.x + kk, y: q1.y }, c2: tb ? { x: q2.x, y: q2.y - kk } : { x: q2.x - kk, y: q2.y }, p2: q2 });
      }
      return { e, segs: segsOut, mid: pts[1] };
    } else if (dr > 0 && !back.has(i)) {
      p1 = side(a, tb ? 'b' : 'r'); p2 = side(b, tb ? 't' : 'l');
      const k = Math.max(20, (tb ? p2.y - p1.y : p2.x - p1.x) / 2);
      c1 = tb ? { x: p1.x, y: p1.y + k } : { x: p1.x + k, y: p1.y };
      c2 = tb ? { x: p2.x, y: p2.y - k } : { x: p2.x - k, y: p2.y };
    } else if (dr === 0) {
      const down = (tb ? b.x > a.x : b.y > a.y);
      const adjacent = Math.abs(pos.get(a.id) - pos.get(b.id)) === 1;
      p1 = side(a, tb ? (down ? 'r' : 'l') : (down ? 'b' : 't'));
      p2 = side(b, tb ? (down ? 'l' : 'r') : (down ? 't' : 'b'));
      const bulge = adjacent ? 0 : 46;
      c1 = tb ? { x: p1.x, y: p1.y + bulge } : { x: p1.x + bulge, y: p1.y };
      c2 = tb ? { x: p2.x, y: p2.y + bulge } : { x: p2.x + bulge, y: p2.y };
      if (adjacent) { c1 = { x: (p1.x * 2 + p2.x) / 3, y: (p1.y * 2 + p2.y) / 3 }; c2 = { x: (p1.x + p2.x * 2) / 3, y: (p1.y + p2.y * 2) / 3 }; }
    } else {
      // Back edge: leave and enter on the outer (top / left) side, arcing past the ranks between.
      p1 = side(a, tb ? 'l' : 't'); p2 = side(b, tb ? 'l' : 't');
      const span = Math.abs(dr) + 1;
      const edge = tb ? Math.min(a.x - a.w / 2, b.x - b.w / 2) : Math.min(a.y - a.h / 2, b.y - b.h / 2);
      const o = edge - 22 - 8 * span;
      c1 = tb ? { x: o, y: p1.y } : { x: p1.x, y: o };
      c2 = tb ? { x: o, y: p2.y } : { x: p2.x, y: o };
    }
    const mid = { x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8, y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8 };
    return { e, segs: [{ p1, c1, c2, p2 }], mid };
  });

  // Bounds: nodes, control hulls and labels.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  nodes.forEach((n) => { grow(n.x - n.w / 2, n.y - n.h / 2); grow(n.x + n.w / 2, n.y + n.h / 2); });
  paths.forEach((p) => {
    p.segs.forEach((g) => [g.p1, g.p2, g.c1, g.c2].forEach((q) => grow(q.x, q.y)));
    if (p.e.label) { const w = textW(p.e.label) * 0.86 / 2 + 6; grow(p.mid.x - w, p.mid.y - 10); grow(p.mid.x + w, p.mid.y + 10); }
  });
  const M = 10;
  return { nodes, paths, box: { x: x0 - M, y: y0 - M, w: x1 - x0 + 2 * M, h: y1 - y0 + 2 * M } };
}


// ---------- hand-drawn strokes ----------
// Deliberately untidy: every stroke is drawn twice with different jitter, straight lines bow
// a little and overshoot their corners, closed curves overlap where they start. The jitter is
// seeded from ids, so a board re-render draws exactly the same sketch.
export function rng(seedStr) {
  let h = 2166136261;
  for (const ch of seedStr) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h += 0x6D2B79F5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const r1 = (v) => Math.round(v * 10) / 10;
// Stroke style of the active theme (set per drawing by flowSvg): rough scales every jitter
// (1 = chalk, 0 = ruler-straight), twice keeps the sketchy second stroke, w scales stroke widths.
let S = { rough: 1, twice: true, w: 1 };
// For other diagrams drawn with these strokes (mindmap.js): take the active theme's style.
export function useStroke() { S = flowStyle(); return S; }
export const sw = (v) => r1(v * S.w);
export const J = (rand, a) => (rand() * 2 - 1) * a * S.rough;

// One rough straight line: jittered ends, overshoot, bowed middle.
export function roughLine(a, b, rand, { amp = 2.2, over = 4 } = {}) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const o1 = over * S.rough * (0.3 + rand()), o2 = over * S.rough * (0.3 + rand());
  const s = { x: a.x - ux * o1 + J(rand, amp), y: a.y - uy * o1 + J(rand, amp) };
  const e = { x: b.x + ux * o2 + J(rand, amp), y: b.y + uy * o2 + J(rand, amp) };
  const bow = J(rand, Math.min(6, 1 + len / 40));
  const m = { x: (s.x + e.x) / 2 - uy * bow, y: (s.y + e.y) / 2 + ux * bow };
  return `M${r1(s.x)},${r1(s.y)} Q${r1(m.x)},${r1(m.y)} ${r1(e.x)},${r1(e.y)}`;
}

// Smooth rough curve through points (quadratic through midpoints).
export function roughCurve(pts, rand, { amp = 1.4, closed = false } = {}) {
  let p = pts.map((q) => ({ x: q.x + J(rand, amp), y: q.y + J(rand, amp) }));
  if (closed) {
    // Run past the start so the loop overlaps instead of closing neatly.
    const extra = Math.max(2, Math.round(p.length * (0.08 + rand() * 0.1)));
    p = p.concat(p.slice(0, extra).map((q) => ({ x: q.x + J(rand, amp * 1.5), y: q.y + J(rand, amp * 1.5) })));
  }
  let d = `M${r1(p[0].x)},${r1(p[0].y)}`;
  for (let i = 1; i < p.length - 1; i++) {
    const mx = (p[i].x + p[i + 1].x) / 2, my = (p[i].y + p[i + 1].y) / 2;
    d += ` Q${r1(p[i].x)},${r1(p[i].y)} ${r1(mx)},${r1(my)}`;
  }
  const last = p[p.length - 1];
  return `${d} L${r1(last.x)},${r1(last.y)}`;
}

const twice = (fn) => [fn(1), fn(2)];

// Outline sample points for curved shapes.
function ellipsePts(cx, cy, rx, ry, start, n = 18) {
  return Array.from({ length: n }, (_, i) => {
    const t = start + (i / n) * Math.PI * 2;
    return { x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) };
  });
}
function roundRectPts(L, T, w, h, r) {
  const pts = [];
  const arc = (cx, cy, a0) => { for (let i = 0; i <= 3; i++) { const t = a0 + (i / 3) * Math.PI / 2; pts.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) }); } };
  arc(L + w - r, T + r, -Math.PI / 2);
  arc(L + w - r, T + h - r, 0);
  arc(L + r, T + h - r, Math.PI / 2);
  arc(L + r, T + r, Math.PI);
  return pts;
}

export function strokeAttr(color, extra = '') {
  return `style="stroke:${color};fill:none" stroke-linecap="round" stroke-linejoin="round"${extra}`;
}

// Ruler-straight outlines, for themes that draw without hand jitter.
const roundRect = (L, T, w, h, r) => `M${L + r},${T} H${L + w - r} a${r},${r} 0 0 1 ${r},${r} V${T + h - r} a${r},${r} 0 0 1 ${-r},${r} H${L + r} a${r},${r} 0 0 1 ${-r},${-r} V${T + r} a${r},${r} 0 0 1 ${r},${-r} Z`;
function cleanShape({ x, y, w, h, shape }) {
  const L = x - w / 2, T = y - h / 2;
  const c = S.chamfer || 0;
  switch (shape) {
    case 'diamond': return `M${x},${T} L${L + w},${y} L${x},${T + h} L${L},${y} Z`;
    case 'circle': return `M${L},${y} a${w / 2},${h / 2} 0 1 0 ${w},0 a${w / 2},${h / 2} 0 1 0 ${-w},0 Z`;
    case 'pill': return roundRect(L, T, w, h, h / 2);
    case 'round': return roundRect(L, T, w, h, 10);
    case 'cylinder': return `M${L},${T + 7} a${w / 2},7 0 0 1 ${w},0 a${w / 2},7 0 0 1 ${-w},0 V${T + h - 7} a${w / 2},7 0 0 0 ${w},0 V${T + 7}`;
    case 'note': return `M${L},${T} H${L + w - 12} L${L + w},${T + 12} V${T + h} H${L} Z M${L + w - 12},${T} V${T + 12} H${L + w}`;
    default: return c ? `M${L + c},${T} H${L + w} V${T + h - c} L${L + w - c},${T + h} H${L} V${T + c} Z` : roundRect(L, T, w, h, 3);
  }
}

export function shapeSvg(n, seed) {
  const { x, y, w, h } = n;
  const L = x - w / 2, T = y - h / 2;
  const rand = rng(`${seed}|${n.id}`);
  const stroke = color(n.tone);
  const fill = TONES.includes(n.tone) && n.tone !== 'muted' ? `color-mix(in srgb, ${stroke} 13%, transparent)` : 'var(--flow-fill)';
  const dash = n.style === 'dashed' ? ' stroke-dasharray="7 6"' : '';
  if (!S.rough) return `<path d="${cleanShape(n)}" style="stroke:${stroke};fill:${fill}" stroke-linejoin="round"${dash} stroke-width="${sw(2)}"/>`;
  // A loose fill, slightly off the outline, like chalk rubbed in.
  const fx = J(rand, 2), fy = J(rand, 2);
  let fillEl = '';
  let strokes = [];
  const poly = (pts) => {
    fillEl = `<polygon points="${pts.map((p) => `${r1(p.x + fx)},${r1(p.y + fy)}`).join(' ')}" style="fill:${fill};stroke:none"/>`;
    strokes = twice((k) => pts.map((p, i) => roughLine(p, pts[(i + 1) % pts.length], rand, { amp: k === 1 ? 1.8 : 3, over: k === 1 ? 4 : 8 })).join(' '));
  };
  const curve = (pts) => {
    fillEl = `<polygon points="${pts.map((p) => `${r1(p.x + fx)},${r1(p.y + fy)}`).join(' ')}" style="fill:${fill};stroke:none"/>`;
    strokes = twice((k) => roughCurve(k === 1 ? pts : pts.slice(1).concat(pts.slice(0, 1)), rand, { amp: k === 1 ? 1.7 : 2.8, closed: true }));
  };
  switch (n.shape) {
    case 'diamond': poly([{ x, y: T }, { x: L + w, y }, { x, y: T + h }, { x: L, y }]); break;
    case 'circle': curve(ellipsePts(x, y, w / 2, h / 2, rand() * Math.PI * 2, 20)); break;
    case 'pill': curve(roundRectPts(L, T, w, h, h / 2)); break;
    case 'round': curve(roundRectPts(L, T, w, h, 12)); break;
    case 'cylinder': {
      const e = 7;
      const body = [{ x: L, y: T + e }, { x: L, y: T + h - e }];
      fillEl = `<rect x="${r1(L + fx)}" y="${r1(T + fy)}" width="${w}" height="${h}" rx="${w / 2}" ry="${e}" style="fill:${fill};stroke:none"/>`;
      strokes = twice((k) => [
        roughCurve(ellipsePts(x, T + e, w / 2, e, rand(), 14), rand, { amp: 1, closed: true }),
        roughLine(body[0], body[1], rand, { amp: 1.3, over: 2 }),
        roughLine({ x: L + w, y: T + e }, { x: L + w, y: T + h - e }, rand, { amp: 1.3, over: 2 }),
        roughCurve(ellipsePts(x, T + h - e, w / 2, e, 0, 14).slice(0, 8), rand, { amp: 1 }),
      ].join(' '));
      break;
    }
    case 'note': {
      const f = 12;
      poly([{ x: L, y: T }, { x: L + w - f, y: T }, { x: L + w, y: T + f }, { x: L + w, y: T + h }, { x: L, y: T + h }]);
      strokes[0] += ' ' + roughLine({ x: L + w - f, y: T }, { x: L + w - f, y: T + f }, rand, { over: 1 }) + ' ' + roughLine({ x: L + w - f, y: T + f }, { x: L + w, y: T + f }, rand, { over: 1 });
      break;
    }
    default: poly([{ x: L, y: T }, { x: L + w, y: T }, { x: L + w, y: T + h }, { x: L, y: T + h }]);
  }
  return fillEl
    + `<path d="${strokes[0]}" ${strokeAttr(stroke, dash)} stroke-width="${sw(2)}"/>`
    + (S.twice ? `<path d="${strokes[1]}" ${strokeAttr(stroke, dash)} stroke-width="${sw(1.2)}" opacity=".55"/>` : '');
}

export function bezier(p1, c1, c2, p2, t) {
  const u = 1 - t;
  return {
    x: u * u * u * p1.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p2.x,
    y: u * u * u * p1.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p2.y,
  };
}

// A hand-drawn arrowhead: two quick strokes back from the tip.
function arrowHead(tip, from, rand, size) {
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  return [-1, 1].map((sgn) => {
    const t = a + Math.PI + sgn * (0.42 + J(rand, 0.08));
    const len = size * (0.85 + rand() * 0.3);
    return roughLine({ x: tip.x + J(rand, 0.6), y: tip.y + J(rand, 0.6) }, { x: tip.x + Math.cos(t) * len, y: tip.y + Math.sin(t) * len }, rand, { amp: 0.6, over: 0.5 });
  }).join(' ');
}

function edgeSvg({ e, segs }, i, seed) {
  const rand = rng(`${seed}|e${i}|${e.from}>${e.to}`);
  const stroke = color(e.tone);
  const thick = e.style === 'thick';
  const dash = e.style === 'dashed' ? ' stroke-dasharray="9 7"' : e.style === 'dotted' ? ' stroke-dasharray="0.1 7"' : '';
  const first = segs[0], last = segs[segs.length - 1];
  const arrow = e.arrow || 'end';
  const size = thick ? 13 : 11;
  if (!S.rough) {
    // Ruler-straight: the exact curve and solid arrowheads.
    const q = (p) => `${r1(p.x)},${r1(p.y)}`;
    const d = segs.map(({ p1, c1, c2, p2 }, si) => `${si ? '' : `M${q(p1)} `}C${q(c1)} ${q(c2)} ${q(p2)}`).join(' ');
    const head = (tip, from) => {
      const a = Math.atan2(tip.y - from.y, tip.x - from.x);
      const at = (len, off) => q({ x: tip.x - Math.cos(a) * len + Math.sin(a) * off, y: tip.y - Math.sin(a) * len - Math.cos(a) * off });
      return `<path d="M${q(tip)} L${at(size * 0.9, size * 0.36)} L${at(size * 0.9, -size * 0.36)} Z" style="fill:${stroke};stroke:none"/>`;
    };
    return `<path d="${d}" ${strokeAttr(stroke, dash)} stroke-width="${sw(thick ? 3.6 : 2.2)}"/>`
      + (arrow === 'end' || arrow === 'both' ? head(last.p2, bezier(last.p1, last.c1, last.c2, last.p2, 0.9)) : '')
      + (arrow === 'start' || arrow === 'both' ? head(first.p1, bezier(first.p1, first.c1, first.c2, first.p2, 0.1)) : '');
  }
  const pts = [];
  segs.forEach(({ p1, c1, c2, p2 }, si) => { for (let k = si ? 1 : 0; k <= 10; k++) pts.push(bezier(p1, c1, c2, p2, k / 10)); });
  const n = pts.length - 1;
  const wob = (k) => pts.map((p, idx) => (idx === 0 || idx === n ? p : { x: p.x + J(rand, k), y: p.y + J(rand, k) }));
  const main = roughCurve(wob(1.8), rand, { amp: 1 });
  const ghost = e.style === 'dotted' ? '' : roughCurve(wob(3), rand, { amp: 1.6 });
  let heads = '';
  if (arrow === 'end' || arrow === 'both') heads += ' ' + arrowHead(last.p2, bezier(last.p1, last.c1, last.c2, last.p2, 0.9), rand, size);
  if (arrow === 'start' || arrow === 'both') heads += ' ' + arrowHead(first.p1, bezier(first.p1, first.c1, first.c2, first.p2, 0.1), rand, size);
  return `<path d="${main}" ${strokeAttr(stroke, dash)} stroke-width="${sw(thick ? 3.6 : 2.2)}"/>`
    + (ghost && S.twice ? `<path d="${ghost}" ${strokeAttr(stroke, dash)} stroke-width="${sw(thick ? 2 : 1.1)}" opacity=".45"/>` : '')
    + (heads ? `<path d="${heads}" ${strokeAttr(stroke)} stroke-width="${sw(thick ? 3.2 : 2.2)}"/>` : '');
}

function labelSvg(n) {
  const top = n.y - ((n.lines.length - 1) * LH) / 2;
  const fill = n.tone && n.tone !== 'muted' ? color(n.tone) : 'var(--chalk)';
  return `<text x="${n.x}" text-anchor="middle" dominant-baseline="central" style="fill:${fill}">${n.lines.map((l, i) => `<tspan x="${n.x}" y="${top + i * LH}">${esc(l)}</tspan>`).join('')}</text>`;
}


export function flowSvg(b) {
  S = flowStyle();
  const { nodes, paths, box } = layout(b);
  const seed = b.id || 'flow';
  const edgeLabels = paths.filter((p) => p.e.label).map(({ e, mid }, i) => {
    const rand = rng(`${seed}|l${i}`);
    const w = textW(e.label) * 0.86 + 10;
    return `<g transform="rotate(${r1(J(rand, 2.5))} ${r1(mid.x)} ${r1(mid.y)})"><rect x="${r1(mid.x - w / 2)}" y="${r1(mid.y - 10)}" width="${r1(w)}" height="20" rx="5" class="flow-label-bg"/><text x="${r1(mid.x)}" y="${r1(mid.y)}" text-anchor="middle" dominant-baseline="central" class="flow-edge-label" style="fill:${e.tone ? color(e.tone) : 'var(--chalk-2)'}">${esc(e.label)}</text></g>`;
  }).join('');
  return `<svg class="flow" viewBox="${r1(box.x)} ${r1(box.y)} ${r1(box.w)} ${r1(box.h)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(b.title || t('block.flow.aria'))}">
    <g class="flow-shapes">${nodes.map((n) => shapeSvg(n, seed)).join('')}</g>
    <g class="flow-edges">${paths.map((p, i) => edgeSvg(p, i, seed)).join('')}</g>
    ${edgeLabels}
    <g class="flow-text">${nodes.map(labelSvg).join('')}</g>
  </svg>`;
}
