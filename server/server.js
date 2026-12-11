'use strict';
// Handover Blackboard - resident local service.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { makeOps, OpError } = require('./ops');
const { makeMcp } = require('./mcp');
const { validateResponse, validateDoc, INTERACTIVE } = require('./schema');
const { PAGE_CAP, LANGUAGES, validLanguage, THEMES } = require('./store');
const integrations = require('./integrations');
const { renderGuide } = require('./guide');
const { makeWaker } = require('./wake');

const ROOT = path.resolve(__dirname, '..');
let PORT = 7790;
let HOST = '127.0.0.1';
let DATA = path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'public');
const MAX_BODY = 16 * 1024 * 1024;

let store, ops, mcp, waker;
// The user's key: made at each start and kept in memory only, so agents cannot read it from disk.
// It travels in the X-HB-Key header, never in a cookie (cookies are sent to every port of 127.0.0.1,
// so an agent's own server could collect one). The desktop app adds the header to the page's API
// requests; the server edition prints a login link with the key after # (see public/key.js).
// Without it the UI is read-only: only the user answers, uses the admin panel and turns on trust mode.
const UI_KEY = crypto.randomBytes(24).toString('hex');
const clients = new Set();
// The guide as a given agent (or, without one, any agent) should read it under the current settings.
// Without a board (the shared skill) trust sections stay out: trust is per board, register/get_spec tell each agent.
const guideFor = (text, b) => renderGuide(text, { trust: store.trust(b), maxPages: b ? store.maxPages(b) : store.settings.max_pages });
const spec = (b) => guideFor(fs.readFileSync(path.join(ROOT, 'AGENT_GUIDE.md'), 'utf8'), b);
const baseUrl = () => `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`;

function init() {
// ---------- logging ----------
fs.mkdirSync(DATA, { recursive: true });
const LOG = path.join(DATA, 'server.log');
try { if (fs.statSync(LOG).size > 5 * 1024 * 1024) fs.renameSync(LOG, `${LOG}.old`); } catch {}
const logStream = fs.createWriteStream(LOG, { flags: 'a' });
for (const lvl of ['log', 'error', 'warn']) {
  const orig = console[lvl].bind(console);
  console[lvl] = (...a) => {
    const line = `${new Date().toISOString()} [${lvl}] ${a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`;
    logStream.write(line);
    orig(...a);
  };
}

store = new Store(DATA);
ops = makeOps(store, { baseUrl });
mcp = makeMcp({ store, ops, spec, guideFor, baseUrl });
waker = makeWaker(store, (m) => console.log(m));
store.on('inbox-read', (sid) => waker.cleared(sid));
store.on('change', (ev) => broadcast({ type: 'board', ...ev }));
store.on('feed', queueFeed);
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();
}

// ---------- live updates (SSE) ----------
function broadcast(ev) {
  const data = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(data);
}

// Monitor feed updates reach viewers merged, a few times a second at most.
const feedQueue = new Map(); // "<sid>\n<page>" -> { sid, page, values }
let feedTimer = null;
function queueFeed({ sid, page, values }) {
  const k = `${sid}\n${page}`;
  const q = feedQueue.get(k) || { sid, page, values: {} };
  Object.assign(q.values, values);
  feedQueue.set(k, q);
  if (!feedTimer) feedTimer = setTimeout(() => {
    feedTimer = null;
    for (const q of feedQueue.values()) broadcast({ type: 'feed', ...q });
    feedQueue.clear();
  }, 200);
}

// About 10 pushes a second per feed, with short bursts allowed.
const feedRate = new Map(); // feed id -> { tokens, at }
function feedAllowed(id) {
  const now = Date.now();
  const r = feedRate.get(id) || { tokens: 20, at: now };
  r.tokens = Math.min(20, r.tokens + ((now - r.at) / 1000) * 10);
  r.at = now;
  feedRate.set(id, r);
  if (r.tokens < 1) return false;
  r.tokens -= 1;
  return true;
}

// ---------- helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

