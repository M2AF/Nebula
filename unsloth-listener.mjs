import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// Studio's loaded-models "created" field is the response time. For a direct
// Windows loopback listener, PID plus process creation time identifies the
// server across restarts without a new HTTP API field.
export async function loopbackListenerIdentity(url, signal) {
  if (process.platform !== 'win32') return null;
  const endpoint = new URL(url);
  if (!['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)) return null;
  const port = Number(endpoint.port || (endpoint.protocol === 'https:' ? 443 : 80));
  const addresses = endpoint.hostname === '127.0.0.1' ? ['127.0.0.1', '0.0.0.0']
    : endpoint.hostname === '[::1]' ? ['::1', '::'] : ['127.0.0.1', '0.0.0.0', '::1', '::'];
  // No -State Listen: on some Windows builds Get-NetTCPConnection reports an empty State, so that filter finds
  // nothing. A listening socket is the one with no remote end (0.0.0.0 or :: and port 0). netstat run from a Node
  // child process did not list these sockets on the same machine, so it is not used.
  const script = `
    $listeners = @(Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue |
      Where-Object { $_.RemotePort -eq 0 -and $_.RemoteAddress -in @('0.0.0.0','::') -and
        $_.LocalAddress -in @(${addresses.map(address => "'" + address + "'").join(',')}) } |
      Select-Object -ExpandProperty OwningProcess -Unique)
    if ($listeners.Count -eq 1) {
      $owner = Get-Process -Id $listeners[0] -ErrorAction SilentlyContinue
      if ($owner) { Write-Output ($owner.Id.ToString() + ':' + $owner.StartTime.ToUniversalTime().Ticks.ToString()) }
    }`;
  try {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 4500, signal });
    const value = stdout.trim();
    return /^\d+:\d+$/.test(value) ? value : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
