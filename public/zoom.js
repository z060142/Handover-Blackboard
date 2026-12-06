// Image viewer shared by the board and the admin panel.
// Opens showing the whole image; a click zooms in at that point (drag to pan, no scrollbars);
// another click zooms back out. Esc or a click outside the frame closes it.
import { t } from './i18n.js';

// The --viewer-* variables are set by the themes (themes/<name>.css); the fallbacks are the blackboard.
const CSS = `
.viewer { position: fixed; inset: 0; z-index: 60; background: var(--viewer-veil, rgba(8, 6, 4, .86)); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
.viewer[hidden] { display: none; }
.viewer-frame { position: relative; overflow: hidden; border: 8px solid var(--viewer-edge, #6b4a2f); border-radius: 6px; background: var(--viewer-bg, #1d1712); box-shadow: 0 12px 40px rgba(0, 0, 0, .5); touch-action: none; }
.viewer-frame img { position: absolute; left: 0; top: 0; width: 100%; height: 100%; transform-origin: 0 0; user-select: none; -webkit-user-drag: none; cursor: zoom-in; }
.viewer-frame.zoomed img { cursor: grab; }
.viewer-frame.zoomed.dragging img { cursor: grabbing; }
.viewer-frame.animate img { transition: transform .18s ease-out; }
.viewer-hint { color: var(--viewer-hint, #d9c8ad); font-size: 13px; }
`;

let root, frame, img, hint;
let s = 1, tx = 0, ty = 0, W = 0, H = 0;

function build() {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  root = document.createElement('div');
  root.className = 'viewer';
  root.hidden = true;
  root.innerHTML = '<div class="viewer-frame"><img alt=""></div><div class="viewer-hint"></div>';
  document.body.appendChild(root);
  frame = root.querySelector('.viewer-frame');
  img = frame.querySelector('img');
  hint = root.querySelector('.viewer-hint');

  root.addEventListener('click', (e) => { if (!frame.contains(e.target)) close(); });
  addEventListener('keydown', (e) => {
    if (root.hidden || e.key !== 'Escape') return;
    e.stopImmediatePropagation();
    e.preventDefault();
    close();
  }, true);
  addEventListener('resize', () => { if (!root.hidden) layout(); });
  img.addEventListener('load', layout);

  // Pointer: a press without movement is a click (toggle zoom); with movement it pans.
  let down = null;
  frame.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    down = { x: e.clientX, y: e.clientY, tx, ty, moved: false };
    try { frame.setPointerCapture(e.pointerId); } catch {}
  });
  frame.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    if (!down.moved && Math.hypot(dx, dy) < 4) return;
    down.moved = true;
    if (s === 1) return;
    frame.classList.add('dragging');
    frame.classList.remove('animate');
    tx = down.tx + dx;
    ty = down.ty + dy;
    apply();
  });
  frame.addEventListener('pointerup', (e) => {
    if (!down) return;
    const wasClick = !down.moved;
    down = null;
    frame.classList.remove('dragging');
    if (!wasClick) return;
    const r = frame.getBoundingClientRect();
    toggleZoom(e.clientX - r.left - frame.clientLeft, e.clientY - r.top - frame.clientTop);
  });
  frame.addEventListener('pointercancel', () => { down = null; frame.classList.remove('dragging'); });
}

// Fit the frame to the whole image within the viewport.
function layout() {
  const nw = img.naturalWidth || 800;
  const nh = img.naturalHeight || 600;
  const maxW = innerWidth * 0.92 - 16;
  const maxH = innerHeight * 0.86 - 16;
  const vector = /^data:image\/svg|\.svg(\?|$)/i.test(img.getAttribute('src') || '');
  const k = Math.min(maxW / nw, maxH / nh, vector ? Infinity : 1); // vectors may grow, bitmaps stay <= 1:1
  W = Math.round(nw * k);
  H = Math.round(nh * k);
  frame.style.width = `${W}px`;
  frame.style.height = `${H}px`;
  reset(false);
}

function zoomScale() {
  const real = (img.naturalWidth || W) / W; // 1:1 pixels
  return Math.max(real, 2);
}

function toggleZoom(px, py) {
  frame.classList.add('animate');
  if (s !== 1) { reset(true); return; }
  s = zoomScale();
  tx = px - px * s;
  ty = py - py * s;
  apply();
  frame.classList.add('zoomed');
  hint.textContent = t('zoom.hintZoomed');
}

function reset() {
  s = 1; tx = 0; ty = 0;
  apply();
  frame.classList.remove('zoomed');
  hint.textContent = t('zoom.hint');
}

function apply() {
  // Keep the zoomed image covering the frame.
  tx = Math.min(0, Math.max(W - W * s, tx));
  ty = Math.min(0, Math.max(H - H * s, ty));
  img.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
}

function close() {
  root.hidden = true;
  img.removeAttribute('src');
}

export function openViewer(src, alt = '') {
  if (!root) build();
  frame.classList.remove('animate', 'zoomed', 'dragging');
  img.alt = alt;
  root.hidden = false;
  if (img.getAttribute('src') !== src) img.src = src;
  layout();
}

// Open an inline <svg> (e.g. a flowchart) in the viewer: copy it into a standalone image,
// resolving the page's CSS variables (the active theme's values) and the few class styles it relies on.
export function openSvgElement(svg, alt = '') {
  const cs = getComputedStyle(svg);
  const vb = svg.viewBox.baseVal;
  const root = getComputedStyle(document.documentElement);
  const bg = root.getPropertyValue('--viewer-paper').trim() || root.getPropertyValue('--slate').trim() || '#2c4436';
  const css = `svg{font-family:${cs.fontFamily};font-size:${cs.fontSize}}`
    + '.flow-label-bg{fill:var(--slate-deep, #1f3328);opacity:.9}.flow-edge-label{font-size:12px}';
  const resolve = (s) => s.replace(/var\(--([a-z0-9-]+)(?:,\s*([^)]+))?\)/gi, (m, k, def) => cs.getPropertyValue(`--${k}`).trim() || (def || '').trim() || m);
  const k = 2; // natural size: twice the drawing, so the first zoom step stays sharp
  let s = svg.outerHTML.replace(/^<svg\b[^>]*>/, (open) => open
    .replace(/\s(class|width|height|xmlns)="[^"]*"/g, '')
    .replace(/^<svg/, `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(vb.width * k)}" height="${Math.round(vb.height * k)}" style="background:${bg}"`)
    + `<style>${css}</style>`);
  s = resolve(s);
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  openViewer(`data:image/svg+xml;base64,${btoa(bin)}`, alt);
}