function send(res, status, obj, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new OpError(413, 'body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    // Strict UTF-8: a body in another encoding (e.g. a Windows shell's code page) is
    // rejected so the agent learns about it, instead of showing mojibake to the user.
    req.on('end', () => {
      try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
      catch { reject(new OpError(400, 'request body is not valid UTF-8; send UTF-8 encoded JSON (e.g. curl --data-binary @file.json)')); }
    });
    req.on('error', reject);
  });
}

async function jsonBody(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new OpError(400, 'invalid JSON body'); }
}

function serveFile(res, file, extra = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { send(res, 404, { error: 'not found' }); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size, 'Cache-Control': 'no-cache', ...extra,
    });
    fs.createReadStream(file).pipe(res);
  });
}

// The UI pages carry the active theme on <html>, so the first paint already has the right look
// (the pages switch it live afterwards, see public/themes.js).
function servePage(res, file) {
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) { send(res, 404, { error: 'not found' }); return; }
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    res.end(html.replace(/<html(?=[\s>])/i, `<html data-theme="${store.settings.theme}"`));
  });
}

// Reject DNS-rebinding hosts and cross-site browser requests. BLACKBOARD_ALLOWED_HOSTS (comma-separated)
// adds host names of your own, e.g. a reverse proxy that serves the board over HTTPS to a phone (a web
// app installs only from HTTPS or localhost); the proxy must pass the original Host header on.
const EXTRA_HOSTS = String(process.env.BLACKBOARD_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
function allowedHost(req) {
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') return true;
  const h = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return ['127.0.0.1', 'localhost', '[::1]', ...EXTRA_HOSTS].includes(h);
}
function crossSite(req) {
  const o = req.headers.origin;
  if (!o) return false;
  try { return new URL(o).host !== req.headers.host; } catch { return true; }
}

const sameKey = (v) => { const a = Buffer.from(String(v || '')); const k = Buffer.from(UI_KEY); return a.length === k.length && crypto.timingSafeEqual(a, k); };
const isUser = (req) => sameKey(req.headers['x-hb-key']);
function needUser(req) {
  if (!isUser(req)) throw new OpError(401, 'read-only: only the user (the desktop app, or the login link the server printed at start) can do this', { code: 'read_only' });
}

function agentBoard(req) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : req.headers['x-board-token'];
  const b = token && store.bySessionToken(String(token));
  if (!b) throw new OpError(401, 'missing or invalid board token (Authorization: Bearer <token> from /api/agent/register)');
  return b;
}

function userBoard(sid) {
  const b = store.get(sid);
  if (!b) throw new OpError(404, 'board not found', { code: 'board_not_found' });
  return b;
}

