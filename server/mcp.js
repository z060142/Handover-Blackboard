'use strict';
// MCP server over Streamable HTTP (JSON responses only).
//
// Dual-era (spec 2026-07-28 "Versioning and Compatibility"):
//  - Modern (2026-07-28): stateless. Every request carries
//    params._meta["io.modelcontextprotocol/protocolVersion"]; server/discover replaces initialize;
//    no Mcp-Session-Id. Boards are selected by the `session_id` tool argument.
//  - Legacy (2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05): initialize + Mcp-Session-Id.
//    `register` additionally binds the MCP session to its board.
//
// Extensions: io.modelcontextprotocol/skills (SEP-2640) - the "handover-blackboard" skill is served
// as skill:// resources with skills/list and skills/get.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { OpError, archivedError } = require('./ops');
const { guideTopic, TOPICS } = require('./guide');
const { EVENTS_EXT, makeEventMethods } = require('./events');

const MODERN = ['2026-07-28'];
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const ALL_VERSIONS = [...MODERN, ...LEGACY];
const SESSION_TTL = 7 * 24 * 3600 * 1000;
const META = 'io.modelcontextprotocol/';
const SKILLS_EXT = 'io.modelcontextprotocol/skills';
// https://tasks.extensions.modelcontextprotocol.io/specification/draft/tasks (SEP-2663): a tools/call may be
// answered with a task the client polls with tasks/get. wait_for_user uses it, so a client that supports it
// keeps working and gets the user's input when it arrives (Claude Code starts on it even when idle).
const TASKS_EXT = 'io.modelcontextprotocol/tasks';
const WAIT_TTL_MS = 24 * 60 * 60 * 1000;
const SERVER_INFO = { name: 'handover-blackboard', title: 'Handover Blackboard', version: (() => { try { return require('../package.json').version; } catch { return '0.0.0'; } })() };

const INSTRUCTIONS = `Handover Blackboard: a one-screen board the user watches to see your progress, handovers and questions.
1. Call register(session_id, name) first with your own session id and a short agent name; pass the same session_id to every other tool. One session has exactly one board: never register a second session_id, not even for a test or another subject (use pages).
2. Draw with set_board / patch_board. The board is a living state: replace and remove stale content, do not append logs. It must fit one screen without scrolling.
3. Ask the user with choice/form blocks, set status "waiting", then read_inbox(session_id, wait_seconds).
Shared boards: only when the user gives you a board id ("shared-..."), call register with it as board_id and your own session_id; see get_spec topic "shared".
Full guidance: the "handover-blackboard" skill (skill://handover-blackboard/SKILL.md) or the get_spec tool.`;

// ---------- skill files ----------
const ROOT = path.resolve(__dirname, '..');
const SKILL_NAME = 'handover-blackboard';
const GUIDE_FILE = path.join(ROOT, 'AGENT_GUIDE.md');
// SKILL.md is enough for a usual board; the references are parts of the guide, read when needed.
// references/GUIDE.md (the whole guide) stays for clients that still hold an older SKILL.md.
const SKILL_FILES = [
  { uri: `skill://${SKILL_NAME}/SKILL.md`, file: path.join(ROOT, 'skill', 'SKILL.md'), mimeType: 'text/markdown' },
  ...Object.entries(TOPICS).map(([topic, t]) => ({ uri: `skill://${SKILL_NAME}/references/${topic}.md`, file: GUIDE_FILE, topic, name: `references/${topic}.md`, description: t.about, mimeType: 'text/markdown' })),
  { uri: `skill://${SKILL_NAME}/references/GUIDE.md`, file: GUIDE_FILE, name: 'references/GUIDE.md', description: 'The whole reference in one file (all of the references above).', mimeType: 'text/markdown' },
];

let renderText = (t) => t; // set by makeMcp: applies the current settings to the skill files

