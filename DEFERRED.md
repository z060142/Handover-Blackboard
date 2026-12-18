# Deferred decisions

Ideas we discussed, designed and deliberately left out. Each entry says why it was dropped and how it
would be built, so picking it up later does not mean discussing it again.

Security stance since 1.3: **agents trust each other, but no agent can act as the user.**
Agents are all started by the user; one agent changing another's board is messy, not dangerous
(heavy multi-agent users even rely on it). What must hold is that only the user answers questions,
turns on trust mode and uses the admin panel. That is what the 1.3 UI token protects.

---

## Accepted gaps (known, on purpose)

| Gap | Why it is accepted |
|---|---|
| Any agent can write another agent's board over MCP by passing that board's `session_id` (the list is readable at `GET /api/boards`) | Agent-to-agent; follows from the stance above. The guide forbids it. |
| An agent on this computer can read a shared board's id from `GET /api/boards` and join without being given it | Same stance. It shows up in the board's member list; the guide says to join only with an id from the user. |
| A key given on a secret card can be read by a local agent set on it: it can ask `/api/secret/use` itself, or have hb-run start a command that prints the key in a changed form (reversed, split) | Same user account; the card stops keys reaching an agent by accident (forms, logs, plain output), not on purpose. The key is never saved, and the card shows how often it was used. |
| Agents with a shell can edit the data files directly | A deliberate violation, not an accident. The user also edits these files by hand. |
| The CSP of agent HTML allows `https:` images and styles, so text typed into agent HTML can leave through an image URL | Agent HTML needs trust mode, which only the user turns on; the agent has network access anyway. |
| A board may show an image from another local port (`http://127.0.0.1:<port>/...`), so a local server learns when the board is being viewed | The user's key is never sent there (it travels in a header, not a cookie). A CSP limiting the viewer's images to its own origin and `https:` would close this; not worth the risk of breaking agent images for now. |
| Against a malicious local process there is no real boundary | Same OS user. Every layer here stops shortcuts, not attackers. |

---

## 1. Client token per agent installation

**Dropped because:** every existing MCP config would need rewriting, every running agent a restart,
and it protects agent-to-agent, which we accept.

**Design:**
- The install button in 「Agent 整合」 writes an `Authorization: Bearer <client-token>` header into
  each agent's MCP config, one token per agent; the wake plugins carry the same token.
- The admin panel lists each token: agent, created, last used, boards it made; revoke button.
- Permissions hang on the token as a ceiling (trust mode / Monitor / cross-board / REST direct);
  a board feature works only if both the token and the board allow it.
- Connections without a token: a setting "allow unauthenticated connections".
- Upgrade path: first launch after the upgrade shows "N agent configs need updating" with one
  update-all button (reuses the existing "outdated" check); configs not updated yet keep working
  but are labelled "unauthenticated" until the user turns that off.
- Before building: confirm from each agent's official docs how its config sets HTTP headers.

## 2. Session key per board

**Dropped because:** without item 1 it adds nothing; anyone who knows a `session_id` could
re-register and get the key.

**Design:** `register` returns a random key that every other tool must carry. An agent that lost it
(context compaction) re-registers; the same client token + same `session_id` gets a fresh key,
another client token does not.

## 3. REST agent API off by default

**Dropped because:** it only matters together with item 1.

**Design:** `/api/agent/*` refused unless the user enables "allow direct REST" in the admin panel
(or per client token). Monitor feeds (`/api/feed/*`) are separate and stay on.

## 4. Packed data format

**Dropped because:** the source is open, so packing stops only casual `sed`/Edit on the JSON, and the
user edits the files by hand often.

**Design:**
- Boards stored packed (e.g. gzip with a header) instead of plain JSON.
- In the admin panel, the board's JSON sheet (read-only today) becomes editable: validated against
  the schema on save, recorded as a history version so a bad edit can be rolled back, protected by
  the UI token.
- A small pack/unpack script for bulk edits.
- The editable JSON sheet is useful even without packing; it can ship on its own.

## 5. Viewing the board from another device

**Not in 1.3; the 1.3 UI token is built so this needs no token redesign.**

**Design:**
- Pairing: the desktop app shows a QR code / one-time link; the device that opens it gets a
  read-only token (revocable, listed in the admin panel).
- Read-only means the stream and board views only; never `respond` or `/api/admin/*`.
- Fix first: when the server binds to a non-loopback address, `allowedHost()` currently skips the
  Host check entirely.

## 6. Server edition with Node bundled

**Done in 1.3.0** (no longer deferred): the Windows server edition installer bundles Node with a
small tray launcher (`server-edition/`, about 22 MB). The zip without Node stays for other systems.

## 7. MCP OAuth 2.1 authorization

**Rejected:** the MCP spec's HTTP authorization needs an authorization server and metadata
discovery; too heavy for a local tool and client support is uneven. Item 1 covers the same need.
