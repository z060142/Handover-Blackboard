'use strict';
// Add / remove the blackboard MCP server in other coding agents' user-level config.
// Rules: back up a file before the first change, never rewrite a file that cannot be parsed
// (or that has comments we would lose) - in that case show a snippet to paste by hand instead.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const NAME = 'blackboard';
const HOME = () => process.env.BLACKBOARD_HOME_OVERRIDE || os.homedir();
const APPDATA = () => process.env.BLACKBOARD_APPDATA_OVERRIDE || process.env.APPDATA || path.join(HOME(), 'AppData', 'Roaming');
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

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
  try { return { exists: true, data: JSON.parse(stripJsonc(raw)), writable: false, reason: '檔案含有註解，自動寫入會弄丟註解' }; } catch (e) {
    return { exists: true, data: null, writable: false, reason: `無法解析：${e.message}` };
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
function jsonAgent({ id, name, file, detect, keyPath, entry, matches, note, verified = true, restart = true }) {
  const getMap = (data, create) => {
    let o = data;
    for (const k of keyPath) {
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
      for (const k of [...keyPath].reverse()) o = { [k]: o };
      return JSON.stringify(o, null, 2);
    },
    status(url) {
      const f = file();
      const r = readJson(f);
      if (r.data === null) return { state: 'error', reason: r.reason };
      const map = getMap(r.data, false);
      const cur = map && map[NAME];
      if (!cur) return { state: 'absent', writable: r.writable, reason: r.reason };
      return { state: matches(cur, url) ? 'configured' : 'outdated', writable: r.writable, reason: r.reason, current: cur };
    },
    apply(url, add) {
      const f = file();
      const r = readJson(f);
      if (!r.writable) throw new Error(`${r.reason}。請手動貼上設定。`);
      const map = getMap(r.data, add);
      if (add) map[NAME] = entry(url);
      else if (map) delete map[NAME];
      else return { changed: false };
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

const codex = {
  id: 'codex', name: 'OpenAI Codex CLI', verified: true, restart: true,
  file: () => path.join(HOME(), '.codex', 'config.toml'),
  detect: () => exists(path.join(HOME(), '.codex')),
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
const claudeJson = jsonAgent({
  id: 'claude-code', name: 'Claude Code',
  file: () => path.join(HOME(), '.claude.json'),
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
  note: '透過 claude CLI 寫入使用者範圍（--scope user）；找不到 CLI 時直接編輯 ~/.claude.json',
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
const AGENTS = [
  claudeCode,
  codex,
  jsonAgent({
    id: 'antigravity', name: 'Google Antigravity',
    file: () => path.join(HOME(), '.gemini', 'config', 'mcp_config.json'),
    detect: () => exists(path.join(HOME(), '.gemini', 'antigravity')) || exists(path.join(HOME(), '.gemini', 'config')),
    keyPath: ['mcpServers'], entry: (url) => ({ serverUrl: url }), matches: (c, u) => c.serverUrl === u || c.url === u,
  }),
  jsonAgent({
    id: 'gemini-cli', name: 'Gemini CLI',
    note: 'Gemini CLI 已由 Antigravity CLI 取代，只在還有用舊版時需要',
    file: () => path.join(HOME(), '.gemini', 'settings.json'),
    detect: () => exists(path.join(HOME(), '.gemini', 'settings.json')),
    keyPath: ['mcpServers'], entry: (url) => ({ httpUrl: url }), matches: urlIs('httpUrl'),
  }),
  jsonAgent({
    id: 'copilot-cli', name: 'GitHub Copilot CLI',
    file: () => path.join(process.env.COPILOT_HOME || path.join(HOME(), '.copilot'), 'mcp-config.json'),
    detect: () => exists(process.env.COPILOT_HOME || path.join(HOME(), '.copilot')),
    keyPath: ['mcpServers'], entry: (url) => ({ type: 'http', url, tools: ['*'] }), matches: urlIs('url'),
  }),
  jsonAgent({
    id: 'vscode', name: 'VS Code（Copilot Chat）',
    file: () => path.join(APPDATA(), 'Code', 'User', 'mcp.json'),
    detect: () => exists(path.join(APPDATA(), 'Code', 'User')),
    keyPath: ['servers'], entry: (url) => ({ type: 'http', url }), matches: urlIs('url'), verified: false,
  }),
  jsonAgent({
    id: 'cursor', name: 'Cursor',
    file: () => path.join(HOME(), '.cursor', 'mcp.json'),
    detect: () => exists(path.join(HOME(), '.cursor')),
    keyPath: ['mcpServers'], entry: (url) => ({ url }), matches: urlIs('url'), verified: false,
  }),
  jsonAgent({
    id: 'windsurf', name: 'Windsurf',
    file: () => path.join(HOME(), '.codeium', 'windsurf', 'mcp_config.json'),
    detect: () => exists(path.join(HOME(), '.codeium', 'windsurf')),
    keyPath: ['mcpServers'], entry: (url) => ({ serverUrl: url }), matches: (c, u) => c.serverUrl === u || c.url === u, verified: false,
  }),
  jsonAgent({
    id: 'opencode', name: 'OpenCode',
    file: () => {
      const dir = path.join(HOME(), '.config', 'opencode');
      return exists(path.join(dir, 'opencode.jsonc')) ? path.join(dir, 'opencode.jsonc') : path.join(dir, 'opencode.json');
    },
    detect: () => exists(path.join(HOME(), '.config', 'opencode')),
    keyPath: ['mcp', 'servers'], entry: (url) => ({ type: 'remote', url, oauth: false }), matches: urlIs('url'),
  }),
  jsonAgent({
    id: 'claude-desktop', name: 'Claude Desktop',
    note: '設定檔只支援本機指令，透過 mcp-remote 橋接（需要 Node.js，第一次會用 npx 下載 mcp-remote）',
    file: () => path.join(APPDATA(), 'Claude', 'claude_desktop_config.json'),
    detect: () => exists(path.join(APPDATA(), 'Claude')),
    keyPath: ['mcpServers'],
    entry: (url) => ({ command: 'npx', args: ['-y', 'mcp-remote', url] }),
    matches: (c, u) => Array.isArray(c.args) && c.args.includes(u),
    verified: false,
  }),
];

function list(url) {
  return AGENTS.map((a) => {
    let st;
    try { st = a.status(url); } catch (e) { st = { state: 'error', reason: e.message }; }
    return {
      id: a.id, name: a.name, note: a.note || null, verified: a.verified !== false, restart: a.restart !== false,
      installed: !!a.detect(), file: a.file(), snippet: a.snippet(url),
      state: st.state, writable: st.writable !== false && st.state !== 'error', reason: st.reason || null,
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
