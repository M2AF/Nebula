import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { guardLogPipe } from './desktop-stdio.mjs';

test('desktop ignores a closed log pipe and surfaces unrelated stream errors', () => {
  const stream = new EventEmitter();
  guardLogPipe(stream);
  assert.doesNotThrow(() => stream.emit('error', Object.assign(Error('broken pipe'), { code: 'EPIPE' })));
  const unrelated = Object.assign(Error('unexpected write error'), { code: 'EIO' });
  assert.throws(() => stream.emit('error', unrelated), error => error === unrelated);
});

test('a warning after the launcher loses its stderr reader does not end the process', async () => {
  const entry = new URL('./desktop-stdio.mjs', import.meta.url);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    await import(${JSON.stringify(entry.href)});
    process.stdout.write('ready\\n');
    process.stdin.once('data', () => {
      process.emitWarning('fixture warning after stderr disconnected');
      setTimeout(() => process.stdout.write('alive\\n'), 50);
    });
  `], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  const closed = once(child, 'close');
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    output += chunk;
    if (output.includes('ready') && !child.stdin.writableEnded) {
      child.stderr.destroy();
      child.stdin.end('continue');
    }
  });
  assert.deepEqual(await closed, [0, null]);
  assert.match(output, /alive/);
});
