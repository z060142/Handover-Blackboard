'use strict';
// Agent-side operations, shared by the REST API and the MCP endpoint.
// Every write is scoped to a single board resolved by the caller (token or MCP session).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateDoc } = require('./schema');

class OpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

const IMAGE_EXT = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.gif': 'gif', '.webp': 'webp', '.svg': 'svg' };
const MAX_ASSET = 10 * 1024 * 1024;

function makeOps(store) {
  function register(sessionId, name, wakeSocket) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
      throw new OpError(400, 'session_id must be a non-empty string of at most 128 chars');
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 60) {
      throw new OpError(400, 'name must be a non-empty string of at most 60 chars');
    }
    const { board, created } = store.register(sessionId.trim(), name.trim());
    // Claude Code only: its inbox socket, so the board can wake it when the user answers (see wake.js).
    if (typeof wakeSocket === 'string' && wakeSocket.length <= 300 && (/^\\\\\.\\pipe\\/.test(wakeSocket) || path.isAbsolute(wakeSocket))) board.wake_socket = wakeSocket;
    return {
      board,
      result: {
        created,
        session_id: board.session_id,
        name: board.name,
        token: board.token,
        url: `/#/b/${encodeURIComponent(board.session_id)}`,
        current: summarizeDoc(board),
        limits: limits(board, true),
        note: created
          ? 'New empty board. Call set_board to draw on it.'
          : 'Existing board re-attached; its content is unchanged. Review it with get_board before changing it.',
      },
    };
  }

  // told: the agent now knows the current trust state, so no trust_notice until it changes again.
  function limits(b, told = false) {
    const on = store.trust(b);
    if (told) b.trust_told = on;
    return {
      max_pages: store.maxPages(b),
      trust_mode: on,
      note: on
        ? 'Trust mode is on for your board: "html" blocks and block "popup"s are allowed (get_spec with your session_id explains them).'
        : 'Trust mode is off for your board: "html" blocks and "popup" are not available. Only the user can turn it on, in the admin panel.',
    };
  }

  // Once per change of the board's trust state, tell the agent in its next tool result.
  function trustNotice(b) {
    const on = store.trust(b);
    if (b.trust_told === undefined) { b.trust_told = on; return {}; }
    if (b.trust_told === on) return {};
    b.trust_told = on;
    return {
      trust_notice: on
        ? 'The user turned on trust mode for your board: "html" blocks and block "popup"s are now allowed. Call get_spec with your session_id to read how to use them.'
        : 'The user turned off trust mode for your board: "html" blocks and "popup"s are no longer available; existing ones show a placeholder.',
    };
  }

  function pageList(b) {
    return b.pages.map((pg) => ({ id: pg.id, title: pg.title || pg.doc.title, status: pg.doc.status, blocks: pg.doc.blocks.length }));
  }

  function summarizeDoc(b) {
    const doc = b.pages[0].doc;
    return {
      title: doc.title, status: store.status(b),
      pages: pageList(b),
      blocks: doc.blocks.map((x) => `${x.id}:${x.type}`),
      layout: doc.layout.areas,
      pending_user_events: b.inbox.filter((e) => !e.read_at).length,
    };
  }

  // The page a call acts on: `page` (id) or the first page. With create, a new id adds a page.
  function pageFor(b, id, { create = false, title } = {}) {
    if (id === undefined || id === null || id === '') return b.pages[0];
    id = String(id);
    const pg = store.page(b, id);
    if (pg) return pg;
    if (!create) throw new OpError(404, `no page "${id}"; your pages: ${b.pages.map((x) => x.id).join(', ')}. set_board with a new page id creates one.`);
    try { return store.addPage(b, id, title); } catch (e) { throw new OpError(409, e.message, { pages: pageList(b), limits: limits(b) }); }
  }

  function takePageArgs(input) {
    const { page, page_title: pageTitle, ...rest } = input;
    return { page, pageTitle, rest };
  }

  function commit(b, pg, input, { isNew = false, pageTitle } = {}) {
    const { doc, errors, warnings } = validateDoc(input, { trust: store.trust(b) });
    if (errors.length) {
      if (isNew) b.pages.splice(b.pages.indexOf(pg), 1);
      throw new OpError(422, 'Board document rejected; nothing was changed.', { errors, warnings });
    }
    if (pageTitle !== undefined) pg.title = pageTitle ? String(pageTitle).slice(0, 24) : null;
    const cleared = store.setDoc(b, pg, doc);
    return { ok: true, page: pg.id, rev: b.rev, warnings, ...(cleared.length ? { responses_cleared: cleared } : {}), ...(isNew ? { note: `page "${pg.id}" created (${b.pages.length}/${store.maxPages(b)})` } : {}), ...renderInfo(b, pg), ...trustNotice(b) };
  }

  function renderInfo(b, pg) {
    const r = store.render.get(b.session_id)?.get(pg.id);
    if (!r) return {};
    return { last_render: { rev: r.rev, viewport: r.viewport, overflow: r.overflow, shrunk: r.shrunk, at: r.at } };
  }

  function setBoard(b, input) {
    if (!input || typeof input !== 'object') throw new OpError(400, 'body must be a board document');
    const { page, pageTitle, rest } = takePageArgs(input);
    const before = b.pages.length;
    const pg = pageFor(b, page, { create: true, title: pageTitle });
    return commit(b, pg, rest, { isNew: b.pages.length > before, pageTitle });
  }

  function patchBoard(b, input) {
    if (!input || typeof input !== 'object') throw new OpError(400, 'body must be a patch object');
    const { page, pageTitle, rest: p } = takePageArgs(input);
    const pg = pageFor(b, page);
    const doc = JSON.parse(JSON.stringify(pg.doc));
    const warnings = [];
    for (const k of ['title', 'subtitle', 'status']) if (p[k] !== undefined) doc[k] = p[k];
    if (Array.isArray(p.remove)) {
      for (const id of p.remove) {
        const before = doc.blocks.length;
        doc.blocks = doc.blocks.filter((x) => x.id !== id);
        if (doc.blocks.length === before) warnings.push(`remove: no block "${id}"`);
      }
    }
    if (Array.isArray(p.upsert)) {
      for (const nb of p.upsert) {
        if (!nb || typeof nb !== 'object') continue;
        const i = doc.blocks.findIndex((x) => x.id === nb.id);
        if (i >= 0) doc.blocks[i] = nb; else doc.blocks.push(nb);
      }
    }
    if (p.layout !== undefined) {
      doc.layout = p.layout;
    } else if (doc.layout && doc.layout.areas) {
      // Removed blocks leave empty cells instead of breaking the layout.
      const ids = new Set(doc.blocks.map((x) => x.id));
      let changed = false;
      doc.layout = { ...doc.layout, areas: doc.layout.areas.map((row) => row.split(/\s+/).map((t) => {
        if (t !== '.' && !ids.has(t)) { changed = true; return '.'; }
        return t;
      }).join(' ')) };
      if (changed) warnings.push('layout: cells of removed blocks were left empty (".") - consider sending a new layout');
    }
    if (p.reset_responses) {
      for (const id of [].concat(p.reset_responses)) delete pg.responses[id];
    }
    const res = commit(b, pg, doc, { pageTitle });
    res.warnings = warnings.concat(res.warnings);
    return res;
  }

  function getBoard(b, { page } = {}) {
    const pg = pageFor(b, page);
    return {
      session_id: b.session_id, name: b.name, rev: b.rev, archived: b.archived,
      pages: pageList(b), limits: limits(b, true), page: pg.id,
      doc: pg.doc, responses: pg.responses, thread: b.thread.slice(-20),
      pending_user_events: b.inbox.filter((e) => !e.read_at).length, ...renderInfo(b, pg),
    };
  }

  function removePage(b, page) {
    if (!page) throw new OpError(400, 'page is required');
    let ok;
    try { ok = store.removePage(b, String(page)); } catch (e) { throw new OpError(409, e.message); }
    if (!ok) throw new OpError(404, `no page "${page}"`);
    return { ok: true, pages: pageList(b) };
  }

  function writeAsset(b, buf, ext) {
    if (buf.length > MAX_ASSET) throw new OpError(413, 'file is larger than 10 MiB');
    const dir = path.join(store.assetDir, b.file_key);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    fs.writeFileSync(path.join(dir, name), buf);
    return { url: `/assets/${b.file_key}/${name}`, bytes: buf.length };
  }

  function attachFile(b, { path: p, data_base64: data, filename }) {
    if (p) {
      const ext = IMAGE_EXT[path.extname(p).toLowerCase()];
      if (!ext) throw new OpError(415, `only images are supported: ${Object.keys(IMAGE_EXT).join(' ')}`);
      let buf;
      try { buf = fs.readFileSync(p); } catch (e) { throw new OpError(404, `cannot read file: ${e.message}`); }
      return writeAsset(b, buf, ext);
    }
    if (data) {
      const ext = IMAGE_EXT[path.extname(filename || '').toLowerCase()];
      if (!ext) throw new OpError(415, 'filename with an image extension is required with data_base64');
      return writeAsset(b, Buffer.from(String(data).replace(/^data:[^,]*,/, ''), 'base64'), ext);
    }
    throw new OpError(400, 'give path or data_base64 + filename');
  }

  async function readInbox(b, { wait_seconds: wait = 0, include_read: includeRead = false } = {}) {
    wait = Math.max(0, Math.min(600, Number(wait) || 0));
    if (wait > 0 && !b.inbox.some((e) => !e.read_at)) await store.waitInbox(b.session_id, wait * 1000);
    const events = store.readInbox(b, { includeRead });
    return { events, count: events.length, hint: events.length ? 'Update the board to acknowledge what the user asked for.' : 'No new user input.', ...trustNotice(b) };
  }

  function reply(b, text) {
    if (typeof text !== 'string' || !text.trim()) throw new OpError(400, 'text is required');
    const m = store.agentMessage(b, text.trim().slice(0, 4000));
    return { ok: true, id: m.id };
  }

  function clearResponse(b, blockId, page) {
    const pg = pageFor(b, page);
    if (!pg.responses[blockId]) return { ok: true, note: 'no response stored for that block' };
    delete pg.responses[blockId];
    store.touch(b, 'response');
    return { ok: true };
  }

  return { register, setBoard, patchBoard, getBoard, removePage, attachFile, readInbox, reply, clearResponse, limits };
}

module.exports = { makeOps, OpError };
