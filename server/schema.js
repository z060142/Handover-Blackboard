'use strict';
// Declarative board document: validation + normalization.
// The board is a fixed set of block types placed on a CSS grid via named areas.

const TONES = ['default', 'muted', 'yellow', 'pink', 'red', 'blue', 'green', 'orange'];
const STATUSES = ['working', 'waiting', 'blocked', 'done', 'idle'];
const TASK_STATES = ['todo', 'doing', 'done', 'blocked', 'skipped'];
const FIELD_TYPES = ['text', 'textarea', 'number', 'select', 'radio', 'checkbox', 'date'];
const BLOCK_TYPES = ['text', 'callout', 'stats', 'tasks', 'timeline', 'table', 'kv', 'image',
  'links', 'code', 'progress', 'choice', 'form', 'thread', 'svg', 'flow', 'mindmap', 'entries', 'html', 'secret'];
// Monitor components: only on monitor pages; scripts feed their values (see store.js, feed).
const MONITOR_TYPES = ['metric', 'gauge', 'meter', 'ring', 'lamp', 'lamps', 'stages', 'timer', 'spark', 'line',
  'tank', 'bullet', 'digits', 'area', 'bars', 'heatstrip', 'donut', 'stack', 'histogram', 'livetable', 'ticker', 'radar', 'logfeed'];
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
// Names every JS object already has (constructor, toString, __proto__...) would clash with lookups.
const RESERVED_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
const validKey = (k) => typeof k === 'string' && KEY_RE.test(k) && !RESERVED_KEYS.has(k);
const MONITOR_OFF = 'is a monitor component; it only works on a monitor page (create the page with page_kind "monitor")';
const TRUST_OFF = 'needs trust mode (放權模式), which the user has not turned on for your board in the admin panel; use the other block types';
const MAX_HTML = 200000;
// A secret card asks the user for a key; its name is the environment variable the key goes into.
const SECRET_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const INTERACTIVE = ['choice', 'form'];
const GAPS = ['tight', 'normal', 'loose'];
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const TRACK_RE = /^(\d+(\.\d+)?fr|auto|min-content|max-content|\d+(\.\d+)?(px|%))$/;
const MAX_BLOCKS = 24;
const MAX_GRID = 12;

const ENTRIES_MAX = 30;
const ENTRY_TEXT = 20000;
// A logfeed keeps the last `keep` entries of its key (at most LOG_KEEP_MAX), each up to LOG_TEXT chars.
const LOG_KEEP_MAX = 100;
const LOG_TEXT = 2000;
const MINDMAP_NODES = 150;
const MINDMAP_DEPTH = 6;

// An indented outline as a tree: the first line is the topic, every other line an item ("- ", "* ",
// "+ " or "1. " in front is optional), nested under the closest less-indented line above it.
function outlineTree(text) {
  const lines = String(text).replace(/\t/g, '  ').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return null;
  const item = (l) => l.trim().replace(/^([-*+]|\d+[.)])\s+/, '');
  const root = { label: item(lines[0]), children: [] };
  const stack = [{ indent: -1, node: root }];
  for (const l of lines.slice(1)) {
    const indent = l.length - l.trimStart().length;
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const node = { label: item(l), children: [] };
    stack[stack.length - 1].node.children.push(node);
    stack.push({ indent, node });
  }
  return root;
}

class Ctx {
  constructor(opts = {}) { this.errors = []; this.warnings = []; this.trust = !!opts.trust; this.monitor = !!opts.monitor; this.secrets = opts.secrets; this.secretNames = new Set(); }
  err(p, m) { this.errors.push(`${p}: ${m}`); }
  warn(p, m) { this.warnings.push(`${p}: ${m}`); }
}

function str(v, p, max, ctx, opt = {}) {
  if (v === undefined || v === null || v === '') {
    if (opt.required) ctx.err(p, 'is required');
    return opt.def;
  }
  if (typeof v === 'number' || typeof v === 'boolean') v = String(v);
  if (typeof v !== 'string') { ctx.err(p, 'must be a string'); return opt.def; }
  if (v.length > max) { ctx.warn(p, `truncated to ${max} chars`); v = v.slice(0, max); }
  return v;
}

// Images on the board are always shown whole; `fit` is kept only so older documents still validate.
function wholeImage(v, p, ctx) {
  if (v === 'cover') ctx.warn(p, '"cover" is ignored: images are always shown whole (scaled to fit the cell)');
  else enm(v, p, ['contain', 'cover'], ctx);
  return 'contain';
}

function enm(v, p, list, ctx, def) {
  if (v === undefined || v === null || v === '') return def;
  if (!list.includes(v)) { ctx.err(p, `must be one of ${list.join('|')}`); return def; }
  return v;
}

function num(v, p, ctx, def) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) { ctx.err(p, 'must be a number'); return def; }
  return n;
}

function list(v, p, max, ctx, opt = {}) {
  if (v === undefined || v === null) {
    if (opt.required) ctx.err(p, 'is required');
    return [];
  }
  if (!Array.isArray(v)) { ctx.err(p, 'must be an array'); return []; }
  if (opt.min && v.length < opt.min) ctx.err(p, `needs at least ${opt.min} items`);
  if (v.length > max) { ctx.warn(p, `only the first ${max} items are kept`); v = v.slice(0, max); }
  return v;
}

function obj(v, p, ctx) {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  ctx.err(p, 'must be an object');
  return null;
}