function readSkillFile(f) {
  const full = renderText(fs.readFileSync(f.file, 'utf8'));
  const buf = Buffer.from(f.topic ? guideTopic(full, f.topic) : full, 'utf8');
  return { buf, text: buf.toString('utf8'), digest: `sha256:${crypto.createHash('sha256').update(buf).digest('hex')}`, size: buf.length };
}

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

// The files there are now: a part with nothing for the current settings (trust mode off) is left out.
function skillFiles() {
  return SKILL_FILES.map((f) => ({ ...f, ...readSkillFile(f) })).filter((f) => f.size > 0);
}

function skillEntry(files = skillFiles()) {
  return {
    uri: SKILL_FILES[0].uri,
    frontmatter: frontmatter(files[0].text),
    resources: files.map((f) => ({ uri: f.uri, digest: f.digest, size: f.size })),
  };
}

// ---------- tools ----------
const sid = { type: 'string', description: 'Your session id, the same one you passed to register.' };
const boardArg = { type: 'string', description: 'Only for a shared board: its id ("shared-..."), given to you by the user. Omit for your own board.' };
const blockItems = { type: 'object', description: 'A block: {id, type, title?, tone?, bare?, ...type fields}. See the skill or get_spec.', additionalProperties: true };
const layoutSchema = {
  type: 'object',
  description: 'Grid layout: {areas: ["a a b", "c d b"], cols?: ["2fr","1fr","1fr"], rows?: ["auto","1fr"], gap?: "tight|normal|loose"}',
  properties: {
    areas: { type: 'array', items: { type: 'string' } },
    cols: { type: 'array', items: { type: 'string' } },
    rows: { type: 'array', items: { type: 'string' } },
    gap: { type: 'string', enum: ['tight', 'normal', 'loose'] },
  },
};
const statusSchema = { type: 'string', enum: ['working', 'waiting', 'blocked', 'done', 'idle'] };
const pageArg = { type: 'string', description: 'Page id (letters, digits, - _). Omit for your first page. Pages show as tabs under your board; see limits in register / get_board.' };
const pageTitleArg = { type: 'string', description: 'Short tab label for the page (<= 24 chars). Defaults to the document title.' };
const pageKindArg = { type: 'string', enum: ['normal', 'monitor'], description: 'Page kind. "monitor": a page whose components (gauges, meters, lamps, charts...) your scripts update live through monitor_feed; name it so the user sees what it is (e.g. "CPU Monitor"). Only set_board can change a page\'s kind. Default: the page\'s current kind, "normal" for a new page.' };

