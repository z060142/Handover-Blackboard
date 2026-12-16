# Handover Blackboard on ChatGPT Sites

The blackboard as a private website on ChatGPT Sites, for using it from the cloud instead of your
own computer. Only the site's owner can open it (signed in with ChatGPT). Boards are stored in the
site's D1 database and images in its R2 storage. The browser checks for changes every few seconds.

To deploy it, give ChatGPT this repository (its address, a branch or a zip) and ask:

> Read hosted/sites/DEPLOY.md in this Handover Blackboard source and deploy it for me with @Sites.

[DEPLOY.md](DEPLOY.md) has the steps it follows; the same request updates a site deployed this way.

## How it is made

`node hosted/sites/make-site.mjs [folder]` (in the Handover Blackboard repository, Node.js 22.13+, no
npm install) makes the site's source folder, default `hosted/sites/site/`:

| Path | What |
|---|---|
| `upstream/` | a copy of the board's own files: `server/`, `public/`, `skill/`, `AGENT_GUIDE.md`, `package.json`, `LICENSE`; `SOURCE.txt` names the version and commit |
| `worker/` | the Worker: request handling, sign-in, agent keys (`index.mjs`); boards in D1, images in R2 (`state.mjs`) |
| `web/` | the "Connect agents" page: address, keys, and a card per agent with how it connects and is woken |
| `scripts/build.mjs` | builds `dist/server/index.js`, one file with all of the above |
| `tests/` | `npm test`, with stand-ins for D1 and R2 |
| `drizzle/` | the D1 tables |
| `.openai/hosting.json` | the site's resources (D1 `DB`, R2 `BUCKET`, MCP); Sites adds the project id |

Run on an existing site folder, it updates everything except `.openai/hosting.json`, so the site
keeps its project id. Then it builds and tests.

The board's server modules run unchanged: `routes.js`, `store.js`, `ops.js`, `mcp.js` and the rest are
loaded as they are, and the Worker passes in what differs here (see `features` in `worker/index.mjs`):
the pages poll instead of keeping a live stream, MCP keeps no sessions, only Claude chats (MCP tasks) and dots (MCP Events) can be woken,
images are uploaded as base64 instead of read from a path, and there is no log or integrations tab.

## Settings of the site

| Name | What |
|---|---|
| D1 database `DB`, R2 bucket `BUCKET` | where boards and images live |
| secret `HB_MCP_TOKEN` | the agents' key for `/agent-mcp`: random, at least 32 characters, no `Bearer ` |
| secret `HB_SITES_AUTHORIZATION` | the site's service access credential that lets an agent past the owner-only sign-in, with its `Bearer ` prefix |
| access | owner only |

## Addresses

| Path | What |
|---|---|
| `/` | the board (owner) |
| `/admin.html` | the admin panel (owner) |
| `/agent-setup` | "Connect agents": address, keys, a card per agent (Claude, ChatGPT and dots, Grok Bot, Muse App, others), the dots subscriptions and the Grok Bot routine (owner) |
| `/mcp` | MCP for the site's own ChatGPT plugin (Sites sign-in) |
| `/agent-mcp` | MCP for any agent or app that can add headers to a remote MCP server: header `OAI-Sites-Authorization` (`HB_SITES_AUTHORIZATION`) plus the agent key as `Authorization: Bearer <HB_MCP_TOKEN>` or `X-API-Key: <HB_MCP_TOKEN>` |
| `/api/feed/<id>` | monitor feeds; scripts push with the feed token |

Some apps only send standard header names (Claude's custom connectors, for one), so the agent key
can also come as `X-API-Key`. A wrong `Authorization` header is refused even when `X-API-Key` is right.

## Not available here

- Waking a waiting agent by its local socket, `codex queue` or the OpenCode / Pi plugins. Claude chats
  are woken through `wait_for_user`, which answers a client that declares MCP tasks with a task that
  completes when the user acts. dots is woken through MCP Events: it subscribes to the `board.user_input` event with a webhook, and the board
  sends a signed event when the user answers or sends a message. ChatGPT, ChatGPT Desktop (with its
  Codex), Claude Duet and the other Claude environments are not woken: they read the inbox when the user
  comes back to their conversation, and `read_inbox` and `wait_for_user` wait at most 20 seconds per
  call. Grok Bot can be
  woken through a routine with a webhook trigger (not yet tested), whose URL and key the owner saves on the "Connect agents" page (kept in `/data/cloud.json` in
  D1, never shown again).
- Attaching an image by its path on your computer: use `data_base64` and `filename`.
- The log and integrations tabs of the admin panel, and the HTTP API for agents (`/api/agent/*`).