function safeUrl(u, { image = false } = {}) {
  if (typeof u !== 'string') return null;
  u = u.trim();
  if (image) {
    if (/^https?:\/\//i.test(u) || /^\/assets\//.test(u)) return u;
    if (/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(u)) return u;
    return null;
  }
  if (/^\s*(javascript|data|vbscript|file):/i.test(u)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('/')) return u;
  return null;
}

const mdOf = (b) => b.md ?? b.content ?? b.text ?? b.body;

const NORMALIZERS = {
  text(b, p, c) {
    return { md: str(mdOf(b), `${p}.md`, 6000, c, { required: true, def: '' }) };
  },
  callout(b, p, c) {
    return {
      md: str(mdOf(b), `${p}.md`, 3000, c, { required: true, def: '' }),
      icon: str(b.icon, `${p}.icon`, 4, c),
    };
  },
  stats(b, p, c) {
    return {
      items: list(b.items, `${p}.items`, 8, c, { required: true, min: 1 }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (!obj(it, q, c)) return null;
        return {
          label: str(it.label, `${q}.label`, 60, c, { def: '' }),
          value: str(it.value, `${q}.value`, 24, c, { required: true, def: '' }),
          hint: str(it.hint, `${q}.hint`, 80, c),
          tone: enm(it.tone, `${q}.tone`, TONES, c),
          circle: !!it.circle,
        };
      }).filter(Boolean),
    };
  },
  tasks(b, p, c) {
    return {
      items: list(b.items, `${p}.items`, 30, c, { required: true }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (typeof it === 'string') it = { text: it };
        if (!obj(it, q, c)) return null;
        return {
          text: str(it.text, `${q}.text`, 300, c, { required: true, def: '' }),
          state: enm(it.state, `${q}.state`, TASK_STATES, c, 'todo'),
          note: str(it.note, `${q}.note`, 120, c),
        };
      }).filter(Boolean),
    };
  },
  timeline(b, p, c) {
    return {
      items: list(b.items, `${p}.items`, 20, c, { required: true }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (!obj(it, q, c)) return null;
        return {
          time: str(it.time, `${q}.time`, 40, c, { def: '' }),
          text: str(it.text, `${q}.text`, 300, c, { required: true, def: '' }),
          tone: enm(it.tone, `${q}.tone`, TONES, c),
        };
      }).filter(Boolean),
    };
  },
  table(b, p, c) {
    const columns = list(b.columns, `${p}.columns`, 10, c, { required: true, min: 1 })
      .map((x, i) => str(x, `${p}.columns[${i}]`, 60, c, { def: '' }));
    const rows = list(b.rows, `${p}.rows`, 40, c, { required: true }).map((r, i) => {
      if (!Array.isArray(r)) { c.err(`${p}.rows[${i}]`, 'must be an array of cells'); return []; }
      if (r.length > columns.length) c.warn(`${p}.rows[${i}]`, 'has more cells than columns; extra cells dropped');
      return r.slice(0, columns.length).map((x, j) => str(x, `${p}.rows[${i}][${j}]`, 300, c, { def: '' }));
    });
    return { columns, rows };
  },
  kv(b, p, c) {
    let items = b.items;
    if (items && typeof items === 'object' && !Array.isArray(items)) {
      items = Object.entries(items).map(([key, value]) => ({ key, value }));
    }
    return {
      items: list(items, `${p}.items`, 20, c, { required: true }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (!obj(it, q, c)) return null;
        return {
          key: str(it.key, `${q}.key`, 60, c, { required: true, def: '' }),
          value: str(it.value, `${q}.value`, 400, c, { def: '' }),
        };
      }).filter(Boolean),
    };
  },
  image(b, p, c) {
    const src = safeUrl(b.src, { image: true });
    if (!src) c.err(`${p}.src`, 'must be an http(s) URL, a /assets/... URL from attach_file, or a data:image base64 URI');
    return {
      src: src || '',
      alt: str(b.alt, `${p}.alt`, 200, c, { def: '' }),
      caption: str(b.caption, `${p}.caption`, 200, c),
      fit: wholeImage(b.fit, `${p}.fit`, c),
    };
  },
  svg(b, p, c) {
    if (typeof b.svg === 'string' && b.svg.length > 200000) { c.err(`${p}.svg`, 'is larger than 200 KB; simplify it or attach it as a file'); return { svg: '', alt: '', fit: 'contain' }; }
    const svg = str(b.svg, `${p}.svg`, 200000, c, { required: true });
    if (svg && !/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(svg)) c.err(`${p}.svg`, 'must be SVG markup starting with <svg');
    else if (svg && !/<\/svg>\s*$/i.test(svg)) c.err(`${p}.svg`, 'must end with </svg>');
    else if (svg && !/<svg[^>]*\sviewBox=/i.test(svg)) c.warn(`${p}.svg`, 'has no viewBox; it will not scale to the cell');
    return {
      svg: svg || '',
      alt: str(b.alt, `${p}.alt`, 200, c, { def: '' }),
      caption: str(b.caption, `${p}.caption`, 200, c),
      fit: wholeImage(b.fit, `${p}.fit`, c),
    };
  },
  links(b, p, c) {
    return {
      items: list(b.items, `${p}.items`, 16, c, { required: true }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (!obj(it, q, c)) return null;
        const url = safeUrl(it.url);
        if (!url) { c.err(`${q}.url`, 'is missing or uses a blocked scheme'); return null; }
        return {
          label: str(it.label, `${q}.label`, 100, c, { def: url }),
          url,
          desc: str(it.desc, `${q}.desc`, 200, c),
        };
      }).filter(Boolean),
    };
  },
  code(b, p, c) {
    return {
      code: str(b.code ?? b.content, `${p}.code`, 8000, c, { required: true, def: '' }),
      lang: str(b.lang, `${p}.lang`, 20, c),
    };
  },
  flow(b, p, c) {
    const seen = new Set();
    const nodes = list(b.nodes, `${p}.nodes`, 40, c, { required: true }).map((n, i) => {
      const q = `${p}.nodes[${i}]`;
      if (typeof n === 'string') n = { id: n, label: n };
      if (!obj(n, q, c)) return null;
      const id = String(n.id ?? '');
      if (!id || id.length > 40) { c.err(`${q}.id`, 'is required (<= 40 chars)'); return null; }
      if (seen.has(id)) { c.err(`${q}.id`, `duplicate node id "${id}"`); return null; }
      seen.add(id);
      return {
        id,
        label: str(n.label, `${q}.label`, 80, c, { def: id }),
        shape: enm(n.shape, `${q}.shape`, ['box', 'round', 'pill', 'diamond', 'circle', 'cylinder', 'note'], c, 'box'),
        tone: enm(n.tone, `${q}.tone`, TONES, c),
        style: enm(n.style, `${q}.style`, ['solid', 'dashed'], c, 'solid'),
      };
    }).filter(Boolean);
    const edges = list(b.edges, `${p}.edges`, 80, c, { def: [] }).map((e, i) => {
      const q = `${p}.edges[${i}]`;
      if (!obj(e, q, c)) return null;
      const from = String(e.from ?? ''), to = String(e.to ?? '');
      if (!seen.has(from)) { c.err(`${q}.from`, `unknown node "${from}"`); return null; }
      if (!seen.has(to)) { c.err(`${q}.to`, `unknown node "${to}"`); return null; }
      return {
        from, to,
        label: str(e.label, `${q}.label`, 40, c),
        style: enm(e.style, `${q}.style`, ['solid', 'dashed', 'dotted', 'thick'], c, 'solid'),
        arrow: enm(e.arrow, `${q}.arrow`, ['end', 'start', 'both', 'none'], c, 'end'),
        tone: enm(e.tone, `${q}.tone`, TONES, c),
      };
    }).filter(Boolean);
    return { direction: enm(b.direction, `${p}.direction`, ['LR', 'TB'], c, 'LR'), nodes, edges };
  },
  // Mind map: a tree under one central topic, given as `root` ({label, children}) or as an indented
  // `outline` (first line the topic, then "- item" lines, nested by indentation).
  mindmap(b, p, c) {
    let raw = b.root;
    let at = `${p}.root`;
    if (raw === undefined && b.outline !== undefined) { raw = outlineTree(str(b.outline, `${p}.outline`, 12000, c, { def: '' })); at = `${p}.outline`; }
    if (typeof raw === 'string') raw = { label: raw };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      c.err(at, 'is required: root {label, children: [...]} or outline "Topic\n- branch\n  - item"');
      return { layout: 'both', root: { label: '', children: [] } };
    }
    let count = 0;
    let cut = false;
    const ids = new Set();
    const node = (n, q, depth) => {
      if (typeof n === 'string' || typeof n === 'number') n = { label: String(n) };
      if (!obj(n, q, c)) return null;
      if (++count > MINDMAP_NODES) { cut = true; return null; }
      const out = { label: str(n.label ?? n.text, `${q}.label`, 80, c, { def: '' }) };
      if (!out.label) c.err(`${q}.label`, 'is required');
      if (n.id !== undefined) {
        const id = String(n.id);
        if (!id || id.length > 40 || ids.has(id)) c.warn(`${q}.id`, 'must be unique and up to 40 chars; ignored');
        else { ids.add(id); out.id = id; }
      }
      const tone = enm(n.tone, `${q}.tone`, TONES, c);
      if (tone) out.tone = tone;
      const note = str(n.note, `${q}.note`, 300, c);
      if (note) out.note = note;
      if (n.url !== undefined) {
        const url = safeUrl(n.url);
        if (url) out.url = url; else c.warn(`${q}.url`, 'is not a usable link; ignored');
      }
      if (n.collapsed) out.collapsed = true;
      const kids = list(n.children, `${q}.children`, 30, c);
      if (kids.length && depth >= MINDMAP_DEPTH) c.warn(`${q}.children`, `a mind map goes ${MINDMAP_DEPTH} levels below the topic at most; deeper items are left out`);
      else if (kids.length) out.children = kids.map((k, i) => node(k, `${q}.children[${i}]`, depth + 1)).filter(Boolean);
      return out;
    };
    const root = node(raw, at, 0) || { label: '' };
    if (cut) c.warn(p, `only the first ${MINDMAP_NODES} items are kept`);
    return { layout: enm(b.layout, `${p}.layout`, ['both', 'right', 'left', 'down'], c, 'both'), root };
  },
  // Entries: a list of titles the user opens one by one, each into a window that scrolls - the place
  // for long texts (reports, findings, drafts) that would not fit on the board.
  entries(b, p, c) {
    return {
      items: list(b.items, `${p}.items`, ENTRIES_MAX, c, { required: true, min: 1 }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (!obj(it, q, c)) return null;
        return {
          title: str(it.title, `${q}.title`, 120, c, { required: true, def: '' }),
          md: str(mdOf(it) ?? it.body, `${q}.md`, ENTRY_TEXT, c, { def: '' }),
          meta: str(it.meta ?? it.time, `${q}.meta`, 40, c),
          summary: str(it.summary, `${q}.summary`, 200, c),
          tone: enm(it.tone, `${q}.tone`, TONES, c),
        };
      }).filter(Boolean),
    };
  },
  progress(b, p, c) {
    return {
      items: list(b.items, `${p}.items`, 10, c, { required: true }).map((it, i) => {
        const q = `${p}.items[${i}]`;
        if (!obj(it, q, c)) return null;
        const max = num(it.max, `${q}.max`, c, 100) || 100;
        return {
          label: str(it.label, `${q}.label`, 80, c, { def: '' }),
          value: Math.max(0, Math.min(max, num(it.value, `${q}.value`, c, 0))),
          max,
          tone: enm(it.tone, `${q}.tone`, TONES, c),
        };
      }).filter(Boolean),
    };
  },
  choice(b, p, c) {
    const seen = new Set();
    const options = list(b.options, `${p}.options`, 12, c, { required: true, min: 2 }).map((o, i) => {
      const q = `${p}.options[${i}]`;
      if (typeof o === 'string') o = { id: `o${i + 1}`, label: o };
      if (!obj(o, q, c)) return null;
      const id = str(o.id, `${q}.id`, 32, c, { def: `o${i + 1}` });
      if (seen.has(id)) c.err(`${q}.id`, `duplicate option id "${id}"`);
      seen.add(id);
      return {
        id,
        label: str(o.label, `${q}.label`, 120, c, { required: true, def: '' }),
        desc: str(o.desc, `${q}.desc`, 200, c),
      };
    }).filter(Boolean);
    return {
      question: str(b.question, `${p}.question`, 1000, c),
      options,
      multiple: !!b.multiple,
      allow_other: !!b.allow_other,
      submit_label: str(b.submit_label, `${p}.submit_label`, 30, c),
    };
  },
  form(b, p, c) {
    const seen = new Set();
    const fields = list(b.fields, `${p}.fields`, 12, c, { required: true, min: 1 }).map((f, i) => {
      const q = `${p}.fields[${i}]`;
      if (!obj(f, q, c)) return null;
      const id = str(f.id, `${q}.id`, 32, c, { required: true, def: `f${i + 1}` });
      if (seen.has(id)) c.err(`${q}.id`, `duplicate field id "${id}"`);
      seen.add(id);
      const type = enm(f.type, `${q}.type`, FIELD_TYPES, c, 'text');
      const out = {
        id, type,
        label: str(f.label, `${q}.label`, 120, c, { def: id }),
        required: !!f.required,
        placeholder: str(f.placeholder, `${q}.placeholder`, 120, c),
      };
      if (type === 'select' || type === 'radio') {
        out.options = list(f.options, `${q}.options`, 20, c, { required: true, min: 1 }).map((o, j) => {
          if (typeof o === 'string' || typeof o === 'number') return { value: String(o), label: String(o) };
          if (!obj(o, `${q}.options[${j}]`, c)) return null;
          const value = str(o.value, `${q}.options[${j}].value`, 80, c, { required: true, def: '' });
          return { value, label: str(o.label, `${q}.options[${j}].label`, 120, c, { def: value }) };
        }).filter(Boolean);
      }
      if (f.default !== undefined) {
        out.default = type === 'checkbox' ? !!f.default : str(f.default, `${q}.default`, 2000, c);
      }
      return out;
    }).filter(Boolean);
    return {
      intro: str(b.intro, `${p}.intro`, 1000, c),
      fields,
      submit_label: str(b.submit_label, `${p}.submit_label`, 30, c),
    };
  },
  // The key itself never enters the document: the user gives it on the card, the board keeps it in memory.
  secret(b, p, c) {
    if (c.secrets !== true) { c.err(p, `type "secret" ${c.secrets || 'is only available on the local blackboard'}`); return {}; }
    const name = str(b.name, `${p}.name`, 64, c, { required: true, def: '' });
    if (name && !SECRET_NAME_RE.test(name)) c.err(`${p}.name`, 'must be an environment variable name such as OPENAI_API_KEY (letters, digits, _)');
    else if (name && c.secretNames.has(name)) c.err(`${p}.name`, `another secret card on this page already asks for ${name}`);
    c.secretNames.add(name);
    return { name, purpose: str(b.purpose, `${p}.purpose`, 300, c) };
  },
  thread(b, p, c) {
    return { placeholder: str(b.placeholder, `${p}.placeholder`, 80, c) };
  },
  // Trust mode only: agent HTML/JS, rendered in a sandboxed iframe (no access to the board).
  html(b, p, c) {
    if (!c.trust) { c.err(`${p}`, `type "html" ${TRUST_OFF}`); return {}; }
    return { html: htmlStr(b.html, `${p}.html`, c, true), ...(b.notify ? { notify: true } : {}) };
  },
};