// ---------- routes ----------
async function route(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  const m = req.method;

  if (p === '/mcp') return mcp(req, res, m === 'POST' ? await readBody(req) : '');

  if (m !== 'GET' && m !== 'HEAD') {
    if (crossSite(req)) throw new OpError(403, 'cross-site request refused');
    if (m !== 'DELETE' && !String(req.headers['content-type'] || '').includes('application/json')) {
      throw new OpError(415, 'Content-Type must be application/json');
    }
  }

  // --- general ---
  if (p === '/api/health') return send(res, 200, { ok: true, service: 'handover-blackboard', boards: store.boards.size });
  if (p === '/api/spec') {
    let b = null;
    try { b = agentBoard(req); } catch {}
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(spec(b));
  }
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  // --- wake plugins (OpenCode, Pi): long poll for reminders to the boards their session uses (see wake.js) ---
  if (p === '/api/wake/listen' && m === 'GET') {
    const sids = [...new Set(u.searchParams.getAll('sid'))].filter((s) => s && s.length <= 128).slice(0, 50);
    const events = await waker.listen(sids, (drop) => res.on('close', drop));
    if (!res.writableEnded && !res.destroyed) send(res, 200, { events });
    return;
  }

  // --- monitor feeds: scripts push values to one monitor page with that page's feed token ---
  const fm = p.match(/^\/api\/feed\/([a-f0-9]{18})$/);
  if (fm) {
    if (m !== 'POST') throw new OpError(405, 'POST a JSON object of values');
    // Checked again after the body arrives: the feed may have been revoked or rotated meanwhile.
    const auth = String(req.headers.authorization || '');
    const given = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7).trim() : '');
    const feedFor = () => {
      const t = store.feedTarget(fm[1]);
      const want = Buffer.from(t ? t.pg.feed.token : '');
      if (!t || given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new OpError(401, 'unknown feed or wrong token (the agent gets both from monitor_feed)');
      return t;
    };
    feedFor();
    if (!feedAllowed(fm[1])) throw new OpError(429, 'too many pushes: about 10 per second per page');
    const raw = await readBody(req);
    if (raw.length > 16384) throw new OpError(413, 'body is larger than 16 KB');
    let body;
    try { body = JSON.parse(raw); } catch { throw new OpError(400, 'invalid JSON body'); }
    const target = feedFor();
    store.pushFeed(target.b, target.pg, ops.checkFeed(target.pg, body));
    return send(res, 200, { ok: true });
  }

  // --- agent API (token scoped) ---
  if (p.startsWith('/api/agent/')) {
    const action = p.slice('/api/agent/'.length);
    if (action === 'register' && m === 'POST') {
      const b = await jsonBody(req);
      const { result } = ops.register(b.session_id, b.name, b.wake_socket);
      result.url = baseUrl() + result.url;
      return send(res, 200, result);
    }
    const board = agentBoard(req);
    if (action === 'board') {
      if (m === 'GET') return send(res, 200, ops.getBoard(board, { page: u.searchParams.get('page') }));
      if (m === 'PUT') return send(res, 200, ops.setBoard(board, await jsonBody(req)));
      if (m === 'PATCH') return send(res, 200, ops.patchBoard(board, await jsonBody(req)));
    }
    if (action === 'inbox' && m === 'GET') {
      return send(res, 200, await ops.readInbox(board, {
        wait_seconds: u.searchParams.get('wait'), include_read: u.searchParams.get('include_read') === '1',
      }));
    }
    if (action === 'reply' && m === 'POST') return send(res, 200, ops.reply(board, (await jsonBody(req)).text));
    if (action === 'attach' && m === 'POST') return send(res, 200, ops.attachFile(board, await jsonBody(req)));
    if (action === 'clear-response' && m === 'POST') { const j = await jsonBody(req); return send(res, 200, ops.clearResponse(board, j.block_id, j.page)); }
    if (action === 'remove-page' && m === 'POST') return send(res, 200, ops.removePage(board, (await jsonBody(req)).page));
    if (action === 'monitor-feed' && m === 'POST') return send(res, 200, ops.monitorFeed(board, await jsonBody(req)));
    throw new OpError(404, 'unknown agent endpoint');
  }

  // --- admin API (browser) ---
  if (p.startsWith('/api/admin/')) { needUser(req); return admin(req, res, u, p.slice('/api/admin/'.length), m); }

  // --- user API (browser) ---
  if (p === '/api/boards' && m === 'GET') {
    const all = store.ordered().map((b) => store.summary(b));
    return send(res, 200, { boards: all, theme: store.settings.theme, language: store.settings.language, user: isUser(req) });
  }
  if (p === '/api/board-order' && m === 'POST') {
    needUser(req);
    store.setBoardOrder((await jsonBody(req)).order);
    return send(res, 200, { ok: true });
  }
  const bm = p.match(/^\/api\/boards\/([^/]+)(?:\/([a-z-]+))?$/);
  if (bm) {
    const sid = decodeURIComponent(bm[1]);
    const action = bm[2];
    const board = userBoard(sid);
    if (!action && m === 'GET') return send(res, 200, store.publicView(board));
    needUser(req); // everything else here changes the board
    if (!action && m === 'DELETE') {
      if (!board.archived) throw new OpError(409, 'archive the board before deleting it');
      store.remove(sid);
      return send(res, 200, { ok: true });
    }
    if (action === 'respond' && m === 'POST') {
      const { block_id: blockId, value, page, source } = await jsonBody(req);
      const pg = page ? store.page(board, String(page)) : board.pages[0];
      if (!pg) throw new OpError(404, 'no such page', { code: 'no_such_page' });
      const block = pg.doc.blocks.find((x) => x.id === blockId);
      const trust = store.trust(board);
      // From agent HTML: an html block, or the HTML popup of any block (trust mode only).
      const target = !block ? null
        : source === 'popup' ? (trust && block.popup && block.popup.html ? { ...block, type: 'popup' } : null)
        : INTERACTIVE.includes(block.type) || (trust && block.type === 'html') ? block : null;
      if (!target) throw new OpError(404, 'no such choice/form block', { code: 'no_such_block' });
      const r = validateResponse(target.type === 'popup' ? { type: 'html' } : target, value);
      if (r.error) throw new OpError(422, r.error, r.code ? { code: r.code, params: r.params } : undefined);
      const ev = store.respond(board, pg, target, r.value);
      // Choices and forms are sent with a submit button; agent HTML wakes the agent only if it asked (notify).
      waker.notify(board, ev, INTERACTIVE.includes(target.type) || (target.type === 'popup' ? !!block.popup.notify : !!block.notify));
      return send(res, 200, { ok: true });
    }
    if (action === 'messages' && m === 'POST') {
      const { text } = await jsonBody(req);
      if (typeof text !== 'string' || !text.trim()) throw new OpError(400, 'text is required', { code: 'text_required' });
      waker.notify(board, store.userMessage(board, text.trim().slice(0, 4000)), true);
      return send(res, 200, { ok: true });
    }
    if (action === 'archive' && m === 'POST') {
      store.setArchived(board, (await jsonBody(req)).archived !== false);
      return send(res, 200, { ok: true });
    }
    if (action === 'render' && m === 'POST') {
      const r = await jsonBody(req);
      const pg = r.page ? store.page(board, String(r.page)) : board.pages[0];
      if (!pg) throw new OpError(404, 'no such page');
      if (!store.render.has(sid)) store.render.set(sid, new Map());
      store.render.get(sid).set(pg.id, {
        rev: Number(r.rev) || 0,
        viewport: r.viewport && { w: Number(r.viewport.w) || 0, h: Number(r.viewport.h) || 0 },
        overflow: Array.isArray(r.overflow) ? r.overflow.slice(0, 30).map(String) : [],
        shrunk: Array.isArray(r.shrunk) ? r.shrunk.slice(0, 30).map((x) => ({ id: String(x.id), scale: Number(x.scale) })) : [],
        at: new Date().toISOString(),
      });
      return send(res, 200, { ok: true });
    }
    throw new OpError(404, 'unknown endpoint');
  }

  // --- assets (sandboxed so an SVG cannot run script on this origin) ---
  const am = p.match(/^\/assets\/([A-Za-z0-9_-]+)\/([a-f0-9]{16}\.(png|jpg|gif|webp|svg))$/);
  if (am) return serveFile(res, path.join(store.assetDir, am[1], am[2]), { 'Content-Security-Policy': 'sandbox; default-src none; style-src unsafe-inline' });

  // --- static UI ---
  if (m === 'GET' || m === 'HEAD') {
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep)) throw new OpError(404, 'not found');
    if (file.endsWith('.html')) return servePage(res, file);
    // Bundled fonts are also used inside sandboxed agent HTML frames (opaque origin), which need CORS.
    return serveFile(res, file, file.endsWith('.woff2') ? { 'Access-Control-Allow-Origin': '*' } : {});
  }
  throw new OpError(404, 'not found');
}

