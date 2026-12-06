'use strict';
// Persistent board storage: one JSON file per session board.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const MAX_INBOX = 500;
const MAX_THREAD = 300;

function fileKey(sid) {
  const safe = sid.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  const h = crypto.createHash('sha1').update(sid).digest('hex').slice(0, 8);
  return `${safe}-${h}`;
}

function emptyDoc(name) {
  return { title: name, subtitle: '', status: 'idle', layout: { areas: null, gap: 'normal' }, blocks: [] };
}

class Store extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dir = path.join(dataDir, 'boards');
    this.assetDir = path.join(dataDir, 'assets');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(this.assetDir, { recursive: true });
    this.boards = new Map(); // sid -> board
    this.byToken = new Map(); // token -> sid
    this.timers = new Map();
    this.waiters = new Map(); // sid -> Set<fn>
    this.render = new Map(); // sid -> last render report (not persisted)
    this.load();
  }

  load() {
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const b = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        if (!b.session_id) continue;
        this.boards.set(b.session_id, b);
        this.byToken.set(b.token, b.session_id);
      } catch (e) {
        console.error(`[store] cannot load ${f}: ${e.message}`);
      }
    }
  }

  save(sid) {
    clearTimeout(this.timers.get(sid));
    this.timers.set(sid, setTimeout(() => this.flush(sid), 150));
  }

  flush(sid) {
    this.timers.delete(sid);
    const b = this.boards.get(sid);
    const file = path.join(this.dir, `${fileKey(sid)}.json`);
    if (!b) { fs.rmSync(file, { force: true }); return; }
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(b, null, 1));
    fs.renameSync(tmp, file);
  }

  flushAll() { for (const sid of [...this.timers.keys()]) this.flush(sid); }

  touch(b, kind) {
    b.rev = (b.rev || 0) + 1;
    b.updated_at = new Date().toISOString();
    this.save(b.session_id);
    this.emit('change', { sid: b.session_id, rev: b.rev, kind });
  }

  get(sid) { return this.boards.get(sid) || null; }
  bySessionToken(token) { const sid = this.byToken.get(token); return sid ? this.boards.get(sid) : null; }

  register(sid, name) {
    let b = this.boards.get(sid);
    const now = new Date().toISOString();
    if (!b) {
      b = {
        session_id: sid, name, token: crypto.randomBytes(18).toString('hex'),
        file_key: fileKey(sid), created_at: now, updated_at: now, rev: 0, archived: false,
        doc: emptyDoc(name), responses: {}, inbox: [], thread: [], seq: 0,
      };
      this.boards.set(sid, b);
      this.byToken.set(b.token, sid);
      this.touch(b, 'created');
      return { board: b, created: true };
    }
    b.name = name;
    b.archived = false;
    b.last_seen_at = now;
    this.touch(b, 'registered');
    return { board: b, created: false };
  }

  setDoc(b, doc) {
    // Drop stored responses whose block disappeared or changed type.
    for (const id of Object.keys(b.responses)) {
      const nb = doc.blocks.find((x) => x.id === id);
      if (!nb || nb.type !== (b.responses[id].type || nb.type)) delete b.responses[id];
    }
    b.doc = doc;
    b.last_seen_at = new Date().toISOString();
    this.touch(b, 'doc');
  }

  pushEvent(b, ev) {
    b.seq += 1;
    const full = { seq: b.seq, at: new Date().toISOString(), read_at: null, ...ev };
    b.inbox.push(full);
    if (b.inbox.length > MAX_INBOX) b.inbox.splice(0, b.inbox.length - MAX_INBOX);
    return full;
  }

  respond(b, block, value) {
    const ev = this.pushEvent(b, { kind: block.type, block_id: block.id, block_title: block.title || null, value });
    b.responses[block.id] = { type: block.type, value, at: ev.at, seq: ev.seq };
    this.touch(b, 'response');
    this.wake(b.session_id);
    return ev;
  }

  userMessage(b, text) {
    const ev = this.pushEvent(b, { kind: 'message', value: { text } });
    b.thread.push({ id: ev.seq, from: 'user', text, at: ev.at });
    if (b.thread.length > MAX_THREAD) b.thread.splice(0, b.thread.length - MAX_THREAD);
    this.touch(b, 'message');
    this.wake(b.session_id);
    return ev;
  }

  agentMessage(b, text) {
    b.seq += 1;
    const m = { id: b.seq, from: 'agent', text, at: new Date().toISOString() };
    b.thread.push(m);
    if (b.thread.length > MAX_THREAD) b.thread.splice(0, b.thread.length - MAX_THREAD);
    this.touch(b, 'message');
    return m;
  }

  readInbox(b, { includeRead = false } = {}) {
    const now = new Date().toISOString();
    const unread = b.inbox.filter((e) => !e.read_at);
    const out = (includeRead ? b.inbox.slice(-50) : unread).map((e) => ({ ...e }));
    if (unread.length) {
      unread.forEach((e) => { e.read_at = now; });
      for (const r of Object.values(b.responses)) if (!r.read_at) r.read_at = now;
      for (const m of b.thread) if (m.from === 'user' && !m.read_at) m.read_at = now;
      this.touch(b, 'read');
    }
    b.last_seen_at = now;
    return out;
  }

  waitInbox(sid, ms) {
    return new Promise((resolve) => {
      const set = this.waiters.get(sid) || new Set();
      this.waiters.set(sid, set);
      const done = () => { clearTimeout(t); set.delete(done); resolve(); };
      const t = setTimeout(done, ms);
      set.add(done);
    });
  }

  wake(sid) {
    const set = this.waiters.get(sid);
    if (set) for (const fn of [...set]) fn();
  }

  setArchived(b, archived) { b.archived = !!archived; this.touch(b, 'archive'); }

  remove(sid) {
    const b = this.boards.get(sid);
    if (!b) return;
    this.boards.delete(sid);
    this.byToken.delete(b.token);
    this.render.delete(sid);
    this.flush(sid);
    fs.rmSync(path.join(this.assetDir, b.file_key || fileKey(sid)), { recursive: true, force: true });
    this.emit('change', { sid, rev: -1, kind: 'removed' });
  }

  // View for the browser UI and for agents (never includes the token).
  publicView(b) {
    return {
      session_id: b.session_id, name: b.name, created_at: b.created_at, updated_at: b.updated_at,
      last_seen_at: b.last_seen_at || null, rev: b.rev, archived: b.archived, doc: b.doc,
      responses: b.responses, thread: b.thread.slice(-100),
      unread_by_agent: b.inbox.filter((e) => !e.read_at).length,
    };
  }

  summary(b) {
    return {
      session_id: b.session_id, name: b.name, title: b.doc.title, status: b.doc.status, created_at: b.created_at,
      updated_at: b.updated_at, rev: b.rev, archived: b.archived,
      unread_by_agent: b.inbox.filter((e) => !e.read_at).length,
      last_agent_msg: (() => { const m = b.thread.filter((x) => x.from === 'agent').pop(); return m ? { id: m.id, text: m.text.slice(0, 160) } : null; })(),
    };
  }
}

module.exports = { Store, fileKey };