// ---------- monitor components ----------
// A feed value: number, short string, boolean or null (what a script may push).
function feedValue(v, p, c) {
  if (v === undefined) return undefined;
  if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) return v;
  if (typeof v === 'string') return v.slice(0, 200);
  c.err(p, 'must be a number, a string, true/false or null');
  return undefined;
}

function feedKey(v, p, c, required) {
  if (v === undefined || v === null || v === '') { if (required) c.err(p, 'is required (the feed key to show)'); return undefined; }
  if (!validKey(v)) { c.err(p, 'must match /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/ and not be a built-in name such as "constructor"'); return undefined; }
  return v;
}

function zones(v, p, c) {
  if (v === undefined || v === null) return undefined;
  const out = list(v, p, 8, c).map((z, i) => {
    const q = `${p}[${i}]`;
    if (!obj(z, q, c)) return null;
    return { to: num(z.to, `${q}.to`, c), tone: enm(z.tone, `${q}.tone`, TONES, c, 'default') };
  }).filter(Boolean);
  for (let i = 1; i < out.length; i++) {
    if (out[i].to !== undefined && out[i - 1].to !== undefined && out[i].to < out[i - 1].to) c.err(p, '"to" values must go up');
  }
  return out.length ? out : undefined;
}

// How a lamp shows a value: [{when, tone, label?, blink?}], matched by equal value; numbers may use zones.
function lampMap(v, p, c) {
  if (v === undefined || v === null) return undefined;
  return list(v, p, 12, c).map((m, i) => {
    const q = `${p}[${i}]`;
    if (!obj(m, q, c)) return null;
    return {
      when: feedValue(m.when, `${q}.when`, c) ?? null,
      tone: enm(m.tone, `${q}.tone`, TONES, c, 'green'),
      label: str(m.label, `${q}.label`, 40, c),
      ...(m.blink ? { blink: true } : {}),
    };
  }).filter(Boolean);
}

