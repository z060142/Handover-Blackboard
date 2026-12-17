// MCP Events (io.modelcontextprotocol/events), webhook delivery only: how dots is woken
// when the user answers on the board. Spec: https://modelcontextprotocol.io/extensions/events/overview
// (Beta, SEP-3415); ChatGPT's profile of it: https://developers.openai.com/plugins/build/mcp-events
// Where the two differ, ChatGPT's wins, because ChatGPT is the client: webhook-id is the event's eventId,
// and a failed callback check answers -32015 (the spec's Beta text numbers it -32027).
// Subscriptions live on their board (b.event_subs), so they are saved with it and survive restarts.
'use strict';

const crypto = require('crypto');
const { archivedError } = require('./ops');

const EVENTS_EXT = 'io.modelcontextprotocol/events';
const USER_INPUT = 'board.user_input';
const DEFAULT_TTL_MS = 24 * 3600 * 1000;
const MAX_TTL_MS = 7 * 24 * 3600 * 1000;
const MIN_TTL_MS = 60 * 1000;
const RETRY_DELAYS = [0, 2000, 8000]; // bounded: a Worker keeps running only briefly after the response

const EVENT_TYPES = [{
  name: USER_INPUT,
  title: 'User answered on the board',
  description: 'Fires when the user answers a question or sends a message on the board of this session. '
    + 'The payload only says that input is waiting: read it with read_inbox(session_id).',
  delivery: ['webhook'],
  inputSchema: {
    type: 'object',
    properties: {
      session_id: { type: 'string', description: 'The session_id you registered the board with.' },
      board_id: { type: 'string', description: 'Only for a shared board you joined: its id. You are then also told when another session changes it.' },
    },
    required: ['session_id'],
    additionalProperties: false,
  },
  payloadSchema: {
    type: 'object',
    properties: {
      session_id: { type: 'string' },
      board_id: { type: 'string' },
      kind: { type: 'string', description: 'What the user did: message, or the type of the block they answered.' },
      pending_user_events: { type: 'integer', description: 'Unread user events waiting in read_inbox.' },
    },
    required: ['session_id', 'kind', 'pending_user_events'],
    additionalProperties: false,
  },
}];

const hex = (n) => crypto.randomBytes(n).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// A Standard Webhooks symmetric secret: whsec_ and the base64 of 24 to 64 bytes.
function secretKey(secret) {
  const m = typeof secret === 'string' && /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret);
  if (!m || m[1].length % 4) return null;
  const key = Buffer.from(m[1], 'base64');
  return key.length >= 24 && key.length <= 64 ? key : null;
}

function sign(secret, id, ts, body) {
  return 'v1,' + crypto.createHmac('sha256', secretKey(secret)).update(`${id}.${ts}.${body}`).digest('base64');
}

// https only, no credentials or fragment, and not an address on this machine or a private network.
// (A Worker cannot reach private networks anyway; this also covers a server that can.)
function callbackProblem(raw) {
  let u;
  try { u = new URL(raw); } catch { return 'delivery.url is not a valid URL'; }
  if (u.protocol !== 'https:') return 'delivery.url must use https';
  if (u.username || u.password || u.hash) return 'delivery.url must not contain credentials or a fragment';
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(h);
  const ipv6 = h.includes(':');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')
    || (ipv4 && (/^(0|10|127)\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)))
    || (ipv6 && (h === '::' || h === '::1' || /^(fc|fd|fe[89ab])/.test(h) || h.startsWith('::ffff:')))) {
    return 'delivery.url must be a public address';
  }
  return null;
}

const errorReason = (e) => (e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout'
  : /certificate|tls|ssl/i.test(String(e && (e.message || (e.cause && e.cause.message)))) ? 'tls_error' : 'connection_refused');
const statusReason = (s) => (s >= 500 ? 'http_5xx' : 'http_4xx');

async function post(fetchFn, sub, id, body) {
  const ts = String(Math.floor(Date.now() / 1000));
  return fetchFn(sub.url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': ts,
      'webhook-signature': sign(sub.secret, id, ts, body),
      'X-MCP-Subscription-Id': sub.id,
    },
    body,
  });
}

// The callback has to echo a fresh challenge before it gets anything (anti-flooding). Returns null or a reason.
async function verify(fetchFn, sub) {
  const challenge = hex(24);
  let res;
  try { res = await post(fetchFn, sub, `msg_verification_${hex(12)}`, JSON.stringify({ type: 'verification', challenge })); } catch (e) { return errorReason(e); }
  if (res.status < 200 || res.status >= 300) return res.status >= 300 && res.status < 400 ? 'challenge_failed' : statusReason(res.status);
  let echoed = '';
  try { echoed = String((await res.json()).challenge || ''); } catch { /* not JSON */ }
  const a = Buffer.from(echoed);
  const b = Buffer.from(challenge);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? null : 'challenge_failed';
}

const live = (s, now = Date.now()) => !s.expires_at || Date.parse(s.expires_at) > now;

