import { blockHtml, threadHtml, inline, esc, md, htmlDoc, gridStyle } from './render.js';
import { MONITOR_TYPES, morph, logLevel } from './monitor.js';
import { keyHeader } from './key.js';
import { openViewer, openSvgElement } from './zoom.js';
import { toggleMindmap } from './mindmap.js';
import { t, relTime, apiError, onLangChange, syncLang, setLang } from './i18n.js';
import { applyTheme, themeWord } from './themes.js';

const $ = (s, el = document) => el.querySelector(s);
// label is looked up when read, so it follows the current language (already HTML-escaped).
const STATUS = Object.fromEntries(['working', 'waiting', 'blocked', 'done', 'idle']
  .map((s) => [s, { get label() { return esc(t(`status.${s}`)); }, cls: `st-${s}` }]));
const SCALES = [1.25, 1.15, 1.07, 1, 0.92, 0.84, 0.76, 0.7, 0.65];

const state = {
  list: [],
  boards: new Map(), // sid -> full board
  current: null,
  features: {}, // what the host offers (from /api/boards), see server/routes.js
  // Kept across reloads (the admin panel links back to "/"), so you return to the board and page you left.
  page: new Map(Object.entries(JSON.parse(localStorage.getItem('hb.pages') || '{}'))), // sid -> selected page id
  showArchived: false,
  drafts: new Map(),
  editing: new Set(),
  seen: JSON.parse(localStorage.getItem('hb.seen') || '{}'),
  seenPage: JSON.parse(localStorage.getItem('hb.seenp') || '{}'), // "sid#page" -> page rev
  lastReport: new Map(),
  focus: null, // { page, id }: the block shown on its own (focus view)
  rooms: [], // the user's groups of boards: [{ id, name }]; '' is the main room (Handover Blackboard)
  room: localStorage.getItem('hb.room') || '', // the room this window shows
  roomCur: JSON.parse(localStorage.getItem('hb.roomcur') || '{}'), // room -> board last open in it
};

// ---------- api ----------
async function api(path, opt = {}) {
  const r = await fetch(path, {
    ...opt,
    headers: { 'Content-Type': 'application/json', ...keyHeader(), ...(opt.headers || {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  }).catch(() => { throw new Error(t('error.network')); });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiError(data, r.status));
  return data;
}

async function loadList(r = null) {
  r ??= await api('/api/boards');
  state.list = r.boards;
  takeRooms(r.rooms);
  state.features = r.features || {};
  // Without the user's key (a plain browser) the board can only be looked at; see server.js.
  state.user = !!r.user;
  $('#readonly').hidden = !!r.user;
  $('#btn-admin').hidden = !r.user;
  setTheme(r.theme);
  const cur = state.list.find((b) => b.session_id === state.current);
  if (!cur || roomOf(cur) !== state.room) { // none yet, gone, or moved to another room (in another window)
    const route = !cur && parseRoute(location.hash);
    const fromHash = route && route.sid;
    if (route && route.page) state.page.set(route.sid, route.page);
    const hashed = fromHash && state.list.find((b) => b.session_id === fromHash);
    if (hashed) setRoomState(roomOf(hashed)); // a link to a board opens its room
    const pick = hashed || pickInRoom();
    state.current = pick ? pick.session_id : null;
    if (pick) rememberCurrent(pick);
    if (pick && !hashed) history.replaceState(null, '', `#/b/${encodeURIComponent(pick.session_id)}`);
    if (!pick) history.replaceState(null, '', location.pathname + location.search);
  }
  renderPlates();
  if (state.current) await loadBoard(state.current); else renderBoard();
}

async function loadBoard(sid) {
  try {
    const nb = await api(`/api/boards/${encodeURIComponent(sid)}`);
    forgetChanged(state.boards.get(sid), nb);
    state.boards.set(sid, nb);
  } catch { state.boards.delete(sid); }
  if (sid === state.current) { markSeen(sid); renderBoard(); writeRoute(); }
  renderPlates();
}

// A block the agent rewrote is a new question: drop what you had started on it (the server drops the stored answer).
function forgetChanged(old, nb) {
  if (!old) return;
  for (const pg of nb.pages) {
    const before = old.pages.find((x) => x.id === pg.id);
    if (!before) continue;
    for (const blk of pg.doc.blocks) {
      const prev = before.doc.blocks.find((x) => x.id === blk.id);
      if (!prev || JSON.stringify(prev) === JSON.stringify(blk)) continue;
      const key = `${nb.session_id}#${pg.id}|${blk.id}`;
      state.editing.delete(key);
      for (const k of [...state.drafts.keys()]) if (k.startsWith(`${key}|`)) state.drafts.delete(k);
    }
  }
}

// The page shown for a board: the one picked last, else the first.
function curPage(b) {
  if (!b) return null;
  return b.pages.find((p) => p.id === state.page.get(b.session_id)) || b.pages[0];
}
const pkey = () => { const b = state.boards.get(state.current); const pg = curPage(b); return `${state.current}#${pg ? pg.id : ''}`; };

function visibleList() { return state.list.filter((b) => !!b.archived === state.showArchived && roomOf(b) === state.room); }

// ---------- rooms ----------
// The room a board is in ('' is the main room); a board of a removed room is back in the main room.
function roomOf(b) { return b.room && state.rooms.some((r) => r.id === b.room) ? b.room : ''; }
function takeRooms(rooms) {
  state.rooms = rooms || [];
  if (state.room && !state.rooms.some((r) => r.id === state.room)) setRoomState('');
}
function setRoomState(id) {
  state.room = id;
  localStorage.setItem('hb.room', id);
}
function rememberCurrent(b) {
  localStorage.setItem('hb.current', b.session_id);
  state.roomCur[roomOf(b)] = b.session_id;
  localStorage.setItem('hb.roomcur', JSON.stringify(state.roomCur));
}
// The board to show in this room: the one open there last time, else the first.
function pickInRoom() {
  const vis = visibleList();
  return vis.find((b) => b.session_id === state.roomCur[state.room]) || vis.find((b) => b.session_id === localStorage.getItem('hb.current')) || vis[0] || null;
}
function setRoom(id) {
  if (id === state.room) return;
  setRoomState(id);
  const pick = pickInRoom();
  state.current = null;
  if (pick) select(pick.session_id);
  else { history.replaceState(null, '', location.pathname + location.search); closeDrawer(); renderPlates(); renderBoard(); }
  if (NARROW.matches) openRooms(false); // a phone: the menu covers the board, so it closes once you picked
}
// A room needs you when one of its boards waits for an answer ('waiting'), or changed since you looked ('new').
function roomAlert(id) {
  let alert = '';
  for (const b of state.list) {
    if (b.archived || roomOf(b) !== id) continue;
    if (b.status === 'waiting') return 'waiting';
    if (b.session_id !== state.current && (state.seen[b.session_id] ?? -1) < b.rev) alert = 'new';
  }
  return alert;
}
// The address of a board, and optionally one of its pages: #/b/<session id>[/<page id>].
function parseRoute(hash) {
  const m = String(hash).match(/^#\/b\/([^/]+)(?:\/([A-Za-z][A-Za-z0-9_-]{0,23}))?$/);
  if (!m) return null;
  try { return { sid: decodeURIComponent(m[1]), page: m[2] || null }; } catch { return null; }
}
function sidFromHash() { const r = parseRoute(location.hash); return r ? r.sid : null; }
// Keeps the address bar on the board and page you are looking at, so the address can be copied.
function writeRoute() {
  const b = state.boards.get(state.current);
  const pg = curPage(b);
  const page = b && pg && pg !== b.pages[0] ? `/${pg.id}` : '';
  history.replaceState(null, '', `#/b/${encodeURIComponent(state.current)}${page}`);
}
// Open a board (and page) of this blackboard in place.
function goTo(sid, page) {
  if (page) {
    state.page.set(sid, page);
    localStorage.setItem('hb.pages', JSON.stringify(Object.fromEntries(state.page)));
  }
  if (sid !== state.current) { select(sid); return; }
  const b = state.boards.get(sid);
  if (b && page && b.pages.some((p) => p.id === page)) { markSeen(sid); renderBoard(); writeRoute(); }
}

function markSeen(sid) {
  const b = state.boards.get(sid);
  if (!b) return;
  state.seen[sid] = b.rev;
  localStorage.setItem('hb.seen', JSON.stringify(state.seen));
  const pg = curPage(b);
  state.seenPage[`${sid}#${pg.id}`] = pg.rev;
  localStorage.setItem('hb.seenp', JSON.stringify(state.seenPage));
}

// ---------- theme ----------
// Switch the look live (no reload), then redraw everything: SVG images, flowcharts and agent
// HTML were drawn with the old theme's colours and strokes.
function setTheme(name) {
  if (!applyTheme(name)) return;
  $('#board').dataset.page = ''; // skip the block-level diff
  renderPlates();
  renderBoard();
}

function select(sid) {
  if (sid === state.current) return;
  const lb = state.list.find((b) => b.session_id === sid);
  if (lb && roomOf(lb) !== state.room) setRoomState(roomOf(lb)); // e.g. from a notification
  state.current = sid;
  if (lb) rememberCurrent(lb); else localStorage.setItem('hb.current', sid);
  writeRoute();
  closeDrawer();
  renderPlates();
  if (state.boards.has(sid)) { markSeen(sid); renderBoard(); }
  loadBoard(sid);
}

// ---------- live ----------
// Connection light: 'on' / 'off' once the stream has reported, 'status' (neutral) before that.
let connState = 'status';
function setConn(s = connState) {
  connState = s;
  const conn = $('#conn');
  conn.className = s === 'status' ? 'conn' : `conn ${s}`;
  conn.title = t(`common.conn.${s}`);
}

// The server says how pages hear about changes: a live stream, or (on hosts that keep nothing running
// between requests) asking /api/revision every few seconds.
async function connect() {
  let r = null;
  try { r = await api('/api/boards'); } catch {}
  if (r && r.features && r.features.live === 'poll') poll(); else stream();
}

let lastRevision = null;
async function poll() {
  try {
    const { revision } = await api('/api/revision');
    setConn('on');
    if (revision !== lastRevision) {
      const r = await api('/api/boards');
      if (lastRevision !== null) notifyChanges(state.list, r.boards);
      await setLang(r.language);
      await loadList(r);
      lastRevision = revision; // only after a full round, so a failed one is tried again
    }
  } catch {
    setConn('off');
  } finally {
    setTimeout(poll, document.hidden ? 7000 : 2000);
  }
}

function stream() {
  const es = new EventSource('/api/stream');
  es.onopen = () => { setConn('on'); syncLang(); loadList(); };
  es.onerror = () => setConn('off');
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'feed') { onFeed(ev); return; }
    if (ev.type !== 'board') return;
    if (ev.kind === 'settings') { syncLang(); if (ev.theme) setTheme(ev.theme); if (state.current) loadBoard(state.current); return; }
    if (ev.kind === 'removed') { state.boards.delete(ev.sid); if (state.current === ev.sid) state.current = null; loadList(); return; }
    refreshList();
    if (ev.sid === state.current) loadBoard(ev.sid);
    else state.boards.delete(ev.sid);
  };
}

let listTimer;
function refreshList() {
  clearTimeout(listTimer);
  listTimer = setTimeout(async () => {
    const prev = state.list;
    const r = await api('/api/boards');
    state.list = r.boards;
    takeRooms(r.rooms);
    notifyChanges(prev, state.list);
    const cur = state.list.find((b) => b.session_id === state.current);
    if (cur && roomOf(cur) !== state.room) { loadList(r); return; }
    renderPlates();
  }, 80);
}

// Desktop notifications for boards that started waiting or got a new agent message.
function notifyChanges(prevList, list) {
  const prev = new Map(prevList.map((b) => [b.session_id, b]));
  for (const b of list) {
    const old = prev.get(b.session_id);
    if (!old || b.archived) continue;
    if (b.status === 'waiting' && old.status !== 'waiting') notify(t('viewer.notify.waiting', { name: b.name }), b.title || '', b.session_id);
    const m = b.last_agent_msg;
    if (m && (!old.last_agent_msg || m.id > old.last_agent_msg.id)) notify(t('viewer.notify.replied', { name: b.name }), m.text, b.session_id);
  }
}

// ---------- notifications ----------
function notify(title, body, sid) {
  if (document.hasFocus() && !document.hidden && sid === state.current) return;
  if (localStorage.getItem('hb.notify') === 'off') return;
  if (window.desktop) window.desktop.flash();
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, icon: '/favicon.svg', tag: `${sid}:${title}` });
  n.onclick = () => {
    if (window.desktop) window.desktop.show(); else window.focus();
    select(sid);
    n.close();
  };
}
if ('Notification' in window && Notification.permission === 'default') {
  // Browsers only allow the permission prompt after a user gesture.
  addEventListener('pointerdown', () => Notification.requestPermission(), { once: true });
}

