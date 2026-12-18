#!/usr/bin/env node
'use strict';
// hb-run: run one command with keys the user gave on the secret cards of a Handover Blackboard board.
//   hb-run <session_id> NAME[,NAME...] <command> [args...]
// The keys go into that command's environment only; wherever the command prints one, it is replaced by
// [key hidden]. The server copies this file to <data>/bin with small hb-run / hb-run.cmd launchers.
// It stops keys from reaching an agent by accident, not an agent set on reading them (same user account).
const http = require('http');
const { spawn } = require('child_process');
const { Transform } = require('stream');

// Started through the desktop app's own executable: the command must not inherit that switch.
if (process.versions.electron) delete process.env.ELECTRON_RUN_AS_NODE;
const BASE = process.env.HB_URL || 'http://127.0.0.1:7790';
const USAGE = 'usage: hb-run <session_id> NAME[,NAME...] <command> [args...]';
const MASK = '[key hidden]';

function fail(msg, code = 2) {
  process.stderr.write(`hb-run: ${msg}\n`);
  process.exit(code);
}

const [sid, namesArg, ...cmd] = process.argv.slice(2);
if (cmd[0] === '--') cmd.shift();
if (!sid || !namesArg || !cmd.length) fail(USAGE);
const names = [...new Set(namesArg.split(','))].filter(Boolean);

function askBoard() {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ board: sid, names });
    const req = http.request(new URL('/api/secret/use', BASE), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-HB-Runner': '1' },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let j;
        try { j = JSON.parse(data); } catch { reject(new Error(`unexpected answer from the board (HTTP ${res.statusCode})`)); return; }
        if (res.statusCode !== 200) reject(new Error(j.error || `HTTP ${res.statusCode}`));
        else resolve(j.values);
      });
    });
    req.on('error', () => reject(new Error(`cannot reach Handover Blackboard at ${BASE}; is it running?`)));
    req.end(body);
  });
}

// Replaces the keys (as they are, URL-encoded and in base64) in a stream of output. Holds back only a
// tail that could be the start of a key, so prompts and progress still show at once.
function masker(values) {
  const forms = [...new Set(values.filter((v) => v.length >= 4).flatMap((v) => [
    v, encodeURIComponent(v), Buffer.from(v).toString('base64'), Buffer.from(v).toString('base64').replace(/=+$/, ''),
  ]))].sort((a, b) => b.length - a.length).map((f) => Buffer.from(f));
  const mask = Buffer.from(MASK);
  const replace = (b) => {
    for (const f of forms) {
      let i = b.indexOf(f);
      while (i >= 0) {
        b = Buffer.concat([b.subarray(0, i), mask, b.subarray(i + f.length)]);
        i = b.indexOf(f, i + mask.length);
      }
    }
    return b;
  };
  const heldBack = (b) => {
    let n = 0;
    for (const f of forms) {
      for (let k = Math.min(f.length - 1, b.length); k > n; k--) {
        if (b.subarray(b.length - k).equals(f.subarray(0, k))) { n = k; break; }
      }
    }
    return n;
  };
  let keep = Buffer.alloc(0);
  return new Transform({
    transform(chunk, _enc, done) {
      const b = replace(Buffer.concat([keep, chunk]));
      const n = heldBack(b);
      keep = Buffer.from(b.subarray(b.length - n));
      done(null, b.subarray(0, b.length - n));
    },
    flush(done) { done(null, replace(keep)); },
  });
}

// Windows runs npm, npx and other .cmd scripts only through cmd.exe.
const quote = (a) => (/^[\w./:=@+,-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
function start(env) {
  const opts = { env, stdio: ['inherit', 'pipe', 'pipe'] };
  const viaShell = () => spawn(cmd.map(quote).join(' '), { ...opts, shell: true });
  return new Promise((resolve) => {
    let p;
    try { p = spawn(cmd[0], cmd.slice(1), opts); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EINVAL') { resolve(viaShell()); return; }
      fail(`cannot start ${cmd[0]}: ${e.message}`, 127);
    }
    p.once('spawn', () => resolve(p));
    p.once('error', (e) => {
      if (process.platform === 'win32' && e.code === 'ENOENT') resolve(viaShell());
      else fail(`cannot start ${cmd[0]}: ${e.message}`, 127);
    });
  });
}

(async () => {
  let values;
  try { values = await askBoard(); } catch (e) { fail(e.message); }
  const child = await start({ ...process.env, ...values });
  const all = Object.values(values);
  child.stdout.pipe(masker(all)).pipe(process.stdout);
  child.stderr.pipe(masker(all)).pipe(process.stderr);
  // Ctrl+C reaches the command too; wait for it so its last output is still masked.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(s, () => {});
  child.on('error', (e) => fail(`${cmd[0]}: ${e.message}`, 127));
  child.on('close', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
})();
