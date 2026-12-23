// Electron caches ASAR offsets. Replacing app.asar under a running app can make
// it serve unrelated archive bytes as HTML/JS, even when the new archive is valid.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export function assertPackageTargetClosed(executable, { platform = process.platform, probe = spawnSync } = {}) {
  if (platform !== 'win32') return;
  const result = probe('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
$taskTarget = [IO.Path]::GetFullPath($env:NEBULA_BUILD_TARGET)
foreach ($taskProcess in @(Get-Process -Name Nebula -ErrorAction SilentlyContinue)) {
  try {
    if (-not $taskProcess.Path) { exit 24 }
    if ([IO.Path]::GetFullPath($taskProcess.Path) -eq $taskTarget) { exit 23 }
  } catch { exit 24 }
}
exit 0
`], { env: { ...process.env, NEBULA_BUILD_TARGET: resolve(executable) }, windowsHide: true,
    encoding: 'utf8', timeout: 15000 });
  if (result.status === 23) throw new Error('Close Nebula before building the Windows package. Replacing its archive while it is running can corrupt the pages served to your phone. No packaged files were replaced.');
  if (result.error || result.status !== 0) throw new Error('Could not verify that the packaged Nebula app is closed. Packaging stopped before replacing files.');
}