// ---------- plates (tabs) ----------
const SHARED_ICON = '<svg class="shared-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="5.5" cy="5.5" r="2.3"/><path d="M1.5 13a4 4 0 0 1 8 0"/><path d="M10 3.4a2.3 2.3 0 0 1 0 4.2M11.4 9.4A4 4 0 0 1 14.5 13"/></svg>';
function renderPlates() {
  if (dragged) return; // redrawn when the drag ends (it would pull the tab out from under the pointer)
  const el = $('#plate-list');
  const vis = visibleList();
  const waiting = state.list.filter((b) => !b.archived && b.status === 'waiting').length;
  document.title = waiting ? `(${waiting}) Handover Blackboard` : 'Handover Blackboard';
  if (!vis.length) {
    el.innerHTML = `<span class="plates-empty">${state.showArchived ? esc(themeWord('emptyArchived')) : state.room ? esc(t('viewer.rooms.empty')) : ''}</span>`;
  } else {
    el.innerHTML = vis.map((b) => {
      const st = STATUS[b.status] || STATUS.idle;
      const unseen = b.session_id !== state.current && (state.seen[b.session_id] ?? -1) < b.rev;
      return `<button type="button" class="plate ${st.cls}${b.session_id === state.current ? ' active' : ''}" data-sid="${esc(b.session_id)}"${state.user ? ' draggable="true"' : ''} title="${esc(b.title || b.name)} · ${st.label}">
        <span class="dot"></span>${b.shared ? SHARED_ICON : ''}<span class="plate-name">${esc(b.name)}</span>${unseen ? `<span class="new">${esc(t('viewer.badge.new'))}</span>` : ''}</button>`;
    }).join('');
  }
  if (state.user && !state.showArchived) {
    const add = esc(t('viewer.shared.add'));
    el.insertAdjacentHTML('beforeend', `<button type="button" class="plate-add" title="${add}" aria-label="${add}">＋</button>`);
  }
  const archived = state.list.filter((b) => b.archived && roomOf(b) === state.room).length;
  renderRooms();
  $('#btn-archived').textContent = state.showArchived ? themeWord('back') : archived ? t('viewer.ledge.archivedCount', { n: archived }) : t('viewer.ledge.archived');
}

$('#plates').addEventListener('click', (e) => {
  if (e.target.closest('.plate-add')) { openNewShared(); return; }
  const p = e.target.closest('.plate');
  if (p) select(p.dataset.sid);
});

// Drag the board tabs to reorder them. The tabs move live while dragging; on drop the new order
// is saved on the server (boards hidden in the other view, archived or not, keep their places).
let dragged = null;
$('#plates').addEventListener('dragstart', (e) => {
  dragged = e.target.closest('.plate');
  if (!dragged) return;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragged.dataset.sid);
  requestAnimationFrame(() => dragged && dragged.classList.add('dragging'));
});
$('#plates').addEventListener('dragover', (e) => {
  if (!dragged) return;
  e.preventDefault();
  const over = e.target.closest('.plate');
  if (!over || over === dragged) return;
  const r = over.getBoundingClientRect();
  const rtl = getComputedStyle(over).direction === 'rtl';
  const before = (e.clientX < r.left + r.width / 2) !== rtl;
  over.parentNode.insertBefore(dragged, before ? over : over.nextSibling);
});
$('#plates').addEventListener('drop', (e) => e.preventDefault());
// On document: the event still arrives if the tab was removed meanwhile.
document.addEventListener('dragend', async () => {
  if (!dragged) return;
  dragged.classList.remove('dragging');
  dragged = null;
  dropTile(null);
  clearTimeout(roomsHover);
  const moved = [...$('#plates').querySelectorAll('.plate')].map((p) => p.dataset.sid);
  if (moved.length !== visibleList().length) { renderPlates(); return; }
  const vis = new Set(moved);
  let i = 0;
  const order = state.list.map((b) => (vis.has(b.session_id) ? moved[i++] : b.session_id));
  if (order.every((sid, k) => sid === state.list[k].session_id)) { renderPlates(); return; }
  const by = new Map(state.list.map((b) => [b.session_id, b]));
  state.list = order.map((sid) => by.get(sid));
  renderPlates();
  try { await api('/api/board-order', { method: 'POST', body: { order } }); }
  catch (err) { toast(err.message); loadList(); }
});

