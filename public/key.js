// The user's key (see server.js). The desktop app adds it to the page's API requests by itself. A browser
// gets it from the login link the server edition prints (http://.../#key=...): the part after # never
// reaches a server or a log, and localStorage belongs to this origin (port included), so no other local
// server can read it - unlike a cookie, which every port of 127.0.0.1 would receive.
function takeKey() {
  // #key=<key> or #key=<key>&<rest>: the rest stays as the hash (the tray launcher opens admin.html#key=...&agents)
  const m = location.hash.match(/^#key=([a-f0-9]{48})(?:&(.*))?$/);
  if (!m) return false;
  try { localStorage.setItem('hb.key', m[1]); } catch {}
  history.replaceState(null, '', location.pathname + location.search + (m[2] ? `#${m[2]}` : ''));
  return true;
}
takeKey();
// The link opened on a page that is already open only changes the hash: reload to start with the key.
addEventListener('hashchange', () => { if (takeKey()) location.reload(); });

export function keyHeader() {
  let k = null;
  try { k = localStorage.getItem('hb.key'); } catch {}
  return k ? { 'X-HB-Key': k } : {};
}
