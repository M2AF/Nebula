import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// WSL receives the JSON body as data. The shell script is constant, and only
// the Windows launcher needs it to preserve JSON quoting across WSL versions.
const wslScript = 'export DOCKER_HOST="${DOCKER_HOST:-unix:///var/run/docker.sock}"; '
  + 'cli="$(command -v noca || printf %s "$HOME/.local/bin/noca")"; '
  + 'if [ -n "$NEBULA_NOCA_BODY" ]; then set -- "$@" --json "$NEBULA_NOCA_BODY"; fi; exec "$cli" "$@"';

export async function noca(sandbox, args, signal, body, distro = process.env.NEBULA_NOCA_DISTRO) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(sandbox ?? '')) throw new Error('Connect a NOCA Lite sandbox in Settings → Connections.');
  const windows = process.platform === 'win32';
  const json = body && JSON.stringify(body);
  const env = { ...process.env };
  let command = join(homedir(), '.local', 'bin', 'noca');
  if (windows) {
    env.NEBULA_NOCA_BODY = json ?? '';
    env.WSLENV = [env.WSLENV, 'NEBULA_NOCA_BODY/u'].filter(Boolean).join(':');
    command = 'wsl.exe';
    args = [...(distro ? ['-d', distro] : []), '--exec', 'bash', '-c', wslScript, 'noca', ...args];
  } else if (json) {
    args = [...args, '--json', json];
  }
  try {
    const { stdout } = await exec(command, args, { signal, env, windowsHide: true, timeout: 45000, maxBuffer: 16 * 1024 * 1024 });
    const result = JSON.parse(stdout.replace(/^\uFEFF/, ''));
    if (result.ok === false) throw new Error(result.error?.code ?? 'request_failed');
    return result.data ?? result;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const errorOutput = String(error.stderr ?? error.stdout ?? error.message);
    if (/no_running_session|session_not_found/.test(errorOutput)) {
      throw new Error('Start a NOCA Lite session for ' + sandbox + ' and try again.');
    }
    // Don't include subprocess argument strings, which can contain typed data.
    const code = errorOutput.match(/\b(?:state_expired|service_transport_error|service_timeout|screenshot_unavailable)\b/)?.[0];
    throw new Error(code ? 'NOCA Lite reported ' + code + '. Observe the desktop before retrying.'
      : 'NOCA Lite could not complete the request. Check the gateway, sandbox link and running session for ' + sandbox + '.');
  }
}