// ---------- room menu ----------
// The name at the top left opens a menu of rooms, one tile each, under it. It stays open until the
// name is clicked again. Pick a tile to show that room's boards; drag a board tab onto a tile to move
// the board there. Double-click a tile to rename it; its x removes the room (its boards go back to
// the main room, Handover Blackboard, which is always there).
const roomMenu = $('#room-menu');
const roomsBtn = $('#btn-rooms');
let roomEdit = null; // { id } of the tile being named ('+' for a new room)
let roomsHover;
function openRooms(open) {
  roomMenu.hidden = !open;
  roomsBtn.setAttribute('aria-expanded', String(open));
  localStorage.setItem('hb.rooms', open ? 'open' : '');
  if (open) { placeRooms(); renderRooms(); }
}
// The menu grows out of the name: it starts behind it, so the name heads the menu and the tiles hang below.
function placeRooms() {
  const r = roomsBtn.getBoundingClientRect();
  const rtl = getComputedStyle(roomsBtn).direction === 'rtl';
  const top = r.top - 7 < 10 ? 0 : Math.round(r.top - 7); // near the window edge: hang from the edge itself
  roomMenu.style.top = `${top}px`;
  roomMenu.style.paddingTop = `${Math.round(r.bottom - top + 7)}px`;
  roomMenu.style.width = `${Math.round(r.width + 12)}px`; // as wide as the name, open or closed
  roomMenu.style.left = rtl ? '' : `${Math.max(0, Math.round(r.left - 6))}px`;
  roomMenu.style.right = rtl ? `${Math.max(0, Math.round(innerWidth - r.right - 6))}px` : '';
}
addEventListener('resize', () => { if (!roomMenu.hidden) placeRooms(); });
// Room names keep to their width: a longer one is set smaller to fit, down to 70%. Past that the name
// at the top left stays at 70% and ends in "...", and a tile wraps the name at full size.
function fitText(el, room, wrap) {
  el.style.fontSize = '';
  el.style.whiteSpace = 'nowrap';
  if (!(room > 0 && el.scrollWidth > room)) return;
  const k = room / el.scrollWidth;
  if (k < 0.7 && wrap) { el.style.whiteSpace = ''; return; }
  el.style.fontSize = `${parseFloat(getComputedStyle(el).fontSize) * Math.max(0.7, k) * 0.98}px`;
}
function fitRooms() {
  const el = $('.rm-text', roomsBtn), box = el.parentElement, cs = getComputedStyle(box);
  fitText(el, box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
  for (const name of roomMenu.querySelectorAll('.rm-name')) fitText(name, name.clientWidth, true);
}
// A theme or a font arriving changes the width of "Handover Blackboard": fit again.
new ResizeObserver(fitRooms).observe($('.rm-size', roomsBtn));
function renderRooms() {
  // The name at the top left is the room you are in.
  const cur = state.rooms.find((r) => r.id === state.room);
  const name = cur ? cur.name : t('viewer.rooms.main');
  const text = $('.rm-text', roomsBtn);
  if (text.textContent !== name) { text.textContent = name; fitRooms(); }
  if (!roomMenu.hidden) placeRooms();
  const alerts = new Map([['', roomAlert('')], ...state.rooms.map((r) => [r.id, roomAlert(r.id)])]);
  // Closed menu: the name lights up when another room needs you.
  const other = [...alerts].filter(([id, a]) => a && id !== state.room).map(([, a]) => a);
  const dot = $('.rm-dot', roomsBtn);
  dot.hidden = !other.length;
  dot.className = `rm-dot${other.includes('waiting') ? ' waiting' : ''}`;
  if (roomMenu.hidden || roomMenu.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  const count = (id) => state.list.filter((b) => !b.archived && roomOf(b) === id).length;
  const tile = (id, name) => {
    const a = alerts.get(id);
    const editing = roomEdit && roomEdit.id === id;
    return `<div class="rm-tile${id === state.room ? ' active' : ''}" data-room="${esc(id)}">
      ${editing ? `<input class="rm-input" maxlength="40" value="${esc(name)}" aria-label="${esc(t('viewer.rooms.name'))}">`
        : `<button type="button" class="rm-pick" role="menuitemradio" aria-checked="${id === state.room}"${state.user && id ? ` title="${esc(t('viewer.rooms.tileHint'))}"` : ''}><span class="rm-name" dir="auto">${esc(name)}</span><span class="rm-count">${esc(t('viewer.rooms.count', { n: count(id) }))}</span></button>`}
      ${a ? `<i class="rm-dot${a === 'waiting' ? ' waiting' : ''}"></i>` : ''}
      ${state.user && id && !editing ? `<button type="button" class="rm-del" title="${esc(t('viewer.rooms.remove', { name }))}" aria-label="${esc(t('viewer.rooms.remove', { name }))}">×</button>` : ''}
    </div>`;
  };
  const add = !state.user ? '' : roomEdit && roomEdit.id === '+'
    ? `<div class="rm-tile rm-add" data-room="+"><input class="rm-input" maxlength="40" placeholder="${esc(t('viewer.rooms.name'))}" aria-label="${esc(t('viewer.rooms.name'))}"></div>`
    : `<div class="rm-tile rm-add" data-room="+"><button type="button" class="rm-pick" title="${esc(t('viewer.rooms.add'))}" aria-label="${esc(t('viewer.rooms.add'))}">＋</button></div>`;
  roomMenu.innerHTML = tile('', t('viewer.rooms.main')) + state.rooms.map((r) => tile(r.id, r.name)).join('') + add;
  fitRooms();
  const input = $('.rm-input', roomMenu);
  if (input) { input.focus(); input.select(); }
}
roomsBtn.addEventListener('click', () => openRooms(roomMenu.hidden));
roomMenu.addEventListener('click', async (e) => {
  const tileEl = e.target.closest('.rm-tile');
  if (!tileEl || e.target.closest('.rm-input')) return;
  const id = tileEl.dataset.room;
  if (e.target.closest('.rm-del')) {
    try { await api(`/api/rooms/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch (err) { toast(err.message, roomMenu); }
    await loadList();
    return;
  }
  if (id === '+') { roomEdit = { id: '+' }; renderRooms(); return; }
  // A double click renames (the tile was redrawn by the first click, so count clicks, not dblclick).
  if (e.detail === 2 && state.user && id) { roomEdit = { id }; renderRooms(); return; }
  setRoom(id);
});
// Enter (or leaving the box) saves the name; Esc drops it.
async function endRoomEdit(save) {
  const input = $('.rm-input', roomMenu);
  const edit = roomEdit;
  roomEdit = null;
  const name = input ? input.value.trim() : '';
  if (input) input.blur();
  const old = edit && state.rooms.find((r) => r.id === edit.id);
  if (save && edit && name && (!old || old.name !== name)) {
    try {
      if (edit.id === '+') await api('/api/rooms', { method: 'POST', body: { name } });
      else await api(`/api/rooms/${encodeURIComponent(edit.id)}`, { method: 'POST', body: { name } });
    } catch (err) { toast(err.message, roomMenu); }
    await loadList();
  } else renderRooms();
}
roomMenu.addEventListener('keydown', (e) => {
  if (!e.target.closest('.rm-input')) return;
  if (e.key === 'Enter') { e.preventDefault(); endRoomEdit(true); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRoomEdit(false); }
});
roomMenu.addEventListener('focusout', (e) => { if (e.target.closest('.rm-input') && roomEdit) endRoomEdit(true); });

// Dragging a board tab: hold it on the name to open the menu, drop it on a tile to move the board.
function dropTile(el) {
  for (const x of roomMenu.querySelectorAll('.drop-over')) if (x !== el) x.classList.remove('drop-over');
  if (el) el.classList.add('drop-over');
}
roomsBtn.addEventListener('dragenter', () => {
  if (!dragged || !roomMenu.hidden) return;
  clearTimeout(roomsHover);
  roomsHover = setTimeout(() => openRooms(true), 350);
});
roomsBtn.addEventListener('dragleave', () => clearTimeout(roomsHover));
roomMenu.addEventListener('dragover', (e) => {
  const tileEl = dragged && e.target.closest('.rm-tile');
  if (!tileEl || tileEl.dataset.room === '+') { dropTile(null); return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  dropTile(tileEl);
});
roomMenu.addEventListener('dragleave', (e) => { if (!roomMenu.contains(e.relatedTarget)) dropTile(null); });
roomMenu.addEventListener('drop', (e) => {
  const tileEl = dragged && e.target.closest('.rm-tile');
  if (!tileEl || tileEl.dataset.room === '+') return;
  e.preventDefault();
  moveToRoom(dragged.dataset.sid, tileEl.dataset.room);
});
async function moveToRoom(sid, id) {
  const b = state.list.find((x) => x.session_id === sid);
  if (!b || roomOf(b) === id) return;
  b.room = id || null; // at once, so the tab leaves this room when the drag ends
  if (sid === state.current) {
    const pick = pickInRoom();
    state.current = null;
    if (pick) select(pick.session_id);
    else { history.replaceState(null, '', location.pathname + location.search); renderBoard(); }
  }
  try { await api(`/api/boards/${encodeURIComponent(sid)}/room`, { method: 'POST', body: { room: id || null } }); }
  catch (err) { toast(err.message); loadList(); }
}
// ---------- board ----------
function emptyHtml() {
  const origin = location.origin;
  if (state.room && state.list.length) {
    const room = state.rooms.find((r) => r.id === state.room);
    return `<div class="empty"><h1 class="chalk-title" dir="auto">${esc(room ? room.name : '')}</h1><p>${esc(t(state.showArchived ? 'viewer.rooms.emptyArchived' : 'viewer.rooms.emptyHint'))}</p></div>`;
  }
  const setup = state.features && state.features.setup_url;
  if (setup && !state.showArchived) {
    return `<div class="empty">
    <h1 class="chalk-title">${esc(themeWord('empty'))}</h1>
    <p>${esc(t('viewer.empty.setup')).replace('{link}', () => `<a href="${esc(setup)}">${esc(t('viewer.ledge.setup'))}</a>`)}</p>
  </div>`;
  }
  return `<div class="empty">
    <h1 class="chalk-title">${esc(themeWord(state.showArchived ? 'emptyArchived' : 'empty'))}</h1>
    ${state.showArchived ? '' : `<p>${esc(t('viewer.empty.hint'))}</p>
    <pre class="code"><code>claude mcp add --transport http blackboard ${esc(origin)}/mcp</code></pre>
    <p>${esc(t('viewer.empty.api')).replace('{link}', () => `<a href="/api/spec" target="_blank">${esc(origin)}/api/spec</a>`)}</p>`}
  </div>`;
}

function captureFocus(root = $('#board')) {
  const a = document.activeElement;
  if (!a || !root.contains(a) || !a.name) return null;
  const blk = a.closest('[data-id]');
  return { id: blk && blk.dataset.id, name: a.name, value: a.type === 'radio' || a.type === 'checkbox' ? a.value : null, s: a.selectionStart, e: a.selectionEnd };
}

function restoreFocus(f, root = $('#board')) {
  if (!f || !f.id) return;
  const blk = root.querySelector(`[data-id="${CSS.escape(f.id)}"]`);
  if (!blk) return;
  const sel = `[name="${CSS.escape(f.name)}"]${f.value !== null ? `[value="${CSS.escape(f.value)}"]` : ''}`;
  const el = blk.querySelector(sel);
  if (!el) return;
  el.focus({ preventScroll: true });
  try { if (f.s !== null && f.s !== undefined) el.setSelectionRange(f.s, f.e); } catch {}
}

// What block renderers get for one page of a board.
const pageCtx = (b, pg) => ({ board: b, sid: pkey(), responses: pg.responses, trust: !!b.trust, drafts: state.drafts, editing: state.editing, useAreas: !!(pg.doc.layout && pg.doc.layout.areas && pg.doc.layout.areas.length), order: readingOrder(pg.doc), feed: pg.feed, now: Date.now(), narrow: NARROW.matches });
// Narrow screens (phones, narrow windows) stack the blocks in one column that scrolls (responsive.css,
// same media query). Their order is the reading order of the grid: rows top to bottom, each row left to
// right, a block counted where it first appears. Without named areas the document order already is.
const NARROW = matchMedia('(max-width: 720px), (max-height: 500px)');
// Some blocks draw differently on a narrow screen (a mind map puts all its branches on one side):
// redraw when the window crosses over.
NARROW.addEventListener('change', () => { $('#board').dataset.page = ''; renderBoard(); renderFocus(); });
function readingOrder(doc) {
  const areas = doc.layout && doc.layout.areas;
  if (!areas || !areas.length) return null;
  const order = new Map();
  for (const row of areas) for (const id of row.trim().split(/\s+/)) if (id !== '.' && !order.has(id)) order.set(id, order.size);
  return order;
}

function renderBoard() {
  const root = $('#board');
  const b = state.current && state.boards.get(state.current);
  $('#btn-thread').disabled = !b;
  $('#btn-archive').disabled = !b;
  if (!b) { root.innerHTML = emptyHtml(); root.dataset.page = ''; $('#ledge-info').textContent = ''; renderPages(null); return; }
  const focus = captureFocus();
  const pg = curPage(b);
  const doc = pg.doc;
  const st = STATUS[doc.status] || STATUS.idle;
  const ctx = pageCtx(b, pg);
  const head = `<header class="board-head">
      <div class="bh-main">
        <h1 class="chalk-title" dir="auto">${inline(doc.title || b.name)}</h1>
        ${doc.subtitle ? `<div class="bh-sub" dir="auto">${inline(doc.subtitle)}</div>` : ''}
      </div>
      <div class="bh-side">
        ${b.shared ? `<button type="button" class="mon-badge shared-badge" title="${esc(t('viewer.shared.badgeTitle'))}">${SHARED_ICON}${esc(t('viewer.shared.badge'))} · ${b.members.length}</button>` : ''}${pg.kind === 'monitor' ? monitorBadge(pg) : ''}<span class="status ${st.cls}">${st.label}</span>
        <span class="bh-meta"><b>${esc(b.name)}</b> · ${!b.shared ? `<span class="sid" title="${esc(b.session_id)}">${esc(b.session_id.slice(0, 8))}</span> · ` : pg.by ? `${esc(t('viewer.shared.changedBy', { name: pg.by }))} · ` : ''}<span data-rel="${esc(b.updated_at)}">${esc(relTime(b.updated_at))}</span></span>
      </div>
    </header>`;
  // data-n: the block's place on the page, so a theme can tell blocks apart in the grid and in the focus view
  const blocks = doc.blocks.map((x, i) => [x.id, blockHtml(x, { ...ctx, n: i })]);
  const grid = $('.grid', root);
  const ids = blocks.map(([id]) => id).join('\n');
  // Same page with the same blocks in the same order: replace only the blocks whose markup
  // changed. Unchanged blocks keep their DOM, so agent HTML (iframes) keeps running instead of
  // reloading on every update, and half-typed input stays where it is.
  if (grid && blocks.length && root.dataset.page === ctx.sid && grid.dataset.ids === ids) {
    $('.board-head', root).outerHTML = head;
    grid.setAttribute('style', gridStyle(doc));
    blocks.forEach(([, html], i) => {
      const el = grid.children[i];
      if (el._html === html) return;
      const t = document.createElement('template');
      t.innerHTML = html.trim();
      const fresh = t.content.firstElementChild;
      fresh._html = html;
      el.replaceWith(fresh);
    });
  } else {
    root.innerHTML = `${head}<div class="grid" style="${gridStyle(doc)}">
      ${blocks.length ? blocks.map(([, html]) => html).join('') : `<div class="board-blank">${esc(themeWord('blank'))}</div>`}
    </div>`;
    root.dataset.page = ctx.sid;
    const g = $('.grid', root);
    g.dataset.ids = ids;
    if (blocks.length) [...g.children].forEach((el, i) => { el._html = blocks[i][1]; });
  }
  root.classList.toggle('archived', !!b.archived);
  $('#btn-archive').textContent = b.archived ? t('common.unarchive') : t('common.archive');
  restoreFocus(focus);
  renderPages(b);
  renderLedge(b);
  renderDrawer();
  renderFocus();
  scheduleFit();
}

// ---------- monitor pages ----------
// Drawn by the viewer itself, so agents and agent HTML cannot draw or fake it.
const MON_ICON = '<svg class="mon-ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 11.5a5.5 5.5 0 0 1 11 0"/><path d="M8 11.5 10.8 6.8"/><circle cx="8" cy="11.5" r="1.1"/></svg>';
const lastPush = (pg) => Math.max(0, ...Object.values((pg.feed && pg.feed.values) || {}).map((x) => x.t || 0));
function monitorBadge(pg) {
  const live = Date.now() - lastPush(pg) < 30000;
  return `<span class="mon-badge${live ? ' live' : ''}" title="${esc(t('monitor.badgeTitle'))}">${MON_ICON}${esc(t('monitor.badge'))}</span>`;
}

// Re-draw only the monitor components of the open page (feed pushes, the clock for timers and
// staleness), updating them in place so needles and fills animate.
function renderMonitor() {
  const b = state.current && state.boards.get(state.current);
  const pg = b && curPage(b);
  if (!pg || pg.kind !== 'monitor') return;
  const grid = $('#board .grid');
  if (!grid || $('#board').dataset.page !== pkey()) return;
  const ctx = pageCtx(b, pg);
  for (const [n, blk] of pg.doc.blocks.entries()) {
    if (!MONITOR_TYPES.includes(blk.type)) continue;
    const el = grid.querySelector(`:scope > [data-id="${CSS.escape(blk.id)}"]`);
    if (!el) continue;
    const html = blockHtml(blk, { ...ctx, n }); // same place number as renderBoard, or morph would drop it
    if (el._html === html) continue;
    morph(el, html);
    el._html = html;
  }
  const badge = $('#board .mon-badge');
  if (badge) badge.classList.toggle('live', Date.now() - lastPush(pg) < 30000);
  renderFocus();
}

const FEED_POINTS = 600;
function onFeed(ev) {
  const b = state.boards.get(ev.sid);
  const pg = b && b.pages.find((p) => p.id === ev.page);
  if (!pg || pg.kind !== 'monitor') return;
  pg.feed = pg.feed || { values: {}, history: {} };
  for (const [k, x] of Object.entries(ev.values)) {
    pg.feed.values[k] = x;
    const h = pg.feed.history[k] || (pg.feed.history[k] = []);
    h.push([x.t, x.v]);
    // As on the server: a log list's key keeps its own number of lines; other text a short list for tickers.
    const log = pg.doc.blocks.filter((blk) => blk.type === 'logfeed' && blk.bind === k).reduce((m, blk) => Math.max(m, blk.keep || 50), 0);
    const keep = log || (typeof x.v === 'number' ? FEED_POINTS : 20);
    if (h.length > keep) h.splice(0, h.length - keep);
  }
  if (ev.sid === state.current) renderMonitor();
}
setInterval(renderMonitor, 1000);

// ---------- pages (tabs under the board) ----------
function renderPages(b) {
  const el = $('#pages');
  if (!b || b.pages.length < 2) { el.hidden = true; el.innerHTML = ''; return; }
  const cur = curPage(b);
  el.hidden = false;
  el.innerHTML = b.pages.map((pg) => {
    const st = STATUS[pg.doc.status] || STATUS.idle;
    const unseen = pg !== cur && (state.seenPage[`${b.session_id}#${pg.id}`] ?? -1) < pg.rev;
    return `<button type="button" class="page-tab ${st.cls}${pg === cur ? ' active' : ''}" data-page="${esc(pg.id)}" title="${esc(pg.doc.title || pg.id)} · ${st.label}">
      <span class="dot"></span>${pg.kind === 'monitor' ? `<span class="mon-mark" title="${esc(t('monitor.badgeTitle'))}">${MON_ICON}</span>` : ''}<span class="plate-name">${esc(pg.title || pg.doc.title || pg.id)}</span>${unseen ? `<span class="new">${esc(t('viewer.badge.new'))}</span>` : ''}</button>`;
  }).join('');
}
function selectPage(id) {
  const b = state.boards.get(state.current);
  if (!b || curPage(b).id === id) return;
  state.page.set(b.session_id, id);
  localStorage.setItem('hb.pages', JSON.stringify(Object.fromEntries(state.page)));
  markSeen(b.session_id);
  renderBoard();
  writeRoute();
}
$('#pages').addEventListener('click', (e) => {
  const t = e.target.closest('.page-tab');
  if (t) selectPage(t.dataset.page);
});

function renderLedge(b) {
  const agentMsgs = b.thread.filter((m) => m.from === 'agent');
  const lastSeenReply = Number(localStorage.getItem(`hb.reply.${b.session_id}`) || 0);
  const newReplies = agentMsgs.filter((m) => m.id > lastSeenReply).length;
  const cnt = $('#btn-thread .count');
  cnt.hidden = !newReplies || !$('#drawer').hidden;
  cnt.textContent = newReplies;
  const when = `<span data-rel="${esc(b.last_seen_at || b.updated_at)}">${esc(relTime(b.last_seen_at || b.updated_at))}</span>`;
  const parts = [esc(t('viewer.ledge.lastSeen')).replace('{when}', () => when)];
  if (b.unread_by_agent) parts.push(`<span class="c-pink">${esc(t('viewer.ledge.unread', { n: b.unread_by_agent }))}</span>`);
  $('#ledge-info').innerHTML = parts.join(' · ');
  $('#ledge-info').title = $('#ledge-info').textContent; // the line truncates when the ledge is crowded
}

// ---------- fit to cell ----------
let fitRaf;
function scheduleFit() { cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(() => requestAnimationFrame(fitAll)); }

// live: a frame in the middle of a resize - fit, but leave the report to the agent for when it settles.
function fitAll(live = false) {
  const b = state.boards.get(state.current);
  if (!b) return;
  if (NARROW.matches) { fitStacked(); return; }
  const overflow = [];
  const shrunk = [];
  for (const blk of document.querySelectorAll('#board .blk')) {
    if (blk.classList.contains('blk-image') || blk.classList.contains('blk-svg')) continue;
    if (blk.classList.contains('blk-mon')) {
      // Monitor components scale themselves to the cell; report one whose content still spills over
      // (labels cut off, a lamp panel with too many lights), so the agent gives it more room.
      // Content past the body's few-px safe zone shows up in its scroll size (inner boxes do not clip).
      const body = blk.querySelector('.blk-body');
      const cut = [...blk.querySelectorAll('.lps-name, .lps-val')].some((e) => e.scrollWidth > e.clientWidth + 1);
      if (cut || (body && (body.scrollHeight > body.clientHeight + 2 || body.scrollWidth > body.clientWidth + 2))) overflow.push(blk.dataset.id);
      continue;
    }
    if (blk.classList.contains('blk-html')) {
      const f = blk.querySelector('iframe.html-frame');
      const over = f && f.dataset.over === '1';
      blk.classList.toggle('cut', false);
      if (over) overflow.push(blk.dataset.id);
      continue;
    }
    if (blk.classList.contains('blk-flow') || blk.classList.contains('blk-mindmap')) {
      // Vector: always fits; report when the scale-down makes its text hard to read.
      const svg = blk.querySelector('svg.flow');
      const vb = svg && svg.viewBox.baseVal;
      if (vb && vb.width) {
        const r = svg.getBoundingClientRect();
        const k = Math.round(Math.min(r.width / vb.width, r.height / vb.height) * 100) / 100;
        if (k < 0.6) overflow.push(blk.dataset.id);
        else if (k < 1) shrunk.push({ id: blk.dataset.id, scale: k });
      }
      continue;
    }
    const body = blk.querySelector('.blk-body');
    // The largest scale that fits. Start from the current one and step up or down: while the
    // window is being resized this runs every frame, and the answer is usually one step away.
    const overAt = (s) => {
      body.style.setProperty('--k', s);
      return body.scrollHeight > body.clientHeight + 2 || body.scrollWidth > body.clientWidth + 2;
    };
    let i = SCALES.indexOf(Number(body.style.getPropertyValue('--k')));
    if (i < 0) i = 0;
    let over = overAt(SCALES[i]);
    if (over) {
      while (over && i < SCALES.length - 1) over = overAt(SCALES[++i]);
    } else {
      while (i > 0 && !overAt(SCALES[i - 1])) i--;
      overAt(SCALES[i]);
    }
    const k = SCALES[i];
    if (!over && blk.classList.contains('blk-thread') && !fitThread(blk)) over = true;
    blk.classList.toggle('cut', over && !blk.classList.contains('blk-thread'));
    if (over) overflow.push(blk.dataset.id);
    else if (k < 1) shrunk.push({ id: blk.dataset.id, scale: k });
  }
  const grid = $('#board .grid');
  if (grid && grid.scrollHeight > grid.clientHeight + 2) overflow.push('(layout: grid taller than screen - check "auto" rows)');
  if (live !== true) report(b, overflow, shrunk);
  fitFocus();
}

// Stacked (narrow screen): blocks take the height of their content and the board scrolls, so text keeps
// its full size and nothing is cut. Not reported to the agent: its layout is for the wide board.
function fitStacked() {
  for (const blk of document.querySelectorAll('#board .blk')) {
    blk.querySelector('.blk-body')?.style.removeProperty('--k');
    blk.classList.remove('cut');
    if (blk.classList.contains('blk-thread')) fitThread(blk);
  }
  fitFocus();
}

// Inline thread: no scrolling. Show the newest messages that fit; older ones collapse into
// a "N earlier" line, and a newest message too long for the cell is cut at a line with
// a "read all" hint. Both open the message drawer. Returns false if even the newest
// message had to be cut (reported to the agent as overflow).
function fitThread(blk) {
  const list = blk.querySelector('.thread-list.compact');
  if (!list) return true;
  list.querySelector('.thread-more')?.remove();
  const msgs = [...list.querySelectorAll('.msg')];
  for (const m of msgs) { m.hidden = false; m.classList.remove('clamped'); m.style.marginTop = ''; m.querySelector('.msg-text').style.removeProperty('--lines'); }
  if (!msgs.length) return true;
  const fits = () => list.scrollHeight <= list.clientHeight + 1;
  let hidden = 0;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'thread-more link';
  more.dataset.act = 'open-thread';
  while (!fits() && hidden < msgs.length - 1) {
    msgs[hidden++].hidden = true;
    if (hidden === 1) list.prepend(more);
    more.textContent = t('viewer.thread.earlier', { n: hidden });
  }
  const first = msgs[hidden];
  if (!hidden) first.style.marginTop = 'auto'; // keep short threads bottom-aligned
  if (fits()) return true;
  // The newest message alone is too tall: clamp its text to the lines that fit.
  const text = first.querySelector('.msg-text');
  const lh = parseFloat(getComputedStyle(text).lineHeight) || 20;
  first.dataset.act = 'open-thread';
  first.dataset.more = t('viewer.thread.readAll'); // text of the ::after hint on a clamped message
  const clamp = () => {
    first.classList.remove('clamped'); // measure the full text first
    let lines = Math.max(1, Math.floor((text.clientHeight - (list.scrollHeight - list.clientHeight)) / lh));
    first.classList.add('clamped');
    text.style.setProperty('--lines', lines);
    while (!fits() && lines > 1) text.style.setProperty('--lines', --lines);
    return fits();
  };
  if (clamp()) return false;
  // Still too tight: the clamped newest message is the better entry point, drop the "earlier" line.
  if (hidden) { more.remove(); first.style.marginTop = 'auto'; if (clamp()) return false; }
  // Not even one line fits: collapse to a single entry.
  first.hidden = true;
  more.textContent = t('viewer.thread.all', { n: msgs.length });
  list.prepend(more);
  return false;
}

function report(b, overflow, shrunk) {
  const viewport = { w: innerWidth, h: innerHeight };
  const pg = curPage(b);
  const key = JSON.stringify([pg.rev, viewport, overflow, shrunk]);
  if (state.lastReport.get(`${b.session_id}#${pg.id}`) === key) return;
  state.lastReport.set(`${b.session_id}#${pg.id}`, key);
  api(`/api/boards/${encodeURIComponent(b.session_id)}/render`, { method: 'POST', body: { page: pg.id, rev: pg.rev, viewport, overflow, shrunk } }).catch(() => {});
}

// Fit on every frame while the window is resized or moved between screens, and once more after it settles.
let resizeT, resizeRaf;
addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => fitAll(true));
  clearTimeout(resizeT);
  resizeT = setTimeout(scheduleFit, 150);
});
$('#board').addEventListener('load', (e) => { if (e.target.tagName === 'IMG') scheduleFit(); }, true);

// ---------- interactions ----------
const board = $('#board');
const dkey = (blockId, name) => `${pkey()}|${blockId}|${name}`;
const curPageId = () => curPage(state.boards.get(state.current))?.id;

function onInput(e) {
  const t = e.target;
  const form = t.closest('form[data-block], .composer');
  const blk = t.closest('[data-id]');
  if (!blk) return;
  if (t.dataset.draft) state.drafts.set(dkey(blk.dataset.id, t.dataset.draft), t.type === 'checkbox' ? t.checked : t.value);
  if (form && form.dataset.kind === 'choice' && t.name === 'sel') {
    const sel = [...form.querySelectorAll('input[name=sel]:checked')].map((x) => x.value);
    state.drafts.set(dkey(blk.dataset.id, '__sel'), sel);
    form.querySelectorAll('.opt').forEach((o) => o.classList.toggle('on', o.querySelector('input').checked));
  }
}

async function onSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const blk = form.closest('[data-id]');
  const sid = state.current;
  const page = curPageId();
  const editKey = pkey();
  const blockId = blk.dataset.id;
  const btn = form.querySelector('button[type=submit]');
  try {
    if (btn) btn.disabled = true;
    if (form.dataset.kind === 'choice') {
      const selected = [...form.querySelectorAll('input[name=sel]:checked')].map((x) => x.value);
      const other = form.querySelector('[name=__other]');
      await api(`/api/boards/${encodeURIComponent(sid)}/respond`, { method: 'POST', body: { page, block_id: blockId, value: { selected, other: other ? other.value : undefined } } });
      clearDrafts(blockId);
    } else if (form.dataset.kind === 'form') {
      const value = {};
      for (const el of form.querySelectorAll('[name]')) {
        if (el.type === 'radio') { if (el.checked) value[el.name] = el.value; else if (!(el.name in value)) value[el.name] = ''; }
        else if (el.type === 'checkbox') value[el.name] = el.checked;
        else value[el.name] = el.value;
      }
      await api(`/api/boards/${encodeURIComponent(sid)}/respond`, { method: 'POST', body: { page, block_id: blockId, value } });
      clearDrafts(blockId);
    } else if (form.dataset.kind === 'message') {
      const input = form.querySelector('[name=text]');
      if (!input.value.trim()) return;
      await api(`/api/boards/${encodeURIComponent(sid)}/messages`, { method: 'POST', body: { text: input.value } });
      state.drafts.delete(dkey(blockId, '__msg'));
      input.value = '';
    }
    state.editing.delete(`${editKey}|${blockId}`);
  } catch (err) {
    toast(err.message, blk);
  } finally {
    if (btn) btn.disabled = false;
  }
}
// Forms work the same on the board and in the focus view (one block on its own).
for (const el of [board, $('#focus')]) {
  el.addEventListener('input', onInput);
  el.addEventListener('submit', onSubmit);
}