const TOOLS = [
  {
    name: 'register',
    title: 'Register blackboard',
    description: 'Register (or re-attach to) the blackboard of your session. Call once before the other tools. Re-registering keeps the existing content and reopens a board the user archived. One session has exactly one board: never register a second session_id, not even for a test or another subject (use pages); subagents do not register. With board_id (an id the user gave you), joins that shared board instead.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'Your own agent session id (unique and stable for this session). If you have to make one up, do it once and keep using it.' },
        name: { type: 'string', description: 'Short display name for you, e.g. "Claude - api refactor".' },
        board_id: boardArg,
        wake_socket: { type: 'string', description: 'Claude Code only: the value of the CLAUDE_CODE_MESSAGING_SOCKET environment variable (read it with your shell). Lets the board wake you when the user answers or messages you. Omit if it is not set.' },
      },
      required: ['session_id', 'name'],
    },
  },
  {
    name: 'get_spec',
    title: 'Board reference',
    description: 'Board reference. Without topic, all of it; with topic, one part: "blocks" (fields of every block type, board markdown), "layout" (document, grid layout, pages, layout tips), "monitor" (monitor pages and their feed), "shared" (shared boards), "trust" (html blocks and popups, only in trust mode). Pass your session_id to get it with your own limits.',
    inputSchema: { type: 'object', properties: { session_id: sid, topic: { type: 'string', enum: Object.keys(TOPICS) } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'set_board',
    title: 'Replace board',
    description: 'Replace one page of your board with a new document (the first page unless you pass page). A new page id creates that page, within your page limit. Validated first; on errors nothing changes.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid, page: pageArg, page_title: pageTitleArg, page_kind: pageKindArg, title: { type: 'string' }, subtitle: { type: 'string' }, status: statusSchema,
        layout: layoutSchema, blocks: { type: 'array', items: blockItems },
      },
      required: ['title', 'blocks'],
    },
  },
  {
    name: 'patch_board',
    title: 'Update part of board',
    description: 'Change part of your board: upsert blocks by id (full block replacement), remove blocks, set layout/title/subtitle/status. Cells of removed blocks become empty unless you send a new layout.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid, page: pageArg, page_title: pageTitleArg, title: { type: 'string' }, subtitle: { type: 'string' }, status: statusSchema, layout: layoutSchema,
        upsert: { type: 'array', items: blockItems },
        remove: { type: 'array', items: { type: 'string' } },
        reset_responses: { type: 'array', items: { type: 'string' }, description: 'Block ids whose stored user answer should be cleared.' },
      },
    },
  },
  {
    name: 'get_board',
    title: 'Read board',
    description: 'Read one page of your board (the first unless you pass page), your page list and limits, stored user answers, recent messages, and the page\'s last render report (overflowing / shrunk blocks at the user\'s screen size).',
    inputSchema: { type: 'object', properties: { session_id: sid, page: pageArg } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'board_history',
    title: 'Who changed what',
    description: 'The kept versions of a page: when, by which session (name, client), and which blocks changed. With since_rev, everything that changed after that version, with the blocks before and after; with rev, one version in full. On a shared board, use it when you are told that another session changed something.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid, page: pageArg,
        since_rev: { type: 'number', description: 'Show the difference between this version and now.' },
        rev: { type: 'number', description: 'Show this one version.' },
        limit: { type: 'number', description: 'How many versions to list, 1-50, default 20.' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'wait_for_user',
    title: 'Wait for the user',
    description: 'Wait until the user answers or messages you on your board, then get their input (marked read). Returns at once if something is already waiting. Clients that support MCP tasks get a task instead of a blocked call: keep working, and the input arrives when the user acts (it ends after 24 hours). Other clients wait up to wait_seconds.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid,
        wait_seconds: { type: 'number', description: 'Without MCP tasks only: 0-600, default 300.' },
      },
    },
  },
  {
    name: 'read_inbox',
    title: 'Read user input',
    description: 'Get new user input (choice/form answers and messages) and mark it read. Pictures the user put in new messages come after the JSON as images. With wait_seconds > 0, waits until input arrives or the time runs out.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid,
        wait_seconds: { type: 'number', description: '0-600, default 0 (return immediately).' },
        include_read: { type: 'boolean', description: 'Also return the last 50 events already read.' },
      },
    },
  },
  {
    name: 'reply',
    title: 'Message the user',
    description: 'Post a message to the user in your board\'s message thread. On a shared board, "@name" wakes only the sessions you name and "@user" none (the others still see it when they read their inbox); start with "!@" to wake everyone.',
    inputSchema: { type: 'object', properties: { session_id: sid, text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'attach_file',
    title: 'Upload image',
    description: 'Upload an image (local path, or base64 + filename) and get a URL to use as an image block src or in markdown ![](url).',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid,
        path: { type: 'string', description: 'Absolute path of a local image file.' },
        data_base64: { type: 'string' },
        filename: { type: 'string', description: 'Required with data_base64, e.g. "chart.png".' },
      },
    },
  },
  {
    name: 'clear_response',
    title: 'Clear an answer',
    description: 'Clear the stored user answer of one choice/form block so the user can answer it fresh.',
    inputSchema: { type: 'object', properties: { session_id: sid, block_id: { type: 'string' }, page: pageArg }, required: ['block_id'] },
  },
  {
    name: 'monitor_feed',
    title: 'Monitor feed',
    description: 'For a monitor page: "create" returns the URL and token your scripts POST values to (e.g. {"cpu": 42}), with ready-to-run examples; "rotate" gives a new token, "revoke" stops the feed, "status" shows the latest values. The token can only write values to that page.',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: sid, page: { type: 'string', description: 'The monitor page id.' },
        action: { type: 'string', enum: ['create', 'rotate', 'revoke', 'status'], description: 'Default "create" (returns the existing feed if there is one).' },
      },
      required: ['page'],
    },
  },
  {
    name: 'remove_page',
    title: 'Remove a page',
    description: 'Remove one of your pages (not the last one), with its answers and history.',
    inputSchema: { type: 'object', properties: { session_id: sid, page: { type: 'string' } }, required: ['page'] },
  },
];

