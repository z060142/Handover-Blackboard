// The "Connect agent" page of the Sites edition: the MCP address, the two keys (fetched only on
// request, never put in the QR code or the address) and ready-made configs for each kind of agent.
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

// The board's language setting (also sets <html lang> and translates the static text).
syncLang().then(() => { document.title = `${t('viewer.ledge.setup')} · Handover Blackboard`; });