// Fields every monitor component shares.
function monitorBase(b, p, c, { needBind = true } = {}) {
  const min = num(b.min, `${p}.min`, c, 0);
  const max = num(b.max, `${p}.max`, c, 100);
  if (max <= min) c.err(`${p}.max`, 'must be greater than min');
  const out = {
    bind: feedKey(b.bind, `${p}.bind`, c, false),
    value: feedValue(b.value, `${p}.value`, c),
    label: str(b.label, `${p}.label`, 60, c),
    unit: str(b.unit, `${p}.unit`, 12, c),
    min, max,
    zones: zones(b.zones, `${p}.zones`, c),
    decimals: b.decimals === undefined ? undefined : Math.max(0, Math.min(6, Math.round(num(b.decimals, `${p}.decimals`, c, 0)))),
    stale_after: Math.max(0, Math.min(86400, num(b.stale_after, `${p}.stale_after`, c, 30))),
  };
  if (needBind && out.bind === undefined && out.value === undefined) c.err(p, 'needs bind (a feed key) or value');
  return out;
}

// A list of shown values: [{bind | value, label?, tone?}] (or key strings).
function valueItems(v, p, c, max, min = 1) {
  return list(v, p, max, c, { required: true, min }).map((it, i) => {
    const q = `${p}[${i}]`;
    if (typeof it === 'string') it = { bind: it };
    if (!obj(it, q, c)) return null;
    const bind = feedKey(it.bind, `${q}.bind`, c, false);
    const value = feedValue(it.value, `${q}.value`, c);
    if (bind === undefined && value === undefined) c.err(q, 'needs bind or value');
    return { bind, value, label: str(it.label, `${q}.label`, 40, c, { def: bind || '' }), tone: enm(it.tone, `${q}.tone`, TONES, c) };
  }).filter(Boolean);
}
const optRange = (b, base) => ({ min: b.min === undefined ? undefined : base.min, max: b.max === undefined ? undefined : base.max });
const windowOf = (b, p, c, d) => Math.max(10, Math.min(86400, num(b.window, `${p}.window`, c, d)));
const intIn = (v, p, c, lo, hi, d) => Math.max(lo, Math.min(hi, Math.round(num(v, p, c, d))));
const needBind = (base, p, c, what) => { if (base.bind === undefined) c.err(`${p}.bind`, `is required: ${what}`); };

