# Deploying Handover Blackboard to ChatGPT Sites

Instructions for the AI agent that deploys the board (ChatGPT with Sites). The user asked you to read
this file and deploy, or update, their Handover Blackboard site with Sites.

Source: the Handover Blackboard repository, branch or archive the user gave you; this file is
`hosted/sites/DEPLOY.md` in it. Everything the site needs is there; [README.md](README.md) next to this
file describes it. Do not edit any source file. If a step does not work as described here, stop and tell the
user what happened instead of changing code.

1. Get the repository and run, with Node.js 22.13 or later (no npm install needed):
   `node hosted/sites/make-site.mjs <folder>`
   It makes the site's source folder, builds `dist/server/index.js` and runs the tests. All tests must pass.
   If the user already has a Handover Blackboard site made this way, use that site's current source as
   `<folder>`: its `.openai/hosting.json` (with the project id) is kept and everything else is replaced.
   Keep that site's D1 database, R2 bucket, secrets and access exactly as they are, and skip step 2.
2. For a new site:
   - Access: owner only. Never make it public and never invite anyone.
   - A D1 database bound as `DB`, an R2 bucket bound as `BUCKET`, the `mcp` capability; the D1
     migrations in `drizzle/` must be part of the deployment. `.openai/hosting.json` already lists these;
     add the project id the way Sites does.
   - Secret `HB_MCP_TOKEN`: a new random value of at least 32 letters and digits, without "Bearer ".
   - Secret `HB_SITES_AUTHORIZATION`: the site's service access credential that lets a program past the
     owner-only sign-in, including its "Bearer " prefix.
   Set secrets only through the Sites secret settings. Never put them in files, commits, command
   arguments or the chat.
3. Commit the folder as the site's source and deploy it as a new version (the Worker entry is
   `dist/server/index.js`, its metadata `dist/server/wrangler.json`).
4. Check:
   - Signed in as the owner: `/` shows the board (empty at first), `/admin.html` opens, `/agent-setup`
     opens, and its "Get the keys" button returns both keys.
   - Signed out: `/` sends you to sign in, and `/api/boards` answers 401.
   - If your tools can send headers without showing their values: a POST to `/agent-mcp` with the
     JSON-RPC request `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}`
     and the headers `OAI-Sites-Authorization: <HB_SITES_AUTHORIZATION>` and `X-API-Key: <HB_MCP_TOKEN>`
     returns the tools; without `X-API-Key` it answers 401.
5. Tell the user the site address, the deployed version, and the Handover Blackboard version and commit
   from `upstream/SOURCE.txt`. Then tell them to open the site and set up their agents from "Connect
   agents" (a link on the empty board, or Admin → Connection).
