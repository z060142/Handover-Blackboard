// Launch the desktop window against the debug data folder (data-debug/).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = createRequire(import.meta.url)('electron');
spawn(electron, ['.'], { cwd: root, stdio: 'inherit', env: { ...process.env, BLACKBOARD_DATA: path.join(root, 'data-debug') } })
  .on('exit', (code) => process.exit(code ?? 0));
