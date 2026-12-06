// Themes: the list, the wording flavour of each one, and the few drawing parameters CSS cannot
// reach (SVG images, flowchart strokes, agent HTML frames, the desktop title bar).
// The look itself is CSS: style.css is the blackboard (the base), themes/<name>.css the others,
// all switched by <html data-theme="...">.

export const THEMES = ['blackboard', 'whiteboard', 'terminal', 'hud', 'legend'];
export const DEFAULT_THEME = 'blackboard';

// ---------- wording ----------
// The one table of theme-specific terms (zh-TW and en). Keys:
//   name / desc     shown in the admin theme picker
//   surface         what the board surface is called
//   ledge           the bar under the board (aria-label of the footer)
//   empty           no boards yet          emptyArchived   no archived boards
//   blank           a registered board with nothing on it
//   back            the way back to the boards
export const THEME_WORDS = {
  blackboard: {
    'zh-TW': { name: '黑板', desc: '石板、木框和粉筆', surface: '黑板', ledge: '粉筆槽', empty: '黑板還是空的', emptyArchived: '沒有封存的黑板', blank: '（agent 已註冊，黑板還沒寫東西）', back: '回到黑板' },
    en: { name: 'Blackboard', desc: 'Slate, a wooden frame and chalk', surface: 'blackboard', ledge: 'Chalk ledge', empty: 'The blackboard is still empty', emptyArchived: 'No archived blackboards', blank: '(the agent has registered; nothing on the blackboard yet)', back: 'Back to the blackboard' },
  },
  whiteboard: {
    'zh-TW': { name: '白板', desc: '琺瑯白板、鋁框和白板筆', surface: '白板', ledge: '筆槽', empty: '白板還是空的', emptyArchived: '沒有封存的白板', blank: '（agent 已註冊，白板還沒寫東西）', back: '回到白板' },
    en: { name: 'Whiteboard', desc: 'White enamel, an aluminium frame and dry-erase markers', surface: 'whiteboard', ledge: 'Marker tray', empty: 'The whiteboard is still empty', emptyArchived: 'No archived whiteboards', blank: '(the agent has registered; nothing on the whiteboard yet)', back: 'Back to the whiteboard' },
  },
  terminal: {
    'zh-TW': { name: '終端機', desc: '程式編輯器的深色主題與等寬字', surface: '工作區', ledge: '狀態列', empty: '工作區還沒有任何輸出', emptyArchived: '沒有封存的工作區', blank: '（agent 已註冊，還沒有任何輸出）', back: '回到工作區' },
    en: { name: 'Terminal', desc: 'A dark code-editor theme in monospace', surface: 'workspace', ledge: 'Status bar', empty: 'No output in this workspace yet', emptyArchived: 'No archived workspaces', blank: '(the agent has registered; no output yet)', back: 'Back to the workspace' },
  },
  hud: {
    'zh-TW': { name: 'HUD', desc: '科幻介面：半透明面板、細線與光暈', surface: '主控面板', ledge: '指令列', empty: '尚未收到任何訊號', emptyArchived: '沒有封存的主控面板', blank: '（agent 已連線，尚未回傳資料）', back: '回到主控面板' },
    en: { name: 'HUD', desc: 'Sci-fi interface: translucent panels, thin lines and glow', surface: 'console', ledge: 'Command bar', empty: 'No signal received yet', emptyArchived: 'No archived consoles', blank: '(the agent is connected; no data yet)', back: 'Back to the console' },
  },
  legend: {
    'zh-TW': { name: '傳奇', desc: '頂樓落地窗、窗外的賽博龐克城市與蠟筆字', surface: '落地窗', ledge: '窗台', empty: '玻璃上還沒有任何字跡', emptyArchived: '沒有封存的落地窗', blank: '（agent 已註冊，玻璃上還沒寫東西）', back: '回到窗邊' },
    en: { name: 'Legend', desc: 'A penthouse window over a cyberpunk city by day, written on in wax crayon', surface: 'window', ledge: 'Window sill', empty: 'Nothing is written on the glass yet', emptyArchived: 'No archived windows', blank: '(the agent has registered; nothing on the glass yet)', back: 'Back to the window' },
  },
};

// A theme word in the page language (zh-TW for any Chinese locale, English otherwise).
export function themeWord(key, theme = currentTheme(), lang = document.documentElement.lang) {
  const t = THEME_WORDS[theme] || THEME_WORDS[DEFAULT_THEME];
  const l = /^zh/i.test(lang || 'zh') ? 'zh-TW' : 'en';
  return (t[l] && t[l][key]) ?? THEME_WORDS[DEFAULT_THEME][l][key] ?? '';
}

// ---------- what CSS cannot reach ----------
//   scheme    color-scheme of the page and of agent HTML frames
//   webfont   Google Fonts family for CJK text (optional, like the chalk font; falls back offline)
//   fonts     bundled faces [family, file in /fonts, weight range, size-adjust] - the same faces
//             are declared in themes/<name>.css; repeated here for agent HTML frames
//   flow      flowchart strokes: rough = hand jitter (0 = ruler-straight shapes), twice = sketchy
//             second stroke, w = stroke width factor, chamfer = cut box corners
//   titlebar  desktop window controls: [background, symbols, window background (default: the first)]
const INFO = {
  blackboard: { scheme: 'dark', webfont: 'LXGW+WenKai+TC:wght@300;400;700', fonts: [], flow: { rough: 1, twice: true, w: 1 }, titlebar: ['#1f1915', '#e6d3b8', '#1d1712'] },
  whiteboard: { scheme: 'light', webfont: 'Huninn', fonts: [['Shantell Sans', 'shantell-sans.woff2', '300 800', '94%']], flow: { rough: 0.55, twice: false, w: 1.15 }, titlebar: ['#dbe0e5', '#2a313b'] },
  terminal: { scheme: 'dark', fonts: [['JetBrains Mono', 'jetbrains-mono.woff2', '100 800']], flow: { rough: 0, twice: false, w: 0.75 }, titlebar: ['#010409', '#8b949e'] },
  hud: { scheme: 'dark', fonts: [['Rajdhani', 'rajdhani-500.woff2', '400 500', '108%'], ['Rajdhani', 'rajdhani-700.woff2', '600 700', '108%'], ['JetBrains Mono', 'jetbrains-mono.woff2', '100 800']], flow: { rough: 0, twice: false, w: 0.7, chamfer: 7 }, titlebar: ['#030b11', '#7fdcf5'] },
  legend: { scheme: 'light', webfont: 'Iansui', fonts: [['Kalam', 'kalam-400.woff2', '400', '106%'], ['Kalam', 'kalam-700.woff2', '700', '106%']], flow: { rough: 1.1, twice: true, w: 1.25 }, titlebar: ['#dbd4e3', '#1b1640'] },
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
