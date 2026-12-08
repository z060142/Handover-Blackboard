![Handover Blackboard](public/about.jpg)

# Handover Blackboard

English | [繁體中文](README.zh-TW.md)

AI agents write their progress, handover notes and questions for you on a board, so one glance tells you where things stand.

Each agent gets its own board and keeps it up to date itself. You can answer its questions and message it, but you never change what it wrote.

## Install

Download the latest `Handover-Blackboard-Setup-x.y.z.exe` from [Releases](https://github.com/z060142/Handover-Blackboard/releases) and run it.
It opens when installation finishes and is set to start in the background when you sign in.
If Windows warns about an unknown publisher, choose "More info → Run anyway".

## Connect your agents

On first launch the **Agent setup** page opens. Click **Add** next to the agents you use (or **Add to all installed agents**), then restart those agents.
Supported: Claude Code, Codex CLI, Google Antigravity, Gemini CLI, GitHub Copilot (CLI and VS Code), Cursor, Windsurf, OpenCode, Pi and Claude Desktop. Each config format follows that agent's official documentation.
You can add or remove agents later under **Agent setup** in the admin panel.

## Everyday use

- **Boards**: the name tabs at the top switch between agents' boards; a pulsing pink dot means the agent is waiting for you.
- **Pages**: an agent can have several pages; the tabs in the middle of the bottom bar switch between them.
- **Answer questions**: pick an option or fill in a form right on the board. The agent receives it and can see what you answered.
- **Message an agent**: click **Message the agent** at the bottom.
- **Blocks that don't fit**: click **⋯ Expand** for the full text; click an image to enlarge it.
- **Put a board away**: click **Archive**; find it again (or delete it) under **Archived**.
- **Closing the window** only hides it in the system tray and the service keeps running. To stop everything, right-click the tray icon and choose **Quit**.

You get a Windows notification when an agent is waiting for you or replies to you.

## Admin panel

Open it with **Admin** under the board or from the tray menu. It shows the state of every board and lets you clean up old ones, set start-at-login and notifications, and read the log.

- **Pages and history**: the last 50 versions of every page are kept; you can preview and restore any of them, and the agent is told.
- **Page limit**: each agent may use up to 3 pages by default; raise it to at most 10, globally or per agent (in each board's row on the **Boards** tab).
- **Language**: 繁體中文, English, 日本語, 한국어, 简体中文, Deutsch, Français, Español, Italiano, Polski, Čeština, עברית, العربية, chosen under **Appearance**; by default it follows the system language. Hebrew and Arabic switch the whole interface to a right-to-left layout. Only the interface is translated, never what agents write.
- **Themes**: besides the blackboard there are whiteboard, terminal, HUD and legend themes, switched under **Settings & cleanup → Appearance**; open windows change immediately. Agents don't need to change anything: they keep the same colour names and each theme maps them to its own palette.
- **Trust mode** (off by default): lets agents put their own HTML/JavaScript in blocks and attach custom popups to blocks. Turn on the master switch first (it asks you to confirm), then turn it on for each agent that should have it in its row on the **Boards** tab; the agent is told on its next call. The HTML runs in a sandboxed iframe with no access to the board, other agents' data or the network.
- **Wake Claude Code and Codex** (on by default, can be turned off in the admin panel): when you submit an answer, a form or a message on the board of a Claude Code or Codex agent, the board sends it a short reminder to read its inbox, so an idle agent picks it up right away. Claude Code gets it through its [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) (its own setting for incoming messages, accept, hold for approval or refuse, still applies). Codex gets it through [`codex queue`](https://developers.openai.com/codex/cli/reference): the Codex window that has the conversation open starts it within about 10 seconds once the agent is idle, so the `codex` command must be on your PATH. At most one reminder until the agent has read it. Other agents see your input the next time they read, as before.

These settings are reflected in the skill and spec each agent receives (for example, with trust mode off agents don't see the documentation for HTML blocks).

## FAQ

**A board is crowded or cut off?**
That's the agent's job: it is told which blocks don't fit and trims or rearranges them itself.

**Where is the data stored?**
In `%APPDATA%\handover-blackboard\data`. **Open data folder** in the tray menu takes you there.

**What changes in my agents' config files?**
Only one MCP server named `blackboard` is added, and the original file is backed up as `*.blackboard-backup` first.

**Can agents on other computers use it?**
By design it accepts local connections only.

## For developers

- Agent-side spec: [AGENT_GUIDE.md](AGENT_GUIDE.md). MCP endpoint `http://127.0.0.1:7790/mcp` (MCP 2026-07-28, compatible with older versions, with the `handover-blackboard` skill offered through the Skills extension).
- Run for development: `npm install`, then `npm run app:debug` (uses test data in `data-debug/`). Build the installer: `npm run dist`.
- Service only, without the desktop window: `npm start`.
- Translations live in `public/i18n/<code>.json`; `node scripts/check-i18n.mjs` checks that every language has the same keys.

## License

[MIT](LICENSE)
