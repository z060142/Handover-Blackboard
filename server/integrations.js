'use strict';
// Add / remove the blackboard MCP server in other coding agents' user-level config.
// Rules: back up a file before the first change, never rewrite a file that cannot be parsed
// (or that has comments we would lose) - in that case show a snippet to paste by hand instead.
// Text for the user is sent as ids the admin panel translates: note -> admin.agents.note.<id>,
// reason -> admin.agents.reason.<id> (with reason_detail), error code -> error.<code>.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const NAME = 'blackboard';
const HOME = () => process.env.BLACKBOARD_HOME_OVERRIDE || os.homedir();
const APPDATA = () => process.env.BLACKBOARD_APPDATA_OVERRIDE || process.env.APPDATA || path.join(HOME(), 'AppData', 'Roaming');
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
// An agent's own "config dir" environment variable, ignored in test mode so tests never see the real one.
const envDir = (name) => (!process.env.BLACKBOARD_HOME_OVERRIDE && process.env[name]) || null;
const XDG_CONFIG = () => envDir('XDG_CONFIG_HOME') || path.join(HOME(), '.config');

// ---------- JSON helpers ----------
function stripJsonc(s) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { out += c; if (c === '\\') { out += s[++i] || ''; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && s[i + 1] === '*') { i += 2; while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function readJson(file) {
  if (!exists(file)) return { exists: false, data: {}, writable: true };
  const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  if (!raw.trim()) return { exists: true, data: {}, writable: true };
  try { return { exists: true, data: JSON.parse(raw), writable: true }; } catch {}
  try { return { exists: true, data: JSON.parse(stripJsonc(raw)), writable: false, reason: 'comments' }; } catch (e) {
    return { exists: true, data: null, writable: false, reason: 'unparsable', detail: e.message };
  }
}

function backup(file) {
  if (!exists(file)) return null;
  const bak = `${file}.blackboard-backup`;
  if (!exists(bak)) fs.copyFileSync(file, bak);
  return bak;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bak = backup(file);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return bak;
}

// Generic "object map of servers under some key path" agent.
// keyPath may be a function of the parsed file (where to write); lookPaths lists every place an
// existing entry may sit (read and removed from all of them).
// prepare(data): fills in what the agent needs in a file we write to (e.g. a schema version), before adding.
function jsonAgent({ id, name, file, detect, keyPath, lookPaths, entry, matches, note, prepare, verified = true, restart = true }) {
  const writePath = (data) => (typeof keyPath === 'function' ? keyPath(data) : keyPath);
  const paths = (data) => lookPaths || [writePath(data)];
  const getMap = (data, create, kp) => {
    let o = data;
    for (const k of kp) {
      if (!o[k] || typeof o[k] !== 'object') { if (!create) return null; o[k] = {}; }
      o = o[k];
    }
    return o;
  };
  return {
    id, name, note, verified, restart,
    file,
    detect,
    snippet: (url) => {
      let o = { [NAME]: entry(url) };
      for (const k of [...(lookPaths ? lookPaths[0] : writePath({}))].reverse()) o = { [k]: o };
      return JSON.stringify(o, null, 2);
    },
    status(url) {
      const f = file();
      const r = readJson(f);
      if (r.data === null) return { state: 'error', reason: r.reason, detail: r.detail };
      const at = paths(r.data).find((kp) => { const m = getMap(r.data, false, kp); return m && m[NAME]; });
      const cur = at && getMap(r.data, false, at)[NAME];
      if (!cur) return { state: 'absent', writable: r.writable, reason: r.reason };
      // In the wrong place for this file (e.g. OpenCode's v2 form in a v1 file): updating moves it.
      const ok = matches(cur, url) && at.join('.') === writePath(r.data).join('.');
      return { state: ok ? 'configured' : 'outdated', writable: r.writable, reason: r.reason, current: cur };
    },
    apply(url, add) {
      const f = file();
      const r = readJson(f);
      if (!r.writable) {
        throw r.reason === 'comments'
          ? Object.assign(new Error('the file has comments that an automatic rewrite would lose; paste the snippet by hand'), { code: 'integration_comments' })
          : Object.assign(new Error(`the file cannot be parsed: ${r.detail}; paste the snippet by hand`), { code: 'integration_unparsable', params: { detail: r.detail } });
      }
      let found = false;
      const target = writePath(r.data);
      for (const kp of paths(r.data)) {
        const m = getMap(r.data, false, kp);
        if (!m || !m[NAME]) continue;
        delete m[NAME];
        found = true;
        // Do not leave an empty map behind where the agent does not expect one (OpenCode v1 rejects mcp.servers: {}).
        if (kp.length > 1 && kp.join('.') !== target.join('.') && !Object.keys(m).length) delete getMap(r.data, false, kp.slice(0, -1))[kp[kp.length - 1]];
      }
      if (add) {
        if (prepare) prepare(r.data);
        getMap(r.data, true, writePath(r.data))[NAME] = entry(url);
      }
      else if (!found) return { changed: false };
      const bak = writeAtomic(f, `${JSON.stringify(r.data, null, 2)}\n`);
      return { changed: true, backup: bak };
    },
  };
}

const urlIs = (key) => (cur, url) => cur && cur[key] === url;

// ---------- Codex (TOML, line based) ----------
function tomlSectionRange(lines) {
  const head = `[mcp_servers.${NAME}]`;
  const start = lines.findIndex((l) => l.trim() === head);
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length) {
    const t = lines[end].trim();
    if (t.startsWith('[') && !t.startsWith(`[mcp_servers.${NAME}.`)) break;
    end++;
  }
  return [start, end];
}

// https://developers.openai.com/codex/mcp - [mcp_servers.<name>] with url = streamable HTTP; CODEX_HOME moves ~/.codex
const codexHome = () => envDir('CODEX_HOME') || path.join(HOME(), '.codex');
const codex = {
  id: 'codex', name: 'OpenAI Codex CLI', verified: true, restart: true,
  file: () => path.join(codexHome(), 'config.toml'),
  detect: () => exists(codexHome()),
  snippet: (url) => `[mcp_servers.${NAME}]\nurl = "${url}"`,
  status(url) {
    const f = this.file();
    if (!exists(f)) return { state: 'absent', writable: true };
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    const range = tomlSectionRange(lines);
    if (!range) return { state: 'absent', writable: true };
    const urlLine = lines.slice(range[0], range[1]).find((l) => /^\s*url\s*=/.test(l));
    const cur = urlLine ? urlLine.replace(/^\s*url\s*=\s*/, '').replace(/^["']|["']\s*$/g, '').trim() : null;
    return { state: cur === url ? 'configured' : 'outdated', writable: true, current: { url: cur } };
  },
  apply(url, add) {
    const f = this.file();
    const text = exists(f) ? fs.readFileSync(f, 'utf8') : '';
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let lines = text ? text.split(/\r?\n/) : [];
    const range = tomlSectionRange(lines);
    if (range) lines.splice(range[0], range[1] - range[0]);
    else if (!add) return { changed: false };
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (add) lines.push('', ...this.snippet(url).split('\n'));
    const bak = writeAtomic(f, `${lines.join(eol)}${eol}`);
    return { changed: true, backup: bak };
  },
};

// ---------- Claude Code: prefer the `claude` CLI, fall back to ~/.claude.json ----------
// https://code.claude.com/docs/en/mcp - user scope lives in ~/.claude.json (under CLAUDE_CONFIG_DIR when set)
const claudeJson = jsonAgent({
  id: 'claude-code', name: 'Claude Code',
  file: () => path.join(envDir('CLAUDE_CONFIG_DIR') || HOME(), '.claude.json'),
  detect: () => exists(path.join(HOME(), '.claude')) || exists(path.join(HOME(), '.claude.json')),
  keyPath: ['mcpServers'],
  entry: (url) => ({ type: 'http', url }),
  matches: urlIs('url'),
});

function runClaude(args) {
  if (process.env.BLACKBOARD_HOME_OVERRIDE) return { ok: false }; // test mode: never touch the real CLI
  const r = spawnSync('claude', args, { encoding: 'utf8', shell: process.platform === 'win32', timeout: 20000, windowsHide: true });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

const claudeCode = {
  ...claudeJson,
  note: 'claudeCode',
  apply(url, add) {
    runClaude(['mcp', 'remove', '--scope', 'user', NAME]); // ignore "not found"
    if (!add) {
      const st = claudeJson.status(url);
      if (st.state === 'absent') return { changed: true, via: 'claude CLI' };
      return claudeJson.apply(url, false);
    }
    const r = runClaude(['mcp', 'add', '--transport', 'http', '--scope', 'user', NAME, url]);
    if (r.ok) return { changed: true, via: 'claude CLI' };
    return claudeJson.apply(url, true);
  },
};

// ---------- agent list ----------
// Every entry follows the agent's official documentation (source in the comment above it).
const piDir = () => envDir('PI_CODING_AGENT_DIR') || path.join(HOME(), '.pi', 'agent');
const opencodeDir = () => envDir('OPENCODE_CONFIG_DIR') || path.join(XDG_CONFIG(), 'opencode');
const devinDir = () => (process.platform === 'win32' ? path.join(APPDATA(), 'devin') : path.join(XDG_CONFIG(), 'devin'));
const windsurfLegacyDir = () => path.join(HOME(), '.codeium', 'windsurf');

// Claude Desktop from the Microsoft Store keeps its config in the package's virtualised AppData.
// Not in Anthropic's docs; reported in anthropics/claude-code issues #25579 and #26073.
function claudeDesktopDir() {
  const local = process.env.BLACKBOARD_HOME_OVERRIDE ? path.join(HOME(), 'AppData', 'Local') : (process.env.LOCALAPPDATA || path.join(HOME(), 'AppData', 'Local'));
  try {
    for (const d of fs.readdirSync(path.join(local, 'Packages'))) {
      const p = path.join(local, 'Packages', d, 'LocalCache', 'Roaming', 'Claude');
      if (/^Claude_/i.test(d) && exists(p)) return p;
    }
  } catch {}
  return path.join(APPDATA(), 'Claude');
}

// The board's wake plugin (server/plugins, see wake.js), installed and removed with the MCP entry.
// OpenCode loads {plugin,plugins}/*.{ts,js} from its config dir (https://opencode.ai/docs/plugins/);
// Pi loads ~/.pi/agent/extensions/*.{ts,js} (packages/coding-agent/docs/extensions.md).
function withPlugin(agent, dest, template) {
  const text = (url) => fs.readFileSync(path.join(__dirname, 'plugins', template), 'utf8').replace('__BOARD_URL__', new URL(url).origin);
  const current = (url) => { try { return fs.readFileSync(dest(), 'utf8') === text(url); } catch { return false; } };
  return {
    ...agent,
    status(url) {
      const st = agent.status(url);
      return st.state === 'configured' && !current(url) ? { ...st, state: 'outdated' } : st;
    },
    apply(url, add) {
      const r = agent.apply(url, add);
      if (add) {
        if (current(url)) return r;
        fs.mkdirSync(path.dirname(dest()), { recursive: true });
        fs.writeFileSync(dest(), text(url));
        return { ...r, changed: true };
      }
      if (!exists(dest())) return r;
      fs.rmSync(dest(), { force: true });
      return { ...r, changed: true };
    },
  };
}

const AGENTS = [
  claudeCode,
  codex,
  // https://antigravity.google/docs/mcp - ~/.gemini/config/mcp_config.json, serverUrl (url also accepted)
  jsonAgent({
    id: 'antigravity', name: 'Google Antigravity',
    file: () => path.join(HOME(), '.gemini', 'config', 'mcp_config.json'),
    detect: () => exists(path.join(HOME(), '.gemini', 'antigravity')) || exists(path.join(HOME(), '.gemini', 'config')),
    keyPath: ['mcpServers'], entry: (url) => ({ serverUrl: url }), matches: (c, u) => c.serverUrl === u || c.url === u,
  }),
  // https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md - httpUrl = streamable HTTP.
  // Newer sources prefer url + type:"http", but older releases read a bare url as SSE, so httpUrl stays.
  jsonAgent({
    id: 'gemini-cli', name: 'Gemini CLI',
    note: 'geminiCli',
    file: () => path.join(HOME(), '.gemini', 'settings.json'),
    detect: () => exists(path.join(HOME(), '.gemini', 'settings.json')),
    keyPath: ['mcpServers'], entry: (url) => ({ httpUrl: url }), matches: (c, u) => c.httpUrl === u || (c.type === 'http' && c.url === u),
  }),
  // https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers
  // https://code.visualstudio.com/docs/agents/reference/mcp-configuration - VS Code's Copilot agent reads this file too
  jsonAgent({
    id: 'copilot-cli', name: 'GitHub Copilot (CLI, VS Code)',
    note: 'copilot',
    file: () => path.join(process.env.COPILOT_HOME || path.join(HOME(), '.copilot'), 'mcp-config.json'),
    detect: () => exists(process.env.COPILOT_HOME || path.join(HOME(), '.copilot')) || exists(path.join(APPDATA(), 'Code', 'User')),
    keyPath: ['mcpServers'], entry: (url) => ({ type: 'http', url, tools: ['*'] }), matches: urlIs('url'),
  }),
  // https://code.visualstudio.com/docs/agents/reference/mcp-configuration - profile mcp.json ("servers"), the
  // deprecated Local harness (removed February 2027)
  jsonAgent({
    id: 'vscode', name: 'VS Code (local MCP)',
    note: 'vscode',
    file: () => path.join(APPDATA(), 'Code', 'User', 'mcp.json'),
    detect: () => exists(path.join(APPDATA(), 'Code', 'User')),
    keyPath: ['servers'], entry: (url) => ({ type: 'http', url }), matches: urlIs('url'),
  }),
  // https://cursor.com/docs/context/mcp - ~/.cursor/mcp.json, url alone selects streamable HTTP
  jsonAgent({
    id: 'cursor', name: 'Cursor',
    file: () => path.join(HOME(), '.cursor', 'mcp.json'),
    detect: () => exists(path.join(HOME(), '.cursor')),
    keyPath: ['mcpServers'], entry: (url) => ({ url }), matches: urlIs('url'),
  }),
  // https://docs.windsurf.com/windsurf/cascade/mcp - Cascade reads %APPDATA%\devin\mcp_config.json
  // (~/.config/devin elsewhere); builds from before that folder used ~/.codeium/windsurf/mcp_config.json
  jsonAgent({
    id: 'windsurf', name: 'Windsurf',
    note: 'windsurf',
    file: () => path.join(exists(devinDir()) || !exists(windsurfLegacyDir()) ? devinDir() : windsurfLegacyDir(), 'mcp_config.json'),
    detect: () => exists(devinDir()) || exists(windsurfLegacyDir()),
    keyPath: ['mcpServers'], entry: (url) => ({ serverUrl: url }), matches: (c, u) => c.serverUrl === u || c.url === u,
  }),
  // https://opencode.ai/docs/mcp-servers/ - v2 lists servers under mcp.servers; v1 put them directly under mcp
  // (not in v2's docs, but tested: OpenCode 2.4.6 reads that form too). v1 (npm opencode-ai, last 1.19.6) and v2
  // (npm @opencode/cli) share this config dir, so the v1 form serves both. Write v2's form only when the file
  // already uses it for another server: v1 rejects mcp.servers, and our own entry there alone proves nothing.
  withPlugin(jsonAgent({
    id: 'opencode', name: 'OpenCode',
    note: 'opencode',
    file: () => {
      const dir = opencodeDir();
      return !exists(path.join(dir, 'opencode.json')) && exists(path.join(dir, 'opencode.jsonc')) ? path.join(dir, 'opencode.jsonc') : path.join(dir, 'opencode.json');
    },
    detect: () => exists(opencodeDir()),
    keyPath: (data) => {
      const s = data.mcp && data.mcp.servers;
      const v2 = s && typeof s === 'object' && !s.type && Object.keys(s).some((k) => k !== NAME && s[k] && typeof s[k] === 'object' && s[k].type);
      return v2 ? ['mcp', 'servers'] : ['mcp'];
    },
    lookPaths: [['mcp', 'servers'], ['mcp']],
    entry: (url) => ({ type: 'remote', url, oauth: false }), matches: urlIs('url'),
  }), () => path.join(opencodeDir(), 'plugins', 'handover-blackboard-wake.js'), 'opencode.js'),
  // https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md - ~/.pi/agent/mcp.json,
  // url selects streamable HTTP (built in since Pi 0.99; pi-mcp-adapter imports the same file)
  withPlugin(jsonAgent({
    id: 'pi', name: 'Pi',
    note: 'pi',
    file: () => path.join(piDir(), 'mcp.json'),
    detect: () => exists(piDir()),
    keyPath: ['mcpServers'], entry: (url) => ({ url }), matches: urlIs('url'),
  }), () => path.join(piDir(), 'extensions', 'handover-blackboard-wake.js'), 'pi.js'),
  // https://dev.meta.ai/docs/muse-code/extending (MCP servers) and /configuration - ~/.config/muse/settings.json
  // ($XDG_CONFIG_HOME/muse), which must carry "schema_version": 1; servers under mcp_servers, transport
  // streamable_http with url. mode defaults to "required", where a server that fails to start aborts the run:
  // "optional" only warns, so a stopped blackboard does not stop Muse Code.
  jsonAgent({
    id: 'muse-code', name: 'Muse Code',
    file: () => path.join(XDG_CONFIG(), 'muse', 'settings.json'),
    detect: () => exists(path.join(XDG_CONFIG(), 'muse')),
    keyPath: ['mcp_servers'],
    entry: (url) => ({ transport: 'streamable_http', url, mode: 'optional' }),
    matches: (c, u) => c.transport === 'streamable_http' && c.url === u,
    prepare: (data) => { if (data.schema_version === undefined) data.schema_version = 1; },
  }),
  // https://modelcontextprotocol.io/docs/develop/connect-local-servers - the config file runs local (stdio) commands
  // only, and custom connectors must be reachable from the public internet, so mcp-remote bridges to the local URL.
  jsonAgent({
    id: 'claude-desktop', name: 'Claude Desktop',
    note: 'claudeDesktop',
    file: () => path.join(claudeDesktopDir(), 'claude_desktop_config.json'),
    detect: () => exists(claudeDesktopDir()),
    keyPath: ['mcpServers'],
    entry: (url) => ({ command: 'npx', args: ['-y', 'mcp-remote', url] }),
    matches: (c, u) => Array.isArray(c.args) && c.args.includes(u),
  }),
];

function list(url) {
  return AGENTS.map((a) => {
    let st;
    try { st = a.status(url); } catch (e) { st = { state: 'error', reason: 'unparsable', detail: e.message }; }
    return {
      id: a.id, name: a.name, note: a.note || null, verified: a.verified !== false, restart: a.restart !== false,
      installed: !!a.detect(), file: a.file(), snippet: a.snippet(url),
      state: st.state, writable: st.writable !== false && st.state !== 'error', reason: st.reason || null, reason_detail: st.detail || null,
      current: st.current || null,
    };
  });
}

function apply(id, url, action) {
  const a = AGENTS.find((x) => x.id === id);
  if (!a) throw new Error(`unknown agent: ${id}`);
  if (action !== 'add' && action !== 'remove') throw new Error('action must be add or remove');
  const r = a.apply(url, action === 'add');
  console.log(`[integrations] ${action} ${id} -> ${a.file()}${r.via ? ` via ${r.via}` : ''}${r.backup ? ` (backup ${r.backup})` : ''}`);
  return r;
}

module.exports = { list, apply, NAME };