const MONITOR = {
  metric: (b, p, c) => monitorBase(b, p, c),
  gauge: (b, p, c) => monitorBase(b, p, c),
  ring: (b, p, c) => monitorBase(b, p, c),
  meter: (b, p, c) => ({ ...monitorBase(b, p, c), orient: enm(b.orient, `${p}.orient`, ['h', 'v'], c, 'h'), style: enm(b.style, `${p}.style`, ['bar', 'thermo'], c, 'bar') }),
  lamp: (b, p, c) => ({ ...monitorBase(b, p, c), map: lampMap(b.map, `${p}.map`, c) }),
  lamps(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    const items = list(b.items, `${p}.items`, 24, c, { required: true, min: 1 }).map((it, i) => {
      const q = `${p}.items[${i}]`;
      if (!obj(it, q, c)) return null;
      const bind = feedKey(it.bind, `${q}.bind`, c, false);
      const value = feedValue(it.value, `${q}.value`, c);
      if (bind === undefined && value === undefined) c.err(q, 'needs bind or value');
      return { bind, value, label: str(it.label, `${q}.label`, 40, c, { def: bind || '' }), map: lampMap(it.map, `${q}.map`, c) };
    }).filter(Boolean);
    return { stale_after: base.stale_after, zones: base.zones, map: lampMap(b.map, `${p}.map`, c), items };
  },
  stages(b, p, c) {
    const seen = new Set();
    const stages = list(b.stages, `${p}.stages`, 10, c, { required: true, min: 2 }).map((s, i) => {
      const q = `${p}.stages[${i}]`;
      if (typeof s === 'string') s = { id: s, label: s };
      if (!obj(s, q, c)) return null;
      const id = str(s.id, `${q}.id`, 32, c, { required: true, def: `s${i + 1}` });
      if (seen.has(id)) c.err(`${q}.id`, `duplicate stage id "${id}"`);
      seen.add(id);
      return { id, label: str(s.label, `${q}.label`, 40, c, { def: id }) };
    }).filter(Boolean);
    const { bind, value, label, stale_after } = monitorBase(b, p, c);
    return { bind, value, label, stale_after, stages };
  },
  timer(b, p, c) {
    const { bind, value, label, stale_after } = monitorBase(b, p, c);
    return { bind, value, label, stale_after: b.stale_after === undefined ? 0 : stale_after, mode: enm(b.mode, `${p}.mode`, ['auto', 'countdown', 'elapsed'], c, 'auto') };
  },
  spark(b, p, c) {
    const base = monitorBase(b, p, c);
    if (base.bind === undefined) c.err(`${p}.bind`, 'is required: a chart draws the history of a feed key');
    return { ...base, min: b.min === undefined ? undefined : base.min, max: b.max === undefined ? undefined : base.max, window: Math.max(10, Math.min(86400, num(b.window, `${p}.window`, c, 300))), show_value: b.show_value !== false };
  },
  line(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    const series = list(b.series, `${p}.series`, 6, c, { required: true, min: 1 }).map((s, i) => {
      const q = `${p}.series[${i}]`;
      if (typeof s === 'string') s = { bind: s };
      if (!obj(s, q, c)) return null;
      const bind = feedKey(s.bind, `${q}.bind`, c, true);
      return bind ? { bind, label: str(s.label, `${q}.label`, 40, c, { def: bind }), tone: enm(s.tone, `${q}.tone`, TONES, c) } : null;
    }).filter(Boolean);
    return {
      series, unit: base.unit, decimals: base.decimals, stale_after: base.stale_after, zones: base.zones,
      min: b.min === undefined ? undefined : base.min, max: b.max === undefined ? undefined : base.max,
      window: Math.max(10, Math.min(86400, num(b.window, `${p}.window`, c, 300))),
    };
  },
  // ---------- batch 2 ----------
  tank: (b, p, c) => ({ ...monitorBase(b, p, c), shape: enm(b.shape, `${p}.shape`, ['tank', 'battery'], c, 'tank') }),
  bullet(b, p, c) {
    const base = monitorBase(b, p, c);
    return { ...base, target: num(b.target, `${p}.target`, c), target_bind: feedKey(b.target_bind, `${p}.target_bind`, c, false) };
  },
  digits(b, p, c) {
    const base = monitorBase(b, p, c);
    return { ...base, style: enm(b.style, `${p}.style`, ['seg', 'flip'], c, 'seg'), pad: b.pad === undefined ? undefined : intIn(b.pad, `${p}.pad`, c, 1, 12, 1) };
  },
  area: (b, p, c) => ({ ...MONITOR.line(b, p, c), stacked: !!b.stacked }),
  bars(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    return {
      items: valueItems(b.items, `${p}.items`, c, 12), orient: enm(b.orient, `${p}.orient`, ['v', 'h'], c, 'v'),
      min: base.min, max: b.max === undefined ? undefined : base.max, zones: base.zones, unit: base.unit, decimals: base.decimals, stale_after: base.stale_after,
    };
  },
  heatstrip(b, p, c) {
    const base = monitorBase(b, p, c);
    needBind(base, p, c, 'a heat strip draws the history of a feed key');
    return {
      ...base, ...optRange(b, base), window: windowOf(b, p, c, 600), buckets: intIn(b.buckets, `${p}.buckets`, c, 5, 120, 30),
      agg: enm(b.agg, `${p}.agg`, ['avg', 'max', 'min', 'sum', 'count'], c, 'avg'),
    };
  },
  donut(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    return { items: valueItems(b.items, `${p}.items`, c, 8), center: str(b.center, `${p}.center`, 30, c), unit: base.unit, decimals: base.decimals, stale_after: base.stale_after };
  },
  stack(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    return { items: valueItems(b.items, `${p}.items`, c, 8), max: b.max === undefined ? undefined : base.max, unit: base.unit, decimals: base.decimals, stale_after: base.stale_after };
  },
  histogram(b, p, c) {
    const base = monitorBase(b, p, c);
    needBind(base, p, c, 'a histogram counts the recent values of a feed key');
    return { ...base, ...optRange(b, base), window: windowOf(b, p, c, 600), bins: intIn(b.bins, `${p}.bins`, c, 3, 40, 12) };
  },
  livetable(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    const columns = list(b.columns, `${p}.columns`, 6, c, { required: true, min: 2 }).map((x, i) => str(x, `${p}.columns[${i}]`, 30, c, { def: '' }));
    const rows = list(b.rows, `${p}.rows`, 12, c, { required: true, min: 1 }).map((r, i) => {
      const q = `${p}.rows[${i}]`;
      if (!obj(r, q, c)) return null;
      const cells = list(r.cells, `${q}.cells`, Math.max(1, columns.length - 1), c, { required: true, min: 1 }).map((x, j) => {
        const cq = `${q}.cells[${j}]`;
        if (typeof x === 'string') x = { bind: x };
        if (!obj(x, cq, c)) return null;
        const bind = feedKey(x.bind, `${cq}.bind`, c, false);
        const value = feedValue(x.value, `${cq}.value`, c);
        if (bind === undefined && value === undefined) c.err(cq, 'needs bind or value');
        return { bind, value, unit: str(x.unit, `${cq}.unit`, 12, c), zones: zones(x.zones, `${cq}.zones`, c), decimals: x.decimals === undefined ? undefined : intIn(x.decimals, `${cq}.decimals`, c, 0, 6, 0) };
      }).filter(Boolean);
      return { label: str(r.label, `${q}.label`, 40, c, { def: '' }), cells };
    }).filter(Boolean);
    return { columns, rows, zones: base.zones, unit: base.unit, decimals: base.decimals, stale_after: base.stale_after };
  },
  // logfeed: the entries pushed to one key, newest first; each opens in full. Only the feed adds entries.
  logfeed(b, p, c) {
    if (b.items !== undefined || b.value !== undefined) c.err(p, 'a logfeed only shows what scripts push to its feed key (bind); to put texts on the board yourself, use an "entries" block');
    const bind = feedKey(b.bind, `${p}.bind`, c, false);
    if (bind === undefined) c.err(`${p}.bind`, 'is required: the feed key the log lines are pushed to');
    return {
      bind, label: str(b.label, `${p}.label`, 60, c),
      keep: intIn(b.keep, `${p}.keep`, c, 10, LOG_KEEP_MAX, 50),
      stale_after: Math.max(0, Math.min(86400, num(b.stale_after, `${p}.stale_after`, c, 0))),
    };
  },
  ticker(b, p, c) {
    const base = monitorBase(b, p, c);
    needBind(base, p, c, 'a ticker lists the recent values of a feed key');
    return { bind: base.bind, label: base.label, unit: base.unit, decimals: base.decimals, stale_after: b.stale_after === undefined ? 0 : base.stale_after, count: intIn(b.count, `${p}.count`, c, 1, 8, 4) };
  },
  radar(b, p, c) {
    const base = monitorBase(b, p, c, { needBind: false });
    const axes = list(b.axes, `${p}.axes`, 8, c, { required: true, min: 3 }).map((a, i) => {
      const q = `${p}.axes[${i}]`;
      if (typeof a === 'string') a = { bind: a };
      if (!obj(a, q, c)) return null;
      const bind = feedKey(a.bind, `${q}.bind`, c, false);
      const value = feedValue(a.value, `${q}.value`, c);
      if (bind === undefined && value === undefined) c.err(q, 'needs bind or value');
      return { bind, value, label: str(a.label, `${q}.label`, 30, c, { def: bind || '' }), max: a.max === undefined ? undefined : num(a.max, `${q}.max`, c) };
    }).filter(Boolean);
    return { axes, min: base.min, max: base.max, decimals: base.decimals, stale_after: base.stale_after };
  },
};
for (const t of MONITOR_TYPES) {
  NORMALIZERS[t] = (b, p, c) => {
    if (!c.monitor) { c.err(`${p}.type`, `"${t}" ${MONITOR_OFF}`); return {}; }
    return MONITOR[t](b, p, c);
  };
}

