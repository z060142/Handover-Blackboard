// Build the server edition installer for Windows: dist/Handover-Blackboard-Server-Setup-<version>.exe.
// It installs a tray launcher (server-edition/Launcher.cs, compiled with the .NET Framework's own C#
// compiler), a bundled Node (the one running this script) and the service files; the board opens in the
// browser. The installer is made with NSIS: makensis from electron-builder's cache, or set MAKENSIS.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const STAGE = path.join(ROOT, 'dist', 'server-exe-stage');
const OUT = path.join(ROOT, 'dist', `Handover-Blackboard-Server-Setup-${version}.exe`);
const ICON = path.join(ROOT, 'desktop', 'icons', 'icon.ico');
const INCLUDE = ['server', 'public', 'skill', 'AGENT_GUIDE.md', 'README.md', 'README.zh-TW.md', 'LICENSE', 'package.json'];
const NODE_LICENSE = path.join(ROOT, 'server-edition', 'node-LICENSE');

if (process.platform !== 'win32') { console.log('Windows server edition installer: skipped (built on Windows only)'); process.exit(0); }
if (Number(process.versions.node.split('.')[0]) < 18) throw new Error(`Node 18 or newer is bundled; this is ${process.version}`);
if (!fs.existsSync(NODE_LICENSE)) throw new Error(`missing ${path.relative(ROOT, NODE_LICENSE)}: the LICENSE of Node ${process.version} (https://github.com/nodejs/node/blob/${process.version}/LICENSE)`);

function find(dir, name, depth) {
  if (depth < 0 || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? find(p, name, depth - 1) : e.name.toLowerCase() === name ? [p] : [];
  });
}

const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!fs.existsSync(csc)) throw new Error(`C# compiler not found: ${csc} (part of the .NET Framework 4)`);
const makensis = process.env.MAKENSIS
  || find(path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache'), 'makensis.exe', 4)
    .filter((p) => path.basename(path.dirname(p)).toLowerCase() !== 'bin').sort().pop();
if (!makensis) throw new Error('makensis not found: run "npm run dist" once (electron-builder downloads NSIS) or set MAKENSIS');

// 1. The files to install.
fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });
for (const rel of INCLUDE) fs.cpSync(path.join(ROOT, rel), path.join(STAGE, rel), { recursive: true });
fs.mkdirSync(path.join(STAGE, 'icons'));
fs.copyFileSync(path.join(ROOT, 'desktop', 'icons', 'tray.png'), path.join(STAGE, 'icons', 'tray.png'));
fs.mkdirSync(path.join(STAGE, 'node'));
fs.copyFileSync(process.execPath, path.join(STAGE, 'node', 'node.exe'));
fs.copyFileSync(NODE_LICENSE, path.join(STAGE, 'node', 'LICENSE'));

// 2. The tray launcher.
execFileSync(csc, [
  '/nologo', '/target:winexe', '/optimize+', `/win32icon:${ICON}`,
  `/out:${path.join(STAGE, 'Handover Blackboard Server.exe')}`,
  '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
  path.join(ROOT, 'server-edition', 'Launcher.cs'),
], { stdio: 'inherit' });

// 3. The installer.
execFileSync(makensis, [
  '/V2', '/INPUTCHARSET', 'UTF8',
  `/DVERSION=${version}`, `/DSTAGE=${STAGE}`, `/DICON=${ICON}`, `/DOUTFILE=${OUT}`,
  path.join(ROOT, 'server-edition', 'installer.nsi'),
], { stdio: 'inherit' });

if (!process.env.KEEP_STAGE) fs.rmSync(STAGE, { recursive: true, force: true });
console.log(`${path.relative(ROOT, OUT)}: Node ${process.version}, ${(fs.statSync(OUT).size / 1048576).toFixed(1)} MB`);
