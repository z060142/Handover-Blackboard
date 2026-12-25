'use strict';
// Persistent board storage: one JSON file per session board.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { logKeys } = require('./schema');

const MAX_INBOX = 500;
const MAX_THREAD = 300;
const PAGE_CAP = 10;        // hard limit on pages per agent, whatever the settings say
const HISTORY_KEEP = 50;    // versions kept per page
const FEED_POINTS = 600;    // recent points kept per number key, for the charts (memory only)
const FEED_TEXT_POINTS = 20; // recent values kept per text / true-false key, for tickers
const PAGE_RE = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/;
const STATUS_RANK = ['waiting', 'blocked', 'working', 'done', 'idle'];
// Shared boards: made by the user, joined by any number of sessions with the board's id.
const SHARED_RE = /^shared-/;
const MAX_MEMBERS = 50;
const MAX_WAKE_ROUNDS = 20; // rounds of sessions waking each other without the user acting in between
const INTERACTIVE_STORED = ['choice', 'form']; // html / popup sends are events only
// Agent HTML (trust mode) can send by itself, without a click, so it must not speak as the user to others.
const FROM_HTML = ['html', 'popup'];
// UI languages (public/i18n/<code>.json). The setting is 'auto' (the browser picks) or one of these.
const LANGUAGES = ['zh-TW', 'en', 'ja', 'ko', 'zh-CN', 'de', 'fr', 'es', 'it', 'pl', 'cs', 'he', 'ar'];
const validLanguage = (v) => v === 'auto' || LANGUAGES.includes(v);
const THEMES = ['blackboard', 'whiteboard', 'terminal', 'hud', 'legend', 'newspaper', 'notes']; // looks of the viewer (public/themes.js)
const DEFAULT_SETTINGS = { max_pages: 3, trust_mode: false, wake_agents: true, language: 'auto', theme: 'blackboard' };

function fileKey(sid) {
  const safe = sid.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
  const h = crypto.createHash('sha1').update(sid).digest('hex').slice(0, 8);
  return `${safe}-${h}`;
}

function emptyDoc(name) {
  return { title: name, subtitle: '', status: 'idle', layout: { areas: null, gap: 'normal' }, blocks: [] };
}

function newPage(id, title, name) {
  return { id, title: title || null, doc: emptyDoc(name), responses: {}, rev: 0 };
}

const ROOM_RE = /^r[0-9a-f]{8}$/;
const roomName = (name) => String(name).trim().slice(0, 40);
const clampPages = (n) => Math.max(1, Math.min(PAGE_CAP, Math.round(Number(n)) || 1));

