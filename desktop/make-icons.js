'use strict';
// Render public/favicon.svg to transparent PNG icons. Run: npx electron desktop/make-icons.js
// Offscreen capture has no alpha, so the SVG is drawn on black and on white and alpha is
// recovered from the difference.
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const svg = fs.readFileSync(path.join(__dirname, '..', 'public', 'favicon.svg'), 'utf8');
const out = path.join(__dirname, 'icons');
const SIZE = 512;

let win;
async function capture(bg) {
  if (!win) {
    win = new BrowserWindow({ width: SIZE, height: SIZE, show: false, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
    const html = `<html><body style="margin:0"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${SIZE}" height="${SIZE}"></body></html>`;
    await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  }
  await win.webContents.executeJavaScript(`document.body.style.background='${bg}'`);
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
  return img.resize({ width: SIZE, height: SIZE });
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const k = (await capture('#000')).toBitmap(); // BGRA
  const w = (await capture('#fff')).toBitmap();
  const px = Buffer.alloc(k.length);
  for (let i = 0; i < k.length; i += 4) {
    const a = 255 - Math.min(255, Math.max(0, ((w[i] - k[i]) + (w[i + 1] - k[i + 1]) + (w[i + 2] - k[i + 2])) / 3));
    for (let c = 0; c < 3; c++) px[i + c] = a ? Math.min(255, Math.round((k[i + c] * 255) / a)) : 0;
    px[i + 3] = a;
  }
  const img = nativeImage.createFromBitmap(px, { width: SIZE, height: SIZE });
  fs.writeFileSync(path.join(out, 'icon.png'), img.toPNG());
  fs.writeFileSync(path.join(out, 'tray.png'), img.resize({ width: 32, height: 32, quality: 'best' }).toPNG());
  console.log('icons written to', out);
  app.quit();
});
