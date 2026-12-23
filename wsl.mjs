import { posix, win32 } from 'node:path';

/**
 * Shared launcher for Linux (WSL) commands: Nebula's WSL terminal tabs and the agent's wsl_run/wsl_start tools.
 * Runs the default distro's bash as a login shell under its default user. The command travels in an environment
 * variable (shared into Linux through WSLENV) so no Windows/Linux argument quoting can alter it; only the fixed
 * script below is passed on the wsl.exe command line.
 */
const script = 'eval "$NEBULA_WSL_COMMAND"';

/**
 * Arguments for spawn(). Windows folders become the process cwd, which WSL translates to /mnt/<drive>/... (wsl --cd
 * rejects Windows paths on current builds); Linux folders use --cd. fallbackCwd is the Windows folder used then.
 */
export function wslSpawn(command, folder, fallbackCwd) {
  const linux = String(folder ?? '').startsWith('/');
  const env = { ...process.env, WSL_UTF8: '1', NEBULA_WSL_COMMAND: command,
    WSLENV: [process.env.WSLENV, 'NEBULA_WSL_COMMAND'].filter(Boolean).join(':') };
  return {
    file: 'wsl.exe',
    args: [...(linux ? ['--cd', folder] : []), '--exec', 'bash', '-lc', script],
    options: { cwd: linux ? fallbackCwd : folder, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  };
}

export const wslMissing = 'WSL is not installed. Run "wsl --install" in an administrator PowerShell, then restart Nebula.';

/** The path WSL gives a Windows folder: C:\Users\me -> /mnt/c/Users/me. Returns '' for paths WSL does not mount this way. */
export function windowsToWslPath(folder) {
  const full = win32.resolve(String(folder ?? ''));
  const match = /^([A-Za-z]):\\?(.*)$/.exec(full);
  if (!match) return '';
  const rest = match[2].replace(/\\+$/, '').replaceAll('\\', '/');
  return '/mnt/' + match[1].toLowerCase() + (rest ? '/' + rest : '');
}

// Home, root-relative variables and the Windows drives seen from Linux.
const outsideLinuxLocation = /^~(?:[\w.-]*)(?:\/|$)|\$\{?(?:HOME|USER|OLDPWD|TMPDIR)\b/;

/**
 * Paths in a bash command that lie outside the workspace folder (as seen from WSL): absolute paths elsewhere, `..`
 * paths that leave it, ~ and $HOME. A best-effort check so such commands always ask first in "Ask" mode; it cannot see
 * paths a command builds at run time.
 */
export function outsideWorkspaceLinuxPaths(command, folder) {
  if (!folder) return [];
  const root = windowsToWslPath(folder);
  if (!root) return [];
  const lower = path => path.toLowerCase(); // /mnt drives are case-insensitive Windows folders
  const inside = path => {
    const full = posix.resolve(root, path);
    return lower(full) === lower(root) || lower(full).startsWith(lower(root) + '/');
  };
  const words = [];
  const rest = String(command ?? '').replace(/(["'])(.*?)\1/gs, (match, quote, inner) => { words.push(inner); return ' '; });
  words.push(...rest.split(/[\s;|&<>(){},=]+/));
  const found = [];
  for (const raw of words) {
    const word = raw.replace(/^['"`]+|['"`]+$/g, '');
    if (!word || /^\/dev\/(?:null|stdin|stdout|stderr|tty)$/.test(word)) continue;
    const outside = outsideLinuxLocation.test(word) ||
      ((word.startsWith('/') || /(?:^|\/)\.\.(?:\/|$)/.test(word)) && !inside(word));
    if (outside && !found.includes(word)) found.push(word.slice(0, 200));
  }
  return found.slice(0, 5);
}
