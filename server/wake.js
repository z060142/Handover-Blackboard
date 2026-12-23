'use strict';
// Wakes a Claude Code agent when the user acts on its board, through the session's inbox socket.
// Docs: https://code.claude.com/docs/en/cross-session-messaging (inbox socket, auth line, inbound controls).
// The agent passes its CLAUDE_CODE_MESSAGING_SOCKET at register. We only connect to a socket that a live
// Claude Code session lists in its record (~/.claude/sessions/<pid>.json, field messagingSocketPath), and
// authenticate as an ordinary peer with the key that session publishes for peers (<pid>.<hash>.key, peerToken),
// so the user's own inbound setting (accept / hold / refuse) still applies.
// The message line ({type:"user", message:{role, content}}) is the shape the Claude Code CLI's own recipe uses.
// Codex: the board keeps the thread id Codex sends in MCP _meta.threadId and runs the documented
// `codex queue --thread <id> --message <text>` (https://developers.openai.com/codex/cli/reference).
// Codex starts the queued message as a new turn in whichever Codex process has that thread open,
// once the thread is idle, under that session's own approval settings.
// OpenCode and Pi: the board's own plugin, installed with the MCP entry (server/plugins), notes the board
// session ids its session passes to blackboard tools and long-polls GET /api/wake/listen for them; it then
// sends the reminder into its own session (OpenCode session.promptAsync, Pi sendUserMessage).
// At most one wake per board until the agent reads its inbox; everything in between waits in the inbox.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');

function sessionDirs() {
  const dirs = [];
  if (process.env.CLAUDE_CONFIG_DIR) dirs.push(path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions'));
  dirs.push(path.join(process.env.BLACKBOARD_HOME_OVERRIDE || os.homedir(), '.claude', 'sessions'));
  return [...new Set(dirs)];
}

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }

// The peer key of the live session that owns this socket, or null.
// Without a socket, the session whose record names this board's session id (its sessionId, or the
// bridgeSessionId of a session opened from claude.ai), so agents that never passed wake_socket, or
// registered before the board could keep it, are still found.
// A resumed session can leave several records with the same id: the most recently updated one wins.
function findPeer(socket, sessionId) {
  let best = null;
  for (const dir of sessionDirs()) {
    let files;
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      const m = f.match(/^(\d+)\.json$/);
      if (!m) continue;
      const rec = readJson(path.join(dir, f));
      if (!rec || !rec.messagingSocketPath) continue;
      if (socket ? rec.messagingSocketPath !== socket : (rec.sessionId !== sessionId && rec.bridgeSessionId !== sessionId)) continue;
      const keyFile = files.find((k) => new RegExp(`^${m[1]}\\.[0-9a-f]{64}\\.key$`).test(k));
      const key = keyFile && readJson(path.join(dir, keyFile));
      if (!key || !/^[0-9a-f]{32}$/.test(key.peerToken || '')) continue;
      const at = Number(rec.updatedAt) || 0;
      if (!best || at > best.at) best = { socket: rec.messagingSocketPath, token: key.peerToken, at };
    }
  }
  return best;
}

