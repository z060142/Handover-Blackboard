// Handover Blackboard wake extension for Pi.
// Installed by the Handover Blackboard admin panel together with its MCP server; removing the server there
// deletes this file too. When the user answers or messages you on a board, the board posts a short reminder
// into this Pi session, so an idle session picks it up.
// How: every blackboard tool call (mcp__blackboard__*, or the mcp__blackboard proxy) names its board; this extension
// remembers those boards, long-polls the board's /api/wake/listen for them, and sends each reminder with
// pi.sendUserMessage (queued as a follow-up when the agent is busy).
const BOARD = '__BOARD_URL__';

export default function (pi) {
  const boards = new Set(); // board session ids this session used
  let polling = false;
  let abort = null;

  async function poll() {
    if (polling) return;
    polling = true;
    while (boards.size) {
      abort = new AbortController();
      try {
        const q = [...boards].map((s) => `sid=${encodeURIComponent(s)}`).join('&');
        const r = await fetch(`${BOARD}/api/wake/listen?${q}`, { signal: abort.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const { events = [] } = await r.json();
        for (const e of events) if (boards.has(e.session_id)) pi.sendUserMessage(e.text, { deliverAs: 'followUp' });
      } catch {
        if (!boards.size) break;
        await new Promise((ok) => setTimeout(ok, 10000)); // board not running: try again later
      }
    }
    polling = false;
  }

  pi.on('tool_call', async (event) => {
    // Direct tools (mcp__blackboard__register) carry the board in input; Pi's proxy tool (mcp__blackboard) in input.args.
    const input = event.input || {};
    const sid = input.session_id || (input.args && input.args.session_id);
    if (!/blackboard/i.test(event.toolName) || typeof sid !== 'string' || !sid) return;
    boards.add(sid);
    poll();
  });

  // A new, resumed or forked conversation is not the one that used these boards.
  pi.on('session_shutdown', async () => {
    boards.clear();
    if (abort) abort.abort();
  });
}
