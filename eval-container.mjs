// Experimental Windows eval boundary. Opt-in until compatibility and lifecycle checks pass.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, writeFile, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);

export const containerBlockReason = 'Native AppContainer eval isolation is disabled: Microsoft Defender quarantined the experimental launcher as Behavior:Win32/DefenseEvasion.A!ml on 2026-12-17. No unrestricted fallback is permitted.';

export async function prepareContainer(folder, profile) {
  throw Error(containerBlockReason);
}

// Retained for architectural review, not exported or executable via the eval flag.
// Replace the blocked design before restoring an operational entry point.
async function prepareExperimentalContainer(folder, profile) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('OS eval isolation currently requires Windows x64.');
  if (process.versions.electron) throw Error('Experimental eval isolation requires standalone Node, not Electron.');
  const helper = join(profile, 'eval-container.exe');
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  await exec(compiler, ['/nologo', '/platform:x64', '/out:' + helper,
    fileURLToPath(new URL('./native/eval-container/Launcher.cs', import.meta.url))], { windowsHide: true });
  const runtime = join(folder, '.nebula-runtime');
  await mkdir(runtime);
  const automationQuery = await exec(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[System.Management.Automation.PowerShell].Assembly.Location'],
    {windowsHide:true});
  const automation = automationQuery.stdout.trim();
  await exec(compiler, ['/nologo', '/platform:x64', '/out:' + join(runtime, 'powershell.exe'), '/r:' + automation,
    fileURLToPath(new URL('./native/eval-container/PowerShellHost.cs', import.meta.url))], { windowsHide: true });
  await copyFile(process.execPath, join(runtime, 'node.exe'));
  const [uvMajor, uvMinor] = process.versions.uv.split('.').map(Number);
  if (uvMajor === 1 && uvMinor < 53) {
  const vswhere = join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe');
  const found = await exec(vswhere, ['-latest', '-products', '*', '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { windowsHide: true });
  const installation = found.stdout.trim();
  if (!installation) throw Error('Experimental eval isolation needs the local MSVC build tools.');
  const source = fileURLToPath(new URL('./native/eval-container/PipeCompat.cc', import.meta.url));
  const batch = join(profile, 'compile-pipes.cmd'), diagnostics = join(profile, 'compile-pipes.log');
  const build = '@echo off\r\ncall "' + join(installation, 'Common7/Tools/VsDevCmd.bat') +
    '" -no_logo -arch=x64 -host_arch=x64 >nul\r\nif errorlevel 1 exit /b 1\r\n' +
    'cl.exe /nologo /LD /MT /O2 /EHsc /Fo"' + join(profile, 'pipes.obj') +
    '" /Fe"' + join(runtime, 'pipes.node') + '" "' + source + '" /link /IMPLIB:"' +
    join(profile, 'pipes.lib') + '" /PDB:"' + join(profile, 'pipes.pdb') + '" advapi32.lib >"' + diagnostics + '" 2>&1\r\nexit /b %errorlevel%\r\n';
  await writeFile(batch, build);
  try { await exec(process.env.ComSpec, ['/d', '/c', 'compile-pipes.cmd'], { cwd: profile, windowsHide: true }); }
  catch (error) { throw Error('Pipe adapter build failed: ' + await readFile(diagnostics, 'utf8').catch(() => error.message)); }
  await writeFile(join(runtime, 'pipes.cjs'), "require('./pipes.node');\n");
  } else { await writeFile(join(runtime, 'pipes.cjs'), "// Native libuv supports the AppContainer pipe namespace.\n"); }
  await exec('icacls.exe', [folder, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true });
  return helper;
}

/** Retry cleanup after cancellation/timeout, when native finally cannot run. */
export async function launchContainer() {
  throw Error(containerBlockReason);
}

async function launchExperimentalContainer(helper, executable, command, { cwd, env, signal, seconds = 120 }) {
  const profile = 'NebulaEval.' + randomUUID().replaceAll('-', '');
  const milliseconds = Math.max(1, Math.min(seconds, 600)) * 1000;
  const preload = join(cwd, '.nebula-runtime/pipes.cjs').replaceAll('\\', '/');
  const childEnv = { ...env, NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main --require "' + preload + '"' };
  let output = '', exitCode = 0, timedOut = false, aborted;
  try {
    const result = await exec(helper, [cwd, executable, command, String(milliseconds), profile],
      { cwd, env: childEnv, signal, windowsHide: true, timeout: milliseconds + 5000, maxBuffer: 1024 * 1024 });
    output = result.stdout + result.stderr;
  } catch (error) {
    output = (error.stdout || '') + (error.stderr || '');
    exitCode = typeof error.code === 'number' ? error.code : 125;
    timedOut = error.killed || exitCode === 124;
    if (signal?.aborted) aborted = signal.reason;
  } finally {
    // Do not pass the cancelled signal or silently run an unrestricted fallback.
    await exec(helper, ['--cleanup', cwd, profile], { windowsHide: true, timeout: 15000 });
  }
  if (aborted) throw aborted;
  return { exitCode, timedOut: Boolean(timedOut), output: output.slice(-64000) };
}

export async function runContainerShell() {
  throw Error(containerBlockReason);
}

async function runExperimentalContainerShell(helper, script, { cwd, env, signal, seconds = 120, onOutput }) {
  const escaped = cwd.replaceAll("'", "''");
  const wrapped = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; " +
    "New-PSDrive -Name Nebula -PSProvider FileSystem -Root '" + escaped + "' | Out-Null; " +
    "Set-Location Nebula:\\; " +
    "$PSDefaultParameterValues['Out-File:Encoding']='utf8'; $PSDefaultParameterValues['Set-Content:Encoding']='utf8'; $PSDefaultParameterValues['Add-Content:Encoding']='utf8'; " +
    "function global:node { & 'Nebula:\\.nebula-runtime\\node.exe' @args }; " +
    "& { " + script + " }";
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
  const powershell = join(cwd, '.nebula-runtime/powershell.exe');
  const result = await launchContainer(helper, powershell,
    '"' + powershell + '" ' + encoded,
    { cwd, env, signal, seconds });
  onOutput?.(result.output);
  return { data: result };
}
