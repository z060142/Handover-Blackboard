// Handover Blackboard wake plugin for OpenCode (v1 and v2 share this file: both load ~/.config/opencode/plugins).
// Installed by the Handover Blackboard admin panel together with its MCP server; removing the server there
// deletes this file too. When the user answers or messages you on a board, the board posts a short reminder
// into the OpenCode session that uses that board, so an idle session picks it up.
// How: every blackboard tool call names its board (session_id); this plugin remembers which OpenCode
// session used which board, long-polls the board's /api/wake/listen for those boards, and sends each
// reminder into that session.
// Entry points (https://opencode.ai/docs/build/plugins/migrate-v1/): V2 calls the default export's setup();
// V1 from 1.18.29 calls its server(); older V1 releases call exported functions (HandoverBlackboardWake).
// A V1 that runs both only polls twice: the board hands each reminder to one poll.
const BOARD = '__BOARD_URL__';

function watcher(deliver) {
  const boards = new Map(); // board session id -> OpenCode session id
  let polling = false;
  let stopped = false;

  async function poll() {
    if (polling) return;
    polling = true;
    while (boards.size && !stopped) {
      try {
        const q = [...boards.keys()].map((s) => `sid=${encodeURIComponent(s)}`).join('&');
        const r = await fetch(`${BOARD}/api/wake/listen?${q}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const { events = [] } = await r.json();
        for (const e of events) {
          const id = boards.get(e.session_id);
          if (id) await Promise.resolve(deliver(id, e.text)).catch(() => {});
        }
      } catch {
        await new Promise((ok) => setTimeout(ok, 10000)); // board not running: try again later
      }
    }
    polling = false;
  }

  return {
    saw(tool, args, sessionID) {
      const sid = args && args.session_id;
      if (!/blackboard/i.test(tool) || typeof sid !== 'string' || !sid || !sessionID) return;
      boards.set(sid, sessionID);
      poll();
    },
    stop() { stopped = true; boards.clear(); },
  };
}

// V1: hooks object; tool.execute.before gets { tool, sessionID } and { args }.
async function v1({ client }) {
  const w = watcher((id, text) => client.session.promptAsync({ path: { id }, body: { parts: [{ type: 'text', text }] } }));
  return {
    'tool.execute.before': async (input, output) => w.saw(input.tool, output && output.args, input.sessionID),
  };
}

export const HandoverBlackboardWake = v1;

export default {
  id: 'handover-blackboard-wake',
  // V2: ctx.tool.hook("execute.before") gets { tool, sessionID, input }; session.prompt queues while busy.
  async setup(ctx) {
    const w = watcher((sessionID, text) => ctx.session.prompt({ sessionID, text, delivery: 'queue' }));
    await ctx.tool.hook('execute.before', (e) => w.saw(e.tool, e.input, e.sessionID));
    return () => w.stop();
  },
  server: v1,
};
