import { t } from './i18n.js';
// Themes: the list, the wording flavour of each one, and the few drawing parameters CSS cannot
// reach (SVG images, flowchart strokes, agent HTML frames, the desktop title bar).
// The look itself is CSS: style.css is the blackboard (the base), themes/<name>.css the others,
// all switched by <html data-theme="...">.

export const THEMES = ['blackboard', 'whiteboard', 'terminal', 'hud', 'legend', 'newspaper', 'notes'];
export const DEFAULT_THEME = 'blackboard';

// ---------- wording ----------
// Theme-specific terms live in the i18n dictionaries as theme.<theme>.<key>:
//   name / desc     shown in the admin theme picker
//   surface         the admin tab that lists the boards
//   ledge           the bar under the board (aria-label of the footer)
//   empty           no boards yet          emptyArchived   no archived boards
//   blank           a registered board with nothing on it
//   back            the way back to the boards
export function themeWord(key, theme = currentTheme()) {
  return t(`theme.${THEMES.includes(theme) ? theme : DEFAULT_THEME}.${key}`);
}

// ---------- what CSS cannot reach ----------
//   scheme    color-scheme of the page and of agent HTML frames
//   webfont   Google Fonts family for CJK text (optional, like the chalk font; falls back offline)
//   fonts     bundled faces [family, file in /fonts, weight range, size-adjust] - the same faces
//             are declared in themes/<name>.css; repeated here for agent HTML frames
//   flow      flowchart strokes: rough = hand jitter (0 = ruler-straight shapes), twice = sketchy
//             second stroke, w = stroke width factor, chamfer = cut box corners, hard = diagrams
//             with angled lines and square boxes (mind map branches turn at right angles)
//   titlebar  desktop window controls: [background, symbols, window background (default: the first)]
const INFO = {
  blackboard: { scheme: 'dark', webfont: 'LXGW+WenKai+TC:wght@300;400;700', fonts: [], flow: { rough: 1, twice: true, w: 1 }, titlebar: ['#1f1915', '#e6d3b8', '#1d1712'] },
  whiteboard: { scheme: 'light', webfont: 'Huninn', fonts: [['Shantell Sans', 'shantell-sans.woff2', '300 800', '94%']], flow: { rough: 0.55, twice: false, w: 1.15 }, titlebar: ['#dbe0e5', '#2a313b'] },
  terminal: { scheme: 'dark', fonts: [['JetBrains Mono', 'jetbrains-mono.woff2', '100 800']], flow: { rough: 0, twice: false, w: 0.75, hard: true }, titlebar: ['#010409', '#8b949e'] },
  hud: { scheme: 'dark', fonts: [['Rajdhani', 'rajdhani-500.woff2', '400 500', '108%'], ['Rajdhani', 'rajdhani-700.woff2', '600 700', '108%'], ['JetBrains Mono', 'jetbrains-mono.woff2', '100 800']], flow: { rough: 0, twice: false, w: 0.7, chamfer: 7, hard: true }, titlebar: ['#030b11', '#7fdcf5'] },
  newspaper: { scheme: 'light', webfont: 'Noto+Serif+TC:wght@400;700;900&family=Old+Standard+TT:ital,wght@0,400;0,700;1,400&family=UnifrakturMaguntia', fonts: [], flow: { rough: 0, twice: false, w: 0.85 }, titlebar: ['#34322e', '#ddd3bb'] },
  notes: { scheme: 'light', webfont: 'Patrick+Hand', fonts: [], flow: { rough: 0.6, twice: false, w: 1 }, titlebar: ['#3d3732', '#e9dcc8'] },
  legend: { scheme: 'dark', webfont: 'Iansui', fonts: [['Kalam', 'kalam-400.woff2', '400', '106%'], ['Kalam', 'kalam-700.woff2', '700', '106%']], flow: { rough: 1, twice: true, w: 1.1 }, titlebar: ['#05090d', '#bfeeff'] },
};
const GOOGLE_FONTS = 'https://fonts.googleapis.com/css2?display=swap&family=';

