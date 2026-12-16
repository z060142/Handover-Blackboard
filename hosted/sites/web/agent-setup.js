// The "Connect agents" page of the Sites edition: the MCP address, the two keys (fetched only on
// request, never put in the address), and one card per agent with how to connect it and how it is
// woken. Cards with settings (ChatGPT subscriptions, the Grok Bot routine) use /api/admin/cloud.
import { t, syncLang } from '/i18n.js';

const find = (id) => document.getElementById(id);
const status = find('status');
const endpoint = new URL('/agent-mcp', location.origin).href;
const setup = new URL('/agent-setup', location.origin).href;
const credentialPanel = find('credentials');
const getButton = find('load-credentials');
const sitesField = find('sites-secret');
const agentField = find('agent-secret');

find('endpoint').textContent = endpoint;
find('chatgpt-endpoint').textContent = new URL('/mcp', location.origin).href;
find('codex-config').textContent = [
  '[mcp_servers.blackboard_remote]',
  `url = "${endpoint}"`,
  'bearer_token_env_var = "HB_MCP_TOKEN"',
  'env_http_headers = { "OAI-Sites-Authorization" = "HB_SITES_AUTHORIZATION" }',
].join('\n');
find('claude-config').textContent = JSON.stringify({
  mcpServers: {
    blackboard_remote: {
      type: 'http',
      url: endpoint,
      headers: {
        'OAI-Sites-Authorization': '${HB_SITES_AUTHORIZATION}',
        Authorization: 'Bearer ${HB_MCP_TOKEN}',
      },
    },
  },
}, null, 2);

function copyOnClick(button, text) {
  find(button).addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text());
      status.textContent = t('common.copied');
    } catch {
      status.textContent = t('setup.status.clipboard');
    }
  });
}

copyOnClick('copy-link', () => setup);
copyOnClick('copy-endpoint', () => endpoint);
copyOnClick('copy-sites', () => sitesField.value);
copyOnClick('copy-agent', () => agentField.value);
copyOnClick('copy-codex', () => find('codex-config').textContent);
copyOnClick('copy-claude', () => find('claude-config').textContent);
copyOnClick('copy-chatgpt-endpoint', () => find('chatgpt-endpoint').textContent);
copyOnClick('copy-chatgpt-prompt', () => find('chatgpt-prompt').textContent.trim());
copyOnClick('copy-grok-instruction', () => find('grok-instruction').textContent.trim());

function clearCredentials() {
  sitesField.value = '';
  agentField.value = '';
  credentialPanel.hidden = true;
}

getButton.addEventListener('click', async () => {
  getButton.disabled = true;
  status.textContent = '';
  clearCredentials();
  try {
    const response = await fetch('/api/agent-credentials', { method: 'POST', cache: 'no-store' });
    if (response.status === 503) {
      status.textContent = t('setup.status.notSet');
      return;
    }
    if (!response.ok) throw new Error('Credentials unavailable');
    const result = await response.json();
    sitesField.value = result.HB_SITES_AUTHORIZATION;
    agentField.value = result.HB_MCP_TOKEN;
    credentialPanel.hidden = false;
    status.textContent = t('setup.status.loaded');
  } catch {
    status.textContent = t('setup.status.failed');
  } finally {
    getButton.disabled = false;
  }
});

find('hide-credentials').addEventListener('click', () => {
  clearCredentials();
  status.textContent = t('setup.status.cleared');
  getButton.focus();
});
addEventListener('pagehide', clearCredentials);

// ---------- cloud agents with settings ----------
const grokStatus = find('grok-status');
let cloud = null;

async function cloudApi(path, body) {
  const response = await fetch('/api/admin/cloud' + path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'failed'), { code: data.code });
  return data;
}

function el(tag, text, attrs = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

function renderSubscriptions() {
  const list = find('subscriptions');
  list.replaceChildren();
  if (!cloud.subscriptions.length) list.append(el('li', t('setup.chatgpt.noSubs')));
  for (const sub of cloud.subscriptions) {
    const item = el('li');
    const until = sub.expires_at ? new Date(sub.expires_at).toLocaleString(document.documentElement.lang) : '';
    item.append(el('span', t('setup.chatgpt.sub', { board: sub.name || sub.session_id, until })));
    const off = el('button', t('setup.chatgpt.unsubscribe'), { type: 'button' });
    off.addEventListener('click', async () => {
      off.disabled = true;
      try { cloud = await cloudApi('/unsubscribe', { session_id: sub.session_id, id: sub.id }); renderCloud(); } catch { off.disabled = false; }
    });
    item.append(off);
    list.append(item);
  }
}

function renderGrok() {
  const grok = cloud.grok;
  find('grok-url').value = grok ? grok.url : '';
  find('grok-key').value = '';
  find('grok-key').placeholder = grok ? t('setup.grok.keySaved', { hint: grok.key_hint }) : '';
  find('grok-key').required = !grok;
  find('grok-test').disabled = !grok;
  find('grok-remove').disabled = !grok;
  const badge = find('grok-badge');
  badge.textContent = grok ? t('setup.wake.connected') : t('setup.wake.routine');
  badge.classList.toggle('ok', !!grok);
  const list = find('grok-boards');
  list.replaceChildren();
  if (!cloud.boards.length) list.append(el('p', t('setup.grok.noBoards')));
  for (const board of cloud.boards) {
    const label = el('label');
    const box = el('input', undefined, { type: 'checkbox', value: board.session_id });
    box.checked = !!grok && grok.boards.includes(board.session_id);
    label.append(box, ` ${board.name || board.session_id}`);
    list.append(label);
  }
}

function renderCloud() {
  renderSubscriptions();
  renderGrok();
}

async function loadCloud() {
  try {
    cloud = await cloudApi('');
    renderCloud();
  } catch {
    grokStatus.textContent = t('setup.cloud.loadFailed');
  }
}

find('grok-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  grokStatus.textContent = '';
  const boards = [...find('grok-boards').querySelectorAll('input:checked')].map((box) => box.value);
  try {
    cloud = await cloudApi('/grok', { url: find('grok-url').value, key: find('grok-key').value, boards });
    renderCloud();
    grokStatus.textContent = boards.length ? t('setup.grok.saved') : t('setup.grok.savedNoBoards');
  } catch (error) {
    grokStatus.textContent = error.code === 'bad_url' ? t('setup.grok.badUrl') : error.code === 'bad_key' ? t('setup.grok.badKey') : t('setup.cloud.saveFailed');
  }
});

find('grok-test').addEventListener('click', async () => {
  grokStatus.textContent = t('setup.grok.testing');
  try {
    const result = await cloudApi('/grok/test', {});
    grokStatus.textContent = result.status === 200 ? t('setup.grok.testOk')
      : result.status ? t('setup.grok.testRefused', { status: result.status }) : t('setup.grok.testUnreachable');
  } catch {
    grokStatus.textContent = t('setup.cloud.saveFailed');
  }
});

find('grok-remove').addEventListener('click', async () => {
  try {
    cloud = await cloudApi('/grok', { remove: true });
    renderCloud();
    grokStatus.textContent = t('setup.grok.removed');
  } catch {
    grokStatus.textContent = t('setup.cloud.saveFailed');
  }
});

// The board's language setting (also sets <html lang> and translates the static text).
syncLang().then(() => {
  document.title = `${t('viewer.ledge.setup')} · Handover Blackboard`;
  loadCloud();
});
