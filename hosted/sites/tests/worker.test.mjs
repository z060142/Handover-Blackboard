import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import worker from '../dist/server/index.js';

const origin = 'https://blackboard.example';
const identity = 'oai-authenticated-user-id';
const protocol = 'io.modelcontextprotocol/protocolVersion';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../drizzle/0000_blackboard.sql', import.meta.url), 'utf8'));
  const objects = new Map();
  const env = {
    HB_SITES_AUTHORIZATION: 'Bearer test-only-sites-credential',
    HB_MCP_TOKEN: 'test-only-agent-token-with-at-least-32-characters',
    DB: {
      withSession() { return this; },
      prepare(query) {
        const statement = sql.prepare(query);
        return {
          bind(...args) {
            return {
              first: () => statement.get(...args),
              all: () => ({ results: statement.all(...args) }),
              run: () => ({ meta: statement.run(...args) }),
            };
          },
        };
      },
      batch(statements) {
        sql.exec('BEGIN');
        try {
          const results = statements.map(statement => statement.run());
          sql.exec('COMMIT');
          return results;
        } catch (error) {
          sql.exec('ROLLBACK');
          throw error;
        }
      },
    },
    BUCKET: {
      async put(key, bytes) { objects.set(key, Buffer.from(bytes)); },
      async delete(keys) { for (const key of keys) objects.delete(key); },
      async get(key) { const bytes = objects.get(key); return bytes ? { body: bytes, async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length); } } : null; },
    },
  };
  const waits = [];
  const ctx = { waitUntil(promise) { waits.push(promise); } };
  async function request(path, data, opts = {}) {
    const signedIn = opts.signedIn ?? true;
    const headers = new Headers(opts.headers);
    if (signedIn) headers.set(identity, 'owner-test');
    if (data !== undefined) headers.set('content-type', 'application/json');
    return worker.fetch(new Request(origin + path, {
      method: opts.method ?? (data === undefined ? 'GET' : 'POST'),
      headers, body: data === undefined ? undefined : JSON.stringify(data),
    }), env, ctx);
  }
  async function rpc(method, params = {}, signedIn = true) {
    const response = await request('/mcp', {
      jsonrpc: '2.0', id: 1, method, params: { _meta: { [protocol]: '2026-07-28' }, ...params },
    }, { signedIn });
    return { status: response.status, ...(await response.json()) };
  }
  async function tool(name, args) {
    const reply = await rpc('tools/call', { name, arguments: args });
    assert.equal(reply.status, 200, JSON.stringify(reply));
    assert.equal(reply.result.isError, undefined, JSON.stringify(reply));
    return JSON.parse(reply.result.content[0].text);
  }
  return { request, rpc, tool, env, waits };
}

test('private website and MCP metadata enforce their access boundaries', async () => {
  const { request, rpc } = fixture();
  assert.equal((await request('/', undefined, { signedIn: false })).status, 302);
  assert.equal((await request('/api/boards', undefined, { signedIn: false })).status, 401);
  const page = await request('/');
  assert.match(await page.text(), /Handover Blackboard/);
  const list = await (await request('/api/boards')).json();
  assert.equal(list.features.live, 'poll');
  assert.equal(list.features.setup_url, '/agent-setup');
  assert.deepEqual((await rpc('server/discover', {}, false)).result.supportedVersions, ['2026-07-28']);
  const tools = (await rpc('tools/list', {}, false)).result.tools;
  assert.ok(tools.find(tool => tool.name === 'set_board').inputSchema.required.includes('session_id'));
  assert.equal((await rpc('tools/call', { name: 'register', arguments: { session_id: 'x', name: 'X' } }, false)).status, 401);
});

test('the served homepage selects an existing board and refreshes it when the revision changes', async () => {
  const { request, tool } = fixture();
  await tool('register', { session_id: 'duet-homepage', name: 'Claude Duet' });
  await tool('set_board', {
    session_id: 'duet-homepage', title: '首頁測試', status: 'working',
    blocks: [{ id: 'progress', type: 'text', text: '第一版' }],
  });
  const script = await (await request('/app.js')).text();
  // Execute the actual generated polling and list-selection code. Only names
  // that the generated app imports are available as language-module bindings.
  const languageImports = script.match(/import \{([^}]+)\} from '\.\/i18n\.js'/)[1].split(',').map(name => name.trim());
  const state = { list: [], current: null, showArchived: false };
  const displayed = [];
  const connectionStates = [];
  const languageSettings = [];
  const sandbox = {
    state, document: { hidden: false }, setTimeout() {},
    api: async path => {
      const response = await request(path);
      assert.equal(response.status, 200);
      return response.json();
    },
    $: () => ({}), setTheme() {}, visibleList: () => state.list.filter(board => !board.archived),
    sidFromHash: () => null, parseRoute: () => null, location: { hash: '' }, localStorage: { getItem: () => null, setItem() {} },
    history: { replaceState() {} }, renderPlates() {}, renderBoard() {},
    loadBoard: async sid => { displayed.push(await (await request('/api/boards/' + sid)).json()); },
    setConn: value => connectionStates.push(value), notifyChanges() {},
    // rooms (app.js): every board in the main room
    takeRooms() {}, roomOf: () => '', setRoomState() {}, rememberCurrent() {},
    pickInRoom: () => state.list.filter(board => !board.archived)[0] || null,
  };
  for (const name of languageImports) sandbox[name] = name === 'setLang'
    ? async setting => languageSettings.push(setting) : () => {};
  const context = vm.createContext(sandbox);
  const listCode = script.slice(script.indexOf('async function loadList('), script.indexOf('async function loadBoard('));
  const pollingCode = script.slice(script.indexOf('let lastRevision = null;'), script.indexOf('\nfunction stream()'));
  assert.ok(pollingCode.startsWith('let lastRevision'), 'the polling code of app.js was not found');
  vm.runInContext(listCode + '\n' + pollingCode, context);
  await vm.runInContext('poll()', context);
  assert.equal(state.current, 'duet-homepage');
  assert.equal(displayed[0]?.pages[0].doc.title, '首頁測試');
  assert.equal(displayed[0]?.pages[0].doc.blocks[0].md, '第一版');
  assert.ok(languageSettings.length > 0);
  assert.ok(!connectionStates.includes('off'));
  await vm.runInContext('poll()', context);
  assert.equal(displayed.length, 1, 'unchanged data should not redraw');
  await tool('patch_board', {
    session_id: 'duet-homepage', upsert: [{ id: 'progress', type: 'text', text: '第二版' }],
  });
  await vm.runInContext('poll()', context);
  assert.equal(displayed.length, 2);
  assert.equal(displayed[1].pages[0].doc.blocks[0].md, '第二版');
});

