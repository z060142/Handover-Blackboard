// Mind map block: one central topic with branches around it, laid out for you.
// Every main branch gets its own colour, which its items inherit. Items under the main branches sit on
// a line, as in hand-drawn mind maps. A node with items has a knob at the end of its branch that folds
// them away (remembered in this browser). Drawn with the flowchart's strokes, so it follows the theme:
// hand-drawn on the chalk and marker themes, ruler-straight on the others. All text is escaped.
import { esc } from './render.js';
import { t } from './i18n.js';
import { useStroke, rng, roughCurve, roughLine, shapeSvg, wrap, textW, color, bezier, strokeAttr, sw, r1, J } from './flow.js';

const BRANCH = ['blue', 'pink', 'green', 'orange', 'yellow', 'red'];
// By level: 0 the topic, 1 the main branches, 2 and deeper the items.
const LV = [
  { fs: 20, weight: 700, padX: 20, padY: 12, maxW: 210, lines: 3, minW: 96 },
  { fs: 15.5, weight: 600, padX: 13, padY: 8, maxW: 170, lines: 3, minW: 52 },
  { fs: 14, weight: 400, padX: 6, padY: 5, maxW: 160, lines: 4, minW: 24 },
];
const lv = (d) => LV[Math.min(d, 2)];
const pick = (list, d) => list[Math.min(d, list.length - 1)];
const GAP_MAIN = [60, 44, 34];  // from a node to its items (the knob sits in this gap), by the node's level
const GAP_CROSS = [24, 14, 6];  // between sibling branches, by the siblings' level - 1
const DOWN_MAIN = [54, 44, 36]; // top-down layout: the same, rotated
const DOWN_CROSS = [28, 18, 12];
const LINE_W = [4.6, 3, 2];     // branch line width, by the parent's level
const KNOB = 7;
// Hard themes fan the main branches out of the topic as separate traces, which need more room.
const gapMain = (d) => (S && S.hard && d === 0 ? 92 : pick(GAP_MAIN, d));

