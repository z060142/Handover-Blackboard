// Build the Worker for ChatGPT Sites: dist/server/index.js holds the board's server modules from
// upstream/server (as they are, loaded through the small require in worker/index.mjs), the web files
// from upstream/public and web/, the agent guide and worker/*.mjs.
// upstream/ is filled by make-site.mjs from the Handover Blackboard repository.
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (name, encoding = 'utf8') => readFile(new URL(name, root), encoding);
const write = (name, bytes) => writeFile(new URL(name, root), bytes);

// The server modules the Worker runs; server.js (the local HTTP server), wake.js and integrations.js stay out.
const modules = ['schema', 'store', 'ops', 'guide', 'events', 'mcp', 'routes'];
const wrappers = [];
for (const name of modules) {
  const source = await read(`upstream/server/${name}.js`);
  wrappers.push(`${JSON.stringify('./' + name)}: (require, module, exports, __dirname) => {\n${source}\n}`);
}

const assets = {};
async function addDir(dir, prefix) {
  const base = new URL(dir, root);
  for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filename = path.join(entry.parentPath, entry.name);
    const pathname = prefix + path.relative(fileURLToPath(base), filename).split(path.sep).join('/');
    if (pathname.includes('..')) throw new Error(`Asset path escaped ${dir}`);
    assets[pathname] = (await readFile(filename)).toString('base64');
  }
}
await addDir('upstream/public/', '/');
for (const name of ['agent-setup.html', 'agent-setup.css', 'agent-setup.js']) {
  assets['/' + name] = (await read('web/' + name, null)).toString('base64');
}

const hostedGuide = '\n\n## Hosted edition (ChatGPT Sites)\nAttach images with `data_base64` and `filename`: the server cannot read paths on your computer. Read the inbox to receive user replies. Only Claude chats and dots can be woken here. If your client supports MCP tasks (Claude chats do), `wait_for_user` returns a task that completes when the user acts, so call it after asking. Otherwise `read_inbox` and `wait_for_user` wait at most 20 seconds: after asking the user, end your turn, and call `read_inbox` when the user comes back to your conversation. dots is woken through MCP Events instead: call `events/subscribe` for the `board.user_input` event with your `session_id` and webhook delivery, then end your turn. The event arrives when the user answers or leaves a message on your board: call `read_inbox` and carry on. Subscribe again when the subscription expires (24 hours by default).\n';
const texts = {};
for (const filename of ['AGENT_GUIDE.md', 'skill/SKILL.md']) {
  texts[`/app/${filename}`] = (await read(`upstream/${filename}`)) + hostedGuide;
}
const metadata = JSON.parse(await read('upstream/package.json'));
const generated = `const upstream = { ${wrappers.join(',\n')} };
const upstreamPackage = ${JSON.stringify({ version: metadata.version })};
const staticAssets = ${JSON.stringify(assets)};
const skillFiles = ${JSON.stringify(texts)};
`;

await mkdir(new URL('dist/server/', root), { recursive: true });
await mkdir(new URL('dist/.openai/', root), { recursive: true });
// \r?: a Windows checkout may have CRLF line ends
const state = (await read('worker/state.mjs')).replace(/^import .*\r?\n/gm, '');
const entry = (await read('worker/index.mjs')).replace(/^import .*from '\.\/state.mjs';\r?\n/m, '');
await write('dist/server/index.js', entry + '\nconst path = posixPath;\n' + generated + state);
await write('dist/server/wrangler.json', JSON.stringify({
  main: 'index.js', compatibility_date: '2026-12-11', compatibility_flags: ['nodejs_compat'],
}, null, 2) + '\n');
await cp(new URL('.openai/hosting.json', root), new URL('dist/.openai/hosting.json', root));
console.log(`built dist/server/index.js (Handover Blackboard ${metadata.version}, ${Object.keys(assets).length} web files)`);
