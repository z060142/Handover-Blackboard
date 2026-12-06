import { openViewer, openSvgElement } from './zoom.js';
import { THEMES, applyTheme, currentTheme, themeWord } from './themes.js';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = { working: '進行中', waiting: '等你回覆', blocked: '卡住', done: '完成', idle: '閒置' };

const state = { status: null, boards: [], filter: 'active', q: '', tab: 'overview', sheet: null, hist: null };

async function api(path, opt = {}) {
  const r = await fetch(path, { ...opt, headers: { 'Content-Type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = err ? 'err' : '';
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}

function confirmBox(text) {
  return new Promise((resolve) => {
    const d = $('#confirm');
    $('#confirm-text').textContent = text;
    d.hidden = false;
    const done = (v) => { d.hidden = true; d.onclick = null; resolve(v); };
    d.onclick = (e) => {
      if (e.target.closest('[data-yes]')) done(true);
      else if (e.target.closest('[data-no]') || e.target === d) done(false);
    };
    $('[data-no]', d).focus();
  });
}

const rel = (iso) => {
  if (!iso) return '—';
  const s = Math.round((Date.now() - new Date(iso)) / 1000);
  if (s < 45) return '剛剛';
  if (s < 3600) return `${Math.round(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小時前`;
  return `${Math.round(s / 86400)} 天前`;
};
const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const dur = (s) => {
  const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
  return d ? `${d} 天 ${h} 小時` : h ? `${h} 小時 ${m} 分` : `${m} 分鐘`;
};

// ---------- tabs ----------
function showTab(tab) {
  state.tab = tab;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('on', s.id === tab));
  history.replaceState(null, '', `#${tab}`);
  if (tab === 'log') loadLog();
  if (tab === 'settings') renderSettings();
  if (tab === 'agents') loadAgents();
}
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });

// ---------- data ----------
async function refresh() {
  try {
    const [s, b] = await Promise.all([api('/api/admin/status'), api('/api/admin/boards')]);
    state.status = s;
    state.boards = b.boards;
    setTheme(s.settings.theme);
    renderOverview();
    renderBoards();
    renderConnect();
    renderAbout();
    renderPerms();
    if (state.hist) refreshHist();
  } catch (e) { toast(`讀取失敗：${e.message}`, true); }
}

let refreshT;
const softRefresh = () => { clearTimeout(refreshT); refreshT = setTimeout(refresh, 150); };

function connect() {
  const es = new EventSource('/api/stream');
  es.onopen = () => { $('#conn').className = 'conn on'; refresh(); };
  es.onerror = () => { $('#conn').className = 'conn off'; };
  es.onmessage = softRefresh;
}

// ---------- overview ----------
function renderOverview() {
  const s = state.status;
  const card = (v, l, cls = '') => `<div class="card ${cls}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`;
  $('#cards').innerHTML = [
    card('運作中', `已執行 ${dur(s.uptime_s)}`, 'green'),
    card(s.boards - s.archived, `使用中的黑板（封存 ${s.archived}）`),
    card(s.waiting, '等你回覆', s.waiting ? 'pink' : ''),
    card(s.unread_by_agents, 'agent 還沒讀的回應', s.unread_by_agents ? 'yellow' : ''),
    card(s.mcp_active_boards, 'MCP 連線中的 agent', 'blue'),
    card(s.viewers, '開著的黑板畫面'),
    card(bytes(s.data_bytes), '資料大小'),
    card(`${s.memory_mb} MB`, '記憶體'),
  ].join('');
  const kv = [
    ['黑板網址', `<a href="/" >${esc(s.url)}</a>`],
    ['MCP', esc(s.mcp_url)],
    ['資料夾', esc(s.data_dir)],
    ['日誌', esc(s.log_file)],
    ['版本', `${esc(s.version)} · Node ${esc(s.node)}${s.electron ? ` · Electron ${esc(s.electron)}` : ''} · PID ${s.pid}`],
    ['啟動時間', new Date(s.started_at).toLocaleString('zh-TW')],
    ['MCP 連線', `${s.mcp_sessions} 個 session，${s.mcp_bound} 個已註冊黑板`],
  ];
  $('#info').innerHTML = kv.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');

  const items = [];
  for (const b of state.boards.filter((x) => !x.archived)) {
    const name = `<a href="/#/b/${encodeURIComponent(b.session_id)}">${esc(b.name)}</a>`;
    if (b.status === 'waiting') items.push(`<li><span class="tag" style="color:var(--pink)">等你回覆</span>${name} — ${esc(b.title)}</li>`);
    if (b.status === 'blocked') items.push(`<li><span class="tag" style="color:var(--red)">卡住</span>${name} — ${esc(b.title)}</li>`);
    if (b.unread_by_agent) items.push(`<li><span class="tag" style="color:var(--yellow)">未讀</span>${name} 還有 ${b.unread_by_agent} 則你的回應沒讀（最後活動 ${rel(b.last_seen_at || b.updated_at)}）</li>`);
    if (b.render && b.render.overflow.length) items.push(`<li><span class="tag" style="color:var(--yellow)">截斷</span>${name} 有 ${b.render.overflow.length} 個區塊在畫面上被截斷</li>`);
  }
  $('#attention').innerHTML = items.join('') || '<li class="muted">一切正常，沒有需要處理的事。</li>';
}

