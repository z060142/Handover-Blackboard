'use strict';
// Render public/favicon.svg to transparent PNG icons (desktop app, server edition, web app). Run: npx electron desktop/make-icons.js
// Offscreen capture has no alpha, so the SVG is drawn on black and on white and alpha is
// recovered from the difference.
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const svg = fs.readFileSync(path.join(__dirname, '..', 'public', 'favicon.svg'), 'utf8');
const out = path.join(__dirname, 'icons');
const SIZE = 512;

// A Windows .ico (for the server edition's launcher and installer) made of PNG images, one per size.
function toIco(img) {
  const pngs = [16, 24, 32, 48, 64, 128, 256].map((s) => [s, img.resize({ width: s, height: s, quality: 'best' }).toPNG()]);
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach(([s, png], i) => {
    const e = 6 + 16 * i;
    head[e] = s & 255; head[e + 1] = s & 255; // 256 is written as 0
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(off, e + 12);
    off += png.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p[1])]);
}
module.exports = { toIco };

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
  fs.writeFileSync(path.join(out, 'icon.ico'), toIco(img));
  // Web app icons (public/manifest.webmanifest); iOS draws a transparent touch icon on black, so that one is opaque.
  const web = path.join(__dirname, '..', 'public', 'icons');
  fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(web, 'icon-512.png'), img.toPNG());
  fs.writeFileSync(path.join(web, 'icon-192.png'), img.resize({ width: 192, height: 192, quality: 'best' }).toPNG());
  fs.writeFileSync(path.join(web, 'apple-touch-icon.png'), (await capture('#17120e')).resize({ width: 180, height: 180, quality: 'best' }).toPNG());
  console.log('icons written to', out, 'and', web);
  app.quit();
});