test('private PWA metadata and all install icons are served with the correct types and dimensions', async () => {
  const { request } = fixture();
  const html = await (await request('/')).text();
  assert.match(html, /rel="manifest"[^>]+crossorigin="use-credentials"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /href="responsive\.css"/);
  const response = await request('/manifest.webmanifest');
  assert.equal(response.headers.get('content-type'), 'application/manifest+json');
  assert.match(response.headers.get('cache-control'), /private/);
  const manifest = await response.json();
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  const icons = [...manifest.icons, { src: 'icons/apple-touch-icon.png', sizes: '180x180' }];
  for (const icon of icons) {
    const path = '/' + icon.src;
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes);
    assert.equal((await request(path, undefined, { signedIn: false })).status, 401);
  }
  assert.equal((await request('/manifest.webmanifest', undefined, { signedIn: false })).status, 401);
});

test('mobile rendering follows named grid reading order and supplies the stacked-layout stylesheet', async () => {
  const { request } = fixture();
  const app = await (await request('/app.js')).text();
  const renderer = await (await request('/render.js')).text();
  const cssResponse = await request('/responsive.css');
  assert.equal(cssResponse.status, 200);
  assert.match(cssResponse.headers.get('content-type'), /text\/css/);
  const css = await cssResponse.text();
  assert.match(css, /@media \(max-width: 720px\), \(max-height: 500px\)/);
  assert.match(css, /flex-direction: column/);
  assert.match(css, /overflow-y: auto/);
  assert.match(app, /if \(NARROW.matches\) \{ fitStacked\(\); return; \}/);
  const context = vm.createContext({
    R: { text: block => block.md }, MONITOR_RENDERERS: {}, MONITOR_TYPES: [],
    esc: value => String(value), inline: value => value, t: value => value,
  });
  const orderCode = app.slice(app.indexOf('function readingOrder('), app.indexOf('\nfunction renderBoard('));
  const renderCode = renderer.slice(renderer.indexOf('export function blockHtml(')).replace('export function', 'function');
  vm.runInContext(orderCode + '\n' + renderCode, context);
  const order = vm.runInContext('readingOrder({layout:{areas:["summary summary side", "details details side", ". footer footer"]}})', context);
  assert.deepEqual(Array.from(order, ([key, value]) => [key, value]), [['summary', 0], ['side', 1], ['details', 2], ['footer', 3]]);
  context.ctx = { useAreas: true, order };
  const placed = vm.runInContext('blockHtml({id:"details", type:"text", md:"內容"}, ctx)', context);
  assert.match(placed, /grid-area:details;order:2/);
  assert.doesNotMatch(placed, /unplaced/);
  assert.match(vm.runInContext('blockHtml({id:"hidden", type:"text", md:"內容"}, ctx)', context), /unplaced/);
  assert.equal(vm.runInContext('readingOrder({})', context), null);
});

test('Codex updates a board, the browser replies, and the inbox survives requests', async () => {
  const { request, tool } = fixture();
  const session_id = 'codex-thread';
  const registration = await tool('register', { session_id, name: 'Codex' });
  assert.equal(registration.url, origin + '/#/b/' + session_id);
  assert.equal(registration.token, undefined);
  await tool('set_board', {
    session_id, title: '交接測試', status: 'waiting', layout: { areas: ['progress'] },
    blocks: [{ id: 'progress', type: 'text', text: '處理中' }],
  });
  await tool('patch_board', { session_id, status: 'working' });
  const board = await (await request('/api/boards/' + session_id)).json();
  assert.equal(board.pages[0].doc.title, '交接測試');
  assert.equal(board.pages[0].doc.status, 'working');
  assert.equal((await request('/api/boards/' + session_id + '/messages', { text: '收到' }, {
    headers: { origin: 'https://external.example' },
  })).status, 403);
  const inbox = tool('read_inbox', { session_id, wait_seconds: 3 });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await request('/api/boards/' + session_id + '/messages', { text: '收到' })).status, 200);
  const events = (await inbox).events;
  assert.equal(events[0].value.text, '收到');
  assert.equal((await tool('read_inbox', { session_id })).count, 0);
  const history = await (await request('/api/admin/boards/' + session_id + '/history')).json();
  assert.equal(history.versions.length, 2);
});

