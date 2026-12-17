'use strict';
// Desktop shell: runs the blackboard service in-process, shows it in its own window,
// and keeps running in the system tray when the window is closed.
const { app, BrowserWindow, Tray, Menu, shell, dialog, ipcMain, nativeImage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const i18n = require('./i18n');

const { t } = i18n;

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
    if (!URL.canParse(url) || new URL(url).origin !== new URL(serviceUrl).origin) { e.preventDefault(); if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); }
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
    { label: t('desktop.tray.open'), click: showWindow },
    { label: t('desktop.tray.admin'), click: () => { showWindow(); win.loadURL(`${serviceUrl}/admin.html`); } },
    { label: t('desktop.tray.browser'), click: () => shell.openExternal(serviceUrl) },
    { label: t('desktop.tray.copyMcp'), click: () => require('electron').clipboard.writeText(`${serviceUrl}/mcp`) },
    { type: 'separator' },
    {
      label: t('desktop.tray.autostart'),
      type: 'checkbox',
      checked: login.openAtLogin,
      enabled: app.isPackaged,
      click: (item) => setAutostart(item.checked),
    },
    { label: t('desktop.tray.openData'), click: () => shell.openPath(dataDir) },
    { type: 'separator' },
    { label: t('desktop.tray.about'), click: () => { showWindow(); win.loadURL(`${serviceUrl}/admin.html#about`); } },
    { label: t('desktop.tray.quit'), click: () => { quitting = true; app.quit(); } },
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
  if (!app.isPackaged) return { ok: false, error: t('desktop.error.devAutostart') };
  setAutostart(on);
  return { ok: true };
});
ipcMain.handle('set-port', (e, port) => {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { ok: false, error: t('desktop.error.portRange') };
  saveSettings({ port });
  return { ok: true };
});
ipcMain.on('relaunch', () => { quitting = true; app.relaunch(); app.quit(); });
ipcMain.on('open-data', () => shell.openPath(dataDir));
ipcMain.on('open-log', () => shell.openPath(path.join(dataDir, 'server.log')));
ipcMain.on('flash', () => { if (win && !win.isFocused()) win.flashFrame(true); });
// The page reports the language it shows (the admin setting, 'auto' resolved by the browser).
ipcMain.on('set-lang', (e, code) => { if (i18n.setLang(String(code)) && tray) tray.setContextMenu(buildTrayMenu()); });

// Language before any page has loaded: the saved setting, 'auto' = the system's languages.
function initLanguage() {
  let setting = 'auto';
  try { setting = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).language; } catch {}
  const system = app.getPreferredSystemLanguages ? app.getPreferredSystemLanguages() : [];
  i18n.setLang(i18n.resolveLang(setting, [...system, app.getLocale()]));
}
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
  initLanguage();
  try {
    const r = await require('../server/server.js').start({ port: PORT, dataDir });
    serviceUrl = r.url;
    if (r.attached) console.log(`[desktop] using the service already running at ${r.url}; it was not started here, so the window is read-only`);
    // The user's key (see server.js): added here to the page's own API calls (fetch) to this service only,
    // never to other ports, images or agent frames, and never visible to the page.
    else {
      session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${serviceUrl}/api/*`] }, (d, done) => {
        const top = !d.frame || !d.frame.parent;
        done({ requestHeaders: d.resourceType === 'xhr' && top ? { ...d.requestHeaders, 'X-HB-Key': r.uiKey } : d.requestHeaders });
      });
    }
  } catch (e) {
    const why = e.code === 'EADDRINUSE' ? t('desktop.error.portInUse', { port: PORT }) : e.message;
    dialog.showErrorBox('Handover Blackboard', t('desktop.error.start', { error: why }));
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
