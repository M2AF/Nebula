import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';

/** Settle with work, or reject as soon as signal aborts. The work itself keeps running. */
export async function untilAborted(work, signal) {
  if (!signal) return work;
  signal.throwIfAborted();
  const aborted = Promise.withResolvers();
  const abort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try { return await Promise.race([work, aborted.promise]); }
  finally { signal.removeEventListener('abort', abort); }
}

export async function runLocalNocaVm(scriptPath, distro, operation) {
  const script = (await readFile(scriptPath, 'utf8')).replace(/\r\n/g, '\n');
  return new Promise((resolve, reject) => {
    const child = execFile('wsl.exe', [
      ...(distro ? ['-d', distro] : []), '--exec', 'bash', '-s', '--', operation,
    ], { windowsHide: true, timeout: operation === 'stop' ? 46000 : 140000 }, error => {
      if (error) reject(new Error(operation === 'stop' ? 'Ubuntu did not shut down.' : 'The local Ubuntu VM did not start. Check the VM connection.'));
      else resolve();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  });
}

const wsl = args => new Promise((resolve, reject) => {
  execFile('wsl.exe', args, { windowsHide: true, timeout: 20000, encoding: 'utf16le' },
    (error, stdout) => error ? reject(error) : resolve(stdout));
});

/**
 * Shut the VM and its NOCA sandbox down, then WSL itself, which otherwise keeps gigabytes of memory for Docker and
 * NOCA. WSL stays on when the clean stop fails: a sandbox killed with it cannot be started again.
 */
export async function closeLocalNocaVm(scriptPath, distro, { run = wsl, stop = runLocalNocaVm } = {}) {
  // Fails when no distribution runs. Any other command would start WSL just to stop it.
  const running = await run(['--list', '--running', '--quiet']).catch(() => '');
  if (!running.trim()) return;
  await stop(scriptPath, distro, 'stop');
  await run(['--shutdown']);
}