// ---------- boards ----------
function filtered() {
  const q = state.q.trim().toLowerCase();
  return state.boards.filter((b) => {
    if (state.filter === 'active' && b.archived) return false;
    if (state.filter === 'archived' && !b.archived) return false;
    if (!q) return true;
    return [b.name, b.title, b.session_id].some((x) => String(x || '').toLowerCase().includes(q));
  });
}

function renderBoards() {
  const rows = filtered();
  $('#count').textContent = `${rows.length} / ${state.boards.length} 塊`;
  if (!rows.length) { $('#rows').innerHTML = '<tr class="empty-row"><td colspan="12">沒有符合的黑板</td></tr>'; return; }
  $('#rows').innerHTML = rows.map((b) => {
    const conn = b.connected_at ? `<span class="badge ok" title="最後呼叫 ${esc(rel(b.connected_at))}">連線中</span>` : '<span class="badge off">離線</span>';
    const r = b.render;
    const render = !r ? '<span class="badge off">未顯示</span>'
      : r.overflow.length ? `<span class="badge warn" title="${esc(r.overflow.join(', '))}">截斷 ${r.overflow.length}</span>`
        : r.shrunk.length ? `<span class="badge off" title="縮字：${esc(r.shrunk.map((x) => x.id).join(', '))}">縮字 ${r.shrunk.length}</span>`
          : '<span class="badge ok">正常</span>';
    return `<tr class="${b.archived ? 'archived' : ''}" data-sid="${esc(b.session_id)}">
      <td title="${esc(STATUS[b.status] || b.status)}"><span class="dot ${esc(b.status)}"></span></td>
      <td class="who"><b>${esc(b.name)}</b><span>${esc(b.title)}</span></td>
      <td><span class="sid" data-act="copy-sid" title="點擊複製：${esc(b.session_id)}">${esc(b.session_id.length > 18 ? `${b.session_id.slice(0, 18)}…` : b.session_id)}</span></td>
      <td class="num"><button type="button" class="link" data-act="pages" title="頁面與歷史紀錄">${b.pages}/${b.max_pages}${b.max_pages_override ? '*' : ''}</button></td>
      <td class="num">${b.blocks}</td>
      <td class="num">${b.unread_by_agent ? `<span class="badge hot">${b.unread_by_agent}</span>` : '0'}</td>
      <td class="num">${b.thread}</td>
      <td class="nowrap" title="${esc(b.updated_at)}">${rel(b.last_seen_at || b.updated_at)}</td>
      <td>${conn}</td>
      <td>${render}</td>
      <td class="num">${bytes(b.bytes)}</td>
      <td class="actions">
        <button type="button" data-act="open">開啟</button>
        <button type="button" data-act="pages">歷史</button>
        <button type="button" data-act="raw">JSON</button>
        <button type="button" data-act="archive">${b.archived ? '取消封存' : '封存'}</button>
        <button type="button" data-act="delete" class="danger">刪除</button>
      </td></tr>`;
  }).join('');
}

$('#filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.filter = b.dataset.f;
  document.querySelectorAll('#filter button').forEach((x) => x.classList.toggle('on', x === b));
  renderBoards();
});
$('#search').addEventListener('input', (e) => { state.q = e.target.value; renderBoards(); });

