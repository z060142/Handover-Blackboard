// Handover Blackboard on ChatGPT Sites (a Cloudflare Worker with D1 and R2).
// Each request loads the board state from D1, runs the board's own server modules (server/*.js,
// unchanged, through the small require below) and saves what changed. Built into one file by
// scripts/build.mjs, which also defines `upstream`, `upstreamPackage`, `staticAssets` and `skillFiles`.
import { Buffer } from 'node:buffer';
import nodeCrypto from 'node:crypto';
import * as eventModule from 'node:events';
import posixPath from 'node:path/posix';
import { currentRevision, loadState, saveState, stateSession, virtualFiles } from './state.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};
const dataDir = '/data';
// Sites adds this header once the owner has signed in with ChatGPT; it is the trust boundary.
const ownerHeader = 'oai-authenticated-user-id';
const legacyDirectHeader = 'x-hb-agent-token';
const setupPage = '/agent-setup';
const setupHeaders = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const startedAt = Date.now();
const discovery = new Set(['server/discover', 'tools/list', 'initialize', 'ping']);
// What this host offers; the pages show or hide parts by it (see server/routes.js).
const features = {
  live: 'poll', wake: false, log: false, integrations: false, local_paths: false, agent_rest: false, setup_url: setupPage,
};
const hostedNote = 'Hosted edition: attach images with data_base64 and filename (the server cannot read paths on your computer). With MCP tasks (Claude chats) wait_for_user returns a task that completes when the user acts; otherwise read_inbox and wait_for_user wait at most 20 seconds, so end your turn and call read_inbox when the user comes back. dots: subscribe to the board.user_input event (events/subscribe, your session_id, webhook delivery) to be woken when the user answers, then call read_inbox.';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' },
  });
}

function modulesFor(fs) {
  const modules = new Map(Object.entries({
    crypto: nodeCrypto, fs, path: posixPath, events: eventModule, '../package.json': upstreamPackage,
  }));
  function require(name) {
    if (!modules.has(name)) {
      if (!Object.hasOwn(upstream, name)) throw new Error(`Unexpected upstream import: ${name}`);
      const module = { exports: {} };
      upstream[name](require, module, module.exports, '/app/server');
      modules.set(name, module.exports);
    }
    return modules.get(name);
  }
  return require;
}

