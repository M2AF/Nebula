import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { closeLocalNocaVm, untilAborted } from './local-noca-vm.mjs';

test('Stop interrupts a pending Ubuntu start without waiting for it', async () => {
  const controller = new AbortController();
  const waiting = untilAborted(new Promise(() => {}), controller.signal);
  controller.abort();
  await assert.rejects(waiting, error => error === controller.signal.reason);
  await assert.rejects(untilAborted(Promise.resolve(), controller.signal), { name: 'AbortError' });
});

test('a finished or failed Ubuntu start passes through', async () => {
  const { signal } = new AbortController();
  assert.equal(await untilAborted(Promise.resolve('ready'), signal), 'ready');
  assert.equal(await untilAborted(undefined, signal), undefined);
  await assert.rejects(untilAborted(Promise.reject(new Error('no VM')), signal), /no VM/);
});

test('the VM script keeps SSH runnable by timeout and off the piped script', async () => {
  const script = await readFile(new URL('./scripts/start-nebula-local-vm.sh', import.meta.url), 'utf8');
  assert.doesNotMatch(script, /timeout \S+ guest_ssh/); // timeout cannot run a shell function
  assert.match(script, /guest_ssh=\(ssh -n /);
  assert.doesNotMatch(script, /\/proc\/\$pid\/cwd/); // QEMU changes to / when it daemonizes
});

test('closing stops the VM before WSL, and leaves WSL alone when it is off or the stop fails', async () => {
  const close = async (running, stop = async () => {}) => {
    const calls = [];
    const run = async args => { calls.push(args[0]); if (args[0] === '--list') { if (!running) throw new Error('none'); return running; } };
    await closeLocalNocaVm('script', 'Ubuntu', { run, stop: async (...args) => { calls.push(args[2]); await stop(); } })
      .catch(error => calls.push(error.message));
    return calls;
  };
  assert.deepEqual(await close('Ubuntu\r\n'), ['--list', 'stop', '--shutdown']);
  assert.deepEqual(await close(''), ['--list']);
  assert.deepEqual(await close('Ubuntu\r\n', async () => { throw new Error('no stop'); }), ['--list', 'stop', 'no stop']);
});