function clearDrafts(blockId) {
  const prefix = `${pkey()}|${blockId}|`;
  for (const k of [...state.drafts.keys()]) if (k.startsWith(prefix)) state.drafts.delete(k);
}

function toast(msg, near) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  (near || document.body).appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

// ---------- detail window: one entry or log line in full, in a window that scrolls ----------
let detailText = '';
function openDetail({ title, meta, tone, md: mdText, text }) {
  detailText = mdText ?? text ?? '';
  const inner = $('#modal .modal-inner');
  const pc = tone && tone !== 'default' ? ` style="--pc:var(--${tone === 'muted' ? 'chalk-dim' : tone})"` : '';
  inner.innerHTML = `<p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p><div class="popup popup-detail${tone && tone !== 'default' ? ' toned' : ''}" role="dialog" aria-label="${esc(title)}"${pc}>
    <div class="popup-head"><h2 class="popup-title">${esc(title)}</h2>${meta ? `<span class="popup-meta">${esc(meta)}</span>` : ''}<button type="button" class="popup-btn popup-copy" data-copy>${esc(t('common.copy'))}</button></div>
    <div class="popup-scroll" tabindex="0">${mdText !== undefined ? `<div class="md">${md(mdText)}</div>` : `<pre class="log-text">${esc(text)}</pre>`}</div>
  </div>`;
  $('#modal').hidden = false;
  inner.querySelector('.popup-scroll').focus({ preventScroll: true });
}
async function copyDetail(btn) {
  try { await navigator.clipboard.writeText(detailText); }
  catch {
    // Without a secure context (http on the LAN) there is no clipboard API: the old way.
    const ta = Object.assign(document.createElement('textarea'), { value: detailText });
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast(t('common.copied'), btn.closest('.popup'));
}
// ---------- shared boards: the user makes one and hands its id to the agents ----------
function openDialog(title, body) {
  const inner = $('#modal .modal-inner');
  inner.innerHTML = `<p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p><div class="popup popup-detail shared-dialog" role="dialog" aria-label="${esc(title)}">
    <div class="popup-head"><h2 class="popup-title">${esc(title)}</h2></div>
    <div class="popup-scroll">${body}</div>
  </div>`;
  $('#modal').hidden = false;
  return inner;
}
function openNewShared() {
  const inner = openDialog(t('viewer.shared.add'), `<p>${esc(t('viewer.shared.addHint'))}</p>
    <form class="composer"><input class="chalk-input" name="name" maxlength="60" required autocomplete="off" placeholder="${esc(t('viewer.shared.name'))}" aria-label="${esc(t('viewer.shared.name'))}"><button type="submit" class="chalk-btn">${esc(t('viewer.shared.create'))}</button></form>`);
  const form = $('form', inner);
  form.elements.name.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button', form);
    btn.disabled = true;
    try {
      const { board_id: id } = await api('/api/boards', { method: 'POST', body: { name: form.elements.name.value, room: state.room || undefined } });
      state.current = id;
      localStorage.setItem('hb.current', id);
      await loadList();
      openShared();
    } catch (err) { toast(err.message, $('.popup', inner)); btn.disabled = false; }
  });
}
function openShared() {
  const b = state.boards.get(state.current);
  if (!b || !b.shared) return;
  detailText = t('viewer.shared.prompt', { name: b.name, id: b.session_id });
  openDialog(b.name, `<p>${esc(t('viewer.shared.howto'))}</p>
    <blockquote class="shared-prompt" dir="auto">${esc(detailText)}</blockquote>
    <div class="actions"><button type="button" class="chalk-btn" data-copy>${esc(t('common.copy'))}</button></div>
    <h3>${esc(t('viewer.shared.members'))}</h3>
    ${b.members.length ? `<ul class="shared-members">${b.members.map((m) => `<li><b dir="auto">${esc(m.name)}</b><span>${esc(m.client || t('viewer.shared.unknownClient'))}</span><span class="sid" title="${esc(m.session_id)}">${esc(m.session_id)}</span><span>${m.last_seen_at ? esc(relTime(m.last_seen_at)) : ''}</span></li>`).join('')}</ul>` : `<p class="muted">${esc(t('viewer.shared.noMembers'))}</p>`}`);
}
$('#board').addEventListener('click', (e) => { if (e.target.closest('.shared-badge')) openShared(); });