$('#rows').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]');
  const tr = e.target.closest('tr[data-sid]');
  if (!act || !tr) return;
  const sid = tr.dataset.sid;
  const b = state.boards.find((x) => x.session_id === sid);
  const enc = encodeURIComponent(sid);
  try {
    switch (act.dataset.act) {
      case 'copy-sid': await navigator.clipboard.writeText(sid); toast('已複製 session id'); break;
      case 'open': location.href = `/#/b/${enc}`; break;
      case 'raw': openSheet(sid); break;
      case 'pages': openHist(sid); break;
      case 'archive':
        await api(`/api/admin/boards/${enc}/archive`, { method: 'POST', body: { archived: !b.archived } });
        toast(b.archived ? '已取消封存' : '已封存');
        break;
      case 'delete':
        if (!await confirmBox(`刪除「${b.name}」的黑板？內容、回應、留言和圖片都會一起刪除，無法復原。如果這個 agent 之後重新註冊，會得到一塊空白黑板。`)) return;
        await api(`/api/admin/boards/${enc}/delete`, { method: 'POST', body: {} });
        toast('已刪除');
        break;
      default:
    }
  } catch (err) { toast(err.message, true); }
});

// ---------- appearance (theme) ----------
function setTheme(name) {
  // The version preview is drawn in the theme too: reload it when the theme changed.
  if (applyTheme(name) && state.hist) $('#hist-frame').contentWindow?.location.reload();
  renderThemes();
}
// One swatch per theme: the miniature is drawn by admin.css from data-swatch, the names and
// descriptions come from the wording table in themes.js.
function renderThemes() {
  const list = $('#theme-list');
  const cur = currentTheme();
  if (!list.children.length) {
    list.innerHTML = THEMES.map((t) => `<button type="button" class="theme-opt" role="radio" data-pick="${t}">
      <span class="swatch" data-swatch="${t}" aria-hidden="true"><i class="sw-tab"></i><i class="sw-board"><i class="sw-title"></i><i class="sw-line"></i><i class="sw-line s"></i><i class="sw-dots"></i></i><i class="sw-ledge"></i></span>
      <b>${esc(themeWord('name', t))}</b><span class="theme-desc">${esc(themeWord('desc', t))}</span></button>`).join('');
  }
  for (const b of list.children) { b.classList.toggle('on', b.dataset.pick === cur); b.setAttribute('aria-checked', b.dataset.pick === cur); }
  // Themed wording (the table in themes.js): the way back, and the tab that lists the boards.
  $('.back').textContent = `← ${themeWord('back')}`;
  $('#tabs [data-tab="boards"]').textContent = themeWord('surface').replace(/^[a-z]/, (c) => c.toUpperCase());
}
$('#theme-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-pick]');
  if (!b || b.dataset.pick === currentTheme()) return;
  try {
    const r = await api('/api/admin/settings', { method: 'POST', body: { theme: b.dataset.pick } });
    setTheme(r.settings.theme);
    toast(`外觀：${themeWord('name', r.settings.theme)}`); // new UI string (i18n)
  } catch (err) { toast(err.message, true); }
});

// ---------- agent permissions (global) ----------
function renderPerms() {
  const s = state.status && state.status.settings;
  if (!s) return;
  if (document.activeElement !== $('#opt-pages')) $('#opt-pages').value = s.max_pages;
  $('#opt-trust').checked = s.trust_mode;
}
$('#btn-pages').addEventListener('click', async () => {
  const n = Math.round(Number($('#opt-pages').value));
  if (!(n >= 1 && n <= 10)) return toast('頁數要在 1 到 10 之間', true);
  try {
    await api('/api/admin/settings', { method: 'POST', body: { max_pages: n } });
    toast(`每個 agent 最多 ${n} 個頁面；已經超過的頁面會保留，但不能再新增`);
  } catch (e) { toast(e.message, true); }
});
$('#opt-trust').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (on && !await confirmBox('開啟放權模式？agent 可以在黑板上放自己寫的 HTML 和 JavaScript（在隔離的 iframe 裡執行），也可以替區塊加上 popup。只建議在你信任這些 agent 時開啟。')) { e.target.checked = false; return; }
  try {
    await api('/api/admin/settings', { method: 'POST', body: { trust_mode: on } });
    toast(on ? '已開啟放權模式' : '已關閉放權模式，agent 的 HTML 區塊會改成提示文字');
  } catch (err) { toast(err.message, true); e.target.checked = !on; }
});