// Keys shown by logfeed blocks, with how many entries to keep (the largest keep if several share one).
function logKeys(doc) {
  const out = new Map();
  for (const b of (doc && doc.blocks) || []) {
    if (b.type === 'logfeed' && b.bind) out.set(b.bind, Math.max(out.get(b.bind) || 0, b.keep || 50));
  }
  return out;
}

// The feed keys a page's components show (for get_board and the monitor_feed example).
function boundKeys(doc) {
  const keys = new Set();
  for (const b of doc.blocks) {
    if (b.bind) keys.add(b.bind);
    if (b.target_bind) keys.add(b.target_bind);
    for (const it of [...(b.items || []), ...(b.series || []), ...(b.axes || []), ...(b.rows || []).flatMap((r) => (r && r.cells) || [])]) {
      if (it && it.bind) keys.add(it.bind);
    }
  }
  return [...keys];
}

function htmlStr(v, p, c, required) {
  if (v === undefined || v === null || v === '') { if (required) c.err(p, 'is required'); return undefined; }
  if (typeof v !== 'string') { c.err(p, 'must be a string'); return undefined; }
  if (v.length > MAX_HTML) { c.err(p, `is larger than ${MAX_HTML} chars`); return undefined; }
  return v;
}

// Trust mode only: a button on the block that opens a popup with markdown or HTML.
function normalizePopup(v, p, c) {
  if (v === undefined || v === null) return undefined;
  if (!c.trust) { c.err(p, TRUST_OFF); return undefined; }
  if (!obj(v, p, c)) return undefined;
  const md = str(mdOf(v), `${p}.md`, 20000, c);
  const html = htmlStr(v.html, `${p}.html`, c, false);
  if (!md && !html) { c.err(p, 'needs md or html'); return undefined; }
  if (md && html) c.warn(p, 'has both md and html; html is shown');
  return {
    label: str(v.label, `${p}.label`, 20, c), // none: the UI shows "Details" in the user's language
    title: str(v.title, `${p}.title`, 80, c),
    ...(html ? { html, ...(v.notify ? { notify: true } : {}) } : { md }),
  };
}