function makeBoard(snapshot, origin, bucket) {
  const bundled = new Map(Object.entries(skillFiles).map(([name, contents]) => [name, Buffer.from(contents)]));
  const fs = virtualFiles(snapshot.files, bundled);
  const require = modulesFor(fs);
  const storeModule = require('./store');
  const opsModule = require('./ops');
  const { renderGuide } = require('./guide');
  const { makeRoutes, agentToken } = require('./routes');
  const { OpError } = opsModule;
  const store = new storeModule.Store(dataDir);
  store.sync = true; // nothing runs after the response, so write at once
  store.settings.wake_agents = false;
  try {
    const runtime = JSON.parse(fs.readFileSync('/data/runtime/state.json', 'utf8'));
    store.render = new Map(runtime.render.map(([sid, entries]) => [sid, new Map(entries)]));
    store.feedHist = new Map(runtime.feed.map(([key, entries]) => [key, new Map(entries)]));
  } catch { /* New Site. */ }

  const baseUrl = () => origin;
  const ops = opsModule.makeOps(store, { baseUrl });
  const attachFile = ops.attachFile;
  ops.attachFile = (board, args) => {
    if (args.path) throw new OpError(400, 'Use data_base64 and filename with the hosted board.');
    return attachFile(board, args);
  };
  // Pictures for agents: the file under /data/assets holds the bucket key; one uploaded in this request is
  // still in pendingAssets.
  // The same limits as server/ops.js: a picture over 5 MB or past 12 MB in all is not sent.
  ops.imageContent = async (board, urls) => {
    const out = [];
    let total = 0;
    for (const u of urls || []) {
      const file = dataDir + u;
      try {
        let bytes = fs.pendingAssets.get(file);
        if (!bytes && bucket) {
          const object = await bucket.get(fs.readFileSync(file).toString());
          if (object && object.body) bytes = Buffer.from(await object.arrayBuffer());
        }
        if (!bytes || bytes.length > 5 * 1024 * 1024 || total + bytes.length > 12 * 1024 * 1024) continue;
        total += bytes.length;
        out.push({ type: 'image', data: Buffer.from(bytes).toString('base64'), mimeType: MIME[posixPath.extname(u)] });
      } catch { /* gone */ }
    }
    return out;
  };
  // Waiting happens in waitForInbox below, across fresh loads of the state.
  const readInbox = ops.readInbox;
  ops.readInbox = (board, args, who) => readInbox(board, { ...args, wait_seconds: 0 }, who);
  const guideFor = (text, board) => renderGuide(text, {
    trust: store.trust(board), maxPages: board ? store.maxPages(board) : store.settings.max_pages,
  });
  const spec = board => guideFor(skillFiles['/app/AGENT_GUIDE.md'], board);
  // wait_for_user answers a client that declares MCP tasks with a task.
  // Each poll loads the state from D1, so clients are asked to poll every 15 s.
  // MCP Events (webhook), used by dots: user input is collected here and sent after the state is saved.
  const mcp = require('./mcp').makeMcp({
    store, ops, spec, guideFor, baseUrl, stateless: true, note: hostedNote, pollMs: 15000, webhooks: (url, init) => fetch(url, init),
  });
  const userInputs = [];
  store.on('user-input', ({ sid, ev, wakes }) => { if (wakes) userInputs.push({ sid, ev }); });
  store.on('session-update', ({ sid, ev, wakes }) => { if (wakes) userInputs.push({ sid, ev }); }); // shared boards
  const events = require('./events');
  const cloud = cloudSettings(fs);
  const route = makeRoutes({
    store, ops, mcp, spec, baseUrl, features, startedAt, dataDir,
    waker: { notify() {} },
    adminExtra: (req, res, u, action, m, jsonBody) => cloudRoutes({ store, cloud, events, OpError }, res, action, m, () => jsonBody(req)),
    readBody: async req => req.body,
    isUser: req => Boolean(req.headers[ownerHeader]) && !req.url.startsWith('/mcp'),
    readOnlyMessage: 'Sign in to your ChatGPT account to use the board.',
    crossSite: req => Boolean(req.headers.origin && req.headers.origin !== origin),
    revision: () => snapshot.revision,
    status: () => ({
      pid: '—', node: 'Cloudflare Workers', electron: null, data_dir: 'D1 + R2', log_file: '—', viewers: 0, memory_mb: 0,
    }),
    fallback: () => { throw new OpError(404, 'not found'); },
  });
  const tokenBoard = req => store.bySessionToken(String(agentToken(req))) || null;

  function persistRuntime() {
    for (const [sid] of store.render) if (!store.boards.has(sid)) store.render.delete(sid);
    if (!store.render.size && !store.feedHist.size) {
      fs.rmSync('/data/runtime/state.json');
      return;
    }
    fs.writeFileSync('/data/runtime/state.json', JSON.stringify({
      render: [...store.render].map(([sid, pages]) => [sid, [...pages]]),
      feed: [...store.feedHist].map(([key, values]) => [key, [...values]]),
    }));
  }
  // After a successful save: wake the agents of the boards the user answered on, through MCP Events
  // subscriptions (dots) and the Grok Bot routine webhook.
  function sendEvents(context) {
    const send = (url, init) => fetch(url, init);
    const grok = cloud.get().grok;
    for (const { sid, ev } of userInputs) {
      const b = store.get(sid);
      if (!b) continue;
      for (const seat of store.seats(b)) {
        if (!seat.event_subs?.length || !store.wakes(b, seat, ev)) continue;
        context.waitUntil(events.notify(b, seat, ev, store.unreadFor(b, b.shared ? seat : null).length, send).catch(console.error));
      }
      if (grok && grok.boards.includes(sid)) context.waitUntil(events.wakeRoutine(grok, b, ev, send).catch(console.error));
    }
  }
  return { store, fs, route, persistRuntime, tokenBoard, sendEvents, OpError };
}

