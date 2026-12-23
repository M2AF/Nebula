import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { assertPackageTargetClosed } from './package-guard.mjs';

test('packaging refuses a running canonical app before replacing its archive', () => {
  const executable = 'dist/chat-workspace/Nebula-win32-x64/Nebula.exe';
  assert.throws(() => assertPackageTargetClosed(executable, { platform: 'win32', probe: (command, args, options) => {
    assert.equal(command, 'powershell.exe');
    assert.equal(options.env.NEBULA_BUILD_TARGET, resolve(executable));
    assert.equal(options.windowsHide, true);
    assert.match(args.at(-1), /Get-Process -Name Nebula/);
    return { status: 23 };
  } }), /Close Nebula before building/);
});
test('a closed target passes and failed or unverifiable process checks stop packaging', () => {
  assert.doesNotThrow(() => assertPackageTargetClosed('Nebula.exe', { platform: 'win32', probe: () => ({ status: 0 }) }));
  for (const result of [{ status: 24 }, { status: 1 }, { status: null, error: Error('timed out') }])
    assert.throws(() => assertPackageTargetClosed('Nebula.exe', { platform: 'win32', probe: () => result }), /Could not verify/);
});
test('non-Windows packaging does not launch a Windows process probe', () => {
  assert.doesNotThrow(() => assertPackageTargetClosed('Nebula', { platform: 'linux', probe: () => { throw Error('must not run'); } }));
});
