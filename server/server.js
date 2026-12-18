'use strict';
// Handover Blackboard - resident local service.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { makeOps, OpError } = require('./ops');
const { makeMcp } = require('./mcp');
const { makeRoutes, send } = require('./routes');
const integrations = require('./integrations');
const { renderGuide } = require('./guide');
const { makeWaker } = require('./wake');

const ROOT = path.resolve(__dirname, '..');
let PORT = 7790;
let HOST = '127.0.0.1';
let DATA = path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'public');
const MAX_BODY = 16 * 1024 * 1024;

let store, ops, mcp, waker, route;
// The user's key: made at each start and kept in memory only, so agents cannot read it from disk.
// It travels in the X-HB-Key header, never in a cookie (cookies are sent to every port of 127.0.0.1,
// so an agent's own server could collect one). The desktop app adds the header to the page's API
// requests; the server edition prints a login link with the key after # (see public/key.js).
// Without it the UI is read-only: only the user answers, uses the admin panel and turns on trust mode.
const UI_KEY = crypto.randomBytes(24).toString('hex');
const clients = new Set();
// What this host offers; the pages show or hide parts by it (see routes.js).
const FEATURES = { live: 'stream', wake: true, log: true, integrations: true, local_paths: true, agent_rest: true, setup_url: null };
const BOOT = crypto.randomBytes(4).toString('hex'); // makes the revision differ across restarts
let revision = 0;
const STARTED = Date.now();
// The guide as a given agent (or, without one, any agent) should read it under the current settings.
// Without a board (the shared skill) trust sections stay out: trust is per board, register/get_spec tell each agent.
const guideFor = (text, b) => renderGuide(text, { trust: store.trust(b), maxPages: b ? store.maxPages(b) : store.settings.max_pages, secrets: !b || !b.shared });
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
writeRunner();
ops = makeOps(store, { baseUrl, secretRun });
// wait_for_user tasks: for the boards a Claude Code socket cannot wake (e.g. Claude Desktop); Claude Code keeps its socket.
mcp = makeMcp({ store, ops, spec, guideFor, baseUrl, taskFor: (seat) => !waker.hasPeer(seat) });
waker = makeWaker(store, (m) => console.log(m));
store.on('inbox-read', (boardId, sid) => waker.cleared(boardId, sid));
store.on('session-update', ({ sid, ev, wakes }) => waker.notify(store.get(sid), ev, wakes)); // shared boards
store.on('change', (ev) => broadcast({ type: 'board', ...ev }));
store.on('feed', queueFeed);
store.on('change', () => { revision++; });
store.on('feed', () => { revision++; });
route = makeRoutes({
  store, ops, mcp, spec, baseUrl, waker, features: FEATURES, readBody, isUser, startedAt: STARTED, dataDir: DATA,
  readOnlyMessage: 'read-only: only the user (the desktop app, or the login link the server printed at start) can do this',
  revision: () => `${BOOT}-${revision}`, feedAllowed, extra, adminExtra, fallback,
  status: () => ({
    pid: process.pid, node: process.versions.node, electron: process.versions.electron || null,
    data_dir: DATA, log_file: path.join(DATA, 'server.log'),
    viewers: clients.size, memory_mb: Math.round(process.memoryUsage().rss / 1048576),
  }),
});
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();
}

