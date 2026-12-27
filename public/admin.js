import { openViewer, openSvgElement } from './zoom.js';
import { keyHeader } from './key.js';
import { t, LANGS, lang, isRtl, setLang, onLangChange, apiError, relTime, fmtDateTime, fmtDuration, fmtBytes } from './i18n.js';
import { THEMES, applyTheme, currentTheme, themeWord } from './themes.js';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Board status as a compact label ("blocked" has a shorter form here than on the board itself).
const statusLabel = (s) => (s === 'blocked' ? t('status.blockedShort') : ['working', 'waiting', 'done', 'idle'].includes(s) ? t(`status.${s}`) : s);

const state = { status: null, boards: [], filter: 'active', q: '', tab: 'overview', sheet: null, hist: null };

async function api(path, opt = {}) {
  const r = await fetch(path, { ...opt, headers: { 'Content-Type': 'application/json', ...keyHeader() }, body: opt.body ? JSON.stringify(opt.body) : undefined })
    .catch(() => { throw new Error(t('error.network')); });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiError(data, r.status));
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

const rel = relTime;
const bytes = fmtBytes;
const dur = fmtDuration;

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
    if (await setLang(s.settings.language)) return; // changed: onLangChange (below) redraws everything
    setTheme(s.settings.theme);
    renderAll();
  } catch (e) { toast(t('common.loadFailedWith', { error: e.message }), true); }
}

// Parts this host does not offer are hidden (see features in server/routes.js).
function applyFeatures() {
  const f = state.status.features || {};
  const off = { agents: f.integrations === false, log: f.log === false };
  for (const [tab, hide] of Object.entries(off)) $(`#tabs [data-tab="${tab}"]`).hidden = hide;
  if (off[state.tab]) showTab('overview');
  $('#wake-row').hidden = $('#wake-desc').hidden = f.wake === false;
  $('#setup-panel').hidden = !f.setup_url;
  if (f.setup_url) $('#setup-link').href = f.setup_url;
  $('#mcp-panel').hidden = !!f.setup_url;
  $('#rest-panel').hidden = f.agent_rest === false;
}

function renderAll() {
  applyFeatures();
  renderOverview();
  renderBoards();
  renderAgentsIntro();
  renderConnect();
  renderAbout();
  renderAppearance();
  renderThemes();
  renderPerms();
  if (state.hist) refreshHist();
}

let refreshT;
const softRefresh = () => { clearTimeout(refreshT); refreshT = setTimeout(refresh, 150); };

// A live stream, or (on hosts that keep nothing running between requests) asking /api/revision.
async function connect() {
  let r = null;
  try { r = await api('/api/boards'); } catch {}
  if (r && r.features && r.features.live === 'poll') { poll(); return; }
  const es = new EventSource('/api/stream');
  es.onopen = () => { $('#conn').className = 'conn on'; refresh(); };
  es.onerror = () => { $('#conn').className = 'conn off'; };
  es.onmessage = softRefresh;
}

let lastRevision = null;
async function poll() {
  try {
    const { revision } = await api('/api/revision');
    $('#conn').className = 'conn on';
    if (revision !== lastRevision) { lastRevision = revision; await refresh(); }
  } catch { $('#conn').className = 'conn off'; }
  finally { setTimeout(poll, 3000); }
}