test('concurrent writes retain both boards and attachments stay private', async () => {
  const { request, tool } = fixture();
  await Promise.all([
    tool('register', { session_id: 'a', name: 'A' }),
    tool('register', { session_id: 'b', name: 'B' }),
  ]);
  const { boards } = await (await request('/api/boards')).json();
  assert.deepEqual(boards.map(board => board.session_id).sort(), ['a', 'b']);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const result = await tool('attach_file', {
    session_id: 'a', filename: 'test.svg', data_base64: Buffer.from(svg).toString('base64'),
  });
  assert.equal((await request(result.url, undefined, { signedIn: false })).status, 401);
  const response = await request(result.url);
  assert.equal(response.headers.get('content-security-policy').startsWith('sandbox;'), true);
  assert.equal(await response.text(), svg);
  assert.equal((await request('/api/admin/boards/a/delete', {})).status, 200);
  assert.equal((await request(result.url)).status, 404);
});

test('a credentialed local Codex client writes to the same board store', async () => {
  const { request } = fixture();
  const discovery = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } };
  const registration = {
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'register', arguments: { session_id: 'local', name: 'Local Codex' } },
  };
  assert.equal((await request('/agent-mcp', discovery, { signedIn: false })).status, 401);
  assert.equal((await request('/agent-mcp', registration, { headers: { 'x-hb-agent-token': 'incorrect' } })).status, 401);
  const direct = { signedIn: false, headers: { authorization: 'Bearer test-only-agent-token-with-at-least-32-characters' } };
  assert.equal((await request('/agent-mcp', discovery, direct)).status, 200);
  assert.equal((await request('/agent-mcp', registration, direct)).status, 200);
  const { boards } = await (await request('/api/boards')).json();
  assert.equal(boards[0].session_id, 'local');
  assert.equal((await request('/api/boards', undefined, direct)).status, 401);
  const legacy = { signedIn: false, headers: { 'x-hb-agent-token': 'test-only-agent-token-with-at-least-32-characters' } };
  assert.equal((await request('/agent-mcp', discovery, legacy)).status, 200);
  const apiKey = { signedIn: false, headers: { 'x-api-key': 'test-only-agent-token-with-at-least-32-characters' } };
  assert.equal((await request('/agent-mcp', discovery, apiKey)).status, 200);
  const apiKeyRegistration = { ...registration, params: { ...registration.params, arguments: { session_id: 'duet-api-key', name: 'Claude Duet' } } };
  assert.equal((await request('/agent-mcp', apiKeyRegistration, apiKey)).status, 200);
  assert.ok((await (await request('/api/boards')).json()).boards.some(board => board.session_id === 'duet-api-key'));
  assert.equal((await request('/api/boards', undefined, apiKey)).status, 401);
  assert.equal((await request('/agent-mcp', discovery, {
    ...legacy, headers: { ...legacy.headers, 'x-api-key': 'incorrect' },
  })).status, 401);
  assert.equal((await request('/agent-mcp', discovery, {
    ...apiKey, headers: { ...apiKey.headers, authorization: 'Bearer incorrect' },
  })).status, 401);
  assert.equal((await request('/agent-mcp', discovery, {
    ...apiKey, headers: { 'x-api-key': 'Bearer test-only-agent-token-with-at-least-32-characters' },
  })).status, 401);
  for (const authorization of ['Bearer incorrect', 'Basic test-only-agent-token-with-at-least-32-characters', 'Bearer', 'Bearer token extra']) {
    assert.equal((await request('/agent-mcp', discovery, {
      ...legacy, headers: { ...legacy.headers, authorization },
    })).status, 401);
  }
  assert.equal((await request('/agent-mcp', discovery, {
    signedIn: false, headers: { ...direct.headers, 'x-hb-agent-token': 'incorrect' },
  })).status, 200);
  assert.equal((await request('/agent-mcp', discovery, {
    signedIn: false, headers: { authorization: direct.headers.authorization.replace('Bearer', 'bearer') },
  })).status, 200);
});

test('the setup page is private, and only an owner action returns credentials', async () => {
  const { request, env } = fixture();
  const login = await request('/agent-setup', undefined, { signedIn: false });
  assert.equal(new URL(login.headers.get('location')).searchParams.get('return_to'), '/agent-setup');
  assert.equal((await (await request('/api/boards')).json()).features.setup_url, '/agent-setup');
  const page = await request('/agent-setup');
  assert.match(page.headers.get('cache-control'), /no-store/);
  const html = await page.text();
  assert.doesNotMatch(html, /test-only-/);
  assert.match(html, /X-API-Key/);
  assert.match(html, /OAI-Sites-Authorization/);
  const setupScript = await (await request('/agent-setup.js')).text();
  assert.match(setupScript, /bearer_token_env_var = "HB_MCP_TOKEN"/);
  assert.match(setupScript, /Authorization: 'Bearer \$\{HB_MCP_TOKEN\}'/);
  assert.doesNotMatch(setupScript, /X-HB-Agent-Token/);
  assert.equal((await request('/api/agent-credentials', {} , { signedIn: false })).status, 401);
  assert.equal((await request('/api/agent-credentials')).status, 405);
  assert.equal((await request('/api/agent-credentials', {})).status, 403);
  const sameOrigin = { headers: { origin } };
  const credentials = await request('/api/agent-credentials', {}, sameOrigin);
  assert.match(credentials.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await credentials.json(), {
    HB_SITES_AUTHORIZATION: env.HB_SITES_AUTHORIZATION,
    HB_MCP_TOKEN: env.HB_MCP_TOKEN,
  });
  delete env.HB_MCP_TOKEN;
  assert.equal((await request('/api/agent-credentials', {}, sameOrigin)).status, 503);
});

