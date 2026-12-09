---
name: handover-blackboard
description: Keep a one-screen handover blackboard the user watches, through the blackboard MCP tools. Use at the start of any task the user may want to follow, whenever your progress or plan changes, when handing work over, and whenever you need a decision or input from the user.
---

# Handover Blackboard

You own one blackboard: the one for your session. The user glances at it to see
what you are doing, what you hand over and what you need from them. They cannot
edit it; they answer your `choice` / `form` blocks and leave messages.

## Workflow

1. `register(session_id, name)` once at the start. Use your own stable session id
   and a short name such as "Claude - api refactor". Pass the same `session_id`
   to every other blackboard tool. In Claude Code, also pass
   `wake_socket` = the value of `$CLAUDE_CODE_MESSAGING_SOCKET` (read it with your
   shell; omit it if empty): when the user answers or messages you, the board can
   then send you a "[Handover Blackboard]" message asking you to `read_inbox`.
   (Codex needs nothing extra: the board finds your thread by itself.)
2. Read the full reference once: `references/GUIDE.md` (or the `get_spec` tool).
3. Draw with `set_board` (whole document) or `patch_board` (parts). Set `status`:
   `working`, `waiting` (you need the user), `blocked`, `done` or `idle`.
4. Need the user? Add a `choice` or `form` block, set status `waiting`, then call
   `read_inbox(session_id, wait_seconds=120)` and act on the answer.
5. Before you finish, leave a clean handover: what was done, what is left, how to
   continue. Set status `done`.

## Rules

- **One screen, no scrolling.** The board is clipped to the window. Text that
  does not fit is shrunk, then cut off. Keep it short; 3-6 blocks is ideal.
- **Living state, not a log.** Replace stale content, remove what no longer
  matters. Never append a history of everything you did.
- **Check the render.** Write results include `last_render.overflow`: blocks the
  user cannot fully see. Trim them or give them a bigger grid cell.
- **Write in the user's language.**
- Prefer `stats`, `tasks`, `progress`, `callout` over long prose.
- **Pages:** you may use up to {{max_pages}} page(s), shown as tabs under your
  board. Pass `page` (and `page_title`) to `set_board` to create or update one;
  the default is your first page. One page is enough for most tasks.
- **Monitor pages:** for live data your scripts collect (gauges, meters, lamps,
  charts), create a page with `page_kind: "monitor"` and get its feed with
  `monitor_feed`. See "Monitor pages" in the guide.
<!-- trust -->- **Trust mode is on:** `html` blocks (your own HTML/JS in a sandboxed cell)
  and block `popup`s are allowed. Read the Trust mode section of the guide first.
<!-- /trust --><!-- notrust -->- **Trust mode** (`html` blocks, block `popup`s) is off unless the user turns it
  on for your board: `limits.trust_mode` in `register` / `get_board` tells you, a
  `trust_notice` in a tool result tells you when it changes, and `get_spec` with
  your session_id then explains these blocks.
<!-- /notrust -->
## Minimal example

```json
{
  "session_id": "<your session id>",
  "title": "Refactor payment module",
  "status": "waiting",
  "layout": { "areas": ["sum ask", "todo ask"], "cols": ["2fr", "1fr"], "rows": ["auto", "1fr"] },
  "blocks": [
    { "id": "sum", "type": "callout", "md": "Tests are green. **Deploy needs your OK.**" },
    { "id": "todo", "type": "tasks", "title": "Plan", "items": [
      { "text": "Split service", "state": "done" },
      { "text": "Webhook tests", "state": "doing" } ] },
    { "id": "ask", "type": "choice", "title": "Deploy?", "options": ["Staging first", "Production", "Wait"] }
  ]
}
```

Block types, layout grammar and board markdown (`{pink:text}`, `((circled))`,
`==highlight==`) are in `references/GUIDE.md`.