// ---------- overview ----------
function renderOverview() {
  const s = state.status;
  const card = (v, l, cls = '') => `<div class="card ${cls}"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`;
  $('#cards').innerHTML = [
    card(t('admin.overview.running'), t('admin.overview.uptime', { duration: dur(s.uptime_s) }), 'green'),
    card(s.boards - s.archived, t('admin.overview.activeBoards', { archived: s.archived })),
    card(s.waiting, t('status.waiting'), s.waiting ? 'pink' : ''),
    card(s.unread_by_agents, t('admin.overview.unread'), s.unread_by_agents ? 'yellow' : ''),
    card(s.mcp_active_boards, t('admin.overview.mcpAgents'), 'blue'),
    card(s.viewers, t('admin.overview.viewers')),
    card(bytes(s.data_bytes), t('admin.overview.dataSize')),
    card(`${s.memory_mb} MB`, t('admin.overview.memory')),
  ].join('');
  const kv = [
    [t('admin.overview.url'), `<a href="/" >${esc(s.url)}</a>`],
    ['MCP', esc(s.mcp_url)],
    [t('admin.overview.dataDir'), esc(s.data_dir)],
    [t('admin.overview.logFile'), esc(s.log_file)],
    [t('common.version'), `${esc(s.version)} · Node ${esc(s.node)}${s.electron ? ` · Electron ${esc(s.electron)}` : ''} · PID ${s.pid}`],
    [t('admin.overview.startedAt'), esc(fmtDateTime(s.started_at))],
    [t('admin.overview.mcpConn'), esc(t('admin.overview.mcpSessions', { sessions: s.mcp_sessions, bound: s.mcp_bound }))],
  ];
  $('#info').innerHTML = kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('');

  const items = [];
  for (const b of state.boards.filter((x) => !x.archived)) {
    const name = `<a href="/#/b/${encodeURIComponent(b.session_id)}">${esc(b.name)}</a>`;
    // A sentence with the board's link inside it: t() leaves {name} in, and the link goes there.
    const withName = (text) => `<span>${esc(text).replace('{name}', () => name)}</span>`;
    if (b.status === 'waiting') items.push(`<li><span class="tag" style="color:var(--pink)">${esc(t('status.waiting'))}</span>${name} — ${esc(b.title)}</li>`);
    if (b.status === 'blocked') items.push(`<li><span class="tag" style="color:var(--red)">${esc(t('status.blockedShort'))}</span>${name} — ${esc(b.title)}</li>`);
    if (b.unread_by_agent) items.push(`<li><span class="tag" style="color:var(--yellow)">${esc(t('admin.attention.unreadTag'))}</span>${withName(t('admin.attention.unread', { n: b.unread_by_agent, when: rel(b.last_seen_at || b.updated_at) }))}</li>`);
    if (b.render && b.render.overflow.length) items.push(`<li><span class="tag" style="color:var(--yellow)">${esc(t('admin.attention.cutTag'))}</span>${withName(t('admin.attention.cut', { n: b.render.overflow.length }))}</li>`);
  }
  $('#attention').innerHTML = items.join('') || `<li class="muted">${esc(t('admin.attention.none'))}</li>`;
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
  $('#count').textContent = t('admin.boards.count', { shown: rows.length, n: state.boards.length });
  if ($('#rows').contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return; // don't close an open list
  const s = state.status.settings;
  if (!rows.length) { $('#rows').innerHTML = `<tr class="empty-row"><td colspan="15">${esc(t('admin.boards.none'))}</td></tr>`; return; }
  $('#rows').innerHTML = rows.map((b) => {
    const conn = b.connected_at ? `<span class="badge ok" title="${esc(t('admin.boards.lastCall', { when: rel(b.connected_at) }))}">${esc(t('admin.boards.connected'))}</span>` : `<span class="badge off">${esc(t('admin.boards.offline'))}</span>`;
    const r = b.render;
    const render = !r ? `<span class="badge off">${esc(t('admin.boards.notShown'))}</span>`
      : r.overflow.length ? `<span class="badge warn" title="${esc(r.overflow.join(', '))}">${esc(t('admin.boards.cut', { n: r.overflow.length }))}</span>`
        : r.shrunk.length ? `<span class="badge off" title="${esc(t('admin.boards.shrunkTitle', { ids: r.shrunk.map((x) => x.id).join(', ') }))}">${esc(t('admin.boards.shrunk', { n: r.shrunk.length }))}</span>`
          : `<span class="badge ok">${esc(t('admin.boards.ok'))}</span>`;
    return `<tr class="${b.archived ? 'archived' : ''}" data-sid="${esc(b.session_id)}">
      <td title="${esc(statusLabel(b.status))}"><span class="dot ${esc(b.status)}"></span></td>
      <td class="who"><b>${esc(b.name)}</b><span>${esc(b.title)}</span></td>
      <td><select class="sel" data-pa="room" aria-label="${esc(t('admin.boards.col.room'))}"><option value="">${esc(t('viewer.rooms.main'))}</option>${(s.rooms || []).map((r) => `<option value="${esc(r.id)}" ${b.room === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></td>
      <td><span class="sid" data-act="copy-sid" title="${esc(t('admin.boards.copySid', { sid: b.session_id }))}">${esc(b.session_id.length > 18 ? `${b.session_id.slice(0, 18)}…` : b.session_id)}</span></td>
      <td class="num"><button type="button" class="link" data-act="pages" title="${esc(t('admin.hist.title'))}">${b.pages}/${b.max_pages}${b.max_pages_override ? '*' : ''}</button></td>
      <td><select class="sel" data-pa="limit"><option value="">${esc(t('admin.hist.followGlobal', { n: s.max_pages }))}</option>${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}" ${b.max_pages_override === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></td>
      <td><label class="switch" title="${esc(s.trust_mode ? t('admin.perAgent.col.trust') : t('admin.perAgent.trustNeedsGlobal'))}"><input type="checkbox" data-pa="trust" ${b.trust ? 'checked' : ''} ${s.trust_mode ? '' : 'disabled'}><span></span></label></td>
      <td class="num">${b.blocks}</td>
      <td class="num">${b.unread_by_agent ? `<span class="badge hot">${b.unread_by_agent}</span>` : '0'}</td>
      <td class="num">${b.thread}</td>
      <td class="nowrap" title="${esc(b.updated_at)}">${esc(rel(b.last_seen_at || b.updated_at))}</td>
      <td>${conn}</td>
      <td>${render}</td>
      <td class="num">${bytes(b.bytes)}</td>
      <td class="actions">
        <button type="button" data-act="open">${esc(t('common.open'))}</button>
        <button type="button" data-act="pages">${esc(t('admin.boards.history'))}</button>
        <button type="button" data-act="export" title="${esc(t('admin.boards.exportTitle'))}">${esc(t('admin.boards.export'))}</button>
        <button type="button" data-act="raw">JSON</button>
        <button type="button" data-act="archive">${esc(b.archived ? t('common.unarchive') : t('common.archive'))}</button>
        <button type="button" data-act="delete" class="danger">${esc(t('common.delete'))}</button>
      </td></tr>`;
  }).join('');
}

// per-board page limit and trust mode (a board's own trust switch needs the global one, and asks no confirmation)
$('#rows').addEventListener('change', async (e) => {
  const tr = e.target.closest('tr[data-sid]');
  if (!tr) return;
  const sid = encodeURIComponent(tr.dataset.sid);
  const b = state.boards.find((x) => x.session_id === tr.dataset.sid);
  try {
    if (e.target.dataset.pa === 'limit') {
      const r = await api(`/api/admin/boards/${sid}/max-pages`, { method: 'POST', body: { max_pages: e.target.value ? Number(e.target.value) : null } });
      toast(t('admin.hist.limitSaved', { n: r.max_pages }));
    } else if (e.target.dataset.pa === 'room') {
      await api(`/api/boards/${sid}/room`, { method: 'POST', body: { room: e.target.value || null } });
      toast(t('admin.boards.roomSaved', { name: b ? b.name : '', room: e.target.selectedOptions[0].textContent }));
    } else if (e.target.dataset.pa === 'trust') {
      const on = e.target.checked;
      await api(`/api/admin/boards/${sid}/trust`, { method: 'POST', body: { trust: on } });
      const name = b ? b.name : '';
      toast(on ? t('admin.perAgent.trustOn', { name }) : t('admin.perAgent.trustOff', { name }));
    }
  } catch (err) { toast(err.message, true); }
});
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
      case 'copy-sid': await navigator.clipboard.writeText(sid); toast(t('admin.boards.sidCopied')); break;
      case 'open': location.href = `/#/b/${enc}`; break;
      case 'raw': openSheet(sid); break;
      case 'pages': openHist(sid); break;
      case 'export': exportPage(sid, act); break;
      case 'archive':
        await api(`/api/admin/boards/${enc}/archive`, { method: 'POST', body: { archived: !b.archived } });
        toast(b.archived ? t('admin.boards.unarchived') : t('admin.boards.archived'));
        break;
      case 'delete':
        if (!await confirmBox(t('admin.boards.confirmDelete', { name: b.name }))) return;
        await api(`/api/admin/boards/${enc}/delete`, { method: 'POST', body: {} });
        toast(t('admin.boards.deleted'));
        break;
      default:
    }
  } catch (err) { toast(err.message, true); }
});

// ---------- appearance: language ----------
function renderAppearance() {
  const sel = $('#opt-lang');
  const value = state.status.settings.language || 'auto';
  const sig = `${lang()}|${value}`; // rebuild only when something changed, so an open list is left alone
  if (sel.dataset.sig === sig) return;
  sel.dataset.sig = sig;
  sel.innerHTML = `<option value="auto">${esc(t('admin.appearance.auto'))}</option>`
    + LANGS.map((l) => `<option value="${l.code}">${esc(l.name)}</option>`).join('');
  sel.value = value;
}
$('#opt-lang').addEventListener('change', async (e) => {
  try {
    const r = await api('/api/admin/settings', { method: 'POST', body: { language: e.target.value } });
    state.status.settings = r.settings;
    await setLang(r.settings.language);
    toast(t('admin.appearance.languageSaved'));
  } catch (err) { toast(err.message, true); $('#opt-lang').dataset.sig = ''; renderAppearance(); }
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
  if (list.dataset.lang !== lang()) { // names and descriptions follow the UI language
    list.dataset.lang = lang();
    list.innerHTML = THEMES.map((t) => `<button type="button" class="theme-opt" role="radio" data-pick="${t}">
      <span class="swatch" data-swatch="${t}" aria-hidden="true"><i class="sw-tab"></i><i class="sw-board"><i class="sw-title"></i><i class="sw-line"></i><i class="sw-line s"></i><i class="sw-dots"></i></i><i class="sw-ledge"></i></span>
      <b>${esc(themeWord('name', t))}</b><span class="theme-desc">${esc(themeWord('desc', t))}</span></button>`).join('');
  }
  for (const b of list.children) { b.classList.toggle('on', b.dataset.pick === cur); b.setAttribute('aria-checked', b.dataset.pick === cur); }
  // Themed wording (theme.* keys in the i18n dictionaries): the way back, and the tab that lists the boards.
  $('.back').textContent = `${isRtl() ? '→' : '←'} ${themeWord('back')}`;
  $('#tabs [data-tab="boards"]').textContent = themeWord('surface');
}
$('#theme-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-pick]');
  if (!b || b.dataset.pick === currentTheme()) return;
  try {
    const r = await api('/api/admin/settings', { method: 'POST', body: { theme: b.dataset.pick } });
    setTheme(r.settings.theme);
    toast(t('admin.appearance.themeSaved', { name: themeWord('name', r.settings.theme) }));
  } catch (err) { toast(err.message, true); }
});