// Every board tool can act on a shared board instead of the session's own.
for (const tool of TOOLS) if (!['register', 'get_spec'].includes(tool.name)) tool.inputSchema.properties = { session_id: sid, board_id: boardArg, ...tool.inputSchema.properties };

const CACHE = { ttlMs: 300000, cacheScope: 'public' };
const SKILL_CACHE = { ttlMs: 30000, cacheScope: 'public' }; // follows the settings, so keep it short

class RpcError extends Error {
  constructor(code, message, data, http = 200) { super(message); this.code = code; this.data = data; this.http = http; }
}

// stateless: for hosts that keep nothing between requests. No Mcp-Session-Id is handed out, only the
// stateless protocol version is offered, and every board tool lists session_id as required.
// note: one more line for the instructions, e.g. what differs on this host.
// taskFor(seat): whether wait_for_user may answer this session with a task (the local server keeps Claude Code
// on its own wake socket). A seat is the session's own board, or its place on a shared board (store.seats). pollMs: how often clients should poll a task.
// webhooks: a fetch function; when given, MCP Events with webhook delivery are offered (see events.js).
function makeMcp({ store, ops, spec, guideFor, baseUrl, stateless = false, note = '', taskFor = () => true, pollMs = 5000, webhooks = null }) {
  renderText = (t) => guideFor(t, null);
  const sessions = new Map(); // legacy mcp session id -> { sid, seen }
  const recent = new Map(); // board sid -> last tool call time (both eras), for "connected" status
  const instructions = note ? `${INSTRUCTIONS}\n${note}` : INSTRUCTIONS;
  const tools = !stateless ? TOOLS : TOOLS.map((tool) => (['register', 'get_spec'].includes(tool.name) ? tool : {
    ...tool, inputSchema: { ...tool.inputSchema, required: ['session_id', ...(tool.inputSchema.required || [])] },
  }));

  if (!stateless) {
    setInterval(() => {
      const now = Date.now();
      for (const [k, s] of sessions) if (now - s.seen > SESSION_TTL) sessions.delete(k);
    }, 3600 * 1000).unref();
  }

  const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1) }] });
  const fail = (msg, details) => ({ ...text(details ? { error: msg, ...details } : { error: msg }), isError: true });
  // New input, with the pictures the user put in their messages shown to the agent after the text
  // (imageContent may be async: the hosted edition reads them from its bucket).
  const inbox = async (b, r) => { const out = text(r); out.content.push(...await ops.imageContent(b, ops.messageImages(b, r.events))); return out; };

  const events = webhooks && makeEventMethods({ store, fetchFn: webhooks, RpcError });

  // ChatGPT reads events from capabilities.events; the spec puts it under extensions.
  function capabilities() {
    const extensions = { [SKILLS_EXT]: {}, [TASKS_EXT]: {}, ...(events ? { [EVENTS_EXT]: {} } : {}) };
    return { tools: { listChanged: false }, resources: {}, ...(events ? { events: {} } : {}), extensions };
  }

  // ---------- wait_for_user as an MCP task ----------
  // One waiting task per seat, kept on it (seat.wait_task), so it is saved with the board and survives
  // between requests on stateless hosts. Its id is the client's handle: long and random.
  const declaresTasks = (meta) => !!(meta && meta[`${META}clientCapabilities`] && meta[`${META}clientCapabilities`].extensions
    && meta[`${META}clientCapabilities`].extensions[TASKS_EXT]);
  const taskView = (w, extra = {}) => ({
    taskId: w.id, status: w.status,
    statusMessage: w.status === 'working' ? 'Waiting for the user to answer or message you on the board' : undefined,
    createdAt: w.created_at, lastUpdatedAt: w.updated_at, ttlMs: WAIT_TTL_MS, pollIntervalMs: pollMs, ...extra,
  });
  function startWait(b, seat) {
    const now = new Date().toISOString();
    seat.wait_task = { id: `wt_${crypto.randomBytes(24).toString('hex')}`, status: 'working', created_at: now, updated_at: now };
    store.save(b.session_id);
    return { resultType: 'task', ...taskView(seat.wait_task) };
  }
  function taskBoard(params) {
    const id = params && typeof params.taskId === 'string' ? params.taskId : '';
    for (const b of id ? store.boards.values() : []) {
      const seat = store.seats(b).find((x) => x.wait_task && x.wait_task.id === id);
      if (seat) return { b, w: seat.wait_task, who: b.shared ? seat : null };
    }
    throw new RpcError(-32602, 'Task not found (it ended, expired, or a newer wait_for_user replaced it)');
  }
  function needTasks(params) {
    if (!declaresTasks(params && params._meta)) throw new RpcError(-32021, 'Missing required client capability', { requiredCapabilities: { extensions: { [TASKS_EXT]: {} } } });
  }
  async function getTask(params) {
    const { b, w, who } = taskBoard(params);
    if (w.status === 'working') {
      const unread = store.hasInput(b, who);
      const expired = Date.now() - Date.parse(w.created_at) > WAIT_TTL_MS;
      if (b.archived) {
        const e = archivedError(b);
        w.status = 'completed';
        w.result = fail(e.message, e.details);
        w.updated_at = new Date().toISOString();
        store.save(b.session_id);
      } else if (unread || expired) {
        const r = unread ? await ops.readInbox(b, {}, who) : { events: [], count: 0, hint: 'No input from the user within 24 hours. Call wait_for_user again if you still need them.' };
        w.status = 'completed';
        w.result = text(r);
        w.images = ops.messageImages(b, r.events); // kept as URLs: the pictures are read when the result is
        w.updated_at = new Date().toISOString();
        store.save(b.session_id);
      }
    }
    // An archived board's agent is not shown its pictures any more.
    const result = w.images && w.images.length && !b.archived ? { ...w.result, content: [...w.result.content, ...await ops.imageContent(b, w.images)] } : w.result;
    return taskView(w, w.status === 'completed' ? { result } : {});
  }
  function cancelTask(params) {
    const { b, w } = taskBoard(params);
    if (w.status === 'working') {
      w.status = 'cancelled';
      w.updated_at = new Date().toISOString();
      store.save(b.session_id);
    }
    return {};
  }

  // Resolve the board a tool call acts on. Legacy sessions stay bound to the board they registered.
  function boardFor(sess, args) {
    const want = typeof args.session_id === 'string' && args.session_id.trim() ? args.session_id.trim() : null;
    if (sess && sess.sid && want && want !== sess.sid) {
      throw new OpError(403, `This MCP connection is bound to session "${sess.sid}"; it cannot write to another board.`);
    }
    const key = want || (sess && sess.sid);
    if (typeof args.board_id === 'string' && args.board_id.trim()) {
      const shared = ops.sharedBoard(args.board_id);
      const who = key && store.member(shared, key);
      if (!who) throw new OpError(404, `You have not joined this shared board. Call register(session_id, name, board_id: "${shared.session_id}") with your own session_id first.`);
      return { board: shared, who };
    }
    if (!key) throw new OpError(400, 'session_id is required. Call register(session_id, name) first, then pass the same session_id to every tool.');
    const b = store.get(key);
    if (!b) throw new OpError(404, `No board for session "${key}". Call register(session_id, name) first.`);
    if (b.shared) throw new OpError(400, `"${key}" is a shared board: pass it as board_id, with your own session_id.`);
    if (b.archived) throw archivedError(b);
    return { board: b, who: null };
  }

  // Codex sends the calling thread's id in _meta.threadId of every tools/call; keep it so the
  // board can queue a wake message to that thread (see wake.js). Not in Codex's docs; source:
  // https://github.com/openai/codex/blob/main/codex-rs/core/src/mcp_tool_call.rs
  function noteCodexThread(seat, meta) {
    const id = meta && meta.threadId;
    if (typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) seat.codex_thread = id;
  }

  // What the agent's client declared on its last tool call (protocol revision, whether it can take MCP
  // tasks), kept on its seat so the admin panel's raw view shows why an agent can or cannot be woken, and
  // the other sessions of a shared board see what it is. Older clients say it once, when they connect.
  function noteClient(board, seat, meta, sess) {
    const info = (meta && meta[`${META}clientInfo`]) || (sess && sess.client);
    const client = {
      protocol: (meta && meta[`${META}protocolVersion`]) || 'legacy',
      tasks: declaresTasks(meta),
      name: info && typeof info.name === 'string' ? `${info.name.slice(0, 80)} ${String(info.version || '').slice(0, 40)}`.trim() : null,
    };
    const old = seat.last_client || {};
    if (old.protocol === client.protocol && old.tasks === client.tasks && old.name === client.name) return;
    seat.last_client = { ...client, at: new Date().toISOString() };
    store.save(board.session_id);
  }

  async function callTool(sess, name, args, meta) {
    args = args || {};
    if (name === 'get_spec') {
      const key = (typeof args.session_id === 'string' && args.session_id.trim()) || (sess && sess.sid);
      const full = spec(key ? store.get(key) : null);
      if (!args.topic) return text(full);
      if (!TOPICS[args.topic]) throw new OpError(400, `topic must be one of ${Object.keys(TOPICS).join('|')}`);
      return text(guideTopic(full, args.topic) || (args.topic === 'trust' ? 'Trust mode is off for your board, so html blocks and popups are not available.' : 'Nothing in this part.'));
    }
    if (name === 'register' && typeof args.board_id === 'string' && args.board_id.trim()) {
      if (sess && sess.sid && sess.sid !== String(args.session_id || '').trim()) throw new OpError(403, `This MCP connection is bound to session "${sess.sid}": join with that session_id.`);
      const { board, who, result } = ops.join(args.board_id, args.session_id, args.name, args.wake_socket);
      noteCodexThread(who, meta);
      noteClient(board, who, meta, sess);
      if (sess) sess.sid = who.session_id;
      recent.set(board.session_id, Date.now());
      return text({ ...result, url: baseUrl() + result.url, members: ops.members(board, who) }); // read again: its client is known now
    }
    if (name === 'register') {
      const { board, result } = ops.register(args.session_id, args.name, args.wake_socket);
      noteCodexThread(board, meta);
      if (sess) sess.sid = board.session_id;
      recent.set(board.session_id, Date.now());
      delete result.token; // MCP callers identify by session_id / connection
      result.url = baseUrl() + result.url;
      result.next = 'Pass this session_id to every other blackboard tool.';
      return text(result);
    }
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw new RpcError(-32602, `Unknown tool: ${name}`);
    const { board, who } = boardFor(sess, args);
    const seat = who || board;
    noteCodexThread(seat, meta);
    noteClient(board, seat, meta, sess);
    recent.set(board.session_id, Date.now());
    const { session_id: _, board_id: _b, ...rest } = args;
    switch (name) {
      case 'set_board': return text(ops.setBoard(board, rest, who));
      case 'patch_board': return text(ops.patchBoard(board, rest, who));
      case 'get_board': return text(ops.getBoard(board, rest, who));
      case 'board_history': return text(ops.boardHistory(board, rest, who));
      case 'remove_page': return text(ops.removePage(board, rest.page, who));
      case 'read_inbox': { const r = await ops.readInbox(board, rest, who); return rest.include_read ? text(r) : inbox(board, r); } // pictures only with new input
      case 'wait_for_user': {
        if (store.hasInput(board, who)) return inbox(board, await ops.readInbox(board, {}, who));
        if (declaresTasks(meta) && taskFor(seat)) return startWait(board, seat);
        return inbox(board, await ops.readInbox(board, { wait_seconds: rest.wait_seconds ?? 300 }, who));
      }
      case 'reply': return text(ops.reply(board, rest.text, who));
      case 'attach_file': return text(ops.attachFile(board, rest));
      case 'clear_response': return text(ops.clearResponse(board, rest.block_id, rest.page));
      case 'monitor_feed': return text(ops.monitorFeed(board, rest));
      default: throw new RpcError(-32602, `Unknown tool: ${name}`);
    }
  }

  function readResource(uri) {
    const f = skillFiles().find((x) => x.uri === uri);
    if (!f) throw new RpcError(-32602, `Resource not found: ${uri}`, { uri });
    return { contents: [{ uri, mimeType: f.mimeType, text: f.text }], ...SKILL_CACHE };
  }

  // Returns the JSON-RPC result object, or throws RpcError.
  async function dispatch(method, params, sess, era, onInitialize) {
    switch (method) {
      case 'initialize': {
        const want = params && params.protocolVersion;
        onInitialize(params && params.clientInfo);
        return {
          protocolVersion: LEGACY.includes(want) ? want : LEGACY[0],
          capabilities: capabilities(),
          serverInfo: SERVER_INFO,
          instructions,
        };
      }
      case 'server/discover':
        return {
          supportedVersions: stateless ? MODERN : ALL_VERSIONS,
          capabilities: capabilities(),
          serverInfo: SERVER_INFO, // legacy-friendly copy; modern clients read _meta
          instructions,
          _meta: { [`${META}serverInfo`]: SERVER_INFO },
          ...CACHE,
        };
      case 'ping': return {};
      case 'tasks/get': needTasks(params); return getTask(params);
      case 'tasks/cancel': needTasks(params); return cancelTask(params);
      case 'tasks/update': needTasks(params); taskBoard(params); return {}; // a wait never asks for input
      case 'tools/list': return { tools, ...CACHE };
      case 'events/list': if (events) return events.list(); break;
      case 'events/subscribe': if (events) return events.subscribe(params); break;
      case 'events/unsubscribe': if (events) return events.unsubscribe(params); break;
      case 'tools/call': {
        try {
          return await callTool(sess, params && params.name, params && params.arguments, params && params._meta);
        } catch (e) {
          if (e instanceof OpError) return fail(e.message, e.details);
          throw e;
        }
      }
      case 'resources/list': {
        const files = skillFiles();
        const entry = skillEntry(files);
        return {
          resources: files.map((f, i) => ({
            uri: f.uri,
            name: i === 0 ? entry.frontmatter.name : f.name,
            description: i === 0 ? entry.frontmatter.description : f.description,
            mimeType: f.mimeType,
            size: f.size,
          })),
          ...SKILL_CACHE,
        };
      }
      case 'resources/templates/list': return { resourceTemplates: [], ...CACHE };
      case 'resources/read': return readResource(params && params.uri);
      case 'skills/list': return { skills: [skillEntry()], ...SKILL_CACHE };
      case 'skills/get': {
        const uri = params && params.uri;
        if (uri !== SKILL_FILES[0].uri) throw new RpcError(-32602, `No skill is served at ${uri}`, { uri });
        return { skill: skillEntry(), ...SKILL_CACHE };
      }
      case 'prompts/list': return { prompts: [], ...CACHE };
      default: break;
    }
    throw new RpcError(-32601, `Method not found: ${method}`, undefined, era === 'modern' ? 404 : 200);
  }

  async function handleOne(msg, req, ctx) {
    const { id, method, params } = msg || {};
    const isNote = id === undefined || id === null;
    const reply = (body, http = 200) => ({ body, http });
    if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') {
      return isNote ? null : reply({ jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid request' } }, 400);
    }
    const meta = (params && params._meta) || {};
    const version = meta[`${META}protocolVersion`];
    const era = version ? 'modern' : 'legacy';
    try {
      if (era === 'modern') {
        if (!MODERN.includes(version) && !LEGACY.includes(version)) {
          throw new RpcError(-32022, 'Unsupported protocol version', { supported: ALL_VERSIONS, requested: version }, 400);
        }
        const hv = req.headers['mcp-protocol-version'];
        if (hv && hv !== version) throw new RpcError(-32020, 'MCP-Protocol-Version header does not match _meta protocolVersion', undefined, 400);
        const hm = req.headers['mcp-method'];
        if (hm && hm !== method) throw new RpcError(-32020, 'Mcp-Method header does not match the request method', undefined, 400);
      }
      if (isNote) return null; // e.g. notifications/initialized (legacy)
      const result = await dispatch(method, params, era === 'legacy' ? ctx.sess : null, era, ctx.onInitialize);
      return reply({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result } });
    } catch (e) {
      if (e instanceof RpcError) {
        if (isNote) return null;
        return reply({ jsonrpc: '2.0', id, error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } }, e.http);
      }
      console.error('[mcp]', e);
      return isNote ? null : reply({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } }, 500);
    }
  }

  // Connection info for the admin panel: active = a tool call in the last 10 minutes.
  function stats() {
    const now = Date.now();
    const active = new Map();
    for (const [board, t] of recent) if (now - t < 10 * 60 * 1000) active.set(board, t);
    let bound = 0;
    for (const s of sessions.values()) if (s.sid) bound++;
    return { sessions: sessions.size, bound, active };
  }

  async function handle(req, res, body) {
    if (req.method === 'DELETE') { // legacy session termination
      const k = req.headers['mcp-session-id'];
      if (k && sessions.delete(k)) { res.writeHead(204).end(); return; }
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    let payload;
    try { payload = JSON.parse(body || 'null'); } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    // Legacy sessions are lenient: an unknown id (e.g. after a restart) gets a fresh, unbound session.
    const headers = { 'Content-Type': 'application/json' };
    let sessId = req.headers['mcp-session-id'];
    let sess = sessId && sessions.get(sessId);
    if (!sess) {
      sess = { sid: null, seen: Date.now() };
      if (sessId) sessions.set(sessId, sess);
    }
    sess.seen = Date.now();
    const ctx = {
      sess,
      onInitialize(client) {
        sessId = crypto.randomUUID();
        ctx.sess = { sid: null, seen: Date.now(), client };
        sessions.set(sessId, ctx.sess);
        if (!stateless) headers['Mcp-Session-Id'] = sessId;
      },
    };

    const batch = Array.isArray(payload);
    const out = [];
    let status = 200;
    for (const m of batch ? payload : [payload]) {
      const r = await handleOne(m, req, ctx);
      if (r) { out.push(r.body); if (r.http !== 200) status = r.http; }
    }
    if (!out.length) { res.writeHead(202, headers).end(); return; }
    res.writeHead(batch ? 200 : status, headers);
    res.end(JSON.stringify(batch ? out : out[0]));
  }

  handle.stats = stats;
  return handle;
}

module.exports = { makeMcp };