// ---------- folding, remembered per board page and block ----------
const STORE = 'hb.mindmap';
let folds = null;
function store() {
  if (!folds) { try { folds = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { folds = {}; } }
  return folds;
}
// Called by app.js when a knob is clicked: flip that node, then the board redraws the block.
export function toggleMindmap(map, path, foldedNow) {
  const all = store();
  const m = all[map] || (all[map] = {});
  m[path] = !foldedNow;
  const keys = Object.keys(all);
  if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete all[k];
  try { localStorage.setItem(STORE, JSON.stringify(all)); } catch {}
}

const countAll = (kids) => kids.reduce((n, k) => n + 1 + countAll(k.children || []), 0);

// The visible tree with sizes. Folded nodes keep their size and remember how many items they hide.
function prep(root, map, layout) {
  const st = store()[map] || {};
  const walk = (node, depth, path, tone) => {
    const kids = node.children || [];
    const key = node.id ? `#${node.id}` : path;
    const folded = depth > 0 && kids.length > 0 && (st[key] ?? !!node.collapsed);
    const L = lv(depth);
    const lines = wrap(node.label || ' ', L.maxW * 14 / L.fs).slice(0, L.lines); // wrap() measures at 14px
    const tw = Math.max(0, ...lines.map(textW)) * L.fs / 14;
    const lh = Math.round(L.fs * 1.3);
    const n = {
      node, depth, key, tone, L, lines, lh,
      box: depth < 2 || layout === 'down',
      w: Math.round(Math.max(L.minW, tw + 2 * L.padX)),
      h: Math.round(lines.length * lh + 2 * L.padY),
      hasKids: kids.length > 0, folded, hidden: folded ? countAll(kids) : 0, kids: [],
    };
    if (!folded) {
      n.kids = kids.map((k, i) => walk(k, depth + 1, `${path}.${i}`, k.tone || (depth === 0 ? BRANCH[i % BRANCH.length] : tone)));
    }
    return n;
  };
  return walk(root, 0, '0', root.tone || null);
}

// ---------- layout ----------
function layoutSide(n, dir) {
  // Horizontal tree: a subtree is as tall as its node or its items stacked, whichever is taller.
  const span = (m) => {
    if (m.span !== undefined) return m.span;
    const kids = m.kids.reduce((s, k) => s + span(k), 0) + pick(GAP_CROSS, m.depth) * Math.max(0, m.kids.length - 1);
    return (m.span = Math.max(m.h, kids));
  };
  const place = (m, x, top) => {
    m.dir = dir;
    m.x = x;
    m.y = top + span(m) / 2;
    const kids = m.kids.reduce((s, k) => s + span(k), 0) + pick(GAP_CROSS, m.depth) * Math.max(0, m.kids.length - 1);
    let y = top + (span(m) - kids) / 2;
    for (const k of m.kids) {
      place(k, x + dir * (m.w / 2 + gapMain(m.depth) + k.w / 2), y);
      y += span(k) + pick(GAP_CROSS, m.depth);
    }
  };
  return { span, place };
}

function layout(root, mode) {
  root.x = 0; root.y = 0; root.dir = 1;
  if (mode === 'down') {
    const span = (m) => {
      if (m.span !== undefined) return m.span;
      const kids = m.kids.reduce((s, k) => s + span(k), 0) + pick(DOWN_CROSS, m.depth) * Math.max(0, m.kids.length - 1);
      return (m.span = Math.max(m.w, kids));
    };
    const place = (m, left, y) => {
      m.dir = 1;
      m.x = left + span(m) / 2;
      m.y = y;
      const kids = m.kids.reduce((s, k) => s + span(k), 0) + pick(DOWN_CROSS, m.depth) * Math.max(0, m.kids.length - 1);
      let x = left + (span(m) - kids) / 2;
      // Items of one node share the top line of their boxes.
      const below = y + m.h / 2 + (S && S.hard && m.depth === 0 ? 80 : pick(DOWN_MAIN, m.depth));
      for (const k of m.kids) {
        place(k, x, below + k.h / 2);
        x += span(k) + pick(DOWN_CROSS, m.depth);
      }
    };
    place(root, -span(root) / 2, 0);
    return;
  }
  // Main branches: all on one side, or (both) split so the two sides are about as tall as each other.
  const kids = root.kids;
  const R = layoutSide(root, 1), L = layoutSide(root, -1);
  let right = kids, left = [];
  if (mode === 'left') { right = []; left = kids; }
  else if (mode === 'both' && kids.length > 1) {
    // In order, down the right side until it holds about half; the rest goes up the left side, so the
    // branches read clockwise from the top right.
    const total = kids.reduce((s, k) => s + R.span(k), 0);
    let acc = 0;
    right = []; left = [];
    for (const k of kids) {
      if (acc < total / 2) { right.push(k); acc += R.span(k); } else left.push(k);
    }
    if (!left.length) left.push(right.pop());
    left.reverse();
  }
  for (const [side, group, dir] of [[R, right, 1], [L, left, -1]]) {
    const tall = group.reduce((s, k) => s + side.span(k), 0) + GAP_CROSS[0] * Math.max(0, group.length - 1);
    let y = -tall / 2;
    for (const k of group) {
      side.place(k, dir * (root.w / 2 + gapMain(0) + k.w / 2), y);
      y += side.span(k) + GAP_CROSS[0];
    }
  }
}

// Where a branch leaves a node towards one of its items, and where it enters the item.
// Boxes are joined at their side; items sit on a line and are joined at its ends.
const down = (mode) => mode === 'down';
function outAt(n, kid, mode) {
  if (down(mode)) return { x: n.x, y: n.y + n.h / 2 };
  return { x: n.x + kid.dir * n.w / 2, y: n.box ? n.y : n.y + n.h / 2 };
}
function inAt(n, mode) {
  if (down(mode)) return { x: n.x, y: n.y - n.h / 2 };
  return { x: n.x - n.dir * n.w / 2, y: n.box ? n.y : n.y + n.h / 2 };
}
function knobAt(n, mode) {
  if (down(mode)) return { x: n.x, y: n.y + n.h / 2 + KNOB + 3 };
  return { x: n.x + n.dir * (n.w / 2 + KNOB + 3), y: n.box ? n.y : n.y + n.h / 2 };
}

// ---------- drawing ----------
let S;

// Hard themes (HUD, terminal) draw circuit traces that never lie on top of each other. Under a node, one
// trunk in its colour, and every item branches off it once (the outermost two round the corner with a 45°
// cut). From the topic, each main branch leaves at its own point on the frame and runs as its own trace,
// staggered so they neither overlap nor cross. (a = along the tree's direction, c = across it.)
const HARD_W = [1.7, 1.3, 1];
function hardLinks(n, mode) {
  const vert = down(mode);
  const A = (p) => (vert ? p.y : p.x), C = (p) => (vert ? p.x : p.y);
  const pt = (a, c) => (vert ? `${r1(c)},${r1(a)}` : `${r1(a)},${r1(c)}`);
  const path = (pts, ink, w) => `<path d="M${pts.map(([a, c]) => pt(a, c)).join(' L')}" ${strokeAttr(ink)} stroke-width="${w}"/>`;
  const w = pick(HARD_W, n.depth);
  const ink = color(n.tone);
  let out = '';
  for (const side of [1, -1]) {
    const kids = n.kids.filter((k) => vert || k.dir === side);
    if (!kids.length || (vert && side < 0)) continue;
    const a1 = A(outAt(n, kids[0], mode));
    const dir = Math.sign(A(inAt(kids[0], mode)) - a1) || 1;
    const ends = kids.map((k) => ({ k, a: A(inAt(k, mode)), c: C(inAt(k, mode)) })).sort((x, y) => x.c - y.c);
    const gap = Math.min(...ends.map((e) => Math.abs(e.a - a1)));
    if (n.depth === 0) {
      // Fan: ports spread along the frame in the same order as the branches.
      const cut = S.chamfer || 0;
      const room = (vert ? n.w : n.h) - 2 * cut - 10;
      const sp = ends.length > 1 ? Math.min(12, room / (ends.length - 1)) : 0;
      const c0 = vert ? n.x : n.y;
      ends.forEach((e, i) => { e.p = c0 + (i - (ends.length - 1) / 2) * sp; });
      const up = ends.filter((e) => e.c < e.p - 0.5);
      const dn = ends.filter((e) => e.c > e.p + 0.5).reverse();
      const ranks = Math.max(up.length, dn.length, 1);
      const st = Math.min(16, Math.max(4, (gap - 44) / ranks));
      for (const e of ends) {
        const r = up.includes(e) ? up.indexOf(e) : dn.includes(e) ? dn.indexOf(e) : -1;
        if (r < 0) { out += path([[a1, e.p], [e.a, e.c]], color(e.k.tone), w); continue; }
        const aT = a1 + dir * (20 + r * st);
        const s = Math.sign(e.c - e.p), k = Math.min(6, Math.abs(e.c - e.p) / 2);
        out += path([[a1, e.p], [aT - dir * k, e.p], [aT, e.p + s * k], [aT, e.c - s * k], [aT + dir * k, e.c], [e.a, e.c]], color(e.k.tone), w);
      }
      continue;
    }
    // Trunk: out past the knob, then along the items.
    const c0 = C(outAt(n, kids[0], mode));
    const aT = a1 + dir * Math.min(22, gap * 0.6);
    const cs = ends.map((e) => e.c);
    const top = Math.min(...cs), bot = Math.max(...cs);
    if (ends.length === 1 && Math.abs(top - c0) < 1) { out += path([[a1, c0], [ends[0].a, top]], color(ends[0].k.tone), w); continue; }
    const k = Math.min(6, (Math.max(bot, c0) - Math.min(top, c0)) / 2);
    const tTop = top < c0 - 0.5 ? top + k : c0, tBot = bot > c0 + 0.5 ? bot - k : c0;
    out += path([[a1, c0], [aT, c0]], ink, w);
    if (tBot > tTop) out += path([[aT, tTop], [aT, tBot]], ink, w);
    for (const e of ends) {
      const kink = color(e.k.tone);
      if (e.c === top && top < c0 - 0.5) out += path([[aT, e.c + k], [aT + dir * k, e.c], [e.a, e.c]], kink, w);
      else if (e.c === bot && bot > c0 + 0.5) out += path([[aT, e.c - k], [aT + dir * k, e.c], [e.a, e.c]], kink, w);
      else out += path([[aT, e.c], [e.a, e.c]], kink, w);
    }
  }
  return out;
}

// Hard themes' boxes: thin outlines with corners cut like the theme's panels. The topic gets a second,
// fainter frame; a main branch a tinted panel with a solid strip on the side its trace comes in.
function hardBox(n, mode) {
  const c = S.chamfer || 0;
  const frame = (l, t, w, h, k) => (k ? `M${r1(l + k)},${r1(t)} H${r1(l + w)} V${r1(t + h - k)} L${r1(l + w - k)},${r1(t + h)} H${r1(l)} V${r1(t + k)} Z` : `M${r1(l)},${r1(t)} H${r1(l + w)} V${r1(t + h)} H${r1(l)} Z`);
  const L = n.x - n.w / 2, T = n.y - n.h / 2;
  const ink = color(n.tone);
  if (n.depth === 0) {
    return `<path d="${frame(L - 5, T - 5, n.w + 10, n.h + 10, c + 3)}" style="fill:none;stroke:${ink};stroke-opacity:.4" stroke-width="1"/>`
      + `<path d="${frame(L, T, n.w, n.h, c)}" style="fill:var(--flow-fill);stroke:${ink}" stroke-width="1.5"/>`;
  }
  // The strip stays inside the frame: it stops where a cut corner begins (top left, bottom right).
  const strip = down(mode)
    ? `<rect x="${r1(L + c)}" y="${r1(T)}" width="${r1(n.w - c)}" height="3" style="fill:${ink}"/>`
    : n.dir > 0
      ? `<rect x="${r1(L)}" y="${r1(T + c)}" width="3" height="${r1(n.h - c)}" style="fill:${ink}"/>`
      : `<rect x="${r1(L + n.w - 3)}" y="${r1(T)}" width="3" height="${r1(n.h - c)}" style="fill:${ink}"/>`;
  const fill = n.depth === 1 ? `color-mix(in srgb, ${ink} 11%, transparent)` : 'none';
  return `<path d="${frame(L, T, n.w, n.h, n.depth === 1 ? c : 0)}" style="fill:${fill};stroke:color-mix(in srgb, ${ink} 70%, transparent)" stroke-width="1"/>${n.depth === 1 ? strip : ''}`;
}

function branch(p1, p2, mode, stroke, width, seed) {
  const vert = down(mode);
  const k = vert ? (p2.y - p1.y) / 2 : (p2.x - p1.x) / 2;
  const c1 = vert ? { x: p1.x, y: p1.y + k } : { x: p1.x + k, y: p1.y };
  const c2 = vert ? { x: p2.x, y: p2.y - k } : { x: p2.x - k, y: p2.y };
  if (!S.rough) {
    return `<path d="M${r1(p1.x)},${r1(p1.y)} C${r1(c1.x)},${r1(c1.y)} ${r1(c2.x)},${r1(c2.y)} ${r1(p2.x)},${r1(p2.y)}" ${strokeAttr(stroke)} stroke-width="${sw(width)}"/>`;
  }
  const rand = rng(seed);
  const pts = Array.from({ length: 13 }, (_, i) => bezier(p1, c1, c2, p2, i / 12));
  const wob = (a) => pts.map((p, i) => (i === 0 || i === 12 ? p : { x: p.x + J(rand, a), y: p.y + J(rand, a) }));
  return `<path d="${roughCurve(wob(1.4), rand, { amp: 0.8 })}" ${strokeAttr(stroke)} stroke-width="${sw(width)}"/>`
    + (S.twice ? `<path d="${roughCurve(wob(2.4), rand, { amp: 1.2 })}" ${strokeAttr(stroke)} stroke-width="${sw(width * 0.5)}" opacity=".45"/>` : '');
}

// The line an item sits on, as wide as the item.
function underline(n, seed) {
  const y = n.y + n.h / 2;
  const a = { x: n.x - n.w / 2, y }, b = { x: n.x + n.w / 2, y };
  const stroke = color(n.tone);
  const width = S.hard ? pick(HARD_W, n.depth - 1) : pick(LINE_W, n.depth - 1);
  if (S.hard) return `<path d="M${r1(a.x)},${r1(y)} H${r1(b.x)}" ${strokeAttr(stroke)} stroke-width="${width}"/>`;
  if (!S.rough) return `<path d="M${r1(a.x)},${r1(y)} H${r1(b.x)}" ${strokeAttr(stroke)} stroke-width="${sw(width)}"/>`;
  return `<path d="${roughLine(a, b, rng(`${seed}|u`), { amp: 1, over: 2 })}" ${strokeAttr(stroke)} stroke-width="${sw(width)}"/>`;
}

function label(n) {
  const L = n.L;
  const anchor = n.box ? 'middle' : n.dir < 0 ? 'end' : 'start';
  const x = n.box ? n.x : n.dir < 0 ? n.x + n.w / 2 - L.padX : n.x - n.w / 2 + L.padX;
  const top = n.y - ((n.lines.length - 1) * n.lh) / 2;
  const url = n.node.url;
  const fill = url ? 'var(--blue)' : n.depth === 0 ? 'var(--strong, var(--chalk))' : 'var(--chalk)';
  const tip = n.node.note ? `<title>${esc(n.node.note)}</title>` : '';
  const spaced = S.hard && n.depth < 2 ? ' letter-spacing=".04em"' : '';
  const text = `<text text-anchor="${anchor}" dominant-baseline="central" font-size="${L.fs}" font-weight="${S.hard && n.depth === 0 ? 600 : L.weight}"${spaced} style="fill:${fill}"${url ? ' text-decoration="underline"' : ''}>${tip}${n.lines.map((l, i) => `<tspan x="${r1(x)}" y="${r1(top + i * n.lh)}">${esc(l)}</tspan>`).join('')}</text>`;
  return url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text;
}

// The fold knob: "−" while open, the number of hidden items while folded.
function knob(n, map, mode) {
  const { x, y } = knobAt(n, mode);
  const stroke = color(n.tone);
  const label = n.folded ? t('block.mindmap.expand', { n: n.hidden }) : t('block.mindmap.collapse');
  const attrs = `class="mm-knob${n.folded ? ' folded' : ''}" role="button" tabindex="0" aria-label="${esc(label)}" data-mm="${esc(map)}" data-path="${esc(n.key)}" data-folded="${n.folded ? 1 : 0}"`;
  if (S.hard) {
    if (n.folded) {
      const txt = n.hidden > 99 ? '99+' : String(n.hidden);
      const w = 8 + txt.length * 6.5;
      return `<g ${attrs}><title>${esc(label)}</title><rect x="${r1(x - w / 2)}" y="${r1(y - 7)}" width="${r1(w)}" height="14" style="fill:var(--slate);stroke:${stroke}" stroke-width="1"/><text x="${r1(x)}" y="${r1(y)}" text-anchor="middle" dominant-baseline="central" font-size="10" font-weight="600" style="fill:${stroke}">${txt}</text></g>`;
    }
    return `<g ${attrs}><title>${esc(label)}</title><rect x="${r1(x - 4.5)}" y="${r1(y - 4.5)}" width="9" height="9" style="fill:var(--slate);stroke:${stroke}" stroke-width="1"/><path d="M${r1(x - 2.2)},${r1(y)} H${r1(x + 2.2)}" style="stroke:${stroke};fill:none" stroke-width="1"/></g>`;
  }
  if (n.folded) {
    const txt = n.hidden > 99 ? '99+' : String(n.hidden);
    const r = KNOB + (txt.length > 1 ? 3 : 1);
    return `<g ${attrs}><title>${esc(label)}</title><circle cx="${r1(x)}" cy="${r1(y)}" r="${r}" style="fill:${stroke};stroke:none"/><text x="${r1(x)}" y="${r1(y)}" text-anchor="middle" dominant-baseline="central" font-size="10.5" font-weight="700" style="fill:var(--slate)">${txt}</text></g>`;
  }
  return `<g ${attrs}><title>${esc(label)}</title><circle cx="${r1(x)}" cy="${r1(y)}" r="${KNOB - 1}" style="fill:var(--slate);stroke:${stroke}" stroke-width="1.6"/><path d="M${r1(x - 3.2)},${r1(y)} H${r1(x + 3.2)}" ${strokeAttr(stroke)} stroke-width="1.6"/></g>`;
}

// narrow: a phone or narrow window. A map with branches on both sides is wide; there it puts all of
// them on the right, which is taller and narrower and so reads larger on an upright screen.
export function mindmapSvg(b, ctxKey, narrow = false) {
  S = useStroke();
  const mode = narrow && (b.layout || 'both') === 'both' ? 'right' : b.layout || 'both';
  const map = `${ctxKey || 'page'}#${b.id || 'mindmap'}`;
  const seed = b.id || 'mindmap';
  const root = prep(b.root || { label: '' }, map, mode);
  layout(root, mode);

  const all = [];
  const walk = (n) => { all.push(n); n.kids.forEach(walk); };
  walk(root);

  let edges = '', shapes = '', knobs = '';
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const n of all) {
    grow(n.x - n.w / 2, n.y - n.h / 2); grow(n.x + n.w / 2, n.y + n.h / 2);
    if (S.hard) edges += hardLinks(n, mode);
    else for (const k of n.kids) edges += branch(outAt(n, k, mode), inAt(k, mode), mode, color(k.tone), pick(LINE_W, n.depth), `${seed}|${k.key}`);
    const shape = n.depth > 1 ? 'box' : n.depth === 0 ? 'pill' : 'round';
    if (n.box) shapes += S.hard ? hardBox(n, mode) : shapeSvg({ id: n.key, x: n.x, y: n.y, w: n.w, h: n.h, shape, tone: n.tone || undefined }, seed);
    else edges += underline(n, `${seed}|${n.key}`);
    if (n.hasKids && n.depth > 0) {
      knobs += knob(n, map, mode);
      const k = knobAt(n, mode);
      grow(k.x - KNOB - 4, k.y - KNOB - 4); grow(k.x + KNOB + 4, k.y + KNOB + 4);
    }
  }
  const M = 14;
  const box = { x: x0 - M, y: y0 - M, w: x1 - x0 + 2 * M, h: y1 - y0 + 2 * M };
  return `<svg class="flow mindmap" viewBox="${r1(box.x)} ${r1(box.y)} ${r1(box.w)} ${r1(box.h)}" preserveAspectRatio="xMidYMid meet" role="group" aria-label="${esc(b.title || t('block.mindmap.aria'))}">
    <g class="flow-edges">${edges}</g>
    <g class="flow-shapes">${shapes}</g>
    <g class="mm-knobs">${knobs}</g>
    <g class="flow-text">${all.map(label).join('')}</g>
  </svg>`;
}