function send(peer, text) {
  return new Promise((resolve) => {
    const c = net.connect(peer.socket, () => {
      c.end(`${JSON.stringify({ type: 'auth', token: peer.token })}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
    });
    const done = (ok) => { clearTimeout(t); c.destroy(); resolve(ok); };
    const t = setTimeout(() => done(false), 5000);
    c.on('close', () => done(true));
    c.on('error', () => done(false));
  });
}

// The codex binary itself: execFile cannot run the npm .cmd wrapper on Windows without a shell.
function findCodex() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform !== 'win32') return dirs.map((d) => path.join(d, 'codex')).find((p) => fs.existsSync(p)) || null;
  for (const d of dirs) {
    const exe = path.join(d, 'codex.exe');
    if (fs.existsSync(exe)) return exe;
    // npm install -g @openai/codex: <prefix>\codex.cmd -> node_modules\@openai\codex\...\vendor\<triple>\bin\codex.exe
    const pkg = path.join(d, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${process.arch}`, 'vendor');
    let triples = [];
    try { triples = fs.readdirSync(pkg); } catch { continue; }
    for (const t of triples) {
      const p = path.join(pkg, t, 'bin', 'codex.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function queueCodex(thread, text) {
  const exe = findCodex();
  if (!exe) return Promise.resolve('codex not found on PATH');
  return new Promise((resolve) => {
    execFile(exe, ['queue', '--thread', thread, '--message', text], { timeout: 30000, windowsHide: true }, (err, _out, errOut) => {
      resolve(err ? (String(errOut || '').trim().split('\n').pop() || err.message) : null);
    });
  });
}

function makeWaker(store, log = () => {}) {
  const pending = new Map(); // session id + board -> when it was woken, until it reads its inbox
  const REWAKE_MS = 5 * 60 * 1000; // a wake the agent never acted on stops blocking the next one after this
  const LISTEN_MS = 25 * 1000; // how long one listen request waits
  const SEEN_MS = 90 * 1000; // a plugin that listened for a board this recently gets its wakes
  const seen = new Map(); // board session id -> when a plugin last listened for it
  const mail = new Map(); // board session id -> reminders not yet picked up by its plugin
  const waiting = new Set(); // open listen requests: { sids, wake }

  const key = (b, seat) => `${seat.session_id}\n${b.session_id}`;

  // A reminder arrives as if the user typed it, so a name or title another session chose must stay a short
  // quoted word in it: no line breaks, quotes or control characters.
  const plain = (s) => String(s || '').replace(/[\p{C}\p{Z}"`“”「」\[\]]+/gu, ' ').trim().slice(0, 60);

  function describe(b, seat, ev) {
    if (b.shared) {
      const m = ev.by && store.member(b, ev.by);
      const mention = ev.to && ev.to.includes(seat.session_id);
      const what = ev.kind === 'update' ? `${m ? `Session "${plain(m.name)}"` : 'The user'} ${mention ? 'mentioned you in a message on' : 'changed'} the shared board "${b.name}"`
        : ev.kind === 'message' ? `The user ${mention ? 'mentioned you in a message' : 'left a message'} on the shared board "${b.name}"`
          : `The user answered "${plain(ev.block_title || ev.block_id)}" on the shared board "${b.name}"`;
      return `[Handover Blackboard] ${what}. Call read_inbox with session_id "${seat.session_id}" and board_id "${b.session_id}" to see it.`;
    }
    const where = ev.kind === 'message' ? 'sent you a message'
      : `answered "${ev.block_title || ev.block_id}"${b.pages.length > 1 ? ` on page "${ev.page}"` : ''}`;
    return `[Handover Blackboard] The user ${where} on your board "${b.name}". `
      + `Call read_inbox with session_id "${b.session_id}" to read it, then update the board.`;
  }

  // ev: the inbox event just pushed. wake: whether this kind of event may wake the agent.
  // On a shared board every session that joined is woken, except the one that made the change
  // (and for a message that mentions sessions, only those: store.wakes).
  async function notify(b, ev, wake) {
    if (!wake || !store.settings.wake_agents) return;
    await Promise.all(store.seats(b).filter((s) => store.wakes(b, s, ev)).map((s) => notifySeat(b, s, ev)));
  }

  async function notifySeat(b, seat, ev) {
    const k = key(b, seat);
    const sid = seat.session_id;
    // An agent waiting in an MCP task (wait_for_user) gets the input through the task: no second wake.
    if (seat.wait_task && seat.wait_task.status === 'working') return;
    if (Date.now() - (pending.get(k) || 0) < REWAKE_MS) return;
    if (Date.now() - (seen.get(sid) || 0) < SEEN_MS) {
      pending.set(k, Date.now());
      mail.set(sid, [...(mail.get(sid) || []), describe(b, seat, ev)]);
      for (const w of waiting) if (w.sids.includes(sid)) w.wake();
      return;
    }
    const peer = (seat.wake_socket && findPeer(seat.wake_socket)) || findPeer(null, sid);
    if (!peer && seat.codex_thread) {
      pending.set(k, Date.now());
      const err = await queueCodex(seat.codex_thread, describe(b, seat, ev));
      if (err) { pending.delete(k); log(`[wake] ${b.name}: codex queue failed: ${err}`); }
      return;
    }
    if (!peer) return log(`[wake] ${b.name}: no live Claude Code session for this board`);
    pending.set(k, Date.now());
    const ok = await send(peer, describe(b, seat, ev));
    if (!ok) { pending.delete(k); log(`[wake] ${b.name}: could not reach the session`); }
  }

  function cleared(boardId, sid) { pending.delete(`${sid}\n${boardId}`); }

  function take(sids) {
    const events = [];
    for (const sid of sids) {
      for (const text of mail.get(sid) || []) events.push({ session_id: sid, text });
      mail.delete(sid);
    }
    return events;
  }

  // A plugin's long poll: the reminders for these boards, as soon as there are any, or [] after LISTEN_MS.
  // onClose: lets the caller drop the request when the plugin goes away, so no reminder is lost to it.
  function listen(sids, onClose) {
    for (const sid of sids) seen.set(sid, Date.now());
    const now = take(sids);
    if (now.length) return Promise.resolve(now);
    return new Promise((resolve) => {
      const w = { sids, wake: () => finish(take(sids)) };
      const t = setTimeout(() => finish([]), LISTEN_MS);
      function finish(events) {
        clearTimeout(t);
        waiting.delete(w);
        for (const sid of sids) seen.set(sid, Date.now());
        resolve(events);
      }
      waiting.add(w);
      onClose(() => { clearTimeout(t); waiting.delete(w); });
    });
  }

  // A live Claude Code session for this board: it is woken through its socket, so the local server
  // does not answer its wait_for_user with an MCP task.
  const hasPeer = (seat) => !!((seat.wake_socket && findPeer(seat.wake_socket)) || findPeer(null, seat.session_id));

  return { notify, cleared, listen, hasPeer };
}

module.exports = { makeWaker };
