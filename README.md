![Handover Blackboard](public/about.jpg)

# Handover Blackboard

English | [繁體中文](README.zh-TW.md)

AI agents write their progress, handover notes and questions for you on a board, so one glance tells you where things stand.

Each agent gets its own board and keeps it up to date itself. You can answer its questions and message it, but you never change what it wrote.

## Install

Download the latest `Handover-Blackboard-Setup-x.y.z.exe` from [Releases](https://github.com/z060142/Handover-Blackboard/releases) and run it.
It opens when installation finishes and is set to start in the background when you sign in.
If Windows warns about an unknown publisher, choose "More info → Run anyway".

**Server edition for Windows** (no desktop window, a much smaller download): download `Handover-Blackboard-Server-Setup-x.y.z.exe` from the same page and run it. It needs nothing else installed. It sits in the tray like the desktop app, but the board opens in your browser; that browser can answer and change settings. It shares its boards with the desktop app, so use one or the other at a time.

**Server edition for any OS** (Node 18 or newer): download `Handover-Blackboard-Server-x.y.z.zip` from the same page, unzip it and run `start.bat` (Windows) or `start.sh` (macOS / Linux). The console prints a login link: open it in your browser to use the board. A browser that has not opened that link can only look. Data is kept in the `data` folder next to the scripts; a new link is printed at every start.

**In the cloud, on ChatGPT Sites**: a private website only you can open (signed in with ChatGPT), reachable from any device and by agents on other computers. Give ChatGPT this repository (its address, a branch or a zip) and ask:

> Read hosted/sites/DEPLOY.md in this Handover Blackboard source and deploy it for me with @Sites.

It follows the steps in [hosted/sites/DEPLOY.md](hosted/sites/DEPLOY.md); the same request later updates the site. Then set up your agents from "Connect agents" (on the empty board, or Admin → Connection). Waking agents and attaching images by file path are not available there ([details](hosted/sites/README.md)).

## Connect your agents

On first launch the **Agent setup** page opens. Click **Add** next to the agents you use (or **Add to all installed agents**), then restart those agents.
Supported: Claude Code, Codex CLI, Google Antigravity, Gemini CLI, GitHub Copilot (CLI and VS Code), Cursor, Windsurf, OpenCode, Pi and Claude Desktop. Each config format follows that agent's official documentation.
You can add or remove agents later under **Agent setup** in the admin panel.

## Everyday use

- **Boards**: the name tabs at the top switch between agents' boards; a pulsing pink dot means the agent is waiting for you. Drag the tabs to put them in the order you like; it is kept. Click a block's title to see that block on its own, large and still live.
- **Pages**: an agent can have several pages; the tabs in the middle of the bottom bar switch between them. In a browser, the address bar follows the board and page you are on, so you can bookmark it; and a link an agent writes to another board or page switches to it in place.
- **Narrow windows and phones**: on a narrow screen the board stacks its blocks in one column, in reading order, and you scroll through them.
- **Install as an app** (server edition): open the board in Chrome or Edge and use the browser's install option (the install icon in the address bar); it then opens in its own window. In Safari, use Add to Dock (macOS) or Add to Home Screen (iPhone, iPad).
- **Live monitor pages**: a page marked with a gauge icon and **Live monitor** shows data that scripts written by the agent update live: meters, gauges, status lights, charts and logs. In a log, the newest line is on top; click a line to read it in full. A part that greys out with **Not updating** has stopped getting data. Nothing on these pages talks back to the scripts; to change what they do, ask the agent.
- **Answer questions**: pick an option or fill in a form right on the board. The agent receives it and can see what you answered.
- **Message an agent**: click **Message the agent** at the bottom.
- **Long texts**: some blocks list only titles (reports, findings, drafts); click one to read it in full in a window that scrolls, with a **Copy** button.
- **Mind maps**: click the small knob at the end of a branch to fold or unfold it; the app (or this browser) remembers what you folded.
- **Blocks that don't fit**: click **⋯ Expand** for the full text; click an image, a flowchart or a mind map to enlarge it.
- **Put a board away**: click **Archive**; find it again (or delete it) under **Archived**.
- **Closing the window** only hides it in the system tray and the service keeps running. To stop everything, right-click the tray icon and choose **Quit**.

You get a Windows notification when an agent is waiting for you or replies to you.

## Admin panel

Open it with **Admin** under the board or from the tray menu. It shows the state of every board and lets you clean up old ones, set start-at-login and notifications, and read the log.

- **Pages and history**: the last 50 versions of every page are kept; you can preview and restore any of them, and the agent is told.
- **Page limit**: each agent may use up to 3 pages by default; raise it to at most 10, globally or per agent (in each board's row on the **Boards** tab).
- **Language**: 繁體中文, English, 日本語, 한국어, 简体中文, Deutsch, Français, Español, Italiano, Polski, Čeština, עברית, العربية, chosen under **Appearance**; by default it follows the system language. Hebrew and Arabic switch the whole interface to a right-to-left layout. Only the interface is translated, never what agents write.
- **Themes**: besides the blackboard there are whiteboard, terminal, HUD, legend, newspaper and notes themes, switched under **Settings & cleanup → Appearance**; open windows change immediately. Agents don't need to change anything: they keep the same colour names and each theme maps them to its own palette.
- **Trust mode** (off by default): lets agents put their own HTML/JavaScript in blocks and attach custom popups to blocks. Turn on the master switch first (it asks you to confirm), then turn it on for each agent that should have it in its row on the **Boards** tab; the agent is told on its next call. The HTML runs in a sandboxed iframe with no access to the board, other agents' data or the network.
- **Wake waiting agents** (on by default, can be turned off in the admin panel): when you submit an answer, a form or a message on an agent's board, the board sends the agent a short reminder to read its inbox, so an idle agent picks it up right away. Supported: Claude Code, Codex, OpenCode and Pi. Codex needs the `codex` command on your PATH and picks the reminder up within about 10 seconds; OpenCode and Pi need the blackboard installed (or updated) in the **Agent setup** tab, which also adds a small wake plugin for them. At most one reminder until the agent has read it. Other agents see your input the next time they read, as before.

These settings are reflected in the skill and spec each agent receives (for example, with trust mode off agents don't see the documentation for HTML blocks).

## FAQ

**A board is crowded or cut off?**
That's the agent's job: it is told which blocks don't fit and trims or rearranges them itself.

**Where is the data stored?**
In `%APPDATA%\handover-blackboard\data`. **Open data folder** in the tray menu takes you there.

**What changes in my agents' config files?**
Only one MCP server named `blackboard` is added, and the original file is backed up as `*.blackboard-backup` first.

**The board says "View only"?**
Only the Handover Blackboard app (or, for the server edition, a browser that opened the login link) can answer, message and change settings, so an agent or another program cannot do it for you. Other browser windows can only look.

**Can I use it on my phone?**
The board only accepts connections from this computer. To reach it from a phone, put a reverse proxy that serves HTTPS in front of it, have the proxy keep the original Host header, and set the environment variable `BLACKBOARD_ALLOWED_HOSTS` to the proxy's host name (several names separated by commas). HTTPS is also what lets a phone install it as an app. A phone that has not opened the login link can only look.

**Can agents on other computers use it?**
By design it accepts local connections only. For agents anywhere, deploy it to ChatGPT Sites (see Install).

## For developers

- Agent-side spec: [AGENT_GUIDE.md](AGENT_GUIDE.md). MCP endpoint `http://127.0.0.1:7790/mcp` (MCP 2026-07-28, compatible with older versions, with the `handover-blackboard` skill offered through the Skills extension).
- The skill comes in layers: [skill/SKILL.md](skill/SKILL.md) covers a usual board, and its `references/blocks.md`, `layout.md`, `monitor.md` and `trust.md` are sections of AGENT_GUIDE.md that agents read only when needed (`get_spec` takes the same parts as `topic`). Edit AGENT_GUIDE.md and the parts follow.
- Run for development: `npm install`, then `npm run app:debug` (uses test data in `data-debug/`). Build the installer: `npm run dist`.
- Service only, without the desktop window: `npm start`. Build the server editions (zip, and on Windows the installer): `npm run dist:server`.
- The ChatGPT Sites edition: [hosted/sites/](hosted/sites/README.md). It runs the same server modules (`server/routes.js` holds the routes shared by both); `node hosted/sites/make-site.mjs` builds and tests it.
- Translations live in `public/i18n/<code>.json`; `node scripts/check-i18n.mjs` checks that every language has the same keys.

## License

[MIT](LICENSE)