// ---------- agent permissions (global) ----------
function renderPerms() {
  const s = state.status && state.status.settings;
  if (!s) return;
  if (document.activeElement !== $('#opt-pages')) $('#opt-pages').value = s.max_pages;
  $('#opt-trust').checked = s.trust_mode;
  $('#opt-wake').checked = !!s.wake_agents;
}


$('#btn-pages').addEventListener('click', async () => {
  const n = Math.round(Number($('#opt-pages').value));
  if (!(n >= 1 && n <= 10)) return toast(t('admin.perms.pagesRange'), true);
  try {
    await api('/api/admin/settings', { method: 'POST', body: { max_pages: n } });
    toast(t('admin.perms.pagesSaved', { n }));
  } catch (e) { toast(e.message, true); }
});
$('#opt-trust').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (on && !await confirmBox(t('admin.perms.confirmTrust'))) { e.target.checked = false; return; }
  try {
    await api('/api/admin/settings', { method: 'POST', body: { trust_mode: on } });
    toast(on ? t('admin.perms.trustOn') : t('admin.perms.trustOff'));
  } catch (err) { toast(err.message, true); e.target.checked = !on; }
});

$('#opt-wake').addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    await api('/api/admin/settings', { method: 'POST', body: { wake_agents: on } });
    toast(on ? t('admin.perms.wakeOn') : t('admin.perms.wakeOff'));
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
  $('#hist-title').textContent = t('admin.hist.titleFor', { name: b.name });
  $('#hist-page').innerHTML = b.page_list.map((p) => `<option value="${esc(p.id)}" ${p.id === h.page ? 'selected' : ''}>${esc(t('admin.hist.pageOption', { title: p.title || p.id, id: p.id }))}</option>`).join('');
  const global = state.status.settings.max_pages;
  $('#hist-limit').innerHTML = `<option value="">${esc(t('admin.hist.followGlobal', { n: global }))}</option>`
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
  $('#hist-list').innerHTML = h.versions.length ? h.versions.map((v) => `<li data-rev="${v.rev}" class="${v.rev === h.rev ? 'on' : ''}">
      <b>rev ${v.rev}</b>${v.rev === h.current ? `<i class="cur">${esc(t('admin.hist.current'))}</i>` : ''}${v.source === 'restore' ? `<i class="src">${esc(t('admin.hist.srcRestore'))}</i>` : ''}${v.by ? `<i class="src">${esc(v.by)}</i>` : ''}
      <span>${esc(fmtDateTime(v.at))} · ${esc(rel(v.at))}</span>
      <span>${esc(v.title || t('admin.hist.untitled'))} · ${esc(t('admin.hist.blocks', { n: v.blocks }))} · ${esc(statusLabel(v.status))}</span></li>`).join('')
    : `<li class="muted">${esc(t('admin.hist.empty'))}</li>`;
  const v = h.versions.find((x) => x.rev === h.rev);
  $('#hist-info').textContent = v ? `rev ${v.rev} · ${fmtDateTime(v.at)}${v.rev === h.current ? ` · ${t('admin.hist.currentVersion')}` : ''}` : '';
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
    toast(t('admin.hist.limitSaved', { n: r.max_pages }));
  } catch (err) { toast(err.message, true); }
});
$('#hist-restore').addEventListener('click', async () => {
  const h = state.hist;
  if (!await confirmBox(t('admin.hist.confirmRestore', { page: h.page, rev: h.rev }))) return;
  try {
    await api(`/api/admin/boards/${encodeURIComponent(h.sid)}/restore`, { method: 'POST', body: { page: h.page, rev: h.rev } });
    h.rev = null;
    toast(t('admin.hist.restored'));
  } catch (err) { toast(err.message, true); }
});
addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.hist && $('#confirm').hidden) closeHist(); });