export function currentTheme() {
  const t = document.documentElement.dataset.theme;
  return THEMES.includes(t) ? t : DEFAULT_THEME;
}
export const flowStyle = () => INFO[currentTheme()].flow;

// The active theme's palette, read from the CSS custom properties (so the CSS stays the one source).
const COLOR_VARS = ['chalk', 'chalk-2', 'chalk-dim', 'chalk-line', 'muted', 'yellow', 'pink', 'red', 'blue', 'green', 'orange', 'accent', 'slate', 'slate-deep'];
const BLACKBOARD = { chalk: '#efece2', 'chalk-2': 'rgba(239,236,226,.78)', 'chalk-dim': 'rgba(239,236,226,.52)', 'chalk-line': 'rgba(239,236,226,.24)',
  yellow: '#f4dc7a', pink: '#f4a3b8', red: '#ef8075', blue: '#95cbef', green: '#addf9f', orange: '#f4b676', slate: '#2c4436' };
let cache = null;
export function themeVars() {
  const name = currentTheme();
  if (cache && cache.name === name) return cache;
  const cs = getComputedStyle(document.documentElement);
  const read = (k) => cs.getPropertyValue(`--${k}`).trim();
  const colors = {};
  for (const k of COLOR_VARS) { const v = read(k) || BLACKBOARD[k]; if (v) colors[k] = v; }
  const out = { name, colors, hand: read('hand'), mono: read('mono') };
  if (read('chalk')) cache = out; // not before the stylesheets are in
  return out;
}

// Head markup that gives a sandboxed agent HTML frame the active theme: fonts, colour scheme,
// the documented colour variables and the text font.
const FRAME_VARS = ['chalk', 'chalk-2', 'chalk-dim', 'yellow', 'pink', 'red', 'blue', 'green', 'orange', 'slate'];
export function themeFrame() {
  const t = INFO[currentTheme()];
  const v = themeVars();
  const link = (fam) => `<link rel="stylesheet" href="${GOOGLE_FONTS}${fam}">`;
  const faces = t.fonts.map(([fam, file, weight, adjust]) => `@font-face{font-family:'${fam}';src:url(${location.origin}/fonts/${file}) format('woff2');font-weight:${weight};${adjust ? `size-adjust:${adjust};` : ''}}`).join('');
  return {
    scheme: t.scheme,
    links: (t.webfont ? link(t.webfont) : '') + (t.webfont !== INFO.blackboard.webfont && /LXGW/.test(v.hand) ? link(INFO.blackboard.webfont) : ''),
    css: `${faces}:root{color-scheme:${t.scheme};${FRAME_VARS.map((k) => `--${k}:${v.colors[k]}`).join(';')}}`,
    font: v.hand || "'LXGW WenKai TC','Klee One','Microsoft JhengHei UI','PingFang TC','Noto Sans TC',sans-serif",
  };
}

// Switch the page to a theme. Returns true when the look changed (callers then redraw what was
// rendered with the old palette).
let applied = null;
export function applyTheme(name) {
  const t = THEMES.includes(name) ? name : DEFAULT_THEME;
  if (applied === t) return false;
  const root = document.documentElement;
  const changed = applied !== null || (root.dataset.theme || DEFAULT_THEME) !== t;
  applied = t;
  root.dataset.theme = t;
  cache = null;
  // CJK web font of the theme, loaded on demand (the chalk font is linked by the pages themselves).
  const fam = INFO[t].webfont;
  let link = document.getElementById('hb-webfont');
  if (fam && fam !== INFO.blackboard.webfont) {
    if (!link) { link = document.createElement('link'); link.id = 'hb-webfont'; link.rel = 'stylesheet'; document.head.appendChild(link); }
    if (link.getAttribute('href') !== GOOGLE_FONTS + fam) link.href = GOOGLE_FONTS + fam;
  }
  document.getElementById('ledge')?.setAttribute('aria-label', themeWord('ledge', t));
  // Desktop app: the window controls sit on the page, give them the theme's colours.
  window.desktop?.setTitleBar?.({ color: INFO[t].titlebar[0], symbolColor: INFO[t].titlebar[1], background: INFO[t].titlebar[2] || INFO[t].titlebar[0] });
  return changed;
}