const server = http.createServer(async (req, res) => {
  if (!allowedHost(req)) { send(res, 403, { error: 'host not allowed' }); return; }
  try {
    await route(req, res);
  } catch (e) {
    if (e instanceof OpError) send(res, e.status, { error: e.message, ...(e.details || {}) });
    else { console.error(e); if (!res.headersSent) send(res, 500, { error: 'internal error', code: 'internal' }); else res.end(); }
  }
});
server.requestTimeout = 0; // allow long-poll inbox waits
server.headersTimeout = 60000;

// ---------- admin ----------
const STARTED = Date.now();
const VERSION = (() => { try { return require('../package.json').version; } catch { return '?'; } })();

function boardFileSize(b) {
  try { return fs.statSync(path.join(store.dir, `${b.file_key}.json`)).size; } catch { return 0; }
}
function dirSize(dir) {
  let n = 0;
  try { for (const f of fs.readdirSync(dir, { withFileTypes: true })) n += f.isDirectory() ? dirSize(path.join(dir, f.name)) : fs.statSync(path.join(dir, f.name)).size; } catch {}
  return n;
}

// Render reports of all pages, merged for the admin list.
function renderSummary(b) {
  const m = store.render.get(b.session_id);
  if (!m || !m.size) return null;
  const reps = [...m.entries()];
  const multi = b.pages.length > 1;
  return {
    at: reps.map(([, r]) => r.at).sort().pop(),
    viewport: reps[reps.length - 1][1].viewport,
    overflow: reps.flatMap(([pid, r]) => r.overflow.map((id) => (multi ? `${pid}/${id}` : id))),
    shrunk: reps.flatMap(([pid, r]) => r.shrunk.map((x) => ({ ...x, id: multi ? `${pid}/${x.id}` : x.id }))),
  };
}