// A row of an entries or logfeed block: open it. Returns true when the click was one.
function detailClick(e) {
  const row = e.target.closest('[data-open]');
  const blk = row && row.closest('[data-id]');
  const b = blk && state.boards.get(state.current);
  if (!b) return false;
  const pg = curPage(b);
  const x = pg.doc.blocks.find((y) => y.id === blk.dataset.id);
  if (!x) return true;
  if (row.dataset.open === 'entry') {
    const it = x.items && x.items[Number(row.dataset.i)];
    if (it) openDetail({ title: it.title, meta: it.meta, tone: it.tone, md: it.md });
  } else {
    const tm = Number(row.dataset.t);
    const hit = ((pg.feed && pg.feed.history[x.bind]) || []).find(([at]) => at === tm);
    if (hit) {
      const text = typeof hit[1] === 'string' ? hit[1] : String(hit[1]);
      openDetail({ title: x.label || x.title || x.bind, meta: new Date(tm).toLocaleString(), tone: logLevel(text), text });
    }
  }
  return true;
}

// Mind map knobs fold and unfold a branch; links inside a diagram open (instead of the zoom viewer).
// Returns true when the click was one of those.
function diagramClick(e) {
  const knob = e.target.closest('.mm-knob');
  if (knob) {
    toggleMindmap(knob.dataset.mm, knob.dataset.path, knob.dataset.folded === '1');
    renderBoard();
    renderFocus();
    if (e.type === 'keydown') {
      const again = [...document.querySelectorAll('.mm-knob')].filter((k) => k.dataset.mm === knob.dataset.mm && k.dataset.path === knob.dataset.path).pop();
      if (again) again.focus();
    }
    return true;
  }
  return !!e.target.closest('svg.flow a');
}
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.mm-knob')) { e.preventDefault(); diagramClick(e); }
});