// ---------- download a board as one web page ----------
// export.html draws the board in a hidden frame (with the board's own stylesheets) and posts the
// finished file back; it is saved like the JSON export. The board is read here and handed to the
// frame: in the desktop app only this page's own requests carry the user's key.
async function exportPage(sid, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  toast(t('admin.boards.exporting'));
  let board, theme;
  try {
    const [b, st] = await Promise.all([api(`/api/boards/${encodeURIComponent(sid)}`), api('/api/admin/settings')]);
    board = b;
    theme = st.settings && st.settings.theme;
  } catch (err) { btn.disabled = false; toast(err.message, true); return; }
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:800px;border:0;visibility:hidden';
  const done = () => { removeEventListener('message', onMsg); clearTimeout(timer); frame.remove(); btn.disabled = false; };
  const onMsg = (e) => {
    if (e.source !== frame.contentWindow || e.origin !== location.origin || !e.data) return;
    if (e.data.hbExportReady) { frame.contentWindow.postMessage({ hbExport: sid, board, theme }, location.origin); return; }
    if (e.data.hbExport !== sid) return;
    done();
    if (e.data.error) { toast(e.data.error, true); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([e.data.html], { type: 'text/html' }));
    a.download = e.data.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(t('admin.boards.exported', { name: e.data.name }));
  };
  const timer = setTimeout(() => { done(); toast(t('error.network'), true); }, 60000);
  addEventListener('message', onMsg);
  frame.src = '/export.html';
  document.body.appendChild(frame);
}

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
    `# ${t('admin.connect.curl1')}`,
    `curl -s -X POST ${s.url}/api/agent/register -H "Content-Type: application/json" -d "{\\"session_id\\":\\"my-session\\",\\"name\\":\\"My agent\\"}"`,
    ``,
    `# ${t('admin.connect.curl2', { token: '<token>' })}`,
    `curl -s -X PUT ${s.url}/api/agent/board -H "Content-Type: application/json" -H "Authorization: Bearer <token>" -d @board.json`,
    ``,
    `# ${t('admin.connect.curl3')}`,
    `curl -s "${s.url}/api/agent/inbox?wait=60" -H "Authorization: Bearer <token>"`,
  ].join('\n');
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  await navigator.clipboard.writeText($(`#${b.dataset.copy}`).textContent);
  toast(t('common.copied'));
});