// ---------- pages & history ----------
async function openHist(sid) {
  state.hist = { sid, page: null, rev: null };
  $('#hist').hidden = false;
  await refreshHist();
}
async function refreshHist() {
  const h = state.hist;
  const b = state.boards.find((x) => x.session_id === h.sid);
  if (!b) { closeHist(); return; }
  if (!h.page || !b.page_list.some((p) => p.id === h.page)) h.page = b.page_list[0].id;
  $('#hist-title').textContent = `${b.name} · 頁面與歷史紀錄`;
  $('#hist-page').innerHTML = b.page_list.map((p) => `<option value="${esc(p.id)}" ${p.id === h.page ? 'selected' : ''}>${esc(p.title || p.id)}（${esc(p.id)}）</option>`).join('');
  const global = state.status.settings.max_pages;
  $('#hist-limit').innerHTML = `<option value="">跟隨全域（${global}）</option>`
    + Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}" ${b.max_pages_override === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('');
  try {
    const r = await api(`/api/admin/boards/${encodeURIComponent(h.sid)}/history?page=${encodeURIComponent(h.page)}`);
    h.versions = r.versions;
    h.current = r.current_rev;
    if (!h.rev || !r.versions.some((v) => v.rev === h.rev)) h.rev = r.versions[0] ? r.versions[0].rev : null;
    renderHistList();
  } catch (e) { toast(e.message, true); }
}
function renderHistList() {
  const h = state.hist;
  const SRC = { restore: '還原', agent: '' };
  $('#hist-list').innerHTML = h.versions.length ? h.versions.map((v) => `<li data-rev="${v.rev}" class="${v.rev === h.rev ? 'on' : ''}">
      <b>rev ${v.rev}</b>${v.rev === h.current ? '<i class="cur">目前</i>' : ''}${SRC[v.source] ? `<i class="src">${SRC[v.source]}</i>` : ''}
      <span>${esc(new Date(v.at).toLocaleString('zh-TW'))} · ${esc(rel(v.at))}</span>
      <span>${esc(v.title || '（無標題）')} · ${v.blocks} 個區塊 · ${esc(STATUS[v.status] || v.status)}</span></li>`).join('')
    : '<li class="muted">這個頁面還沒有歷史紀錄（1.1 之後的更新才會記錄）</li>';
  const v = h.versions.find((x) => x.rev === h.rev);
  $('#hist-info').textContent = v ? `rev ${v.rev} · ${new Date(v.at).toLocaleString('zh-TW')}${v.rev === h.current ? ' · 目前顯示中的版本' : ''}` : '';
  $('#hist-restore').disabled = !v || v.rev === h.current;
  const src = v ? `/preview.html?sid=${encodeURIComponent(h.sid)}&page=${encodeURIComponent(h.page)}&rev=${v.rev}` : 'about:blank';
  if ($('#hist-frame').getAttribute('src') !== src) $('#hist-frame').setAttribute('src', src);
}
function closeHist() { state.hist = null; $('#hist').hidden = true; $('#hist-frame').setAttribute('src', 'about:blank'); }
$('#hist [data-close]').addEventListener('click', closeHist);
$('#hist-list').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-rev]');
  if (!li) return;
  state.hist.rev = Number(li.dataset.rev);
  renderHistList();
});
$('#hist-page').addEventListener('change', (e) => { state.hist.page = e.target.value; state.hist.rev = null; refreshHist(); });
$('#hist-limit').addEventListener('change', async (e) => {
  try {
    const r = await api(`/api/admin/boards/${encodeURIComponent(state.hist.sid)}/max-pages`, { method: 'POST', body: { max_pages: e.target.value ? Number(e.target.value) : null } });
    toast(`這個 agent 最多 ${r.max_pages} 個頁面`);
  } catch (err) { toast(err.message, true); }
});
$('#hist-restore').addEventListener('click', async () => {
  const h = state.hist;
  if (!await confirmBox(`把「${h.page}」頁還原成 rev ${h.rev}？目前的內容會被取代（仍保留在歷史紀錄裡），agent 會收到通知。`)) return;
  try {
    await api(`/api/admin/boards/${encodeURIComponent(h.sid)}/restore`, { method: 'POST', body: { page: h.page, rev: h.rev } });
    h.rev = null;
    toast('已還原');
  } catch (err) { toast(err.message, true); }
});
addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.hist && $('#confirm').hidden) closeHist(); });