board.addEventListener('click', (e) => {
  if (diagramClick(e) || detailClick(e)) return;
  const act = e.target.closest('[data-act]');
  const blk = e.target.closest('[data-id]');
  // A block's title opens that block on its own (links and the popup button in it keep working).
  if (blk && e.target.closest('.blk-title') && !e.target.closest('a, button')) { openFocus(blk.dataset.id); return; }
  if (act && blk) {
    const key = `${pkey()}|${blk.dataset.id}`;
    if (act.dataset.act === 'edit-response') { state.editing.add(key); renderBoard(); }
    if (act.dataset.act === 'cancel-edit') { state.editing.delete(key); clearDrafts(blk.dataset.id); renderBoard(); }
    if (act.dataset.act === 'expand') openFocus(blk.dataset.id);
    if (act.dataset.act === 'open-thread') openDrawer();
    if (act.dataset.act === 'popup') openPopup(blk.dataset.id);
    return;
  }
  const img = e.target.closest('img[data-zoom]');
  if (img) { openImage(img.src, img.alt); return; }
  const flow = e.target.closest('svg.flow');
  if (flow) openSvgElement(flow, flow.getAttribute('aria-label') || '');
});

// ---------- modal / lightbox ----------
// ---------- focus: one block on its own ----------
// Opened from a block's title (or the "cut" badge): the block large, in a dialog, and live - it is
// redrawn with the board (forms work, monitor components keep moving). Closes when the block or
// the page goes away.
const FILL = (blk) => MONITOR_TYPES.includes(blk.type) || ['html', 'flow', 'mindmap', 'svg', 'image'].includes(blk.type);
function openFocus(id) {
  state.focus = { page: pkey(), id };
  $('#focus .focus-inner').innerHTML = '';
  renderFocus();
}
function closeFocus() {
  state.focus = null;
  $('#focus').hidden = true;
  $('#focus .focus-inner').innerHTML = '';
}
function renderFocus() {
  const f = state.focus;
  if (!f) return;
  const b = state.current && state.boards.get(state.current);
  const pg = b && curPage(b);
  const blk = pg && pkey() === f.page && pg.doc.blocks.find((x) => x.id === f.id);
  if (!blk) { closeFocus(); return; }
  const inner = $('#focus .focus-inner');
  const html = blockHtml(blk, { ...pageCtx(b, pg), useAreas: false, n: pg.doc.blocks.indexOf(blk) });
  const el = inner.querySelector('.blk');
  if (el && el._html === html) return;
  if (el && MONITOR_TYPES.includes(blk.type)) morph(el, html); // in place, so needles and fills animate
  else {
    const kept = captureFocus(inner);
    inner.classList.toggle('fill', FILL(blk));
    inner.innerHTML = `<p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p>${html}`;
    restoreFocus(kept, inner);
  }
  inner.querySelector('.blk')._html = html;
  $('#focus').hidden = false;
  fitFocus();
}
// The focus view draws text, and the parts of monitor components sized by the font (lights, labels,
// tables), as large as fits the dialog: text without scrolling (or at 1, scrolling), a monitor component
// without spilling out of the block. Runs again after every redraw (morph drops the inline size).
const FOCUS_SCALES = [2.5, 2, 1.75, 1.5, 1.3, 1.15, 1];
function fitFocus() {
  const inner = $('#focus .focus-inner');
  const blk = !$('#focus').hidden && inner.querySelector('.blk');
  const body = blk && blk.querySelector('.blk-body');
  if (!body) return;
  const mon = blk.classList.contains('blk-mon');
  if (inner.classList.contains('fill') && !mon) return; // frames, diagrams and images fit themselves
  const fits = mon
    ? () => body.scrollHeight <= body.clientHeight + 2 && body.scrollWidth <= body.clientWidth + 2
      && ![...body.querySelectorAll('.lps-name, .lps-val')].some((e) => e.scrollWidth > e.clientWidth + 1)
    : () => inner.scrollHeight <= inner.clientHeight + 2 && inner.scrollWidth <= inner.clientWidth + 2
      && body.scrollWidth <= body.clientWidth + 2; // wide tables are clipped by the body, not the dialog
  // A phone's screen is small: the block is already full size in the stacked board, so grow it less.
  for (const k of NARROW.matches ? FOCUS_SCALES.filter((x) => x <= 1.3) : FOCUS_SCALES) {
    body.style.setProperty('--k', k);
    if (fits()) return;
  }
}
$('#focus').addEventListener('click', (e) => {
  if (e.target.id === 'focus') { closeFocus(); return; }
  if (diagramClick(e) || detailClick(e)) return;
  const img = e.target.closest('img[data-zoom]');
  if (img) { openViewer(img.src, img.alt); return; }
  const flow = e.target.closest('svg.flow');
  if (flow) { openSvgElement(flow, flow.getAttribute('aria-label') || ''); return; }
  const act = e.target.closest('[data-act]');
  const blk = e.target.closest('[data-id]');
  if (!act || !blk) return;
  const key = `${pkey()}|${blk.dataset.id}`;
  if (act.dataset.act === 'edit-response') { state.editing.add(key); renderBoard(); }
  if (act.dataset.act === 'cancel-edit') { state.editing.delete(key); clearDrafts(blk.dataset.id); renderBoard(); }
  if (act.dataset.act === 'popup') openPopup(blk.dataset.id);
  if (act.dataset.act === 'open-thread') { closeFocus(); openDrawer(); }
});

