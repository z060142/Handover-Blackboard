'use strict';
// Desktop shell: runs the blackboard service in-process, shows it in its own window,
// and keeps running in the system tray when the window is closed.
const { app, BrowserWindow, Tray, Menu, shell, dialog, ipcMain, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_ID = 'io.github.z060142.handover-blackboard';
const startHidden = process.argv.includes('--hidden');

app.setAppUserModelId(APP_ID); // needed for Windows toast notifications

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win = null;
let tray = null;
let quitting = false;
let serviceUrl = null;
let dataDir = null;
let PORT = 7790;

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
}
function saveSettings(patch) {
  const s = { ...loadSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 1));
  return s;
}

const iconPath = (name) => path.join(__dirname, 'icons', name);

function createWindow() {
  const s = loadSettings();
  const b = s.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1280,
    height: b.height || 860,
    x: b.x,
    y: b.y,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'Handover Blackboard',
    icon: iconPath('icon.png'),
    backgroundColor: '#1d1712',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1f1915', symbolColor: '#e6d3b8', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  if (s.maximized) win.maximize();
  win.removeMenu();

  // Links from boards open in the user's browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(serviceUrl)) { e.preventDefault(); if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); }
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) { win.webContents.reload(); e.preventDefault(); }
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) { win.webContents.toggleDevTools(); e.preventDefault(); }
  });
  win.on('page-title-updated', (e, title) => { if (tray) tray.setToolTip(title); });

  win.on('close', (e) => {
    saveSettings({ bounds: win.isMaximized() ? (loadSettings().bounds || null) : win.getBounds(), maximized: win.isMaximized() });
    if (!quitting) { e.preventDefault(); win.hide(); }
  });

  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.loadURL(serviceUrl);
}

function showWindow() {
  if (!win) { createWindow(); win.once('ready-to-show', () => win.show()); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function buildTrayMenu() {
  const login = app.getLoginItemSettings({ args: ['--hidden'] });
  return Menu.buildFromTemplate([
    { label: '開啟黑板', click: showWindow },
    { label: '管理面板', click: () => { showWindow(); win.loadURL(`${serviceUrl}/admin.html`); } },
    { label: '在瀏覽器開啟', click: () => shell.openExternal(serviceUrl) },
    { label: '複製 MCP 位址', click: () => require('electron').clipboard.writeText(`${serviceUrl}/mcp`) },
    { type: 'separator' },
    {
      label: '登入時自動啟動',
      type: 'checkbox',
      checked: login.openAtLogin,
      enabled: app.isPackaged,
      click: (item) => setAutostart(item.checked),
    },
    { label: '開啟資料夾', click: () => shell.openPath(dataDir) },
    { type: 'separator' },
    { label: '關於', click: () => { showWindow(); win.loadURL(`${serviceUrl}/admin.html#about`); } },
    { label: '結束（停止服務）', click: () => { quitting = true; app.quit(); } },
  ]);
}

function setAutostart(on) {
  app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  saveSettings({ autostart: on });
  if (tray) tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath('tray.png')));
  tray.setToolTip('Handover Blackboard');
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', showWindow);
}

ipcMain.on('show-window', showWindow);
ipcMain.handle('desktop-info', () => ({
  packaged: app.isPackaged,
  autostart: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin,
  port: PORT,
  configured_port: loadSettings().port || null,
  user_data: app.getPath('userData'),
  exe: process.execPath,
}));
ipcMain.handle('set-autostart', (e, on) => {
  if (!app.isPackaged) return { ok: false, error: '開發模式無法設定開機啟動，請使用安裝版' };
  setAutostart(on);
  return { ok: true };
});
ipcMain.handle('set-port', (e, port) => {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { ok: false, error: '連接埠需介於 1024–65535' };
  saveSettings({ port });
  return { ok: true };
});
ipcMain.on('relaunch', () => { quitting = true; app.relaunch(); app.quit(); });
ipcMain.on('open-data', () => shell.openPath(dataDir));
ipcMain.on('open-log', () => shell.openPath(path.join(dataDir, 'server.log')));
ipcMain.on('flash', () => { if (win && !win.isFocused()) win.flashFrame(true); });
// The page's theme decides the colours of the window controls drawn over it.
ipcMain.on('title-bar', (e, c) => {
  const hex = /^#[0-9a-f]{6}$/i;
  if (!win || !c || !hex.test(c.color) || !hex.test(c.symbolColor)) return;
  try {
    win.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: 40 });
    if (hex.test(c.background)) win.setBackgroundColor(c.background); // shown while the window resizes
  } catch {}
});

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; try { require('../server/server.js').stop(); } catch {} });
app.on('window-all-closed', (e) => e.preventDefault()); // keep running in the tray

app.whenReady().then(async () => {
  PORT = Number(process.env.BLACKBOARD_PORT || loadSettings().port || 7790);
  dataDir = app.isPackaged
    ? path.join(app.getPath('userData'), 'data')
    : (process.env.BLACKBOARD_DATA || path.join(__dirname, '..', 'data'));
  try {
    const r = await require('../server/server.js').start({ port: PORT, dataDir });
    serviceUrl = r.url;
    if (r.attached) console.log(`[desktop] using the service already running at ${r.url}`);
  } catch (e) {
    dialog.showErrorBox('Handover Blackboard', `無法啟動服務：${e.message}\n\n可用環境變數 BLACKBOARD_PORT 換一個連接埠。`);
    app.exit(1);
    return;
  }
  // Turn autostart on the first time the installed app runs.
  if (app.isPackaged && loadSettings().autostart === undefined) setAutostart(true);
  createTray();
  createWindow();
  // First run of the installed app: offer to add the MCP server to the user's agents.
  if (app.isPackaged && !loadSettings().agentsPrompted) {
    saveSettings({ agentsPrompted: true });
    win.loadURL(`${serviceUrl}/admin.html#agents`);
    win.once('ready-to-show', () => win.show());
  }
});