// ---------- raw JSON sheet ----------
async function openSheet(sid) {
  try {
    const raw = await api(`/api/admin/boards/${encodeURIComponent(sid)}/raw`);
    state.sheet = raw;
    $('#sheet-title').textContent = `${raw.name} · ${raw.session_id}`;
    $('#sheet-body').textContent = JSON.stringify(raw, null, 2);
    $('#sheet').hidden = false;
  } catch (e) { toast(e.message, true); }
}
$('#sheet [data-close]').addEventListener('click', () => { $('#sheet').hidden = true; });
$('#sheet-export').addEventListener('click', () => {
  if (!state.sheet) return;
  const blob = new Blob([JSON.stringify(state.sheet, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `board-${state.sheet.session_id.replace(/[^\w-]/g, '_')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---------- connect ----------
function renderConnect() {
  const s = state.status;
  $('#cmd-mcp').textContent = `claude mcp add --transport http --scope user blackboard ${s.mcp_url}`;
  $('#mcp-url').textContent = s.mcp_url;
  $('#curl').textContent = [
    `# 1. 註冊，取得 token`,
    `curl -s -X POST ${s.url}/api/agent/register -H "Content-Type: application/json" -d "{\\"session_id\\":\\"my-session\\",\\"name\\":\\"My agent\\"}"`,
    ``,
    `# 2. 畫黑板（Authorization: Bearer <token>）`,
    `curl -s -X PUT ${s.url}/api/agent/board -H "Content-Type: application/json" -H "Authorization: Bearer <token>" -d @board.json`,
    ``,
    `# 3. 等使用者回應（最多 60 秒）`,
    `curl -s "${s.url}/api/agent/inbox?wait=60" -H "Authorization: Bearer <token>"`,
  ].join('\n');
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  await navigator.clipboard.writeText($(`#${b.dataset.copy}`).textContent);
  toast('已複製');
});

// ---------- about ----------
function renderAbout() {
  const s = state.status;
  $('#about-info').innerHTML = [
    ['版本', esc(s.version)],
    ['執行環境', `Node ${esc(s.node)}${s.electron ? ` · Electron ${esc(s.electron)}` : ''}`],
    ['模式', s.electron ? '桌面程式' : '獨立服務'],
    ['黑板類型', '17 種區塊 · 宣告式排版 · 每個 agent 最多 10 頁'],
  ].map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}
document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-zoom]');
  if (img) openViewer(img.src, img.alt);
  const flow = e.target.closest('svg.flow');
  if (flow) openSvgElement(flow, flow.getAttribute('aria-label') || '');
});