function normalizeBlock(b, p, ctx) {
  if (!obj(b, p, ctx)) return null;
  const id = b.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    ctx.err(`${p}.id`, 'must match /^[A-Za-z][A-Za-z0-9_-]{0,31}$/');
    return null;
  }
  p = `blocks.${id}`;
  if (!BLOCK_TYPES.includes(b.type) && !MONITOR_TYPES.includes(b.type)) {
    ctx.err(`${p}.type`, `must be one of ${BLOCK_TYPES.join('|')}${ctx.monitor ? `|${MONITOR_TYPES.join('|')}` : ''}`);
    return null;
  }
  const base = {
    id,
    type: b.type,
    title: str(b.title, `${p}.title`, 80, ctx),
    tone: enm(b.tone, `${p}.tone`, TONES, ctx),
    bare: !!b.bare,
  };
  const body = NORMALIZERS[b.type](b, p, ctx);
  const out = { ...base, ...body, popup: normalizePopup(b.popup, `${p}.popup`, ctx) };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

function normalizeLayout(raw, blockIds, ctx) {
  if (raw === undefined || raw === null) return { areas: null, gap: 'normal' };
  if (!obj(raw, 'layout', ctx)) return { areas: null, gap: 'normal' };
  const out = { areas: null, gap: enm(raw.gap, 'layout.gap', GAPS, ctx, 'normal') };
  let areas = raw.areas;
  if (typeof areas === 'string') areas = areas.split(/\n|\|/);
  if (areas === undefined || areas === null) return out;
  if (!Array.isArray(areas) || areas.length === 0) { ctx.err('layout.areas', 'must be a non-empty array of row strings'); return out; }
  const grid = areas.map((r) => String(r).trim().split(/\s+/));
  const ncols = grid[0].length;
  if (grid.length > MAX_GRID || ncols > MAX_GRID) ctx.err('layout.areas', `grid may be at most ${MAX_GRID}x${MAX_GRID}`);
  grid.forEach((r, i) => {
    if (r.length !== ncols) ctx.err(`layout.areas[${i}]`, `has ${r.length} cells, expected ${ncols} (every row must have the same number of cells)`);
  });
  const ids = new Set(blockIds);
  const rects = {};
  grid.forEach((r, y) => r.forEach((t, x) => {
    if (t === '.') return;
    if (!ids.has(t)) { ctx.err(`layout.areas[${y}]`, `"${t}" is not a block id (use "." for empty cells)`); return; }
    const R = rects[t] || (rects[t] = { x0: x, x1: x, y0: y, y1: y, n: 0 });
    R.x0 = Math.min(R.x0, x); R.x1 = Math.max(R.x1, x);
    R.y0 = Math.min(R.y0, y); R.y1 = Math.max(R.y1, y); R.n++;
  }));
  for (const [t, R] of Object.entries(rects)) {
    if ((R.x1 - R.x0 + 1) * (R.y1 - R.y0 + 1) !== R.n) ctx.err('layout.areas', `area "${t}" is not a rectangle`);
  }
  for (const id of blockIds) {
    if (!rects[id]) ctx.warn(`blocks.${id}`, 'is not placed in layout.areas and will be hidden');
  }
  const tracks = (v, n, name) => {
    if (v === undefined || v === null) return Array(n).fill('1fr');
    if (typeof v === 'string') v = v.trim().split(/\s+/);
    if (!Array.isArray(v) || v.length !== n) { ctx.err(`layout.${name}`, `must list exactly ${n} track sizes`); return Array(n).fill('1fr'); }
    return v.map((t, i) => {
      t = String(t).trim();
      if (!TRACK_RE.test(t)) { ctx.err(`layout.${name}[${i}]`, 'must be like "1fr", "2fr", "auto", "240px" or "30%"'); return '1fr'; }
      return t;
    });
  };
  out.areas = grid.map((r) => r.join(' '));
  out.cols = tracks(raw.cols, ncols, 'cols');
  out.rows = tracks(raw.rows, grid.length, 'rows');
  return out;
}