function tailFile(file, lines) {
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, 256 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return buf.toString('utf8').split('\n').filter(Boolean).slice(-lines);
  } catch { return []; }
}

async function admin(req, res, u, action, m) {
  const mstats = mcp.stats();
  if (action === 'status' && m === 'GET') {
    const all = [...store.boards.values()];
    return send(res, 200, {
      version: VERSION, pid: process.pid, node: process.versions.node, electron: process.versions.electron || null,
      started_at: new Date(STARTED).toISOString(), uptime_s: Math.round((Date.now() - STARTED) / 1000),
      url: baseUrl(), mcp_url: `${baseUrl()}/mcp`, data_dir: DATA, log_file: path.join(DATA, 'server.log'),
      boards: all.length, archived: all.filter((b) => b.archived).length,
      waiting: all.filter((b) => !b.archived && store.status(b) === 'waiting').length,
      settings: store.settings,
      unread_by_agents: all.reduce((n, b) => n + b.inbox.filter((e) => !e.read_at).length, 0),
      mcp_sessions: mstats.sessions, mcp_bound: mstats.bound, mcp_active_boards: mstats.active.size,
      viewers: clients.size, memory_mb: Math.round(process.memoryUsage().rss / 1048576),
      data_bytes: dirSize(DATA),
    });
  }
  if (action === 'boards' && m === 'GET') {
    const rows = [...store.boards.values()].map((b) => ({
      ...store.summary(b),
      created_at: b.created_at, last_seen_at: b.last_seen_at || null,
      blocks: b.pages.reduce((n, pg) => n + pg.doc.blocks.length, 0),
      block_types: [...new Set(b.pages.flatMap((pg) => pg.doc.blocks.map((x) => x.type)))],
      page_list: b.pages.map((pg) => ({ id: pg.id, title: pg.title || pg.doc.title, rev: pg.rev })),
      max_pages: store.maxPages(b), max_pages_override: b.max_pages || null, trust: !!b.trust,
      inbox_total: b.inbox.length, thread: b.thread.length,
      responses: b.pages.reduce((n, pg) => n + Object.keys(pg.responses).length, 0),
      bytes: boardFileSize(b) + dirSize(path.join(store.assetDir, b.file_key)),
      connected_at: mstats.active.has(b.session_id) ? new Date(mstats.active.get(b.session_id)).toISOString() : null,
      render: renderSummary(b),
    })).sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    return send(res, 200, { boards: rows });
  }
  if (action === 'integrations' && m === 'GET') {
    return send(res, 200, { mcp_url: `${baseUrl()}/mcp`, agents: integrations.list(`${baseUrl()}/mcp`) });
  }
  const im = action.match(/^integrations\/([a-z0-9-]+)$/);
  if (im && m === 'POST') {
    const { action: what } = await jsonBody(req);
    try {
      const r = integrations.apply(im[1], `${baseUrl()}/mcp`, what);
      return send(res, 200, { ok: true, ...r });
    } catch (e) {
      throw new OpError(422, e.message, e.code ? { code: e.code, params: e.params } : undefined);
    }
  }
  if (action === 'settings') {
    if (m === 'GET') return send(res, 200, { settings: store.settings, page_cap: PAGE_CAP });
    if (m === 'POST') {
      const patch = await jsonBody(req);
      if (patch.language !== undefined && !validLanguage(patch.language)) {
        throw new OpError(400, `language must be "auto" or one of: ${LANGUAGES.join(', ')}`, { code: 'bad_language' });
      }
      if (patch.theme !== undefined && !THEMES.includes(patch.theme)) throw new OpError(422, `unknown theme; use one of: ${THEMES.join(', ')}`);
      return send(res, 200, { settings: store.setSettings(patch), page_cap: PAGE_CAP });
    }
  }
  if (action === 'log' && m === 'GET') {
    const n = Math.max(10, Math.min(2000, Number(u.searchParams.get('lines')) || 300));
    return send(res, 200, { lines: tailFile(path.join(DATA, 'server.log'), n) });
  }
  const rm = action.match(/^boards\/([^/]+)\/(raw|delete|archive|max-pages|trust|history|restore)$/);
  if (rm) {
    const sid = decodeURIComponent(rm[1]);
    const b = userBoard(sid);
    if (rm[2] === 'max-pages' && m === 'POST') {
      store.setMaxPages(b, (await jsonBody(req)).max_pages);
      return send(res, 200, { ok: true, max_pages: store.maxPages(b), max_pages_override: b.max_pages || null });
    }
    if (rm[2] === 'trust' && m === 'POST') {
      store.setTrust(b, (await jsonBody(req)).trust);
      return send(res, 200, { ok: true, trust: !!b.trust, effective: store.trust(b) });
    }
    if (rm[2] === 'history' && m === 'GET') {
      const pg = store.page(b, u.searchParams.get('page') || b.pages[0].id);
      if (!pg) throw new OpError(404, 'no such page', { code: 'no_such_page' });
      const list = store.readHistory(b, pg.id);
      const rev = u.searchParams.get('rev');
      if (rev) {
        const v = list.find((x) => String(x.rev) === rev);
        if (!v) throw new OpError(404, 'that version is no longer kept', { code: 'version_gone' });
        return send(res, 200, { page: pg.id, ...v, current: pg.rev === v.rev, trust: store.trust(b) });
      }
      return send(res, 200, {
        page: pg.id, current_rev: pg.rev,
        versions: list.map((v) => ({ rev: v.rev, at: v.at, source: v.source, title: v.doc.title, status: v.doc.status, blocks: v.doc.blocks.length })).reverse(),
      });
    }
    if (rm[2] === 'restore' && m === 'POST') {
      const { page, rev } = await jsonBody(req);
      const pg = store.page(b, String(page || ''));
      if (!pg) throw new OpError(404, 'no such page', { code: 'no_such_page' });
      const v = store.readHistory(b, pg.id).find((x) => x.rev === Number(rev));
      if (!v) throw new OpError(404, 'that version is no longer kept', { code: 'version_gone' });
      const { doc, errors } = validateDoc(v.doc, { trust: store.trust(b), monitor: pg.kind === 'monitor' });
      if (errors.length) throw new OpError(422, `this version cannot be restored under the current settings: ${errors[0]}`, { errors, code: 'restore_rejected', params: { detail: errors[0] } });
      store.setDoc(b, pg, doc, 'restore');
      store.pushEvent(b, { kind: 'restore', page: pg.id, value: { restored_rev: v.rev, note: `The user restored page "${pg.id}" to an earlier version (rev ${v.rev}) from the admin panel. Read it with get_board before changing that page.` } });
      store.wake(b.session_id);
      return send(res, 200, { ok: true, rev: b.rev });
    }
    if (rm[2] === 'raw' && m === 'GET') {
      const { token, ...rest } = b; // never expose the agent token, nor the feed tokens
      rest.pages = b.pages.map((pg) => (pg.feed ? { ...pg, feed: { ...pg.feed, token: undefined } } : pg));
      return send(res, 200, rest);
    }
    if (rm[2] === 'delete' && m === 'POST') { store.remove(sid); return send(res, 200, { ok: true }); }
    if (rm[2] === 'archive' && m === 'POST') {
      store.setArchived(b, (await jsonBody(req)).archived !== false);
      return send(res, 200, { ok: true });
    }
  }
  if (action === 'cleanup' && m === 'POST') {
    const body = await jsonBody(req);
    const out = { deleted: 0, archived: 0 };
    if (body.delete_archived) {
      for (const b of [...store.boards.values()]) if (b.archived) { store.remove(b.session_id); out.deleted++; }
    }
    const days = Number(body.archive_idle_days);
    if (days > 0) {
      const cut = Date.now() - days * 86400000;
      for (const b of store.boards.values()) {
        if (!b.archived && new Date(b.updated_at).getTime() < cut) { store.setArchived(b, true); out.archived++; }
      }
    }
    return send(res, 200, out);
  }
  throw new OpError(404, 'unknown admin endpoint');
}