// ---------- agent integrations ----------
const AG_STATE = {
  configured: ['ok', '已設定'], outdated: ['warn', '位址不符，需更新'], absent: ['off', '未設定'], error: ['hot', '設定檔有問題'],
};
let agents = [];
const openSnippets = new Set();
async function loadAgents() {
  try {
    const r = await api('/api/admin/integrations');
    agents = r.agents;
    $('#ag-url').textContent = r.mcp_url;
    renderAgents();
  } catch (e) { toast(e.message, true); }
}
function renderAgents() {
  const installed = agents.filter((a) => a.installed);
  const done = installed.filter((a) => a.state === 'configured').length;
  $('#ag-summary').textContent = `偵測到 ${installed.length} 個已安裝，${done} 個已設定`;
  $('#btn-add-all').disabled = !installed.some((a) => a.state !== 'configured' && a.writable);
  const sorted = [...agents].sort((a, b) => Number(b.installed) - Number(a.installed));
  $('#agent-list').innerHTML = sorted.map((a) => {
    const [cls, label] = AG_STATE[a.state] || ['off', a.state];
    const canWrite = a.writable;
    const btn = a.state === 'configured'
      ? `<button type="button" class="btn ghost" data-ag="remove">移除</button>`
      : `<button type="button" class="btn" data-ag="add" ${canWrite ? '' : 'disabled'}>${a.state === 'outdated' ? '更新' : '加入'}</button>${a.state === 'outdated' ? '<button type="button" class="btn ghost" data-ag="remove">移除</button>' : ''}`;
    return `<div class="agent ${a.installed ? '' : 'not-installed'}" data-id="${esc(a.id)}">
      <div class="agent-head"><b>${esc(a.name)}</b>${a.verified ? '' : '<span class="unverified" title="設定格式來自社群慣例，未從官方文件確認">格式未經官方確認</span>'}
        <span class="badge ${a.installed ? cls : 'off'}">${a.installed ? label : '未偵測到'}</span></div>
      <div class="path">${esc(a.file)}</div>
      ${a.note ? `<div class="note">${esc(a.note)}</div>` : ''}
      ${a.reason ? `<div class="reason">${esc(a.reason)}</div>` : ''}
      <div class="agent-actions">${btn}<button type="button" class="link" data-ag="snippet">手動設定</button></div>
      ${openSnippets.has(a.id) ? `<pre>${esc(a.snippet)}</pre><div class="agent-actions"><button type="button" class="btn ghost" data-ag="copy">複製</button></div>` : ''}
    </div>`;
  }).join('');
}
$('#agent-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ag]');
  const card = e.target.closest('.agent');
  if (!b || !card) return;
  const a = agents.find((x) => x.id === card.dataset.id);
  const act = b.dataset.ag;
  if (act === 'snippet') { if (openSnippets.has(a.id)) openSnippets.delete(a.id); else openSnippets.add(a.id); renderAgents(); return; }
  if (act === 'copy') { await navigator.clipboard.writeText(a.snippet); toast('已複製'); return; }
  if (act === 'remove' && !await confirmBox(`從 ${a.name} 的設定移除 blackboard？`)) return;
  b.disabled = true;
  try {
    const r = await api(`/api/admin/integrations/${a.id}`, { method: 'POST', body: { action: act } });
    toast(`${a.name}：${act === 'add' ? '已加入' : '已移除'}${r.backup ? '（已備份原設定）' : ''}，請重新啟動它`);
  } catch (err) { toast(err.message, true); }
  loadAgents();
});
$('#btn-add-all').addEventListener('click', async () => {
  const todo = agents.filter((a) => a.installed && a.state !== 'configured' && a.writable);
  if (!todo.length) return;
  if (!await confirmBox(`把 blackboard 加入這些 agent 的設定？\n${todo.map((a) => a.name).join('、')}\n修改前會先備份原設定檔。`)) return;
  const fails = [];
  for (const a of todo) {
    try { await api(`/api/admin/integrations/${a.id}`, { method: 'POST', body: { action: 'add' } }); } catch (err) { fails.push(`${a.name}：${err.message}`); }
  }
  toast(fails.length ? `部分失敗：${fails.join('；')}` : `已加入 ${todo.length} 個 agent，請重新啟動它們`, !!fails.length);
  loadAgents();
});

