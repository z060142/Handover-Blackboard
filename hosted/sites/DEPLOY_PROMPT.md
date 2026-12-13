# Deploy prompt for ChatGPT Sites

Paste the text below into ChatGPT (with Sites available). It deploys the board as a private site, or
updates a site deployed this way before. If you deploy from a fork, change the repository address.
When it is done, open the site, press "Connect agents" on the bottom bar and set up your agents there.

---

Deploy Handover Blackboard as a private ChatGPT Sites site.

Source: https://github.com/z060142/Handover-Blackboard (branch main). Everything the site needs is in
that repository; `hosted/sites/README.md` there describes it. Do not edit any source file. If a step does
not work as described here, stop and tell me what happened instead of changing code.

1. Get the repository and run, with Node.js 22.13 or later (no npm install needed):
   `node hosted/sites/make-site.mjs <folder>`
   It makes the site's source folder, builds `dist/server/index.js` and runs the tests. All tests must pass.
   If I already have a Handover Blackboard site made this way, use that site's current source as `<folder>`:
   its `.openai/hosting.json` (with the project id) is kept and everything else is replaced. Keep that
   site's D1 database, R2 bucket, secrets and access exactly as they are, and skip step 2.
2. For a new site:
   - Access: owner only. Never make it public and never invite anyone.
   - A D1 database bound as `DB`, an R2 bucket bound as `BUCKET`, the `mcp` capability; the D1
     migrations in `drizzle/` must be part of the deployment. `.openai/hosting.json` already lists these;
     add the project id the way Sites does.
   - Secret `HB_MCP_TOKEN`: a new random value of at least 32 letters and digits, without "Bearer ".
   - Secret `HB_SITES_AUTHORIZATION`: the site's service access credential that lets a program past the
     owner-only sign-in, including its "Bearer " prefix.
   Set secrets only through the Sites secret settings. Never put them in files, commits, command
   arguments or this chat.
3. Commit the folder as the site's source and deploy it as a new version (the Worker entry is
   `dist/server/index.js`, its metadata `dist/server/wrangler.json`).
4. Check:
   - Signed in as me: `/` shows the board (empty at first), `/admin.html` opens, `/agent-setup` shows a
     QR code, and its "Get the keys" button returns both keys.
   - Signed out: `/` sends me to sign in, and `/api/boards` answers 401.
   - If your tools can send headers without showing their values: a POST to `/agent-mcp` with the
     JSON-RPC request `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}`
     and the headers `OAI-Sites-Authorization: <HB_SITES_AUTHORIZATION>` and `X-API-Key: <HB_MCP_TOKEN>`
     returns the tools; without `X-API-Key` it answers 401.
5. Report the site address, the deployed version, and the Handover Blackboard version and commit from
   `upstream/SOURCE.txt`.
