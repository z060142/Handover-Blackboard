// Make the source folder of a ChatGPT Sites site from this repository, then build and test it.
//   node hosted/sites/make-site.mjs [folder]      (default: hosted/sites/site)
// The folder gets this directory's files, a copy of the board's own files in upstream/, and dist/
// (the Worker to deploy). An existing folder is updated in place: its .openai/hosting.json (which
// carries the site's project id) is kept, and upstream/ and dist/ are rebuilt.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const site = path.resolve(process.argv[2] || path.join(here, 'site'));
const node = process.execPath;

// The parts of this directory a site needs. hosting.json is copied only into a new site.
const own = ['package.json', 'README.md', 'DEPLOY_PROMPT.md', '.gitignore', 'drizzle', 'scripts', 'worker', 'web', 'tests'];
// The board's files the Worker is built from.
const board = ['server', 'public', 'skill', 'AGENT_GUIDE.md', 'package.json', 'LICENSE'];

mkdirSync(site, { recursive: true });
for (const name of own) {
  rmSync(path.join(site, name), { recursive: true, force: true });
  cpSync(path.join(here, name), path.join(site, name), { recursive: true });
}
// Left by earlier versions of the site (the QR code generator).
rmSync(path.join(site, 'vendor'), { recursive: true, force: true });
const hosting = path.join(site, '.openai', 'hosting.json');
if (!existsSync(hosting)) cpSync(path.join(here, '.openai'), path.join(site, '.openai'), { recursive: true });

rmSync(path.join(site, 'upstream'), { recursive: true, force: true });
for (const name of board) cpSync(path.join(repo, name), path.join(site, 'upstream', name), { recursive: true });
let commit = '';
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(); } catch {}
const version = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version;
writeFileSync(path.join(site, 'upstream', 'SOURCE.txt'),
  `Handover Blackboard ${version}${commit ? `\ncommit ${commit}` : ''}\nhttps://github.com/z060142/Handover-Blackboard\n`);

rmSync(path.join(site, 'dist'), { recursive: true, force: true });
execFileSync(node, ['scripts/build.mjs'], { cwd: site, stdio: 'inherit' });
execFileSync(node, ['--test', 'tests/worker.test.mjs'], { cwd: site, stdio: 'inherit' });
console.log(`\nSite source ready: ${site}\nDeploy dist/ with the Sites tools (see DEPLOY_PROMPT.md).`);