// events/list, events/subscribe, events/unsubscribe for makeMcp. RpcError comes from mcp.js.
function makeEventMethods({ store, fetchFn, RpcError }) {
  const invalid = (msg) => new RpcError(-32602, msg);

  function target(params) {
    const p = params || {};
    if (p.name !== USER_INPUT) throw new RpcError(-32023, `Unknown event: ${p.name}`, { kind: 'event' });
    const args = p.arguments || {};
    const extra = Object.keys(args).filter((k) => k !== 'session_id' && k !== 'board_id');
    if (typeof args.session_id !== 'string' || !args.session_id.trim() || extra.length) {
      throw invalid('arguments must be { session_id }, with board_id for a shared board, and nothing else');
    }
    const sid = args.session_id.trim();
    const shared = args.board_id !== undefined;
    const board = store.get(shared ? String(args.board_id).trim() : sid);
    const seat = shared ? store.member(board, sid) : board;
    if (!seat || (!shared && board.shared)) throw invalid(shared ? 'You have not joined this shared board. Call register with board_id first.' : `No board for session "${sid}". Call register(session_id, name) first.`);
    const delivery = p.delivery || {};
    if (delivery.mode !== undefined && delivery.mode !== 'webhook') {
      throw new RpcError(-32026, 'Only webhook delivery is offered', { feature: 'deliveryMode', value: delivery.mode });
    }
    const problem = callbackProblem(delivery.url);
    if (problem) throw invalid(problem);
    // One owner per board host, so the principal is fixed; the key is (principal, url, name, arguments).
    const id = 'sub_' + sha(JSON.stringify(['owner', delivery.url, p.name, { session_id: sid, ...(shared ? { board_id: board.session_id } : {}) }])).slice(0, 24);
    return { board, seat, delivery, id };
  }

  function grant(ttlMs) {
    if (ttlMs === undefined) return DEFAULT_TTL_MS;
    if (ttlMs === null) return MAX_TTL_MS; // no expiry is not offered: a finite grant instead
    if (typeof ttlMs !== 'number' || !(ttlMs > 0)) throw invalid('ttlMs must be a positive number or null');
    return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, ttlMs));
  }

  async function subscribe(params) {
    const { board, seat, delivery, id } = target(params);
    if (!secretKey(delivery.secret)) throw invalid('delivery.secret must be whsec_ followed by the base64 of 24 to 64 bytes');
    const ttl = grant(params.ttlMs);
    const subs = (seat.event_subs || []).filter((s) => live(s));
    let sub = subs.find((s) => s.id === id);
    if (!sub) {
      if (board.archived) throw invalid(archivedError(board).message); // a refresh is still taken: the board may be reopened
      sub = { id, name: USER_INPUT, url: delivery.url, secret: delivery.secret };
      const reason = await verify(fetchFn, sub);
      if (reason) throw new RpcError(-32015, 'CallbackEndpointError', { reason });
      sub.created_at = new Date().toISOString();
      subs.push(sub);
    }
    sub.secret = delivery.secret; // a refresh may rotate it
    sub.expires_at = new Date(Date.now() + ttl).toISOString();
    seat.event_subs = subs;
    store.save(board.session_id);
    return { id, refreshBefore: sub.expires_at, cursor: null, truncated: false };
  }

  function unsubscribe(params) {
    const { board, seat, id } = target(params);
    const before = (seat.event_subs || []).length;
    seat.event_subs = (seat.event_subs || []).filter((s) => s.id !== id && live(s));
    if (seat.event_subs.length !== before) store.save(board.session_id);
    return {}; // idempotent, as ChatGPT asks
  }

  return {
    list: () => ({ events: EVENT_TYPES }),
    subscribe,
    unsubscribe,
  };
}

// Send one event to every live subscription of a seat (a session's own board, or its place on a shared
// one; pending: what it has not read), with bounded retries.
// The payload is minimal and carries no instructions; the agent reads the input with read_inbox.
function notify(board, seat, ev, pending, fetchFn) {
  const subs = (seat.event_subs || []).filter((s) => live(s));
  const data = { session_id: seat.session_id, ...(board.shared ? { board_id: board.session_id } : {}), kind: String(ev.kind), pending_user_events: pending };
  return Promise.all(subs.map(async (sub) => {
    const eventId = 'evt_' + sha(`${sub.id}:${ev.seq}:${ev.at}`).slice(0, 32);
    const body = JSON.stringify({ eventId, name: USER_INPUT, timestamp: ev.at, data, cursor: null });
    for (const delay of RETRY_DELAYS) {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      try {
        const res = await post(fetchFn, sub, eventId, body);
        if (res.status >= 200 && res.status < 300) return true;
        if (res.status === 410 || res.status === 413) return false;
      } catch { /* retry */ }
    }
    return false;
  }));
}

// ---------- routine webhooks (Grok Bot) ----------
// A Grok Bot routine with a webhook trigger starts a run on POST <url> with Authorization: Bearer <key>
// and an optional JSON body, which the Bot gets with the routine's instruction; 200 means a run started.
// https://docs.grok.com/grok-bot/routine-triggers#webhooks
// cfg: { url, key, boards: [session_id] } from the "Connect agents" page.
function routineProblem(url, key) {
  const problem = callbackProblem(url);
  if (problem) return 'bad_url';
  if (typeof key !== 'string' || !/^\S{8,512}$/.test(key)) return 'bad_key';
  return null;
}

async function postRoutine(fetchFn, cfg, payload) {
  try {
    const res = await fetchFn(cfg.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify(payload),
    });
    return { status: res.status };
  } catch (e) {
    return { status: 0, reason: errorReason(e) };
  }
}

// Wake the routine for user input on one of its boards. Retried only when no run could have started
// (no answer, or a server error); a refused request (wrong key, paused, over the hourly limit) is not.
async function wakeRoutine(cfg, board, ev, fetchFn) {
  if (!cfg || !cfg.url || !(cfg.boards || []).includes(board.session_id)) return false;
  const payload = { event: USER_INPUT, session_id: board.session_id, kind: String(ev.kind), pending_user_events: board.inbox.filter((e) => !e.read_at).length };
  for (const delay of RETRY_DELAYS) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const { status } = await postRoutine(fetchFn, cfg, payload);
    if (status >= 200 && status < 300) return true;
    if (status && status < 500) return false;
  }
  return false;
}

module.exports = { EVENTS_EXT, USER_INPUT, makeEventMethods, notify, sign, secretKey, routineProblem, postRoutine, wakeRoutine };