class Store extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dir = path.join(dataDir, 'boards');
    this.assetDir = path.join(dataDir, 'assets');
    this.historyDir = path.join(dataDir, 'history');
    this.settingsFile = path.join(dataDir, 'settings.json');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(this.assetDir, { recursive: true });
    fs.mkdirSync(this.historyDir, { recursive: true });
    this.settings = { ...DEFAULT_SETTINGS };
    try { Object.assign(this.settings, JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'))); } catch {}
    this.settings.max_pages = clampPages(this.settings.max_pages);
    this.settings.trust_mode = !!this.settings.trust_mode;
    this.settings.wake_agents = !!this.settings.wake_agents;
    if (!validLanguage(this.settings.language)) this.settings.language = 'auto';
    if (!THEMES.includes(this.settings.theme)) this.settings.theme = DEFAULT_SETTINGS.theme;
    this.settings.board_order = Array.isArray(this.settings.board_order) ? this.settings.board_order.filter((x) => typeof x === 'string') : [];
    // Rooms: the user's groups of boards. A board not placed in one is in the main room (Blackboard).
    this.settings.rooms = Array.isArray(this.settings.rooms) ? this.settings.rooms.filter((r) => r && ROOM_RE.test(r.id) && typeof r.name === 'string') : [];
    this.settings.board_room = this.settings.board_room && typeof this.settings.board_room === 'object' ? this.settings.board_room : {};
    this.history = new Map(); // "<file_key>/<page>" -> versions (loaded on demand)
    this.boards = new Map(); // sid -> board
    this.byToken = new Map(); // token -> sid
    this.timers = new Map();
    this.waiters = new Map(); // sid -> Set<fn>
    this.render = new Map(); // sid -> { page id -> last render report } (not persisted)
    this.feeds = new Map(); // feed id -> { sid, page } (monitor pages; the feed itself is stored on the page)
    this.feedHist = new Map(); // "<sid>\n<page>" -> Map(key -> [[time, value], ...]) (memory only)
    // Write each change at once instead of a moment later: hosts that stop after each request set this.
    this.sync = false;
    this.load();
  }

  load() {
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const b = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8'));
        if (!b.session_id) continue;
        if (!Array.isArray(b.pages)) { // 1.0 boards had a single document
          b.pages = [{ id: 'main', title: null, doc: b.doc || emptyDoc(b.name), responses: b.responses || {}, rev: b.rev || 0 }];
          delete b.doc;
          delete b.responses;
        }
        this.boards.set(b.session_id, b);
        this.byToken.set(b.token, b.session_id);
        for (const pg of b.pages) if (pg.feed) this.feeds.set(pg.feed.id, { sid: b.session_id, page: pg.id });
      } catch (e) {
        console.error(`[store] cannot load ${f}: ${e.message}`);
      }
    }
  }

  save(sid) {
    if (this.sync) { this.flush(sid); return; }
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
        pages: [newPage('main', null, name)], max_pages: null, inbox: [], thread: [], seq: 0,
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

  // ---------- shared boards ----------
  // A shared board is a board whose key is its own id ("shared-...") instead of a session's. Each session
  // that joined has a seat in b.members: what a one-session board keeps on itself (wake socket, waiting
  // task, subscriptions, client) is kept on the seat, plus how far that session has read.
  createShared(name) {
    const { board } = this.register(`shared-${crypto.randomBytes(9).toString('hex')}`, name);
    board.shared = true;
    board.members = {};
    this.touch(board, 'created');
    return board;
  }

  member(b, sid) { return (b && b.shared && Object.hasOwn(b.members, sid) && b.members[sid]) || null; }

  // Who is told about input on a board: its one session (the board itself), or everyone who joined.
  seats(b) { return b.shared ? Object.values(b.members) : [b]; }

  join(b, sid, name) {
    const now = new Date().toISOString();
    let who = this.member(b, sid);
    const joined = !who;
    if (!who) {
      if (Object.keys(b.members).length >= MAX_MEMBERS) throw new Error(`this shared board already has ${MAX_MEMBERS} sessions`);
      who = { session_id: sid, joined_at: now, read_seq: b.seq, seen: {} };
      b.members = Object.fromEntries([...Object.entries(b.members), [sid, who]]);
    }
    who.name = name;
    who.last_seen_at = now;
    this.touch(b, 'members');
    return { who, joined };
  }

  // The sessions of a shared board, as everyone may see them (no sockets, tasks or webhook secrets).
  memberList(b) {
    return this.seats(b).map((m) => ({
      session_id: m.session_id, name: m.name, client: (m.last_client && m.last_client.name) || null, joined_at: m.joined_at, last_seen_at: m.last_seen_at || null,
    }));
  }

  // Whether an event is for this seat. On a shared board: not its own changes, and what agent HTML sent
  // only if it drew that block itself.
  isFor(b, seat, e) {
    if (!b.shared) return true;
    return e.by !== seat.session_id && !(FROM_HTML.includes(e.kind) && e.asked_by && e.asked_by !== seat.session_id);
  }

  // Whether an event for this seat may wake it (and end its wait). A message that mentions sessions wakes
  // only those, unless it starts with "!@" (all); the others find it in their inbox when they next read it.
  wakes(b, seat, e) {
    if (e.quiet || !this.isFor(b, seat, e)) return false;
    return !b.shared || !e.to || !!e.all || e.to.includes(seat.session_id);
  }

  // Whom a message on a shared board mentions with "@name": session ids, and "user" for "@user" in a
  // session's message (self: that session, never mentioned by itself). Longer names are matched first and
  // use up their text, so "@Claude2" does not also mention "Claude". A message starting with "!@" still
  // goes to everyone (all). Returns {} when it mentions nobody.
  mentions(b, text, self = null) {
    if (!b.shared) return {};
    let rest = text.toLowerCase();
    const names = this.seats(b).filter((x) => x.name && x !== self).map((x) => [x.name.toLowerCase(), x.session_id]);
    if (self) names.push(['user', 'user']);
    const to = [];
    for (const [name, id] of names.sort((x, y) => y[0].length - x[0].length)) {
      if (!rest.includes(`@${name}`)) continue;
      if (!to.includes(id)) to.push(id);
      rest = rest.split(`@${name}`).join(' ');
    }
    if (!to.length) return {};
    return { to, ...(/^\s*!@/.test(text) ? { all: true } : {}) };
  }

  // What a session has not read yet. who: its seat on a shared board; null on its own board.
  unreadFor(b, who) {
    return who ? b.inbox.filter((e) => e.seq > who.read_seq && this.isFor(b, who, e)) : b.inbox.filter((e) => !e.read_at);
  }

  // Whether something unread should end a wait (a quiet update does not, see pushUpdate, nor a message
  // that mentions other sessions, see wakes).
  hasInput(b, who) { return this.unreadFor(b, who).some((e) => (who ? this.wakes(b, who, e) : !e.quiet)); }

  // Tell the other sessions of a shared board that something changed: only that it did, and who did it;
  // they look up the difference themselves. who: the writer's seat, or null for the user (a restore).
  // One event per writer and page is kept, so many small edits stay one notice.
  // Sessions could wake each other forever: after MAX_WAKE_ROUNDS rounds without the user, updates are
  // still listed but wake nobody, until the user acts on the board.
  // from_rev: the page's version before this change.
  // to, all: whom a message mentions (see mentions); only a message to the same people is merged.
  pushUpdate(b, who, { page = null, rev, from_rev, what, to, all }) {
    const by = who ? who.session_id : null;
    if (who) who.last_seen_at = new Date().toISOString();
    const last = b.inbox.filter((e) => e.kind === 'update').pop();
    if (!who) b.wake_rounds = 0;
    else if (!last || this.seats(b).some((m) => m.session_id !== last.by && m.read_seq >= last.seq)) b.wake_rounds = (b.wake_rounds || 0) + 1;
    const aim = (e) => `${e.all ? '!' : ''}${(e.to || []).join(',')}`;
    b.inbox = b.inbox.filter((e) => !(e.kind === 'update' && e.by === by && e.page === page && e.what === what && aim(e) === aim({ to, all })));
    // read_at is set from the start: it counts what the user sent, and this is not from the user.
    const ev = this.pushEvent(b, { kind: 'update', what, page, rev, from_rev, by, ...(to ? { to } : {}), ...(all ? { all } : {}), read_at: new Date().toISOString(), ...(b.wake_rounds > MAX_WAKE_ROUNDS ? { quiet: true } : {}) });
    this.save(b.session_id);
    this.wake(b.session_id);
    this.emit('session-update', { sid: b.session_id, ev, wakes: !ev.quiet });
    return ev;
  }

  // ---------- settings ----------
  setSettings(patch) {
    if (patch.max_pages !== undefined) this.settings.max_pages = clampPages(patch.max_pages);
    if (patch.trust_mode !== undefined) this.settings.trust_mode = !!patch.trust_mode;
    if (patch.wake_agents !== undefined) this.settings.wake_agents = !!patch.wake_agents;
    if (validLanguage(patch.language)) this.settings.language = patch.language;
    if (THEMES.includes(patch.theme)) this.settings.theme = patch.theme;
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 1));
    // Open viewers switch theme from this event, without a reload.
    this.emit('change', { sid: null, rev: 0, kind: 'settings', theme: this.settings.theme });
    return this.settings;
  }

  // The board tabs in the order the user dragged them; boards not placed yet follow, oldest first.
  ordered() {
    const pos = new Map(this.settings.board_order.map((sid, i) => [sid, i]));
    const at = (b) => (pos.has(b.session_id) ? pos.get(b.session_id) : Infinity);
    return [...this.boards.values()].sort((a, b) => at(a) - at(b) || (a.created_at || '').localeCompare(b.created_at || ''));
  }

  setBoardOrder(list) {
    if (!Array.isArray(list)) return;
    this.settings.board_order = [...new Set(list.map(String))].filter((sid) => this.boards.has(sid));
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 1));
    this.emit('change', { sid: null, rev: 0, kind: 'order' });
  }

  // ---------- rooms ----------
  saveRooms() {
    fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 1));
    this.emit('change', { sid: null, rev: 0, kind: 'order' });
  }

  roomOf(sid) {
    const id = this.settings.board_room[sid];
    return id && this.settings.rooms.some((r) => r.id === id) ? id : null;
  }

  addRoom(name) {
    const room = { id: `r${crypto.randomBytes(4).toString('hex')}`, name: roomName(name) };
    this.settings.rooms.push(room);
    this.saveRooms();
    return room;
  }

  renameRoom(id, name) {
    const room = this.settings.rooms.find((r) => r.id === id);
    if (!room) return null;
    room.name = roomName(name);
    this.saveRooms();
    return room;
  }

  // The boards of a removed room go back to the main room.
  removeRoom(id) {
    this.settings.rooms = this.settings.rooms.filter((r) => r.id !== id);
    for (const [sid, r] of Object.entries(this.settings.board_room)) if (r === id) delete this.settings.board_room[sid];
    this.saveRooms();
  }

  // room: a room id, or null for the main room.
  setBoardRoom(sid, room) {
    if (room && this.settings.rooms.some((r) => r.id === room)) this.settings.board_room[sid] = room;
    else delete this.settings.board_room[sid];
    this.saveRooms();
  }

  maxPages(b) { return b.max_pages ? clampPages(b.max_pages) : this.settings.max_pages; }

  // Trust mode is two switches: the global one (with a warning) allows it, and each board turns it on for itself.
  trust(b) { return !!(this.settings.trust_mode && b && b.trust); }

  setTrust(b, on) {
    b.trust = !!on;
    this.touch(b, 'settings');
  }

  setMaxPages(b, n) {
    b.max_pages = n === null || n === undefined || n === '' ? null : clampPages(n);
    this.touch(b, 'settings');
  }

  // ---------- pages ----------
  page(b, id) { return b.pages.find((x) => x.id === id) || null; }

  addPage(b, id, title) {
    if (!PAGE_RE.test(id)) throw new Error('page id must match /^[A-Za-z][A-Za-z0-9_-]{0,23}$/');
    const limit = this.maxPages(b);
    if (b.pages.length >= limit) throw new Error(`page limit reached: you may use at most ${limit} page(s); reuse or remove_page one first`);
    const pg = newPage(id, title, b.name);
    b.pages.push(pg);
    return pg;
  }

  removePage(b, id) {
    if (b.pages.length <= 1) throw new Error('the last page cannot be removed');
    const i = b.pages.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.dropFeed(b, b.pages[i]);
    b.pages.splice(i, 1);
    this.history.delete(`${b.file_key}/${id}`);
    fs.rmSync(path.join(this.historyDir, b.file_key, `${id}.json`), { force: true });
    this.render.get(b.session_id)?.delete?.(id);
    this.touch(b, 'page');
    return true;
  }

  // Returns the ids of blocks whose stored answer was dropped. who: the writer's seat on a shared board.
  setDoc(b, pg, doc, source = 'agent', who = null) {
    // Drop stored responses whose block disappeared, changed type, or was changed at all: a block the
    // agent rewrote is a new question, so the user sees it unanswered again.
    const cleared = [];
    for (const id of Object.keys(pg.responses)) {
      const nb = doc.blocks.find((x) => x.id === id);
      const old = pg.doc && pg.doc.blocks.find((x) => x.id === id);
      if (!nb || nb.type !== (pg.responses[id].type || nb.type) || (old && JSON.stringify(old) !== JSON.stringify(nb))) {
        delete pg.responses[id];
        cleared.push(id);
      }
    }
    if (b.shared) { // who drew each block, so an answer can say whose question it was
      const was = pg.authors || {};
      pg.authors = Object.fromEntries(doc.blocks.map((nb) => {
        const old = pg.doc.blocks.find((x) => x.id === nb.id);
        return [nb.id, old && JSON.stringify(old) === JSON.stringify(nb) ? was[nb.id] ?? null : who && who.session_id];
      }));
      pg.by = who ? who.session_id : null;
    }
    pg.doc = doc;
    const before = pg.rev;
    pg.rev = (b.rev || 0) + 1;
    if (source === 'agent') b.last_seen_at = new Date().toISOString();
    this.pushHistory(b, pg, source, who);
    this.touch(b, 'doc');
    if (b.shared) this.pushUpdate(b, who, { page: pg.id, rev: pg.rev, from_rev: before, what: 'page' });
    return cleared;
  }

  // ---------- monitor pages ----------
  // A page's kind is set when an agent replaces the whole page (set_board); leaving "monitor" drops the feed.
  setKind(b, pg, kind) {
    if (kind === 'monitor') pg.kind = 'monitor';
    else { delete pg.kind; this.dropFeed(b, pg); }
  }

  // The feed: where the agent's scripts push values. Its token can only write values to this page.
  openFeed(b, pg, { rotate = false } = {}) {
    if (pg.feed && !rotate) return pg.feed;
    const old = pg.feed;
    if (old) this.feeds.delete(old.id);
    pg.feed = {
      id: crypto.randomBytes(9).toString('hex'), token: crypto.randomBytes(24).toString('hex'),
      created_at: new Date().toISOString(), values: old ? old.values : {}, pushes: old ? old.pushes : 0, last_push_at: old ? old.last_push_at : null,
    };
    this.feeds.set(pg.feed.id, { sid: b.session_id, page: pg.id });
    this.save(b.session_id);
    return pg.feed;
  }

  dropFeed(b, pg) {
    if (!pg || !pg.feed) return;
    this.feeds.delete(pg.feed.id);
    this.feedHist.delete(`${b.session_id}\n${pg.id}`);
    delete pg.feed;
    this.save(b.session_id);
  }

  feedTarget(id) {
    const f = this.feeds.get(id);
    const b = f && this.boards.get(f.sid);
    const pg = b && this.page(b, f.page);
    return pg && pg.feed && pg.feed.id === id ? { b, pg } : null;
  }

  // values: already checked { key: number|string|boolean|null }. Does not bump the board revision:
  // no "NEW" badge, no history version, and it never wakes the agent.
  pushFeed(b, pg, values) {
    const t = Date.now();
    const f = pg.feed;
    const hk = `${b.session_id}\n${pg.id}`;
    if (!this.feedHist.has(hk)) this.feedHist.set(hk, new Map());
    const hist = this.feedHist.get(hk);
    const out = {};
    const logs = logKeys(pg.doc); // keys of log lists keep their own number of entries
    for (const [k, v] of Object.entries(values)) {
      f.values[k] = { v, t };
      out[k] = { v, t };
      if (!hist.has(k)) hist.set(k, []);
      const h = hist.get(k);
      h.push([t, v]);
      const keep = logs.get(k) || (typeof v === 'number' ? FEED_POINTS : FEED_TEXT_POINTS);
      if (h.length > keep) h.splice(0, h.length - keep);
    }
    f.pushes += 1;
    f.last_push_at = new Date(t).toISOString();
    // Saved at most every few seconds: a script may push many times a second.
    if (this.sync) this.flush(b.session_id);
    else if (!this.timers.has(b.session_id)) this.timers.set(b.session_id, setTimeout(() => this.flush(b.session_id), 3000));
    this.emit('feed', { sid: b.session_id, page: pg.id, values: out });
  }

  // What viewers get: latest values and recent points, never the token.
  feedView(b, pg) {
    if (!pg.feed) return null;
    const hist = this.feedHist.get(`${b.session_id}\n${pg.id}`);
    return { values: pg.feed.values, history: hist ? Object.fromEntries(hist) : {} };
  }

  // ---------- history ----------
  historyFile(b, pageId) { return path.join(this.historyDir, b.file_key, `${pageId}.json`); }

  readHistory(b, pageId) {
    const key = `${b.file_key}/${pageId}`;
    if (!this.history.has(key)) {
      let list = [];
      try { list = JSON.parse(fs.readFileSync(this.historyFile(b, pageId), 'utf8')); } catch {}
      this.history.set(key, Array.isArray(list) ? list : []);
    }
    return this.history.get(key);
  }

  pushHistory(b, pg, source, who = null) {
    const list = this.readHistory(b, pg.id);
    list.push({ rev: pg.rev, at: new Date().toISOString(), source, ...(who ? { by: who.session_id } : {}), doc: pg.doc });
    if (list.length > HISTORY_KEEP) list.splice(0, list.length - HISTORY_KEEP);
    const file = this.historyFile(b, pg.id);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(list));
      fs.renameSync(`${file}.tmp`, file);
    } catch (e) { console.error(`[store] cannot write history: ${e.message}`); }
  }

  status(b) {
    const st = b.pages.map((pg) => pg.doc.status);
    return STATUS_RANK.find((s) => st.includes(s)) || 'idle';
  }

  pushEvent(b, ev) {
    b.seq += 1;
    const full = { seq: b.seq, at: new Date().toISOString(), read_at: null, ...ev };
    b.inbox.push(full);
    if (b.inbox.length > MAX_INBOX) b.inbox.splice(0, b.inbox.length - MAX_INBOX);
    return full;
  }

  respond(b, pg, block, value) {
    const ev = this.pushEvent(b, { kind: block.type, page: pg.id, block_id: block.id, block_title: block.title || null, value, ...(b.shared ? { asked_by: pg.authors?.[block.id] ?? null } : {}) });
    if (INTERACTIVE_STORED.includes(block.type)) b.wake_rounds = 0;
    if (INTERACTIVE_STORED.includes(block.type)) pg.responses[block.id] = { type: block.type, value, at: ev.at, seq: ev.seq };
    this.touch(b, 'response');
    this.wake(b.session_id);
    return ev;
  }

  // A message that mentions sessions of a shared board wakes those only (to), see wakes; every session
  // reading it is kept in read_by.
  userMessage(b, text) {
    const aim = this.mentions(b, text);
    const ev = this.pushEvent(b, { kind: 'message', value: { text }, ...aim });
    b.wake_rounds = 0;
    b.thread.push({ id: ev.seq, from: 'user', text, at: ev.at, ...aim });
    if (b.thread.length > MAX_THREAD) b.thread.splice(0, b.thread.length - MAX_THREAD);
    this.touch(b, 'message');
    this.wake(b.session_id);
    return ev;
  }

  agentMessage(b, text, who = null) {
    b.seq += 1;
    const aim = this.mentions(b, text, who);
    const m = { id: b.seq, from: 'agent', text, at: new Date().toISOString(), ...(who ? { by: who.session_id, name: who.name } : {}), ...aim };
    b.thread.push(m);
    if (b.thread.length > MAX_THREAD) b.thread.splice(0, b.thread.length - MAX_THREAD);
    this.touch(b, 'message');
    if (b.shared) this.pushUpdate(b, who, { what: 'message', ...aim });
    return m;
  }

  readInbox(b, { includeRead = false, who = null } = {}) {
    const now = new Date().toISOString();
    // A message for some sessions only counts as read once one of them has read it.
    const unread = b.inbox.filter((e) => !e.read_at && (!who || !e.to || e.to.includes(who.session_id)));
    const out = (includeRead ? b.inbox.filter((e) => !who || this.isFor(b, who, e)).slice(-50) : this.unreadFor(b, who)).map((e) => ({ ...e }));
    let mentioned = false;
    if (who) {
      // Who has read a message that mentions sessions: each session that read its inbox since (the message
      // is in it, or for a session's message the update that points to it).
      for (const m of b.thread) {
        if (!m.to || m.by === who.session_id || (m.read_by && m.read_by[who.session_id])) continue;
        m.read_by = { ...m.read_by, [who.session_id]: now };
        mentioned = true;
      }
      who.read_seq = b.seq;
      who.last_seen_at = now;
      this.save(b.session_id);
    }
    if (unread.length) { // on a shared board, "read" means a first session has read it
      unread.forEach((e) => { e.read_at = now; });
      for (const pg of b.pages) for (const r of Object.values(pg.responses)) if (!r.read_at) r.read_at = now;
      const left = new Set(b.inbox.filter((e) => !e.read_at).map((e) => e.seq));
      for (const m of b.thread) if (m.from === 'user' && !m.read_at && !left.has(m.id)) m.read_at = now;
      this.touch(b, 'read');
    } else if (mentioned) this.touch(b, 'read');
    this.emit('inbox-read', b.session_id, who ? who.session_id : b.session_id);
    b.last_seen_at = now;
    return out;
  }

  // who: the seat waiting on a shared board; what is not for it (its own edits) does not end its wait.
  waitInbox(sid, ms, who = null) {
    return new Promise((resolve) => {
      const set = this.waiters.get(sid) || new Set();
      this.waiters.set(sid, set);
      const finish = () => { clearTimeout(t); set.delete(done); resolve(); };
      const done = () => {
        const b = this.boards.get(sid);
        if (!who || !b || b.archived || this.hasInput(b, who)) finish();
      };
      const t = setTimeout(finish, ms);
      set.add(done);
    });
  }

  wake(sid) {
    const set = this.waiters.get(sid);
    if (set) for (const fn of [...set]) fn();
  }

  setArchived(b, archived) {
    b.archived = !!archived;
    this.touch(b, 'archive');
    if (b.archived) this.wake(b.session_id); // an agent waiting for the user is told at once
  }

  remove(sid) {
    const b = this.boards.get(sid);
    if (!b) return;
    for (const pg of b.pages) this.dropFeed(b, pg);
    this.boards.delete(sid);
    this.byToken.delete(b.token);
    this.render.delete(sid);
    this.flush(sid);
    fs.rmSync(path.join(this.assetDir, b.file_key || fileKey(sid)), { recursive: true, force: true });
    fs.rmSync(path.join(this.historyDir, b.file_key || fileKey(sid)), { recursive: true, force: true });
    for (const k of [...this.history.keys()]) if (k.startsWith(`${b.file_key}/`)) this.history.delete(k);
    if (this.settings.board_room[sid]) { delete this.settings.board_room[sid]; fs.writeFileSync(this.settingsFile, JSON.stringify(this.settings, null, 1)); }
    this.emit('change', { sid, rev: -1, kind: 'removed' });
  }

  // View for the browser UI and for agents (never includes the token).
  publicView(b) {
    return {
      session_id: b.session_id, name: b.name, created_at: b.created_at, updated_at: b.updated_at,
      last_seen_at: b.last_seen_at || null, rev: b.rev, archived: b.archived,
      pages: b.pages.map((pg) => ({ id: pg.id, title: pg.title, rev: pg.rev, doc: pg.doc, responses: pg.responses, ...(b.shared && pg.by ? { by: this.member(b, pg.by)?.name || pg.by } : {}), ...(pg.kind ? { kind: pg.kind, feed: this.feedView(b, pg) } : {}) })),
      trust: this.trust(b), thread: b.thread.slice(-100),
      unread_by_agent: b.inbox.filter((e) => !e.read_at).length,
      ...(b.shared ? { shared: true, members: this.memberList(b) } : {}),
    };
  }

  summary(b) {
    return {
      session_id: b.session_id, name: b.name, title: b.pages[0].doc.title, status: this.status(b), created_at: b.created_at,
      pages: b.pages.length, ...(b.shared ? { shared: true } : {}), room: this.roomOf(b.session_id),
      updated_at: b.updated_at, rev: b.rev, archived: b.archived,
      unread_by_agent: b.inbox.filter((e) => !e.read_at).length,
      last_agent_msg: (() => { const m = b.thread.filter((x) => x.from === 'agent').pop(); return m ? { id: m.id, text: m.text.slice(0, 160) } : null; })(),
    };
  }
}

module.exports = { Store, SHARED_RE, fileKey, PAGE_CAP, PAGE_RE, LANGUAGES, validLanguage, THEMES };