// What the "Connect agents" page saved for the cloud agents that need settings (Grok Bot's routine webhook).
// Kept in /data/cloud.json, away from settings.json, which the pages can read; the key never goes back out.
const cloudFile = dataDir + '/cloud.json';
function cloudSettings(fs) {
  let value = {};
  try { value = JSON.parse(fs.readFileSync(cloudFile, 'utf8')); } catch { /* none yet */ }
  return {
    get: () => value,
    set(next) {
      value = next;
      if (Object.keys(next).length) fs.writeFileSync(cloudFile, JSON.stringify(next));
      else fs.rmSync(cloudFile);
    },
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': MIME['.json'] });
  res.end(JSON.stringify(data));
  return true;
}

// /api/admin/cloud...: the state of the cloud agents for the "Connect agents" page (owner only).
async function cloudRoutes({ store, cloud, events, OpError }, res, action, m, jsonBody) {
  if (!action.startsWith('cloud')) return false;
  // A routine starts a new run with no session of its own, so it cannot take part in shared boards.
  const boards = [...store.boards.values()].filter(b => !b.shared).map(b => ({ session_id: b.session_id, name: b.name }));
  const view = () => {
    const grok = cloud.get().grok;
    const subscriptions = [];
    for (const b of store.boards.values()) {
      for (const s of store.seats(b).flatMap(seat => seat.event_subs || [])) {
        if (!s.expires_at || Date.parse(s.expires_at) > Date.now()) subscriptions.push({ session_id: b.session_id, name: b.name, id: s.id, expires_at: s.expires_at });
      }
    }
    return {
      boards, subscriptions,
      grok: grok ? { url: grok.url, key_hint: grok.key.slice(-4), boards: grok.boards } : null,
    };
  };
  if (action === 'cloud' && m === 'GET') return sendJson(res, 200, view());
  if (action === 'cloud/grok' && m === 'POST') {
    const body = await jsonBody();
    const all = cloud.get();
    if (body.remove) {
      const { grok: _, ...rest } = all;
      cloud.set(rest);
      return sendJson(res, 200, view());
    }
    const key = typeof body.key === 'string' && body.key.trim() ? body.key.trim() : all.grok?.key;
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const problem = events.routineProblem(url, key);
    if (problem) throw new OpError(400, problem === 'bad_url' ? 'The routine URL must be a public https address.' : 'Paste the routine key.', { code: problem });
    const known = new Set(boards.map(b => b.session_id));
    const chosen = Array.isArray(body.boards) ? body.boards.filter(sid => typeof sid === 'string' && known.has(sid)) : [];
    cloud.set({ ...all, grok: { url, key, boards: chosen } });
    return sendJson(res, 200, view());
  }
  if (action === 'cloud/grok/test' && m === 'POST') {
    const grok = cloud.get().grok;
    if (!grok) throw new OpError(400, 'Save the routine first.', { code: 'not_saved' });
    const result = await events.postRoutine((url, init) => fetch(url, init), grok, { event: 'board.test' });
    return sendJson(res, 200, result);
  }
  if (action === 'cloud/unsubscribe' && m === 'POST') {
    const body = await jsonBody();
    const b = typeof body.session_id === 'string' && store.get(body.session_id);
    for (const seat of b ? store.seats(b) : []) {
      if (!seat.event_subs?.some(s => s.id === body.id)) continue;
      seat.event_subs = seat.event_subs.filter(s => s.id !== body.id);
      store.save(b.session_id);
    }
    return sendJson(res, 200, view());
  }
  return false;
}

function responseAdapter() {
  let status = 200;
  let headers = {};
  let bytes = null;
  return {
    writeHead(code, raw = {}) { status = code; headers = raw; return this; },
    end(value) { bytes = value ?? null; return this; },
    result(head) {
      return new Response(head ? null : bytes, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
    },
  };
}

async function readRequest(request, limit) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError('Request body too large');
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function messagesFrom(body) {
  try {
    const value = JSON.parse(body);
    return Array.isArray(value) ? value : [value];
  } catch { return []; }
}

// The agent key for /agent-mcp. Claude connectors only send header names Claude accepts, so the key
// comes as Authorization: Bearer or X-API-Key (X-HB-Agent-Token is the old name). An Authorization
// header that is present wins even when it is wrong: a bad value never falls back to another header.
function validAgentToken(request, expected) {
  if (typeof expected !== 'string' || expected.length < 32) return false;
  const authorization = request.headers.get('authorization');
  const token = authorization !== null
    ? /^Bearer[ \t]+(\S+)$/i.exec(authorization)?.[1] ?? ''
    : request.headers.get('x-api-key') ?? request.headers.get(legacyDirectHeader) ?? '';
  const supplied = Buffer.from(token);
  const secret = Buffer.from(expected);
  return supplied.byteLength === secret.byteLength && nodeCrypto.timingSafeEqual(supplied, secret);
}

function agentCredentials(request, origin, env) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (request.headers.get('origin') !== origin) return json({ error: 'same-origin request required' }, 403);
  const sitesToken = env.HB_SITES_AUTHORIZATION;
  const mcpToken = env.HB_MCP_TOKEN;
  if (!/^Bearer \S+$/.test(sitesToken ?? '') || typeof mcpToken !== 'string' || mcpToken.length < 32) {
    return json({ error: 'credentials_unavailable' }, 503);
  }
  return json({ HB_SITES_AUTHORIZATION: sitesToken, HB_MCP_TOKEN: mcpToken });
}

async function waitForInbox(db, snapshot, board, req, url, messages, signal) {
  let sid, wait, shared;
  if (req.url === '/mcp' && messages.length === 1) {
    const message = messages[0];
    const name = message?.method === 'tools/call' ? message.params?.name : null;
    if (name !== 'read_inbox' && name !== 'wait_for_user') return snapshot;
    // wait_for_user answers a client that supports MCP tasks with a task at once: nothing to hold.
    const caps = message.params?._meta?.['io.modelcontextprotocol/clientCapabilities'];
    if (name === 'wait_for_user' && caps?.extensions?.['io.modelcontextprotocol/tasks']) return snapshot;
    ({ session_id: sid, wait_seconds: wait, board_id: shared } = message.params.arguments ?? {});
    if (name === 'wait_for_user') wait ??= 300;
  } else if (url.pathname === '/api/agent/inbox' && req.method === 'GET') {
    sid = board.tokenBoard(req)?.session_id;
    if (!sid) return snapshot;
    wait = url.searchParams.get('wait');
  } else {
    return snapshot;
  }
  const deadline = Date.now() + Math.min(20, Math.max(0, Number(wait) || 0)) * 1000;
  while (Date.now() < deadline && !signal.aborted) {
    const id = typeof shared === 'string' && shared.trim() ? shared : sid;
    const target = typeof id === 'string' && typeof sid === 'string' && board.store.get(id.trim());
    const who = target && target.shared ? board.store.member(target, sid.trim()) : null;
    if (!target || target.archived || (target.shared && !who) || board.store.hasInput(target, who)) break;
    await new Promise(resolve => setTimeout(resolve, 750));
    if (await currentRevision(db) === snapshot.revision) continue;
    snapshot = await loadState(db);
    board = makeBoard(snapshot, url.origin);
  }
  return snapshot;
}

// The theme the owner picked (settings.json in D1), so a page arrives with it already on <html> and does
// not flash the default look first. The local server does the same (servePage in server/server.js).
async function savedTheme(env) {
  try {
    const { results } = await stateSession(env.DB).prepare(
      'SELECT contents FROM blackboard_files WHERE namespace = ? AND filename = ? ORDER BY part',
    ).bind('owner', dataDir + '/settings.json').all();
    if (!results.length) return null;
    const theme = JSON.parse(Buffer.from(results.map(row => row.contents).join(''), 'base64').toString()).theme;
    return /^[a-z]+$/.test(theme ?? '') ? theme : null;
  } catch { return null; }
}

async function publicAsset(request, url, env) {
  const asset = url.pathname.match(/^\/assets\/[A-Za-z0-9_-]+\/[a-f0-9]{16}\.(png|jpg|gif|webp|svg)$/);
  if (asset) {
    const row = await stateSession(env.DB).prepare(
      'SELECT contents FROM blackboard_files WHERE namespace = ? AND filename = ? AND part = 0',
    ).bind('owner', dataDir + asset[0]).first();
    const object = row && await env.BUCKET.get(Buffer.from(row.contents, 'base64').toString());
    if (!object) return json({ error: 'not found' }, 404);
    return new Response(request.method === 'HEAD' ? null : object.body, { headers: {
      'Content-Type': MIME[posixPath.extname(asset[0])], 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    } });
  }
  const pathname = url.pathname === '/' ? '/index.html'
    : url.pathname === setupPage ? '/agent-setup.html' : url.pathname;
  if (!Object.hasOwn(staticAssets, pathname)) return json({ error: 'not found' }, 404);
  const extension = posixPath.extname(pathname);
  const headers = new Headers({
    'Content-Type': MIME[extension] ?? 'application/octet-stream',
    'Cache-Control': 'private, no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  if (extension === '.woff2') headers.set('Access-Control-Allow-Origin', '*');
  if (pathname === '/agent-setup.html') {
    for (const [name, value] of Object.entries(setupHeaders)) headers.set(name, value);
  }
  let body = Buffer.from(staticAssets[pathname], 'base64');
  if (extension === '.html' && pathname !== '/agent-setup.html') {
    const theme = await savedTheme(env);
    if (theme) body = Buffer.from(body.toString().replace(/<html(?=[\s>])/i, `<html data-theme="${theme}"`));
  }
  return new Response(request.method === 'HEAD' ? null : body, { headers });
}

async function handle(request, env, context) {
  const url = new URL(request.url);
  const { pathname } = url;
  const owner = request.headers.has(ownerHeader);
  const direct = pathname === '/agent-mcp';
  const mcp = direct || pathname === '/mcp';
  const api = pathname.startsWith('/api/');
  const safeMethod = ['GET', 'HEAD'].includes(request.method);
  const feed = /^\/api\/feed\/[a-f0-9]{18}$/.test(pathname);
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin && !safeMethod) return json({ error: 'cross-site request refused' }, 403);
  if (direct && !validAgentToken(request, env.HB_MCP_TOKEN)) return json({ error: 'invalid agent credential' }, 401);
  if (!owner && !mcp && !feed && ['/', setupPage].includes(pathname) && safeMethod) {
    const signIn = new URL('/signin-with-chatgpt', url);
    if (pathname === setupPage) signIn.searchParams.set('return_to', setupPage);
    return Response.redirect(signIn, 302);
  }
  if (!owner && !mcp && !feed) return json({ error: 'sign in required' }, 401);
  if (pathname === '/api/agent-credentials') return agentCredentials(request, url.origin, env);
  if (!mcp && !api) return safeMethod ? publicAsset(request, url, env) : json({ error: 'method not allowed' }, 405);
  if (pathname === '/api/revision' && safeMethod) {
    return json({ revision: await currentRevision(stateSession(env.DB)) });
  }

  let body;
  try { body = await readRequest(request, feed ? 16_384 : 16 * 1024 * 1024); }
  catch (error) {
    return json({ error: error instanceof RangeError ? 'request body too large' : 'invalid UTF-8 request body' }, error instanceof RangeError ? 413 : 400);
  }
  const messages = mcp ? messagesFrom(body) : [];
  const discoveryOnly = messages.length > 0 && messages.every(message => discovery.has(message?.method));
  if (!owner && !direct && mcp && !discoveryOnly) return json({ error: 'authenticated Sites MCP connection required' }, 401);
  if (!owner && feed && !request.headers.has('authorization')) return json({ error: 'feed token required' }, 401);
  const req = {
    method: request.method, url: mcp ? '/mcp' : pathname + url.search,
    headers: Object.fromEntries(request.headers), body,
  };
  const db = discoveryOnly ? null : stateSession(env.DB);
  let snapshot = db ? await loadState(db) : { revision: '', files: new Map() };
  const inbox = messages.some(message => ['read_inbox', 'wait_for_user'].includes(message?.params?.name)) || pathname === '/api/agent/inbox';
  if (db && (owner || direct) && inbox) {
    snapshot = await waitForInbox(db, snapshot, makeBoard(snapshot, url.origin), req, url, messages, request.signal);
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const board = makeBoard(snapshot, url.origin, env.BUCKET);
    const response = responseAdapter();
    try { await board.route(req, response); }
    catch (error) {
      if (error instanceof board.OpError) return json({ error: error.message, ...error.details }, error.status);
      throw error;
    }
    if (!db) return response.result(request.method === 'HEAD');
    board.persistRuntime();
    if (await saveState(db, snapshot, board.fs, env.BUCKET, context)) {
      board.sendEvents(context);
      return response.result(request.method === 'HEAD');
    }
    snapshot = await loadState(db);
  }
  return json({ error: 'Board changed during the update. Retry the request.' }, 409);
}

export default {
  async fetch(request, env, context) {
    try { return await handle(request, env, context); }
    catch (error) {
      console.error(error);
      return json({ error: 'internal error' }, 500);
    }
  },
};