const openImage = openViewer;

// Trust mode: a block's popup (markdown, or HTML in the same sandbox as html blocks).
function openPopup(blockId) {
  const b = state.boards.get(state.current);
  const blk = b && b.trust && curPage(b).doc.blocks.find((x) => x.id === blockId);
  if (!blk || !blk.popup) return;
  const p = blk.popup;
  const inner = $('#modal .modal-inner');
  inner.innerHTML = `<p class="modal-hint">${esc(t('viewer.modal.closeHint'))}</p><div class="popup${p.html ? ' popup-html' : ''}">
    ${p.title || blk.title ? `<h2 class="popup-title">${inline(p.title || blk.title)}</h2>` : ''}
    ${p.html ? `<iframe class="html-frame popup-frame" sandbox="allow-scripts" srcdoc="${esc(htmlDoc(p.html, { scroll: true }))}" data-block="${esc(blockId)}"></iframe>` : `<div class="md">${md(p.md)}</div>`}
  </div>`;
  $('#modal').hidden = false;
}

// Messages from agent HTML (html blocks and popups): only from our own sandboxed frames.
addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.__hb !== 1) return;
  const frame = [...document.querySelectorAll('iframe.html-frame')].find((f) => f.contentWindow === e.source);
  if (!frame) return;
  if (d.type === 'size' && !frame.classList.contains('popup-frame')) {
    const over = d.h > frame.clientHeight + 2 || d.w > frame.clientWidth + 2 ? '1' : '0';
    if (frame.dataset.over !== over) { frame.dataset.over = over; scheduleFit(); }
  }
  if (d.type === 'send') {
    const blockId = frame.dataset.block || frame.closest('[data-id]')?.dataset.id;
    if (!blockId || !state.current) return;
    api(`/api/boards/${encodeURIComponent(state.current)}/respond`, { method: 'POST', body: { page: curPageId(), block_id: blockId, value: d.value, source: frame.classList.contains('popup-frame') ? 'popup' : undefined } })
      .then(() => toast(t('viewer.toast.sent'), frame.closest('.blk, .popup')))
      .catch((err) => toast(err.message, frame.closest('.blk, .popup')));
  }
});
$('#modal').addEventListener('click', (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) { copyDetail(copy); return; }
  const img = e.target.closest('img[data-zoom]');
  if (img) { openViewer(img.src, img.alt); return; }
  const flow = e.target.closest('svg.flow');
  if (flow) { openSvgElement(flow, flow.getAttribute('aria-label') || ''); return; }
  if (e.target.id === 'modal') e.currentTarget.hidden = true;
});

// ---------- drawer (messages) ----------
function openDrawer() {
  $('#drawer').hidden = false;
  renderDrawer();
  $('#drawer textarea').focus();
}
function closeDrawer() { $('#drawer').hidden = true; const b = state.boards.get(state.current); if (b) renderLedge(b); }
function renderDrawer() {
  const d = $('#drawer');
  const b = state.boards.get(state.current);
  if (d.hidden || !b) return;
  $('h2', d).textContent = t('viewer.drawer.titleFor', { name: b.name });
  if (pics.board !== b.session_id) setPics([]); // pictures waiting to be sent belong to the board they were added on
  const list = $('#drawer-list');
  list.innerHTML = threadHtml(b.thread, b.members);
  list.scrollTop = list.scrollHeight;
  // Pictures load after the list is drawn and push it down: keep the newest message in view.
  for (const img of list.querySelectorAll('img')) img.addEventListener('load', () => { list.scrollTop = list.scrollHeight; }, { once: true });
  const last = b.thread.filter((m) => m.from === 'agent').pop();
  if (last) localStorage.setItem(`hb.reply.${b.session_id}`, last.id);
  $('#btn-thread .count').hidden = true;
}

