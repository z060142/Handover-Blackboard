'use strict';
// Handover Blackboard - resident local service.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { makeOps, OpError } = require('./ops');
const { makeMcp } = require('./mcp');
const { validateResponse, INTERACTIVE } = require('./schema');
const integrations = require('./integrations');

const ROOT = path.resolve(__dirname, '..');
let PORT = 7790;
let HOST = '127.0.0.1';
let DATA = path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'public');
const MAX_BODY = 16 * 1024 * 1024;

let store, ops, mcp;
const clients = new Set();
const spec = () => fs.readFileSync(path.join(ROOT, 'AGENT_GUIDE.md'), 'utf8');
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
ops = makeOps(store);
mcp = makeMcp({ store, ops, spec, baseUrl });
store.on('change', (ev) => broadcast({ type: 'board', ...ev }));
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();
}

// ---------- live updates (SSE) ----------
function broadcast(ev) {
  const data = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(data);
}

// ---------- helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.woff2': 'font/woff2',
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

// Reject DNS-rebinding hosts and cross-site browser requests.
function allowedHost(req) {
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') return true;
  const h = String(req.headers.host || '').replace(/:\d+$/, '');
  return ['127.0.0.1', 'localhost', '[::1]'].includes(h);
}
function crossSite(req) {
  const o = req.headers.origin;
  if (!o) return false;
  try { return new URL(o).host !== req.headers.host; } catch { return true; }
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
  if (!b) throw new OpError(404, 'board not found');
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
  if (p === '/api/spec') { res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }); return res.end(spec()); }
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  // --- agent API (token scoped) ---
  if (p.startsWith('/api/agent/')) {
    const action = p.slice('/api/agent/'.length);
    if (action === 'register' && m === 'POST') {
      const b = await jsonBody(req);
      const { result } = ops.register(b.session_id, b.name);
      result.url = baseUrl() + result.url;
      return send(res, 200, result);
    }
    const board = agentBoard(req);
    if (action === 'board') {
      if (m === 'GET') return send(res, 200, ops.getBoard(board));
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
    if (action === 'clear-response' && m === 'POST') return send(res, 200, ops.clearResponse(board, (await jsonBody(req)).block_id));
    throw new OpError(404, 'unknown agent endpoint');
  }

  // --- admin API (browser) ---
  if (p.startsWith('/api/admin/')) return admin(req, res, u, p.slice('/api/admin/'.length), m);

  // --- user API (browser) ---
  if (p === '/api/boards' && m === 'GET') {
    const all = [...store.boards.values()].map((b) => store.summary(b))
      .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    return send(res, 200, { boards: all });
  }
  const bm = p.match(/^\/api\/boards\/([^/]+)(?:\/([a-z-]+))?$/);
  if (bm) {
    const sid = decodeURIComponent(bm[1]);
    const action = bm[2];
    const board = userBoard(sid);
    if (!action && m === 'GET') return send(res, 200, store.publicView(board));
    if (!action && m === 'DELETE') {
      if (!board.archived) throw new OpError(409, 'archive the board before deleting it');
      store.remove(sid);
      return send(res, 200, { ok: true });
    }
    if (action === 'respond' && m === 'POST') {
      const { block_id: blockId, value } = await jsonBody(req);
      const block = board.doc.blocks.find((x) => x.id === blockId);
      if (!block || !INTERACTIVE.includes(block.type)) throw new OpError(404, 'no such choice/form block');
      const r = validateResponse(block, value);
      if (r.error) throw new OpError(422, r.error);
      store.respond(board, block, r.value);
      return send(res, 200, { ok: true });
    }
    if (action === 'messages' && m === 'POST') {
      const { text } = await jsonBody(req);
      if (typeof text !== 'string' || !text.trim()) throw new OpError(400, 'text is required');
      store.userMessage(board, text.trim().slice(0, 4000));
      return send(res, 200, { ok: true });
    }
    if (action === 'archive' && m === 'POST') {
      store.setArchived(board, (await jsonBody(req)).archived !== false);
      return send(res, 200, { ok: true });
    }
    if (action === 'render' && m === 'POST') {
      const r = await jsonBody(req);
      store.render.set(sid, {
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
    return serveFile(res, file);
  }
  throw new OpError(404, 'not found');
}

const server = http.createServer(async (req, res) => {
  if (!allowedHost(req)) { send(res, 403, { error: 'host not allowed' }); return; }
  try {
    await route(req, res);
  } catch (e) {
    if (e instanceof OpError) send(res, e.status, { error: e.message, ...(e.details || {}) });
    else { console.error(e); if (!res.headersSent) send(res, 500, { error: 'internal error' }); else res.end(); }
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
      waiting: all.filter((b) => !b.archived && b.doc.status === 'waiting').length,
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
      blocks: b.doc.blocks.length, block_types: [...new Set(b.doc.blocks.map((x) => x.type))],
      inbox_total: b.inbox.length, thread: b.thread.length,
      responses: Object.keys(b.responses).length,
      bytes: boardFileSize(b) + dirSize(path.join(store.assetDir, b.file_key)),
      connected_at: mstats.active.has(b.session_id) ? new Date(mstats.active.get(b.session_id)).toISOString() : null,
      render: store.render.get(b.session_id) || null,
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
      throw new OpError(422, e.message);
    }
  }
  if (action === 'log' && m === 'GET') {
    const n = Math.max(10, Math.min(2000, Number(u.searchParams.get('lines')) || 300));
    return send(res, 200, { lines: tailFile(path.join(DATA, 'server.log'), n) });
  }
  const rm = action.match(/^boards\/([^/]+)\/(raw|delete|archive)$/);
  if (rm) {
    const sid = decodeURIComponent(rm[1]);
    const b = userBoard(sid);
    if (rm[2] === 'raw' && m === 'GET') {
      const { token, ...rest } = b; // never expose the agent token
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
      reject(e.code === 'EADDRINUSE' ? new Error(`port ${PORT} is used by another program`) : e);
    });
    server.listen(PORT, HOST, () => {
      init();
      console.log(`[server] Handover Blackboard on ${baseUrl()}  (MCP: ${baseUrl()}/mcp, data: ${DATA})`);
      resolve({ url: baseUrl(), attached: false, dataDir: DATA });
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
  }).catch((e) => { console.error(`[server] ${e.message}`); process.exit(1); });
  const shutdown = () => { stop(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('uncaughtException', (e) => console.error('[uncaught]', e));
}
