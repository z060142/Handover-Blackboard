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
  function register(sessionId, name) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
      throw new OpError(400, 'session_id must be a non-empty string of at most 128 chars');
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 60) {
      throw new OpError(400, 'name must be a non-empty string of at most 60 chars');
    }
    const { board, created } = store.register(sessionId.trim(), name.trim());
    return {
      board,
      result: {
        created,
        session_id: board.session_id,
        name: board.name,
        token: board.token,
        url: `/#/b/${encodeURIComponent(board.session_id)}`,
        current: summarizeDoc(board),
        note: created
          ? 'New empty board. Call set_board to draw on it.'
          : 'Existing board re-attached; its content is unchanged. Review it with get_board before changing it.',
      },
    };
  }

  function summarizeDoc(b) {
    return {
      title: b.doc.title, status: b.doc.status,
      blocks: b.doc.blocks.map((x) => `${x.id}:${x.type}`),
      layout: b.doc.layout.areas,
      pending_user_events: b.inbox.filter((e) => !e.read_at).length,
    };
  }

  function commit(b, input) {
    const { doc, errors, warnings } = validateDoc(input);
    if (errors.length) throw new OpError(422, 'Board document rejected; nothing was changed.', { errors, warnings });
    store.setDoc(b, doc);
    return { ok: true, rev: b.rev, warnings, ...renderInfo(b) };
  }

  function renderInfo(b) {
    const r = store.render.get(b.session_id);
    if (!r) return {};
    return { last_render: { rev: r.rev, viewport: r.viewport, overflow: r.overflow, shrunk: r.shrunk, at: r.at } };
  }

  function setBoard(b, input) {
    if (!input || typeof input !== 'object') throw new OpError(400, 'body must be a board document');
    return commit(b, input);
  }

  function patchBoard(b, p) {
    if (!p || typeof p !== 'object') throw new OpError(400, 'body must be a patch object');
    const doc = JSON.parse(JSON.stringify(b.doc));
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
      for (const id of [].concat(p.reset_responses)) delete b.responses[id];
    }
    const res = commit(b, doc);
    res.warnings = warnings.concat(res.warnings);
    return res;
  }

  function getBoard(b) {
    const v = store.publicView(b);
    return {
      session_id: v.session_id, name: v.name, rev: v.rev, archived: v.archived,
      doc: v.doc, responses: v.responses, thread: v.thread.slice(-20),
      pending_user_events: v.unread_by_agent, ...renderInfo(b),
    };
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
    return { events, count: events.length, hint: events.length ? 'Update the board to acknowledge what the user asked for.' : 'No new user input.' };
  }

  function reply(b, text) {
    if (typeof text !== 'string' || !text.trim()) throw new OpError(400, 'text is required');
    const m = store.agentMessage(b, text.trim().slice(0, 4000));
    return { ok: true, id: m.id };
  }

  function clearResponse(b, blockId) {
    if (!b.responses[blockId]) return { ok: true, note: 'no response stored for that block' };
    delete b.responses[blockId];
    store.touch(b, 'response');
    return { ok: true };
  }

  return { register, setBoard, patchBoard, getBoard, attachFile, readInbox, reply, clearResponse };
}

module.exports = { makeOps, OpError };