function checkExisting(port) {
  return new Promise((resolve) => {
    http.get(`http://127.0.0.1:${port}/api/health`, (r) => {
      let d = '';
      r.on('data', (c) => { d += c; });
      r.on('end', () => resolve(d.includes('handover-blackboard')));
    }).on('error', () => resolve(false));
  });
}

// Start the service. Resolves { url, attached }; attached = another instance already serves this port.
function start(opts = {}) {
  PORT = Number(opts.port || PORT);
  HOST = opts.host || HOST;
  DATA = path.resolve(opts.dataDir || DATA);
  return new Promise((resolve, reject) => {
    server.once('error', async (e) => {
      if (e.code === 'EADDRINUSE' && await checkExisting(PORT)) { resolve({ url: baseUrl(), attached: true }); return; }
      reject(e.code === 'EADDRINUSE' ? Object.assign(new Error(`port ${PORT} is used by another program`), { code: 'EADDRINUSE', port: PORT }) : e);
    });
    server.listen(PORT, HOST, () => {
      init();
      console.log(`[server] Handover Blackboard on ${baseUrl()}  (MCP: ${baseUrl()}/mcp, data: ${DATA})`);
      resolve({ url: baseUrl(), attached: false, dataDir: DATA, uiKey: UI_KEY });
    });
  });
}

function stop() { if (store) store.flushAll(); }

module.exports = { start, stop };

if (require.main === module) {
  start({
    port: process.env.BLACKBOARD_PORT,
    host: process.env.BLACKBOARD_HOST,
    dataDir: process.env.BLACKBOARD_DATA,
  }).then((r) => {
    if (r.attached) { console.log(`[server] already running on ${r.url}; exiting.`); process.exit(0); }
    // Straight to the terminal, not through console (which also writes server.log, readable by agents).
    process.stdout.write(`\n  Open the board with this link (it lets this browser answer and change settings; keep it to yourself):\n  ${r.url}/#key=${r.uiKey}\n\n`);
  }).catch((e) => { console.error(`[server] ${e.message}`); process.exit(1); });
  const shutdown = () => { stop(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Started by the Windows tray launcher (server edition): it has no signals to send, so it closes our
  // stdin to stop us, and a launcher that dies closes it too. Either way the boards are saved first.
  if (process.env.BLACKBOARD_STDIN_EXIT === '1') {
    process.stdin.on('end', shutdown);
    process.stdin.on('error', shutdown);
    process.stdin.resume();
  }
  process.on('uncaughtException', (e) => console.error('[uncaught]', e));
}
