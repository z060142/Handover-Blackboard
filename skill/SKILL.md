---
name: handover-blackboard
description: Keep a one-screen handover blackboard the user watches, through the blackboard MCP tools. Use at the start of any task the user may want to follow, whenever your progress or plan changes, when handing work over, and whenever you need a decision or input from the user.
---

# Handover Blackboard

You own exactly one blackboard: the one for your session. The user glances at it to see
what you are doing, what you hand over and what you need from them. They cannot
edit it; they answer your `choice` / `form` blocks and leave messages.

This file is enough for a usual board. The references below hold the details;
read one only when you need it.

## Workflow

1. `register(session_id, name)` once at the start. Use your own stable session id
   and a short name such as "Claude - api refactor". Pass the same `session_id`
   to every other blackboard tool. In Claude Code, also pass
   `wake_socket` = the value of `$CLAUDE_CODE_MESSAGING_SOCKET` (read it with your
   shell; omit it if empty): when the user answers or messages you, the board can
   then send you a "[Handover Blackboard]" message asking you to `read_inbox`.
   (Codex needs nothing extra: the board finds your thread by itself.)
2. Draw the board with `set_board` (the whole document). Set `status`:
   `working`, `waiting` (you need the user), `blocked`, `done` or `idle`.
3. Update when something the user would want to know changes: a step finished,
   the plan changed, you hit a problem, you need them. Not after every tool call.
   Use `patch_board` to change a few blocks; `set_board` again when the board's
   shape changes.
4. Need the user? See "Asking the user" below.
5. Before you finish, leave a clean handover (see below) and set status `done`.

## Rules

- **One session, one board.** Never register a second `session_id`, not even for a
  test or another subject: use pages. If you have no session id of your own, make
  one up once and keep it. Subagents do not register; they report to you.
- **Archived means stop.** When the user archives your board, every call says so:
  stop updating and waiting. Only when they ask you to continue, or you have new
  work to show them, `register` again with the same `session_id`.
- **One screen, no scrolling.** The board is clipped to the window. Text that
  does not fit is shrunk, then cut off. Keep it short; 3-6 blocks is ideal.
- **Living state, not a log.** Replace stale content, remove what no longer
  matters. Never append a history of everything you did.
- **Check the render.** Write results include `last_render.overflow`: blocks the
  user cannot fully see. Trim them or give them a bigger grid cell.
- **Write in the user's language.**
- **Long text goes in `entries`**, not on the board: the board shows short
  titles, the user opens each one in a window that scrolls.
- **Pages:** you may use up to {{max_pages}} page(s), shown as tabs under your
  board. Pass `page` (and `page_title`) to `set_board` to create or update one;
  the default is your first page. One page is enough for most tasks.
<!-- trust -->- **Trust mode is on:** `html` blocks (your own HTML/JS in a sandboxed cell)
  and block `popup`s are allowed. Read `references/trust.md` before using them.
<!-- /trust --><!-- notrust -->- **Trust mode** (`html` blocks, block `popup`s) is off unless the user turns it
  on for your board: `limits.trust_mode` in `register` / `get_board` tells you, a
  `trust_notice` in a tool result tells you when it changes, and
  `get_spec(session_id, topic: "trust")` then explains these blocks.
<!-- /notrust -->
- **Shared boards** are made by the user. Only when they give you an id
  ("shared-..."), `register` with it as `board_id` and your own `session_id`, and
  read `references/shared.md` first. Other sessions draw there too.

## Which block for what

| To show | Use |
|---|---|
| The one thing to know now, a result, a warning | `callout` (`md`; `tone` colours it) |
| A few numbers | `stats` (`items: [{label, value}]`) |
| How far along | `progress` (`items: [{label, value, max?}]`) |
| The plan, steps and their state | `tasks` (`items: [{text, state: todo\|doing\|done\|blocked\|skipped}]`) |
| What happened when | `timeline` |
| Short notes | `text` (`md`, board markdown) |
| Rows and columns, key/value pairs | `table`, `kv` |
| Reports, findings, drafts, full error texts | `entries` (titles that open into a window that scrolls) |
| Steps and decisions, a process | `flow` (flowchart, laid out for you) |
| Ideas or a structure around one topic | `mindmap` (from an indented outline) |
| Links, code, pictures | `links`, `code`, `image`, `svg` |
| A question for the user | `choice` (options), `form` (fields) |
<!-- secrets -->| An API key or token from the user (never a `form`) | `secret` (you never see the key; see "Keys and tokens" in `references/blocks.md`) |
<!-- /secrets -->| The message thread with the user | `thread` |
| Live values your scripts collect, logs | a monitor page: see `references/monitor.md` |

The fields of each type are in `references/blocks.md`; read it the first time you
use a type you do not know.

## Asking the user

1. Add a `choice` or `form` block saying exactly what you need, and set status
   `waiting`.
2. Call `wait_for_user(session_id)`. If your client supports MCP tasks, it
   returns at once as a background task: go on with work that does not depend on
   the answer, or simply end your turn; the user's input reaches you when they
   act and starts you again, even after hours idle. Otherwise it waits (up to `wait_seconds`, default 300) and returns
   as soon as the user answers; if it returns no events, the wait ran out (some
   hosts end it sooner): keep status `waiting`, carry on, and call it again later.
3. While you work, write results carry `pending_user_events` when the user has
   sent something: call `read_inbox` then. (`read_inbox` reads without waiting.)
4. Act on the answer, then update the board so the user sees it was received
   (remove or change the question, status back to `working`).
5. Still need the user (a new question, or you are done for now but expect more)?
   Call `wait_for_user` again before you stop: only a waiting call can wake you.

The user may also message you without being asked: answer with `reply(text)` or
by updating the board.

## Handover

When you stop, the board is what the next person (or agent) starts from. Leave:
what was done, what is left, and how to continue (commands, files, decisions
still open). Set status `done`, or `blocked` if something stops the work.

```json
{
  "session_id": "<your session id>",
  "title": "Refactor payment module",
  "status": "done",
  "layout": { "areas": ["sum sum", "done next"], "rows": ["auto", "1fr"] },
  "blocks": [
    { "id": "sum", "type": "callout", "tone": "green", "md": "Refactor merged; all 214 tests pass." },
    { "id": "done", "type": "tasks", "title": "Done", "items": [
      { "text": "Split PaymentService", "state": "done" },
      { "text": "Webhook tests", "state": "done" } ] },
    { "id": "next", "type": "text", "title": "To continue", "md": "- Remove `LegacyGateway` after the 1 May release\n- Run `npm run e2e` before deploying" }
  ]
}
```

## Minimal example (asking)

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

## References (read only when needed)

- `references/blocks.md`: the fields of every block type, the fields all blocks
  share, board markdown (`{pink:text}`, `((circled))`, `==highlight==`).
- `references/layout.md`: the document, the grid layout (`areas`, `cols`,
  `rows`), pages, layout tips. Read it to go beyond the automatic grid.
- `references/monitor.md`: monitor pages, whose gauges, charts and logs your
  scripts update live. Read it only when you make one.
<!-- trust -->- `references/trust.md`: `html` blocks and `popup`s.
<!-- /trust -->
Without skill support, `get_spec` returns the same parts: pass `topic`
(`blocks`, `layout`, `monitor`<!-- trust -->, `trust`<!-- /trust -->), or nothing for all of it.