// ---------- settings ----------
async function renderSettings() {
  const body = $('#desktop-body');
  if (!window.desktop) {
    body.innerHTML = '<p class="muted">目前在瀏覽器中開啟。開機自動啟動與連接埠設定請在桌面程式的管理面板操作。</p>';
  } else {
    const info = await window.desktop.info();
    body.innerHTML = `
      <div class="row"><label class="switch"><input type="checkbox" id="opt-autostart" ${info.autostart ? 'checked' : ''} ${info.packaged ? '' : 'disabled'}><span></span>登入 Windows 時自動在背景啟動</label>
        ${info.packaged ? '' : '<span class="muted">（開發模式無法設定，安裝版才有）</span>'}</div>
      <div class="row"><span>連接埠</span><input type="number" class="num-input" id="opt-port" value="${info.configured_port || info.port}" min="1024" max="65535">
        <button type="button" class="btn" id="btn-port">儲存</button><span class="muted">目前使用 ${info.port}；變更後需重新啟動，agent 的 MCP 位址也要跟著改</span></div>
      <div class="row"><button type="button" class="btn ghost" id="btn-open-data">開啟資料夾</button><button type="button" class="btn ghost" id="btn-relaunch">重新啟動程式</button></div>`;
    $('#opt-autostart').addEventListener('change', async (e) => {
      const r = await window.desktop.setAutostart(e.target.checked);
      if (!r.ok) { toast(r.error, true); e.target.checked = !e.target.checked; } else toast(e.target.checked ? '已開啟開機啟動' : '已關閉開機啟動');
    });
    $('#btn-port').addEventListener('click', async () => {
      const r = await window.desktop.setPort($('#opt-port').value);
      if (!r.ok) toast(r.error, true); else toast('已儲存，重新啟動後生效');
    });
    $('#btn-open-data').addEventListener('click', () => window.desktop.openData());
    $('#btn-relaunch').addEventListener('click', async () => {
      if (await confirmBox('重新啟動程式？服務會中斷幾秒，agent 的 MCP 連線會在下次呼叫時自動重連。')) window.desktop.relaunch();
    });
  }
  const opt = $('#opt-notify');
  opt.checked = localStorage.getItem('hb.notify') !== 'off';
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  $('#notify-state').innerHTML = perm === 'granted' ? '系統通知權限：已允許'
    : perm === 'denied' ? '系統通知權限：已被封鎖，請到瀏覽器的網站設定開啟'
      : perm === 'unsupported' ? '這個瀏覽器不支援通知'
        : '系統通知權限：尚未允許 <button type="button" class="btn ghost" id="btn-perm">允許通知</button>';
  $('#btn-perm')?.addEventListener('click', async () => { await Notification.requestPermission(); renderSettings(); });
}
$('#opt-notify').addEventListener('change', (e) => {
  localStorage.setItem('hb.notify', e.target.checked ? 'on' : 'off');
  toast(e.target.checked ? '已開啟通知' : '已關閉通知');
});

$('#btn-archive-idle').addEventListener('click', async () => {
  const days = Number($('#idle-days').value);
  if (!(days > 0)) return toast('請輸入天數', true);
  if (!await confirmBox(`封存所有超過 ${days} 天沒有更新的黑板？之後可以在「已封存」裡取消封存。`)) return;
  const r = await api('/api/admin/cleanup', { method: 'POST', body: { archive_idle_days: days } });
  toast(`封存了 ${r.archived} 塊黑板`);
});
$('#btn-delete-archived').addEventListener('click', async () => {
  const n = state.boards.filter((b) => b.archived).length;
  if (!n) return toast('沒有已封存的黑板');
  if (!await confirmBox(`永久刪除 ${n} 塊已封存的黑板？內容、回應、留言和圖片都會刪除，無法復原。`)) return;
  const r = await api('/api/admin/cleanup', { method: 'POST', body: { delete_archived: true } });
  toast(`刪除了 ${r.deleted} 塊黑板`);
});

// ---------- log ----------
let logTimer;
async function loadLog() {
  try {
    const { lines } = await api('/api/admin/log?lines=400');
    const view = $('#logview');
    const atBottom = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
    view.innerHTML = lines.map((l) => {
      const cls = l.includes('[error]') ? 'e' : l.includes('[warn]') ? 'w' : '';
      return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
    }).join('\n') || '（日誌是空的）';
    if (atBottom) view.scrollTop = view.scrollHeight;
    if (state.status) $('#log-path').textContent = state.status.log_file;
  } catch (e) { toast(e.message, true); }
}
$('#btn-log-refresh').addEventListener('click', loadLog);
$('#opt-log-auto').addEventListener('change', (e) => {
  clearInterval(logTimer);
  if (e.target.checked) logTimer = setInterval(() => { if (state.tab === 'log') loadLog(); }, 3000);
});
if (window.desktop) {
  $('#btn-log-open').hidden = false;
  $('#btn-log-open').addEventListener('click', () => window.desktop.openLog());
}

addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('#sheet').hidden = true; }
});
setInterval(() => { if (state.tab === 'overview' || state.tab === 'boards') refresh(); }, 30000);

const initial = location.hash.slice(1);
if (['overview', 'boards', 'agents', 'connect', 'settings', 'log', 'about'].includes(initial)) showTab(initial);
applyTheme(document.documentElement.dataset.theme); // the server put the active theme on <html>
connect();