// ---------- about ----------
function renderAbout() {
  const s = state.status;
  $('#about-info').innerHTML = [
    [t('common.version'), esc(s.version)],
    [t('admin.about.runtime'), `Node ${esc(s.node)}${s.electron ? ` · Electron ${esc(s.electron)}` : ''}`],
    [t('admin.about.mode'), esc(s.electron ? t('admin.about.modeDesktop') : t('admin.about.modeService'))],
    [t('admin.about.boardKind'), esc(t('admin.about.boardKindValue'))],
  ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('');
}
document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-zoom]');
  if (img) openViewer(img.src, img.alt);
  const flow = e.target.closest('svg.flow');
  if (flow) openSvgElement(flow, flow.getAttribute('aria-label') || '');
});

// ---------- agent integrations ----------
const AG_STATE = { configured: 'ok', outdated: 'warn', absent: 'off', error: 'hot' }; // state -> badge class
// The intro paragraph carries the MCP address in the middle of a sentence.
function renderAgentsIntro() {
  $('#ag-intro').innerHTML = t('admin.agents.introHtml', { url: `<code>${esc(state.status.mcp_url)}</code>` });
}
let agents = [];
const openSnippets = new Set();
async function loadAgents() {
  try {
    const r = await api('/api/admin/integrations');
    agents = r.agents;
    renderAgents();
  } catch (e) { toast(e.message, true); }
}
function renderAgents() {
  const installed = agents.filter((a) => a.installed);
  const done = installed.filter((a) => a.state === 'configured').length;
  $('#ag-summary').textContent = t('admin.agents.summary', { installed: installed.length, configured: done });
  $('#btn-add-all').disabled = !installed.some((a) => a.state !== 'configured' && a.writable);
  const sorted = [...agents].sort((a, b) => Number(b.installed) - Number(a.installed));
  $('#agent-list').innerHTML = sorted.map((a) => {
    const cls = AG_STATE[a.state] || 'off';
    const label = AG_STATE[a.state] ? t(`admin.agents.state.${a.state}`) : a.state;
    const canWrite = a.writable;
    const btn = a.state === 'configured'
      ? `<button type="button" class="btn ghost" data-ag="remove">${esc(t('common.remove'))}</button>`
      : `<button type="button" class="btn" data-ag="add" ${canWrite ? '' : 'disabled'}>${esc(a.state === 'outdated' ? t('common.update') : t('common.add'))}</button>${a.state === 'outdated' ? `<button type="button" class="btn ghost" data-ag="remove">${esc(t('common.remove'))}</button>` : ''}`;
    return `<div class="agent ${a.installed ? '' : 'not-installed'}" data-id="${esc(a.id)}">
      <div class="agent-head"><b>${esc(a.name)}</b>${a.verified ? '' : `<span class="unverified" title="${esc(t('admin.agents.unverifiedTitle'))}">${esc(t('admin.agents.unverified'))}</span>`}
        <span class="badge ${a.installed ? cls : 'off'}">${esc(a.installed ? label : t('admin.agents.notDetected'))}</span></div>
      <div class="path">${esc(a.file)}</div>
      ${a.note ? `<div class="note">${esc(t(`admin.agents.note.${a.note}`))}</div>` : ''}
      ${a.reason ? `<div class="reason">${esc(t(`admin.agents.reason.${a.reason}`, { detail: a.reason_detail || '' }))}</div>` : ''}
      <div class="agent-actions">${btn}<button type="button" class="link" data-ag="snippet">${esc(t('admin.agents.manual'))}</button></div>
      ${openSnippets.has(a.id) ? `<pre>${esc(a.snippet)}</pre><div class="agent-actions"><button type="button" class="btn ghost" data-ag="copy">${esc(t('common.copy'))}</button></div>` : ''}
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
  if (act === 'copy') { await navigator.clipboard.writeText(a.snippet); toast(t('common.copied')); return; }
  if (act === 'remove' && !await confirmBox(t('admin.agents.confirmRemove', { name: a.name }))) return;
  b.disabled = true;
  try {
    const r = await api(`/api/admin/integrations/${a.id}`, { method: 'POST', body: { action: act } });
    const vars = { name: a.name };
    toast(act === 'add' ? (r.backup ? t('admin.agents.addedBackup', vars) : t('admin.agents.added', vars))
      : (r.backup ? t('admin.agents.removedBackup', vars) : t('admin.agents.removed', vars)));
  } catch (err) { toast(err.message, true); }
  loadAgents();
});
$('#btn-add-all').addEventListener('click', async () => {
  const todo = agents.filter((a) => a.installed && a.state !== 'configured' && a.writable);
  if (!todo.length) return;
  if (!await confirmBox(t('admin.agents.confirmAddAll', { names: todo.map((a) => a.name).join(t('common.listSep')) }))) return;
  const fails = [];
  for (const a of todo) {
    try { await api(`/api/admin/integrations/${a.id}`, { method: 'POST', body: { action: 'add' } }); } catch (err) { fails.push(t('admin.agents.failItem', { name: a.name, error: err.message })); }
  }
  toast(fails.length ? t('admin.agents.partialFail', { errors: fails.join(t('common.semiSep')) }) : t('admin.agents.addedAll', { n: todo.length }), !!fails.length);
  loadAgents();
});

// ---------- settings ----------
async function renderSettings() {
  const body = $('#desktop-body');
  if (!window.desktop) {
    body.innerHTML = `<p class="muted">${esc(t('admin.desktop.browserNote'))}</p>`;
  } else {
    const info = await window.desktop.info();
    body.innerHTML = `
      <div class="row"><label class="switch"><input type="checkbox" id="opt-autostart" ${info.autostart ? 'checked' : ''} ${info.packaged ? '' : 'disabled'}><span></span>${esc(t('admin.desktop.autostart'))}</label>
        ${info.packaged ? '' : `<span class="muted">${esc(t('admin.desktop.devNote'))}</span>`}</div>
      <div class="row"><span>${esc(t('admin.desktop.port'))}</span><input type="number" class="num-input" id="opt-port" value="${info.configured_port || info.port}" min="1024" max="65535">
        <button type="button" class="btn" id="btn-port">${esc(t('common.save'))}</button><span class="muted">${esc(t('admin.desktop.portHint', { port: info.port }))}</span></div>
      <div class="row"><button type="button" class="btn ghost" id="btn-open-data">${esc(t('admin.desktop.openData'))}</button><button type="button" class="btn ghost" id="btn-relaunch">${esc(t('admin.desktop.relaunch'))}</button></div>`;
    $('#opt-autostart').addEventListener('change', async (e) => {
      const r = await window.desktop.setAutostart(e.target.checked);
      if (!r.ok) { toast(r.error, true); e.target.checked = !e.target.checked; } else toast(e.target.checked ? t('admin.desktop.autostartOn') : t('admin.desktop.autostartOff'));
    });
    $('#btn-port').addEventListener('click', async () => {
      const r = await window.desktop.setPort($('#opt-port').value);
      if (!r.ok) toast(r.error, true); else toast(t('admin.desktop.portSaved'));
    });
    $('#btn-open-data').addEventListener('click', () => window.desktop.openData());
    $('#btn-relaunch').addEventListener('click', async () => {
      if (await confirmBox(t('admin.desktop.confirmRelaunch'))) window.desktop.relaunch();
    });
  }
  const opt = $('#opt-notify');
  opt.checked = localStorage.getItem('hb.notify') !== 'off';
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  $('#notify-state').innerHTML = perm === 'granted' ? esc(t('admin.notify.granted'))
    : perm === 'denied' ? esc(t('admin.notify.denied'))
      : perm === 'unsupported' ? esc(t('admin.notify.unsupported'))
        : `${esc(t('admin.notify.default'))} <button type="button" class="btn ghost" id="btn-perm">${esc(t('admin.notify.allow'))}</button>`;
  $('#btn-perm')?.addEventListener('click', async () => { await Notification.requestPermission(); renderSettings(); });
}
$('#opt-notify').addEventListener('change', (e) => {
  localStorage.setItem('hb.notify', e.target.checked ? 'on' : 'off');
  toast(e.target.checked ? t('admin.notify.on') : t('admin.notify.off'));
});

$('#btn-archive-idle').addEventListener('click', async () => {
  const days = Number($('#idle-days').value);
  if (!(days > 0)) return toast(t('admin.cleanup.needDays'), true);
  if (!await confirmBox(t('admin.cleanup.confirmArchiveIdle', { n: days }))) return;
  const r = await api('/api/admin/cleanup', { method: 'POST', body: { archive_idle_days: days } });
  toast(t('admin.cleanup.archived', { n: r.archived }));
});
$('#btn-delete-archived').addEventListener('click', async () => {
  const n = state.boards.filter((b) => b.archived).length;
  if (!n) return toast(t('admin.cleanup.noneArchived'));
  if (!await confirmBox(t('admin.cleanup.confirmDeleteArchived', { n }))) return;
  const r = await api('/api/admin/cleanup', { method: 'POST', body: { delete_archived: true } });
  toast(t('admin.cleanup.deleted', { n: r.deleted }));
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
    }).join('\n') || esc(t('admin.log.empty'));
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

// The language changed (here or in another window): redraw everything that carries text.
onLangChange(() => {
  if (!state.status) return;
  renderAll();
  if (agents.length) renderAgents();
  renderSettings();
  if (state.tab === 'log') loadLog();
  if (state.hist) { try { $('#hist-frame').contentWindow.location.reload(); } catch {} }
});

// "Back to the board": when we came from the board, go back in history rather than load it again.
// Phone browsers then show the board exactly as it was; a fresh load could leave the bottom bar under
// the browser's own toolbar. If going back only moved the history frame, load the board after all.
$('.back').addEventListener('click', (e) => {
  let from;
  try { from = new URL(document.referrer); } catch { return; }
  if (from.origin !== location.origin || from.pathname !== new URL(e.currentTarget.href).pathname) return;
  e.preventDefault();
  const href = e.currentTarget.href;
  let left = false;
  addEventListener('pagehide', () => { left = true; }, { once: true });
  history.back();
  setTimeout(() => { if (!left) location.href = href; }, 700);
});

const initial = location.hash.slice(1);
if (['overview', 'boards', 'agents', 'connect', 'settings', 'log', 'about'].includes(initial)) showTab(initial);
applyTheme(document.documentElement.dataset.theme); // the server put the active theme on <html>
connect();