// ---------- hb-run: commands with the keys of a board's secret cards ----------
// Copied next to the data at each start (the source may sit inside the app's archive), with launchers
// that run it on the executable already here: the app itself (as Node) or the server's own Node.
const BIN = () => path.join(DATA, 'bin');
function writeRunner() {
  try {
    const dir = BIN();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'hb-run.js'), fs.readFileSync(path.join(__dirname, 'hb-run.js')));
    const electron = !!process.versions.electron;
    const fwd = (s) => s.replace(/\\/g, '/');
    if (process.platform === 'win32') {
      fs.writeFileSync(path.join(dir, 'hb-run.cmd'), ['@echo off', 'setlocal', `set "HB_URL=${baseUrl()}"`,
        ...(electron ? ['set "ELECTRON_RUN_AS_NODE=1"'] : []), `"${process.execPath}" "%~dp0hb-run.js" %*`, ''].join('\r\n'));
    }
    fs.writeFileSync(path.join(dir, 'hb-run'), `#!/bin/sh\nHB_URL='${baseUrl()}' ${electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}exec '${fwd(process.execPath)}' '${fwd(dir)}/hb-run.js' "$@"\n`, { mode: 0o755 });
  } catch (e) { console.error(`[server] cannot write hb-run: ${e.message}`); }
}
function secretRun(b) {
  const dir = BIN();
  const args = `${b.session_id} <NAME> <command> [args...]`;
  return {
    bash: `"${dir.replace(/\\/g, '/')}/hb-run" ${args}`,
    ...(process.platform === 'win32' ? { powershell: `& "${path.join(dir, 'hb-run.cmd')}" ${args}`, cmd: `"${path.join(dir, 'hb-run.cmd')}" ${args}` } : {}),
    note: 'Use the line for your shell. Replace <NAME> with the name on the secret card (several: A,B) and <command> with the command that needs the key, e.g. npm test. The key reaches that command\'s environment only, and is replaced by [key hidden] wherever it prints it. Never print, save or send the key yourself.',
  };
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
const sameKey = (v) => { const a = Buffer.from(String(v || '')); const k = Buffer.from(UI_KEY); return a.length === k.length && crypto.timingSafeEqual(a, k); };
const isUser = (req) => sameKey(req.headers['x-hb-key']);
// ---------- routes only the local server has (the rest is in routes.js) ----------
async function extra(req, res, u) {
  const p = u.pathname;
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return true;
  }
  // --- hb-run asks for the keys of a board's secret cards (never a browser: no Origin, its own header) ---
  if (p === '/api/secret/use' && req.method === 'POST') {
    if (req.headers.origin || req.headers['x-hb-runner'] !== '1') { send(res, 403, { error: 'only hb-run may ask for keys' }); return true; }
    let j;
    try { j = JSON.parse(await readBody(req) || '{}'); } catch { send(res, 400, { error: 'invalid JSON body' }); return true; }
    const b = typeof j.board === 'string' ? store.get(j.board) : null;
    const names = Array.isArray(j.names) ? j.names.map(String).slice(0, 20) : [];
    if (!b || b.shared) { send(res, 404, { error: `no board with session id ${String(j.board).slice(0, 80)}` }); return true; }
    if (b.archived) { send(res, 409, { error: 'this board is archived, so its keys are gone' }); return true; }
    if (!names.length) { send(res, 400, { error: 'name at least one key' }); return true; }
    const r = store.takeSecrets(b, names);
    if (r.missing) {
      const cards = store.secretNames(b);
      const none = r.missing.filter((n) => !cards.has(n));
      send(res, 404, { error: none.length
        ? `no secret card asks for ${none.join(', ')} on this board: add one (type "secret", name ${none[0]}) and wait for the user to fill it`
        : `the user has not filled in ${r.missing.join(', ')} yet: wait until read_inbox reports it, then run again` });
      return true;
    }
    send(res, 200, { values: r.values });
    return true;
  }
  // --- wake plugins (OpenCode, Pi): long poll for reminders to the boards their session uses (see wake.js) ---
  if (p === '/api/wake/listen' && req.method === 'GET') {
    const sids = [...new Set(u.searchParams.getAll('sid'))].filter((s) => s && s.length <= 128).slice(0, 50);
    const events = await waker.listen(sids, (drop) => res.on('close', drop));
    if (!res.writableEnded && !res.destroyed) send(res, 200, { events });
    return true;
  }
  return false;
}

function fallback(req, res, u) {
  const p = u.pathname;
  const m = req.method;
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

// ---------- admin routes only the local server has ----------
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

async function adminExtra(req, res, u, action, m, jsonBody) {
  if (action === 'integrations' && m === 'GET') {
    send(res, 200, { mcp_url: `${baseUrl()}/mcp`, agents: integrations.list(`${baseUrl()}/mcp`) });
    return true;
  }
  const im = action.match(/^integrations\/([a-z0-9-]+)$/);
  if (im && m === 'POST') {
    const { action: what } = await jsonBody(req);
    try {
      const r = integrations.apply(im[1], `${baseUrl()}/mcp`, what);
      send(res, 200, { ok: true, ...r });
      return true;
    } catch (e) {
      throw new OpError(422, e.message, e.code ? { code: e.code, params: e.params } : undefined);
    }
  }
  if (action === 'log' && m === 'GET') {
    const n = Math.max(10, Math.min(2000, Number(u.searchParams.get('lines')) || 300));
    send(res, 200, { lines: tailFile(path.join(DATA, 'server.log'), n) });
    return true;
  }
  return false;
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