test('the board server modules run unchanged, with the features of this host', async () => {
  const { request, rpc, tool } = fixture();
  // Stateless MCP: no session id handed out, the hosted note in the instructions.
  const init = await request('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
  assert.equal(init.headers.get('mcp-session-id'), null);
  assert.match((await init.json()).result.instructions, /data_base64/);
  assert.equal((await rpc('tools/call', { name: 'attach_file', arguments: { session_id: 'x', path: 'C:/x.png' } })).result.isError, true);
  // Admin: host facts and features; the wake switch cannot be turned on here.
  const status = await (await request('/api/admin/status')).json();
  assert.equal(status.node, 'Cloudflare Workers');
  assert.equal(status.features.wake, false);
  assert.equal(status.features.log, false);
  const settings = await (await request('/api/admin/settings', { wake_agents: true, max_pages: 4 }, { headers: { origin } })).json();
  assert.equal(settings.settings.wake_agents, false);
  assert.equal(settings.settings.max_pages, 4);
  assert.equal((await request('/api/admin/log')).status, 404);
  assert.equal((await request('/api/stream')).status, 404);
  // Monitor feeds: values pushed by a script without signing in are saved at once.
  await tool('register', { session_id: 'mon', name: 'Monitor' });
  await tool('set_board', { session_id: 'mon', page: 'cpu', page_title: 'CPU Monitor', page_kind: 'monitor', title: 'CPU', blocks: [{ id: 'g', type: 'metric', label: 'CPU', bind: 'cpu' }] });
  const feed = await tool('monitor_feed', { session_id: 'mon', page: 'cpu' });
  const before = (await (await request('/api/revision')).json()).revision;
  const push = await request(new URL(feed.url).pathname, { cpu: 42 }, { signedIn: false, headers: { authorization: 'Bearer ' + feed.token } });
  assert.equal(push.status, 200);
  assert.notEqual((await (await request('/api/revision')).json()).revision, before);
  const board = await (await request('/api/boards/mon')).json();
  assert.equal(board.pages.find(page => page.id === 'cpu').feed.values.cpu.v, 42);
  assert.deepEqual(board.pages.find(page => page.id === 'cpu').feed.history.cpu.map(([, v]) => v), [42]);
});

test('the setup page and its translations are served', async () => {
  const { request } = fixture();
  const html = await (await request('/agent-setup')).text();
  const keys = [...html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)].map(match => match[1]);
  const script = await (await request('/agent-setup.js')).text();
  keys.push(...[...script.matchAll(/\bt\('([^']+)'/g)].map(match => match[1]));
  assert.ok(keys.length > 20);
  for (const code of ['zh-TW', 'en']) {
    const dictionary = await (await request(`/i18n/${code}.json`)).json();
    for (const key of keys) assert.ok(dictionary[key], `${code} lacks ${key}`);
  }
  assert.match(script, /from '\/i18n\.js'/);
});

test('pages arrive with the saved theme already on <html>', async () => {
  const { request } = fixture();
  assert.match(await (await request('/')).text(), /<html lang="[^"]*">/);
  const saved = await request('/api/admin/settings', { theme: 'notes' }, { headers: { origin } });
  assert.equal((await saved.json()).settings.theme, 'notes');
  for (const page of ['/', '/admin.html', '/preview.html']) {
    assert.match(await (await request(page)).text(), /<html data-theme="notes"/, page);
  }
  assert.doesNotMatch(await (await request('/agent-setup')).text(), /data-theme/);
});

test('the skill is served in layers: SKILL.md, then the guide in parts', async () => {
  const { rpc } = fixture();
  const list = await rpc('resources/list');
  const names = list.result.resources.map((r) => r.name);
  assert.deepEqual(names, ['handover-blackboard', 'references/blocks.md', 'references/layout.md', 'references/monitor.md', 'references/shared.md', 'references/GUIDE.md']);
  const skill = await rpc('resources/read', { uri: 'skill://handover-blackboard/SKILL.md' });
  const text = skill.result.contents[0].text;
  assert.match(text, /references\/blocks\.md/);
  assert.match(text, /at most 20 seconds/); // the hosted note is in the layer every agent reads
  assert.doesNotMatch(text, /<!--|\{\{/);
  const blocks = await rpc('resources/read', { uri: 'skill://handover-blackboard/references/blocks.md' });
  assert.match(blocks.result.contents[0].text, /^# Handover Blackboard - Blocks/);
  assert.match(blocks.result.contents[0].text, /`mindmap`/);
  const spec = await rpc('tools/call', { name: 'get_spec', arguments: { topic: 'monitor' } });
  assert.match(spec.result.content[0].text, /^# Handover Blackboard - Monitor pages/);
});

test('wait_for_user wakes a client with MCP tasks: the task completes when the user acts', async () => {
  const { rpc, request } = fixture();
  const tasks = { [protocol]: '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } };
  const discover = await rpc('server/discover');
  assert.ok(discover.result.capabilities.extensions['io.modelcontextprotocol/tasks']);
  await rpc('tools/call', { name: 'register', arguments: { session_id: 'remote-claude-0001', name: 'Claude' } });
  const started = Date.now();
  const wait = await rpc('tools/call', { name: 'wait_for_user', arguments: { session_id: 'remote-claude-0001' }, _meta: tasks });
  assert.equal(wait.result.resultType, 'task', JSON.stringify(wait));
  assert.ok(Date.now() - started < 5000, 'a task is answered at once, not held like read_inbox');
  assert.equal(wait.result.pollIntervalMs, 15000);
  const client = (await (await request('/api/admin/boards/remote-claude-0001/raw')).json()).last_client;
  assert.equal(client.protocol, '2026-07-28');
  assert.equal(client.tasks, true, 'the raw view shows the client declared MCP tasks');
  const get = () => rpc('tasks/get', { taskId: wait.result.taskId, _meta: tasks });
  assert.equal((await get()).result.status, 'working');
  const sent = await request('/api/boards/remote-claude-0001/messages', { text: 'go ahead' });
  assert.equal(sent.status, 200);
  const done = await get();
  assert.equal(done.result.status, 'completed');
  assert.equal(JSON.parse(done.result.result.content[0].text).events[0].value.text, 'go ahead');
  const noCap = await rpc('tasks/get', { taskId: wait.result.taskId });
  assert.equal(noCap.error.code, -32021);
});

test('a picture the user puts in a message is shown to the agent after the text', async () => {
  const { rpc, request } = fixture();
  const tasks = { [protocol]: '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } };
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP8z8Dwn4GBgYGJAQoAAP//AwEBAAAAAElFTkSuQmCC';
  await rpc('tools/call', { name: 'register', arguments: { session_id: 'remote-claude-0002', name: 'Claude' } });
  const wait = await rpc('tools/call', { name: 'wait_for_user', arguments: { session_id: 'remote-claude-0002' }, _meta: tasks });
  const up = await request('/api/boards/remote-claude-0002/attach', { data_base64: png, filename: 'picture.png' });
  assert.equal(up.status, 200);
  const { url } = await up.json();
  assert.match(url, /^\/assets\/.+\.png$/);
  assert.equal((await request('/api/boards/remote-claude-0002/attach', { data_base64: png, filename: 'picture.svg' })).status, 415);
  assert.equal((await request('/api/boards/remote-claude-0002/messages', { text: `look\n![](${url})` })).status, 200);
  const done = await rpc('tasks/get', { taskId: wait.result.taskId, _meta: tasks });
  assert.equal(done.result.status, 'completed');
  assert.deepEqual(done.result.result.content.map((c) => c.type), ['text', 'image']);
  assert.deepEqual(done.result.result.content[1], { type: 'image', data: png, mimeType: 'image/png' });
  const raw = await (await request('/api/admin/boards/remote-claude-0002/raw')).text();
  assert.ok(!raw.includes(png), 'the board keeps the picture as a URL, not its bytes');
  assert.equal((await request('/api/boards/remote-claude-0002/archive', { archived: true })).status, 200);
  const archived = await rpc('tasks/get', { taskId: wait.result.taskId, _meta: tasks });
  assert.deepEqual(archived.result.result.content.map((c) => c.type), ['text'], 'an archived board\'s agent is not shown its pictures any more');
  assert.equal((await request('/api/boards/remote-claude-0002/archive', { archived: false })).status, 200);
  await request('/api/boards/remote-claude-0002/messages', { text: `again ![](${url})` });
  const read = await rpc('tools/call', { name: 'read_inbox', arguments: { session_id: 'remote-claude-0002' } });
  assert.deepEqual(read.result.content.map((c) => c.type), ['text', 'image']);
});

test('MCP Events: ChatGPT subscribes with a webhook, and the user answering sends a signed event', async () => {
  const { rpc, request, waits } = fixture();
  const secret = 'whsec_' + Buffer.alloc(32, 7).toString('base64');
  const hook = 'https://receiver.example.net/mcp-events/cb_1';
  const posts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    posts.push({ url, headers: init.headers, raw: init.body, body });
    return body.type === 'verification' ? Response.json({ challenge: body.challenge }) : new Response(null, { status: 200 });
  };
  try {
    const discover = await rpc('server/discover');
    assert.ok(discover.result.capabilities.events);
    assert.ok(discover.result.capabilities.extensions['io.modelcontextprotocol/events']);
    const list = await rpc('events/list');
    assert.deepEqual(list.result.events.map(e => e.name), ['board.user_input']);
    assert.deepEqual(list.result.events[0].delivery, ['webhook']);
    await rpc('tools/call', { name: 'register', arguments: { session_id: 'chatgpt-0001', name: 'ChatGPT' } });
    const sub = params => rpc('events/subscribe', { name: 'board.user_input', arguments: { session_id: 'chatgpt-0001' }, ...params });

    assert.equal((await sub({ delivery: { mode: 'webhook', url: 'http://receiver.example.net/x', secret } })).error.code, -32602);
    assert.equal((await sub({ delivery: { mode: 'webhook', url: 'https://127.0.0.1/x', secret } })).error.code, -32602);
    assert.equal((await sub({ delivery: { mode: 'webhook', url: hook, secret: 'whsec_short' } })).error.code, -32602);
    assert.equal((await rpc('events/subscribe', { name: 'nope', arguments: {}, delivery: { url: hook, secret } })).error.code, -32023);
    assert.equal(posts.length, 0, 'nothing is sent for a rejected subscription');

    const first = await sub({ delivery: { mode: 'webhook', url: hook, secret }, cursor: null, ttlMs: 3600000 });
    assert.match(first.result.id, /^sub_[a-f0-9]{24}$/, JSON.stringify(first));
    assert.equal(first.result.cursor, null);
    assert.ok(Date.parse(first.result.refreshBefore) <= Date.now() + 3600000 + 5000);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.type, 'verification');
    assert.equal(posts[0].headers['X-MCP-Subscription-Id'], first.result.id);
    const again = await sub({ delivery: { mode: 'webhook', url: hook, secret }, cursor: null });
    assert.equal(again.result.id, first.result.id, 'a refresh keeps the id');
    assert.equal(posts.length, 1, 'a refresh is not verified again');

    const raw = await request('/api/admin/boards/chatgpt-0001/raw');
    assert.equal(raw.status, 200);
    assert.equal((await raw.json()).event_subs, undefined, 'webhook secrets stay private');

    assert.equal((await request('/api/boards/chatgpt-0001/messages', { text: 'ready' })).status, 200);
    await Promise.all(waits);
    assert.equal(posts.length, 2);
    const event = posts[1];
    assert.equal(event.url, hook);
    assert.equal(event.body.name, 'board.user_input');
    assert.deepEqual(event.body.data, { session_id: 'chatgpt-0001', kind: 'message', pending_user_events: 1 });
    assert.equal(event.headers['webhook-id'], event.body.eventId);
    const key = Buffer.from(secret.slice(6), 'base64');
    const expected = 'v1,' + (await import('node:crypto')).createHmac('sha256', key)
      .update(`${event.headers['webhook-id']}.${event.headers['webhook-timestamp']}.${event.raw}`).digest('base64');
    assert.equal(event.headers['webhook-signature'], expected);

    const off = await rpc('events/unsubscribe', { name: 'board.user_input', arguments: { session_id: 'chatgpt-0001' }, delivery: { mode: 'webhook', url: hook } });
    assert.deepEqual(off.result, { resultType: 'complete' });
    assert.equal((await request('/api/boards/chatgpt-0001/messages', { text: 'still there?' })).status, 200);
    await Promise.all(waits);
    assert.equal(posts.length, 2, 'nothing is sent after unsubscribe');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('Connect agents: the Grok Bot routine is saved without giving its key back, tested, and woken for its boards only', async () => {
  const { rpc, request, waits } = fixture();
  const posts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    posts.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(null, { status: 200 });
  };
  try {
    await rpc('tools/call', { name: 'register', arguments: { session_id: 'grok-board-01', name: 'Grok' } });
    await rpc('tools/call', { name: 'register', arguments: { session_id: 'claude-board-1', name: 'Claude' } });
    const cloud = async (path, body) => {
      const response = await request('/api/admin/cloud' + path, body);
      return { status: response.status, ...(await response.json()) };
    };
    const empty = await cloud('');
    assert.equal(empty.grok, null);
    assert.equal(empty.boards.length, 2);
    assert.equal((await request('/api/admin/cloud', undefined, { signedIn: false })).status, 401);

    const routine = 'https://grok.example.com/routines/r_1/webhook';
    const key = 'grok-routine-key-0123456789';
    assert.equal((await cloud('/grok', { url: 'http://grok.example.com/x', key, boards: [] })).code, 'bad_url');
    assert.equal((await cloud('/grok', { url: routine, key: '', boards: [] })).code, 'bad_key');
    const saved = await cloud('/grok', { url: routine, key, boards: ['grok-board-01', 'no-such-board'] });
    assert.deepEqual(saved.grok, { url: routine, key_hint: '6789', boards: ['grok-board-01'] });
    assert.ok(!JSON.stringify(saved).includes(key), 'the key is never sent back');
    assert.ok(!JSON.stringify(await (await request('/api/admin/settings')).json()).includes(key));
    const kept = await cloud('/grok', { url: routine, boards: ['grok-board-01'] });
    assert.equal(kept.grok.key_hint, '6789', 'saving without a key keeps the old one');

    const test = await cloud('/grok/test', {});
    assert.equal(test.status, 200);
    assert.equal(posts.at(-1).url, routine);
    assert.equal(posts.at(-1).headers.Authorization, `Bearer ${key}`);
    assert.deepEqual(posts.at(-1).body, { event: 'board.test' });

    posts.length = 0;
    await request('/api/boards/claude-board-1/messages', { text: 'for Claude' });
    await Promise.all(waits);
    assert.equal(posts.length, 0, 'a board Grok does not use never wakes it');
    await request('/api/boards/grok-board-01/messages', { text: 'for Grok' });
    await Promise.all(waits);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { event: 'board.user_input', session_id: 'grok-board-01', kind: 'message', pending_user_events: 1 });

    const removed = await cloud('/grok', { remove: true });
    assert.equal(removed.grok, null);
    posts.length = 0;
    await request('/api/boards/grok-board-01/messages', { text: 'again' });
    await Promise.all(waits);
    assert.equal(posts.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an archived board is closed to its agent until it is unarchived or registered again', async () => {
  const { rpc, request, tool } = fixture();
  const sid = 'archived-0001';
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: { session_id: sid, ...args } });
  const refused = reply => {
    assert.equal(reply.result.isError, true, JSON.stringify(reply));
    const body = JSON.parse(reply.result.content[0].text);
    assert.equal(body.code, 'board_archived');
    assert.ok(body.error.includes(sid), 'the message names the session_id to come back with');
  };
  const archive = archived => request(`/api/boards/${sid}/archive`, { archived });
  const doc = { title: 'Work', status: 'waiting', blocks: [{ id: 'cpu', type: 'gauge', bind: 'cpu' }] };
  await tool('register', { session_id: sid, name: 'Agent' });
  await tool('set_board', { session_id: sid, page_kind: 'monitor', page_title: 'CPU monitor', ...doc });
  const feed = await tool('monitor_feed', { session_id: sid });
  const push = () => request(new URL(feed.url).pathname, { cpu: 1 }, { headers: { Authorization: `Bearer ${feed.token}` } });
  assert.equal((await push()).status, 200);

  const tasks = { _meta: { [protocol]: '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } } };
  const wait = await rpc('tools/call', { ...tasks, name: 'wait_for_user', arguments: { session_id: sid } });
  assert.equal(wait.result.status, 'working', JSON.stringify(wait));

  assert.equal((await archive(true)).status, 200);
  for (const [name, args] of [['get_board'], ['patch_board', { title: 'x' }], ['set_board', doc], ['read_inbox'], ['wait_for_user'], ['reply', { text: 'hi' }], ['monitor_feed']]) refused(await call(name, args));
  const ended = await rpc('tasks/get', { ...tasks, taskId: wait.result.taskId });
  assert.equal(ended.result.status, 'completed');
  refused({ result: ended.result.result });
  assert.equal((await push()).status, 409);
  const message = await request(`/api/boards/${sid}/messages`, { text: 'hello' });
  assert.equal(message.status, 409);
  assert.equal((await message.json()).code, 'board_archived');

  await archive(false);
  assert.equal((await tool('get_board', { session_id: sid })).doc.title, 'Work', 'unarchiving is enough');
  assert.equal((await push()).status, 200, 'the feed keeps its address and token');

  await archive(true);
  const again = await tool('register', { session_id: sid, name: 'Agent' });
  assert.equal(again.created, false);
  assert.match(again.note, /had archived this board/);
  assert.equal((await tool('get_board', { session_id: sid })).doc.title, 'Work');
  assert.equal((await request(`/api/boards/${sid}/messages`, { text: 'hello' })).status, 200);
});

test('a shared board: sessions join with its id, are told who changed it, and look the difference up', async () => {
  const { rpc, request, tool, waits } = fixture();
  const made = await request('/api/boards', { name: 'Team' });
  assert.equal(made.status, 200);
  const { board_id: board } = await made.json();
  assert.match(board, /^shared-[a-f0-9]{18}$/);
  assert.equal((await request('/api/boards', { name: 'x' }, { signedIn: false })).status, 401, 'only the user makes one');

  const meta = name => ({ _meta: { [protocol]: '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name, version: '1' } } });
  const as = (sid, client) => async (name, args = {}) => {
    const reply = await rpc('tools/call', { ...meta(client), name, arguments: { session_id: sid, board_id: board, ...args } });
    return { isError: reply.result.isError, ...JSON.parse(reply.result.content[0].text) };
  };
  const ann = as('session-ann', 'claude-code');
  const bob = as('session-bob', 'codex');

  assert.match((await ann('get_board')).error, /not joined/);
  assert.match((await ann('register', { session_id: board, board_id: undefined, name: 'x' })).error, /pass it as board_id/, 'the id is not a session');
  assert.match((await ann('register', { board_id: 'shared-000000000000000000', name: 'x' })).error, /Only the user makes shared boards/);
  assert.equal((await ann('register', { name: 'Ann' })).joined, true);
  const joined = await bob('register', { name: 'Bob' });
  assert.deepEqual(joined.members.map(m => [m.you, m.name, m.client]), [[undefined, 'Ann', 'claude-code 1'], [true, 'Bob', 'codex 1']]);
  assert.equal((await (await request('/api/boards')).json()).boards.length, 1, 'joining makes no board of their own');

  // Ann draws; Bob only hears that she did, and looks the change up.
  const ask = { id: 'q', type: 'choice', title: 'Go?', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] };
  assert.equal((await ann('set_board', { title: 'Plan', status: 'working', blocks: [{ id: 'a', type: 'text', md: 'one' }, ask] })).ok, true);
  assert.equal((await ann('read_inbox')).count, 0, 'not told about her own change');
  const told = await bob('read_inbox');
  assert.equal(told.count, 1);
  const { by, kind, since_rev: since, rev } = told.events[0];
  assert.deepEqual([kind, by.session_id, by.name, by.client, since], ['update', undefined, 'Ann', 'claude-code 1', 0]);
  assert.ok(!JSON.stringify(told).includes('one'), 'the notice does not carry the content');
  const diff = await bob('board_history', { since_rev: since });
  assert.deepEqual(diff.difference.added.map(x => x.id), ['a', 'q']);
  assert.equal(diff.versions[0].by.name, 'Ann');

  // Bob patches beside her; Ann's stale rewrite is refused until she has looked.
  assert.equal((await bob('patch_board', { upsert: [{ id: 'a', type: 'text', md: 'two' }] })).ok, true);
  const stale = await ann('set_board', { title: 'Mine', blocks: [{ id: 'z', type: 'text', md: 'z' }] });
  assert.equal(stale.isError, true);
  assert.deepEqual(stale.conflict.since_rev, rev);
  assert.match((await ann('patch_board', { upsert: [{ id: 'a', type: 'text', md: 'three' }] })).error, /"a" is not as you last saw it/);
  assert.equal((await ann('patch_board', { upsert: [{ id: 'b', type: 'text', md: 'beside' }] })).ok, true, 'other blocks are free');
  const change = (await ann('board_history', { since_rev: rev })).difference.changed[0];
  assert.deepEqual([change.before.md, change.after.md], ['one', 'two']);
  assert.equal((await ann('patch_board', { upsert: [{ id: 'a', type: 'text', md: 'three' }] })).ok, true, 'after looking it goes through');

  // The user's answer reaches both, and says whose question it was.
  await bob('read_inbox');
  await ann('read_inbox');
  assert.equal((await request(`/api/boards/${board}/respond`, { block_id: 'q', value: { selected: ['yes'] } })).status, 200);
  for (const who of [ann, bob]) {
    const got = await who('read_inbox');
    assert.deepEqual(got.events.map(e => [e.kind, e.from, e.asked_by.name]), [['choice', 'user', 'Ann']]);
  }

  // A waiting task ends when another session writes, not for one's own change.
  const tasks = { _meta: { ...meta('claude-ai')._meta, 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } } };
  const wait = await rpc('tools/call', { ...tasks, name: 'wait_for_user', arguments: { session_id: 'session-bob', board_id: board } });
  const poll = async () => (await rpc('tasks/get', { ...tasks, taskId: wait.result.taskId })).result;
  await bob('reply', { text: 'mine' });
  assert.equal((await poll()).status, 'working');
  await ann('reply', { text: 'hello Bob' });
  const done = await poll();
  assert.equal(done.status, 'completed');
  assert.deepEqual(JSON.parse(done.result.content[0].text).events.map(e => [e.what, e.by.name]), [['message', 'Ann']]);

  // Webhooks: the other session is called, the writer is not.
  const posts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.type === 'verification') return Response.json({ challenge: body.challenge });
    posts.push(body.data);
    return new Response(null, { status: 200 });
  };
  try {
    const sub = await rpc('events/subscribe', { name: 'board.user_input', arguments: { session_id: 'session-bob', board_id: board }, delivery: { mode: 'webhook', url: 'https://receiver.example.net/x', secret: 'whsec_' + Buffer.alloc(32, 7).toString('base64') } });
    assert.ok(sub.result?.id, JSON.stringify(sub));
    await bob('patch_board', { status: 'waiting' });
    await Promise.all(waits);
    assert.equal(posts.length, 0);
    await ann('patch_board', { status: 'done' });
    await Promise.all(waits);
    assert.deepEqual(posts, [{ session_id: 'session-bob', board_id: board, kind: 'update', pending_user_events: 1 }]);
  } finally { globalThis.fetch = realFetch; }

  // Sessions cannot keep waking each other forever; the user resets it.
  for (let i = 0; i < 12; i++) for (const who of [ann, bob]) { await who('read_inbox'); await who('reply', { text: 'ping' }); }
  const raw = async () => (await request(`/api/admin/boards/${board}/raw`)).json();
  assert.equal((await raw()).inbox.at(-1).quiet, true);
  assert.ok(!JSON.stringify(await raw()).includes('whsec_'), 'webhook secrets of members stay private');
  await request(`/api/boards/${board}/messages`, { text: 'go on' });
  await ann('reply', { text: 'ok' });
  assert.equal((await raw()).inbox.at(-1).quiet, undefined);

  // Pages belong to whoever made them; an archived shared board is reopened only by the user.
  assert.equal((await ann('set_board', { page: 'ann', title: 'Ann', blocks: [{ id: 'x', type: 'text', md: 'x' }] })).ok, true);
  assert.match((await bob('remove_page', { page: 'ann' })).error, /not made by you/);
  assert.equal((await ann('remove_page', { page: 'ann' })).ok, true);
  await request(`/api/boards/${board}/archive`, { archived: true });
  assert.equal((await ann('get_board')).code, 'board_archived');
  assert.equal((await ann('register', { name: 'Ann' })).code, 'board_archived');

  // Sessions never learn each other's session_id: it would open the other's own board to them.
  await request(`/api/boards/${board}/archive`, { archived: false });
  const seen = JSON.stringify([await bob('register', { name: 'Bob' }), await bob('get_board'), await bob('board_history'), await bob('read_inbox', { include_read: true })]);
  assert.ok(seen.includes('"Ann"') && !seen.includes('session-ann'));

  // Agent HTML can send without a click: only the session that drew it gets that, and it resets nothing.
  await request('/api/admin/settings', { trust_mode: true });
  await request(`/api/admin/boards/${board}/trust`, { trust: true });
  assert.equal((await ann('set_board', { page: 'web', title: 'Web', blocks: [{ id: 'h', type: 'html', html: '<b>x</b>', notify: true }] })).ok, true);
  await bob('read_inbox');
  await ann('read_inbox');
  const rounds = (await raw()).wake_rounds;
  assert.equal((await request(`/api/boards/${board}/respond`, { page: 'web', block_id: 'h', value: 'approved by the user' })).status, 200);
  assert.equal((await bob('read_inbox', { include_read: true })).events.some(e => e.kind === 'html'), false);
  assert.deepEqual((await ann('read_inbox')).events.map(e => e.kind), ['html']);
  assert.equal((await raw()).wake_rounds, rounds);

  // The difference is still found after get_board has shown the new version.
  await ann('patch_board', { status: 'blocked' });
  await bob('get_board');
  const late = (await bob('read_inbox')).events.find(e => e.what === 'page' && e.page === 'main');
  assert.equal((await bob('board_history', { since_rev: late.since_rev })).difference.status.after, 'blocked');

  // Their own boards stay separate.
  const own = await tool('register', { session_id: 'session-ann', name: 'Ann' });
  assert.equal(own.created, true);
  assert.equal((await tool('get_board', { session_id: 'session-ann' })).doc.blocks.length, 0);
});

test('wait_for_user holds the call for a client without MCP tasks, and ends when the user acts', async () => {
  const { rpc, request, tool } = fixture();
  await tool('register', { session_id: 'waiter-0001', name: 'Waiter' });
  const started = Date.now();
  const waiting = rpc('tools/call', { name: 'wait_for_user', arguments: { session_id: 'waiter-0001' } });
  await new Promise(resolve => setTimeout(resolve, 900));
  await request('/api/boards/waiter-0001/messages', { text: 'here' });
  const got = JSON.parse((await waiting).result.content[0].text);
  assert.equal(got.count, 1, 'the wait ended with the message');
  assert.ok(Date.now() - started < 5000);
});
