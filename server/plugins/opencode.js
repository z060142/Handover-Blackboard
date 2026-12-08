// Handover Blackboard wake plugin for OpenCode.
// Installed by the Handover Blackboard admin panel together with its MCP server; removing the server there
// deletes this file too. When the user answers or messages you on a board, the board posts a short reminder
// into the OpenCode session that uses that board, so an idle session picks it up.
// How: every blackboard tool call names its board (args.session_id); this plugin remembers which OpenCode
// session used which board, long-polls the board's /api/wake/listen for those boards, and sends each
// reminder with client.session.promptAsync.
const BOARD = '__BOARD_URL__';

export const HandoverBlackboardWake = async ({ client }) => {
  const boards = new Map(); // board session id -> OpenCode session id
  let polling = false;

  async function poll() {
    if (polling) return;
    polling = true;
    while (boards.size) {
      try {
        const q = [...boards.keys()].map((s) => `sid=${encodeURIComponent(s)}`).join('&');
        const r = await fetch(`${BOARD}/api/wake/listen?${q}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const { events = [] } = await r.json();
        for (const e of events) {
          const id = boards.get(e.session_id);
          if (!id) continue;
          await client.session.promptAsync({ path: { id }, body: { parts: [{ type: 'text', text: e.text }] } }).catch(() => {});
        }
      } catch {
        await new Promise((ok) => setTimeout(ok, 10000)); // board not running: try again later
      }
    }
    polling = false;
  }

  return {
    'tool.execute.before': async (input, output) => {
      const sid = output && output.args && output.args.session_id;
      if (!/blackboard/i.test(input.tool) || typeof sid !== 'string' || !sid) return;
      boards.set(sid, input.sessionID);
      poll();
    },
  };
};
