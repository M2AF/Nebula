// Starts evals/browser-eval.mjs in Electron and streams its output (Electron's own console is not attached on
// Windows). Usage: node evals/run-browser-eval.mjs --models a,b [--only id,id] [--runs n]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electron = require('electron');
const script = fileURLToPath(new URL('./browser-eval-app/', import.meta.url));
const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '1', NEBULA_BROWSER_EVAL_ARGS: JSON.stringify(process.argv.slice(2)) };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [script], { env, stdio: ['ignore', 'pipe', 'pipe'] });
const noise = /gpu|GPU|DevTools|Autofill|ssl_client|cert_verify|dbus/;
for (const stream of [child.stdout, child.stderr]) {
  stream.setEncoding('utf8');
  stream.on('data', chunk => { for (const line of chunk.split(/\r?\n/)) if (line.trim() && !noise.test(line)) console.log(line); });
}
child.on('exit', code => { console.log('electron exit', code); process.exitCode = code ? 1 : 0; });
