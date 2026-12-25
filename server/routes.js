'use strict';
// The board's HTTP routes, shared by the local server (server.js) and the hosted editions (hosted/).
// Everything that depends on where the board runs comes in through `host`:
//   store, ops, mcp, spec, baseUrl, waker   the board itself
//   readBody(req) -> Promise<string>       the request body (strict UTF-8, size-limited)
//   isUser(req) -> boolean                 the request comes from the user, not an agent or a viewer
//   readOnlyMessage                        what a viewer without the user's rights is told
//   features                               what this host offers; pages show or hide parts by it
//   revision() -> string                   changes whenever anything a page shows changes
//   dataDir                                where store data lives, for the admin sizes
//   status() -> object                     host facts for the admin overview
//   startedAt                              when the service started (ms)
//   feedAllowed(feedId) -> boolean         optional rate limit for monitor feeds
//   extra(req, res, u) -> boolean          optional host-only routes (live stream, wake plugins)
//   adminExtra(req, res, u, action, m)     optional host-only admin routes (integrations, log)
//   fallback(req, res, u)                  everything else (assets, static files)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { OpError, archivedError } = require('./ops');
const { validateResponse, validateDoc, INTERACTIVE } = require('./schema');
const { PAGE_CAP, LANGUAGES, validLanguage, THEMES } = require('./store');

const VERSION = (() => { try { return require('../package.json').version; } catch { return '?'; } })();

function send(res, status, obj, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}

// The agent's board token. Authorization: Bearer comes first; X-API-Key is for clients that can only
// send the standard header names (Claude connectors); X-Board-Token is the old name.
function agentToken(req) {
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return req.headers['x-api-key'] || req.headers['x-board-token'] || '';
}

function crossSiteDefault(req) {
  const o = req.headers.origin;
  if (!o) return false;
  try { return new URL(o).host !== req.headers.host; } catch { return true; }
}