// ---------- @ mentions (shared boards) ----------
// Typing "@" or "!@" (at the start or after a space) in a message box of a shared board opens a list of
// the sessions that joined; picking one writes "@name ". "@name" wakes only those sessions (server).
const mention = { el: null, at: 0, items: [], i: 0 };
const menu = $('#mention-menu');
function closeMention() { menu.hidden = true; mention.el = null; }
function mentionQuery(el) {
  const b = state.boards.get(state.current);
  if (!b || !b.shared || el.selectionStart !== el.selectionEnd) return null;
  const before = el.value.slice(0, el.selectionStart);
  const m = /(?:^|\s)!?@([^@\n]{0,40})$/.exec(before);
  if (!m) return null;
  const q = m[1].toLowerCase();
  const items = b.members.filter((x) => x.name && x.name.toLowerCase().startsWith(q));
  return items.length ? { at: before.length - m[1].length, items } : null;
}
function showMention(el) {
  const q = mentionQuery(el);
  if (!q) return closeMention();
  Object.assign(mention, { el, at: q.at, items: q.items, i: Math.min(mention.el === el ? mention.i : 0, q.items.length - 1) });
  menu.innerHTML = q.items.map((x, k) => `<li role="option" id="mention-${k}" data-k="${k}" aria-selected="${k === mention.i}" title="${esc(t('viewer.drawer.mention', { name: x.name }))}"><b dir="auto">@${esc(x.name)}</b>${x.client ? `<span>${esc(x.client)}</span>` : ''}</li>`).join('');
  const r = el.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 288))}px`;
  menu.style.bottom = `${innerHeight - r.top + 6}px`;
  menu.hidden = false;
  el.setAttribute('aria-activedescendant', `mention-${mention.i}`);
}
function pickMention(k) {
  const el = mention.el;
  const x = mention.items[k];
  if (!el || !x) return;
  el.setRangeText(`${x.name} `, mention.at, el.selectionStart, 'end');
  el.dispatchEvent(new Event('input', { bubbles: true })); // keeps a block's draft
  closeMention();
  el.focus();
}
const mentionBox = (el) => el && el.matches && el.matches('#drawer textarea, .composer[data-kind="message"] input');
document.addEventListener('input', (e) => { if (mentionBox(e.target)) showMention(e.target); });
document.addEventListener('click', (e) => { if (!menu.contains(e.target) && e.target !== mention.el) closeMention(); });
// Capture: runs before the box's own Enter-to-send.
document.addEventListener('keydown', (e) => {
  if (menu.hidden || e.target !== mention.el || e.isComposing) return;
  const n = mention.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { mention.i = (mention.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; showMention(e.target); }
  else if (e.key === 'Enter' || e.key === 'Tab') pickMention(mention.i);
  else if (e.key === 'Escape') closeMention();
  else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);
menu.addEventListener('mousedown', (e) => e.preventDefault()); // keep the focus in the box
menu.addEventListener('click', (e) => { const li = e.target.closest('li[data-k]'); if (li) pickMention(Number(li.dataset.k)); });
$('#btn-thread').addEventListener('click', () => ($('#drawer').hidden ? openDrawer() : closeDrawer()));
$('#drawer [data-close]').addEventListener('click', closeDrawer);
// A picture in a message opens large, like pictures on the board.
$('#drawer-list').addEventListener('click', (e) => { const img = e.target.closest('img[data-zoom]'); if (img) openViewer(img.src, img.alt); });
// One step larger: most of the window, top to bottom. Remembered.
function setDrawerBig(big) {
  $('#drawer').classList.toggle('big', big);
  const btn = $('#drawer-big');
  btn.setAttribute('aria-pressed', String(big));
  btn.dataset.i18n = big ? 'viewer.drawer.shrink' : 'viewer.drawer.enlarge';
  btn.textContent = t(btn.dataset.i18n);
  localStorage.setItem('hb.drawerbig', big ? '1' : '');
}
$('#drawer-big').addEventListener('click', () => setDrawerBig(!$('#drawer').classList.contains('big')));
setDrawerBig(localStorage.getItem('hb.drawerbig') === '1');

// Pictures for the next message: pasted, dropped on the drawer or picked. Up to 4; a large one is made
// smaller first (long side 1600 px), so the agent reading it is not sent more than it needs.
const MAX_PICS = 4;
const PIC_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const pics = { board: null, list: [] }; // list: [{ blob, url }]
function setPics(list) {
  for (const p of pics.list) if (!list.includes(p)) URL.revokeObjectURL(p.url);
  pics.list = list;
  pics.board = state.current;
  const box = $('#drawer-pics');
  for (const el of box.querySelectorAll('.pic')) el.remove();
  box.insertAdjacentHTML('afterbegin', list.map((p, i) => `<span class="pic"><img src="${esc(p.url)}" alt=""><button type="button" data-k="${i}" title="${esc(t('viewer.drawer.removePic'))}" aria-label="${esc(t('viewer.drawer.removePic'))}">×</button></span>`).join(''));
}
async function smaller(file) {
  if (file.type === 'image/gif') return file; // keep it moving
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { return file; }
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  if (k === 1 && file.size <= 2 * 1024 * 1024) { bmp.close(); return file; }
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  // Screenshots stay PNG (sharp text, transparency); photos become JPEG.
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return new Promise((ok) => c.toBlob((b) => ok(b || file), type, 0.9));
}
async function addPics(files) {
  const imgs = [...files].filter((f) => PIC_TYPES.includes(f.type));
  if (imgs.length < files.length) toast(t('viewer.drawer.badPic'), $('#drawer'));
  if (!imgs.length) return;
  if (pics.list.length + imgs.length > MAX_PICS) toast(t('viewer.drawer.tooMany', { n: MAX_PICS }), $('#drawer'));
  const add = [];
  for (const f of imgs.slice(0, MAX_PICS - pics.list.length)) { const blob = await smaller(f); add.push({ blob, url: URL.createObjectURL(blob) }); }
  if (pics.board !== state.current) pics.list = [];
  setPics([...pics.list, ...add]);
}
$('#drawer-addpic').addEventListener('click', () => $('#drawer-file').click());
$('#drawer-file').addEventListener('change', (e) => { addPics(e.target.files); e.target.value = ''; });
$('#drawer-pics').addEventListener('click', (e) => {
  const x = e.target.closest('.pic button');
  if (x) setPics(pics.list.filter((_, i) => i !== Number(x.dataset.k)));
});
$('#drawer textarea').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData && e.clipboardData.files || [])];
  if (!files.length) return;
  if (!e.clipboardData.getData('text/plain')) e.preventDefault(); // a picture alone: nothing to paste as text
  addPics(files);
});
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
$('#drawer').addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); $('#drawer').classList.add('drop'); } });
$('#drawer').addEventListener('dragleave', (e) => { if (!$('#drawer').contains(e.relatedTarget)) $('#drawer').classList.remove('drop'); });
$('#drawer').addEventListener('drop', (e) => {
  $('#drawer').classList.remove('drop');
  if (!hasFiles(e)) return;
  e.preventDefault();
  addPics(e.dataTransfer.files);
});
const blobBase64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = no; r.readAsDataURL(blob); });
$('#drawer-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ta = e.target.text;
  const send = $('button[type="submit"]', e.target);
  const list = pics.board === state.current ? pics.list : [];
  if ((!ta.value.trim() && !list.length) || !state.current || send.disabled) return;
  const sid = encodeURIComponent(state.current);
  send.disabled = true;
  try {
    // The pictures go up first; the message carries them as ![](url), which the board shows and the agent is given.
    const urls = [];
    for (const p of list) {
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[p.blob.type] || 'png';
      urls.push((await api(`/api/boards/${sid}/attach`, { method: 'POST', body: { data_base64: await blobBase64(p.blob), filename: `picture.${ext}` } })).url);
    }
    const text = [ta.value.trim().slice(0, 3600), ...urls.map((u) => `![](${u})`)].filter(Boolean).join('\n'); // room for the pictures in 4000
    await api(`/api/boards/${sid}/messages`, { method: 'POST', body: { text } });
    ta.value = '';
    setPics([]);
  } catch (err) { toast(err.message, $('#drawer')); }
  finally { send.disabled = false; }
});
$('#drawer textarea').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#drawer-form').requestSubmit(); }
});

// ---------- ledge buttons ----------
$('#btn-archive').addEventListener('click', async () => {
  const b = state.boards.get(state.current);
  if (!b) return;
  await api(`/api/boards/${encodeURIComponent(b.session_id)}/archive`, { method: 'POST', body: { archived: !b.archived } });
  state.current = null;
  await loadList();
});
$('#btn-archived').addEventListener('click', async () => {
  state.showArchived = !state.showArchived;
  state.current = null;
  await loadList();
});

// ---------- keyboard ----------
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#modal').hidden) $('#modal').hidden = true;
    else if (state.focus) closeFocus();
    else if (!$('#drawer').hidden) closeDrawer();
    return;
  }
  if (e.target.closest('input,textarea,select')) return;
  if (e.key === '[' || e.key === ']') {
    const vis = visibleList();
    const i = vis.findIndex((b) => b.session_id === state.current);
    const n = vis[(i + (e.key === ']' ? 1 : -1) + vis.length) % vis.length];
    if (n) select(n.session_id);
  }
});
addEventListener('hashchange', () => { const r = parseRoute(location.hash); if (r) goTo(r.sid, r.page); });

// A link to this blackboard (another board, or a page of one) switches to it here instead of opening a
// new window. localhost and 127.0.0.1 on the same port count as here: agents may write either.
// Ctrl/Cmd/Shift-click and the middle button still open it elsewhere, as browsers usually do.
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
function ownRoute(a) {
  let u;
  try { u = new URL(a.getAttribute('href'), location.href); } catch { return null; }
  const here = u.origin === location.origin
    || (LOOPBACK.includes(u.hostname) && LOOPBACK.includes(location.hostname) && u.port === location.port && u.protocol === location.protocol);
  if (!here || !['/', '/index.html'].includes(u.pathname)) return null;
  return parseRoute(u.hash);
}
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a[href]');
  const r = a && ownRoute(a);
  if (!r) return;
  e.preventDefault();
  closeFocus();
  goTo(r.sid, r.page);
});

setInterval(() => {
  document.querySelectorAll('[data-rel]').forEach((el) => { el.textContent = relTime(el.dataset.rel); });
  $('#ledge-info').title = $('#ledge-info').textContent;
}, 30000);

if (document.fonts) document.fonts.ready.then(scheduleFit);
// The language was changed in the admin panel: redraw everything that carries text.
onLangChange(() => { setConn(); renderPlates(); renderBoard(); });
setConn();
// A theme switch brings in other fonts later: fit again whenever a batch of fonts has loaded.
if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', scheduleFit);
applyTheme(document.documentElement.dataset.theme); // the server put the active theme on <html>
if (localStorage.getItem('hb.rooms') === 'open' && !NARROW.matches) openRooms(true);
connect();