// Validate and normalize a whole document. Returns { doc, errors, warnings }.
function validateDoc(input, opts = {}) {
  const ctx = new Ctx(opts);
  if (!input || typeof input !== 'object') {
    ctx.err('document', 'must be an object');
    return { doc: null, errors: ctx.errors, warnings: ctx.warnings };
  }
  const rawBlocks = list(input.blocks, 'blocks', MAX_BLOCKS, ctx, {});
  const blocks = [];
  const seen = new Set();
  rawBlocks.forEach((b, i) => {
    const nb = normalizeBlock(b, `blocks[${i}]`, ctx);
    if (!nb) return;
    if (seen.has(nb.id)) { ctx.err(`blocks[${i}].id`, `duplicate block id "${nb.id}"`); return; }
    seen.add(nb.id);
    blocks.push(nb);
  });
  const doc = {
    title: str(input.title, 'title', 120, ctx, { def: '' }),
    subtitle: str(input.subtitle, 'subtitle', 240, ctx, { def: '' }),
    status: enm(input.status, 'status', STATUSES, ctx, 'working'),
    layout: normalizeLayout(input.layout, blocks.map((b) => b.id), ctx),
    blocks,
  };
  if (!doc.layout.areas && blocks.length > 6) {
    ctx.warn('layout', 'no layout.areas given for more than 6 blocks; the automatic grid may look cramped');
  }
  const limit = (ctx.trust ? 2 : 1) * 1024 * 1024;
  if (JSON.stringify(doc).length > limit) ctx.err('document', `is larger than ${limit / 1048576} MiB; attach images with attach_file instead of data URIs`);
  return { doc, errors: ctx.errors, warnings: ctx.warnings };
}

// Validate a user's response against an interactive block.
function validateResponse(block, value) {
  if (block.type === 'choice') {
    if (!value || typeof value !== 'object') return { error: 'value must be an object' };
    const sel = Array.isArray(value.selected) ? value.selected.map(String) : [];
    const valid = new Set(block.options.map((o) => o.id));
    for (const s of sel) if (!valid.has(s)) return { error: `unknown option "${s}"`, code: 'unknown_option' };
    if (!block.multiple && sel.length > 1) return { error: 'only one option may be selected', code: 'one_option_only' };
    const other = block.allow_other && typeof value.other === 'string' ? value.other.slice(0, 2000).trim() : '';
    if (sel.length === 0 && !other) return { error: 'select an option', code: 'select_option' };
    const labels = sel.map((s) => block.options.find((o) => o.id === s).label);
    return { value: { selected: sel, labels, ...(other ? { other } : {}) } };
  }
  if (block.type === 'form') {
    if (!value || typeof value !== 'object') return { error: 'value must be an object' };
    const out = {};
    for (const f of block.fields) {
      let v = value[f.id];
      const params = { label: f.label };
      if (f.type === 'checkbox') { out[f.id] = !!v; if (f.required && !v) return { error: `${f.label} is required`, code: 'field_required', params }; continue; }
      v = v === undefined || v === null ? '' : String(v).slice(0, 4000).trim();
      if (f.required && v === '') return { error: `${f.label} is required`, code: 'field_required', params };
      if (v !== '' && f.type === 'number' && !Number.isFinite(Number(v))) return { error: `${f.label} must be a number`, code: 'field_number', params };
      if (v !== '' && (f.type === 'select' || f.type === 'radio') && !f.options.some((o) => o.value === v)) return { error: `${f.label}: invalid option`, code: 'field_invalid_option', params };
      out[f.id] = f.type === 'number' && v !== '' ? Number(v) : v;
    }
    return { value: out };
  }
  if (block.type === 'html') {
    // Whatever the agent's page sends with blackboard.send(value): any JSON up to 8 KB.
    let json;
    try { json = JSON.stringify(value === undefined ? null : value); } catch { return { error: 'value must be JSON' }; }
    if (json.length > 8192) return { error: 'value is larger than 8 KB', code: 'value_too_large' };
    return { value: JSON.parse(json) };
  }
  return { error: 'block does not accept responses' };
}

module.exports = {
  validateDoc, validateResponse, safeUrl, boundKeys, logKeys, LOG_TEXT,
  BLOCK_TYPES, MONITOR_TYPES, validKey, INTERACTIVE, TONES, STATUSES, ID_RE, MAX_HTML, SECRET_NAME_RE,
};