function makeRoutes(host) {
  const { store, ops, mcp, spec, baseUrl, waker, features } = host;
  const STARTED = host.startedAt || Date.now();
  const crossSite = host.crossSite || crossSiteDefault;
  // All user input an agent should hear about passes here: the local wake now, MCP events later
  // (listeners of the store's "user-input"). wakes: whether this kind of input may wake the agent.
  const userInput = (board, ev, wakes) => {
    store.emit('user-input', { sid: board.session_id, ev, wakes });
    waker.notify(board, ev, wakes);
  };

  async function jsonBody(req) {
    const raw = await host.readBody(req);
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw new OpError(400, 'invalid JSON body'); }
  }

  function needUser(req) {
    if (!host.isUser(req)) throw new OpError(401, host.readOnlyMessage || 'read-only', { code: 'read_only' });
  }

  function agentBoard(req) {
    const token = agentToken(req);
    const b = token && store.bySessionToken(String(token));
    if (!b) throw new OpError(401, 'missing or invalid board token (Authorization: Bearer <token> from /api/agent/register)');
    if (b.archived) throw archivedError(b);
    return b;
  }

  function userBoard(sid) {
    const b = store.get(sid);
    if (!b) throw new OpError(404, 'board not found', { code: 'board_not_found' });
    return b;
  }

  // The agent of an archived board cannot read it, so nothing is sent to it.
  function needOpen(b) {
    if (b.archived) throw new OpError(409, 'this board is archived: unarchive it first', { code: 'board_archived' });
  }

  async function route(req, res) {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    const m = req.method;

    if (p === '/mcp') return mcp(req, res, m === 'POST' ? await host.readBody(req) : '');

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
    // For pages that poll instead of listening to a live stream: reload when this changes.
    if (p === '/api/revision' && m === 'GET') return send(res, 200, { revision: host.revision() });
    if (host.extra && await host.extra(req, res, u)) return;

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
        if (t.b.archived) throw new OpError(409, 'the user archived this board: pushes are refused until it is open again');
        return t;
      };
      feedFor();
      if (host.feedAllowed && !host.feedAllowed(fm[1])) throw new OpError(429, 'too many pushes: about 10 per second per page');
      const raw = await host.readBody(req);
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
        if (b.board_id) throw new OpError(400, 'shared boards are only available through MCP');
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
        const r = await ops.readInbox(board, {
          wait_seconds: u.searchParams.get('wait'), include_read: u.searchParams.get('include_read') === '1',
        });
        // Pictures the user put in messages: where to open them (the file on this computer, or the URL).
        const pics = ops.messageImages(board, r.events);
        if (pics.length) r.images = pics.map((x) => ({ url: baseUrl() + x, ...(features.local_paths ? { file: path.join(store.assetDir, board.file_key, x.slice(x.lastIndexOf('/') + 1)) } : {}) }));
        return send(res, 200, r);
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
      return send(res, 200, { boards: all, rooms: store.settings.rooms, theme: store.settings.theme, language: store.settings.language, user: host.isUser(req), features });
    }
    if (p === '/api/boards' && m === 'POST') { // a shared board: only the user makes one
      needUser(req);
      const { name, room } = await jsonBody(req);
      if (typeof name !== 'string' || !name.trim()) throw new OpError(400, 'a name is required', { code: 'text_required' });
      const sid = store.createShared(name.trim().slice(0, 60)).session_id;
      if (room) store.setBoardRoom(sid, String(room)); // made while looking at a room: it starts there
      return send(res, 200, { board_id: sid });
    }
    // Rooms: the user's groups of boards (see store.js). Only the user changes them.
    if (p === '/api/rooms' && m === 'POST') {
      needUser(req);
      const { name } = await jsonBody(req);
      if (typeof name !== 'string' || !name.trim()) throw new OpError(400, 'a name is required', { code: 'text_required' });
      return send(res, 200, store.addRoom(name));
    }
    const rmm = p.match(/^\/api\/rooms\/(r[0-9a-f]{8})$/);
    if (rmm && (m === 'POST' || m === 'DELETE')) {
      needUser(req);
      if (m === 'DELETE') { store.removeRoom(rmm[1]); return send(res, 200, { ok: true }); }
      const { name } = await jsonBody(req);
      if (typeof name !== 'string' || !name.trim()) throw new OpError(400, 'a name is required', { code: 'text_required' });
      const room = store.renameRoom(rmm[1], name);
      if (!room) throw new OpError(404, 'no such room');
      return send(res, 200, room);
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
        needOpen(board);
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
        userInput(board, ev, INTERACTIVE.includes(target.type) || (target.type === 'popup' ? !!block.popup.notify : !!block.notify));
        return send(res, 200, { ok: true });
      }
      // A picture for a message: pasted or dropped in the message box, uploaded before the message is sent.
      if (action === 'attach' && m === 'POST') {
        needOpen(board);
        const { data_base64: data, filename } = await jsonBody(req);
        if (typeof data !== 'string' || typeof filename !== 'string' || !/\.(png|jpe?g|gif|webp)$/i.test(filename)) throw new OpError(415, 'only png, jpg, gif or webp pictures', { code: 'image_type' });
        return send(res, 200, ops.attachFile(board, { data_base64: data, filename }));
      }
      if (action === 'messages' && m === 'POST') {
        needOpen(board);
        const { text } = await jsonBody(req);
        if (typeof text !== 'string' || !text.trim()) throw new OpError(400, 'text is required', { code: 'text_required' });
        userInput(board, store.userMessage(board, text.trim().slice(0, 4000)), true);
        return send(res, 200, { ok: true });
      }
      if (action === 'archive' && m === 'POST') {
        store.setArchived(board, (await jsonBody(req)).archived !== false);
        return send(res, 200, { ok: true });
      }
      if (action === 'room' && m === 'POST') {
        const { room } = await jsonBody(req);
        store.setBoardRoom(sid, room ? String(room) : null);
        return send(res, 200, { ok: true, room: store.roomOf(sid) });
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

    return host.fallback(req, res, u);
  }

  // ---------- admin ----------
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
    const reports = store.render.get(b.session_id);
    if (!reports || !reports.size) return null;
    const reps = [...reports.entries()];
    const multi = b.pages.length > 1;
    return {
      at: reps.map(([, r]) => r.at).sort().pop(),
      viewport: reps[reps.length - 1][1].viewport,
      overflow: reps.flatMap(([pid, r]) => r.overflow.map((id) => (multi ? `${pid}/${id}` : id))),
      shrunk: reps.flatMap(([pid, r]) => r.shrunk.map((x) => ({ ...x, id: multi ? `${pid}/${x.id}` : x.id }))),
    };
  }

  async function admin(req, res, u, action, m) {
    const mstats = mcp.stats();
    if (action === 'status' && m === 'GET') {
      const all = [...store.boards.values()];
      const h = host.status();
      return send(res, 200, {
        version: VERSION, pid: h.pid, node: h.node, electron: h.electron,
        started_at: new Date(STARTED).toISOString(), uptime_s: Math.round((Date.now() - STARTED) / 1000),
        url: baseUrl(), mcp_url: `${baseUrl()}/mcp`, data_dir: h.data_dir, log_file: h.log_file,
        boards: all.length, archived: all.filter((b) => b.archived).length,
        waiting: all.filter((b) => !b.archived && store.status(b) === 'waiting').length,
        settings: store.settings,
        unread_by_agents: all.reduce((n, b) => n + b.inbox.filter((e) => !e.read_at).length, 0),
        mcp_sessions: mstats.sessions, mcp_bound: mstats.bound, mcp_active_boards: mstats.active.size,
        viewers: h.viewers, memory_mb: h.memory_mb,
        data_bytes: dirSize(host.dataDir),
        features,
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
    if (host.adminExtra && await host.adminExtra(req, res, u, action, m, jsonBody)) return;
    if (action === 'settings') {
      if (m === 'GET') return send(res, 200, { settings: store.settings, page_cap: PAGE_CAP });
      if (m === 'POST') {
        const patch = await jsonBody(req);
        if (patch.language !== undefined && !validLanguage(patch.language)) {
          throw new OpError(400, `language must be "auto" or one of: ${LANGUAGES.join(', ')}`, { code: 'bad_language' });
        }
        if (patch.theme !== undefined && !THEMES.includes(patch.theme)) throw new OpError(422, `unknown theme; use one of: ${THEMES.join(', ')}`);
        if (!features.wake) delete patch.wake_agents; // nothing here could wake an agent
        return send(res, 200, { settings: store.setSettings(patch), page_cap: PAGE_CAP });
      }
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
          versions: list.map((v) => ({ rev: v.rev, at: v.at, source: v.source, ...(v.by ? { by: store.member(b, v.by)?.name || v.by } : {}), title: v.doc.title, status: v.doc.status, blocks: v.doc.blocks.length })).reverse(),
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
        const bare = ({ token: _t, wait_task: _w, event_subs: _e, ...rest }) => rest; // never expose the agent token, the wait task's id, webhook secrets, nor the feed tokens
        const rest = bare(b);
        if (b.shared) rest.members = Object.fromEntries(store.seats(b).map((s) => [s.session_id, bare(s)]));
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

  return route;
}

module.exports = { makeRoutes, send, agentToken };
