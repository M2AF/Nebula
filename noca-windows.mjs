import { spawn, spawnSync } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { request } from 'node:https';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const port = 18342;
const pem = 'server.pem';
const privateKey = 'server-key.pem';
const tokenFile = 'token.txt';
const executable = 'computer_controller.exe';
const missing = 'The NOCA Windows controller is missing from Nebula’s runtime folder.';

export async function checkWindowsController(folder) {
  if (process.platform !== 'win32') throw new Error('This target requires Windows.');
  await Promise.all([executable, pem, privateKey, tokenFile].map(name => access(join(folder, name))))
    .catch(() => { throw new Error(missing); });
}

export function windowsController(folder) {
  let processHandle;
  let credentials;
  let starting;

  function sendRequest(path, signal, body, binary = false) {
    return new Promise((resolve, reject) => {
      const json = body === undefined ? undefined : JSON.stringify(body);
      const req = request({
        hostname: '127.0.0.1', port, path, ca: credentials.ca, agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
        method: json === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + credentials.token,
          ...(json === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) }) }
      }, response => {
        const chunks = [];
        let length = 0;
        response.on('data', chunk => {
          length += chunk.length;
          if (length > 16 * 1024 * 1024) req.destroy(new Error('The desktop response is too large.'));
          else chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          const status_code = response.statusCode;
          const bytes = Buffer.concat(chunks);
          if (binary && status_code === 200) return resolve({ status_code, body: bytes });
          try { resolve({ status_code, body: JSON.parse(bytes.toString()) }); }
          catch { reject(new Error('The Windows controller returned an invalid response.')); }
        });
      });
      req.on('error', reject);
      req.end(json);
    });
  }

  async function prepare(signal) {
    await checkWindowsController(folder);
    const [ca, tokenText] = await Promise.all([readFile(join(folder, pem)), readFile(join(folder, tokenFile), 'utf8')]);
    const token = tokenText.trim().split(/\s+/)[0];
    if (!/^[a-f0-9]{64}$/i.test(token)) throw new Error('The NOCA Windows credential is invalid.');
    credentials = { ca, token };
    for (let attempt = 0; attempt < 32; attempt++) {
      const healthSignal = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
      const health = await sendRequest('/health/live', healthSignal).catch(() => null);
      signal.throwIfAborted();
      if (health?.status_code === 200) return;
      if (!processHandle && attempt === 0) {
        const child = spawn(join(folder, executable), [], {
          cwd: folder, windowsHide: true, stdio: 'ignore', env: { ...process.env,
            COMPUTER_INTERACTION_HOST: '127.0.0.1', COMPUTER_INTERACTION_PORT: String(port),
            NOCA_SERVICE_TLS_CERT_FILE: join(folder, pem), NOCA_SERVICE_TLS_KEY_FILE: join(folder, privateKey),
            NOCA_SERVICE_TLS_CA_FILE: join(folder, pem), NOCA_SERVICE_AUTH_TOKEN_FILE: join(folder, tokenFile)
          }
        });
        processHandle = child;
        child.once('error', () => { if (processHandle === child) processHandle = null; });
        child.once('exit', () => { if (processHandle === child) processHandle = null; });
        child.unref();
      }
      if (!processHandle) break;
      await delay(500, undefined, { signal });
    }
    throw new Error('The Windows desktop controller did not start. Check that Windows is unlocked.');
  }

  async function send(path, body, signal, binary = false) {
    if (!starting) starting = prepare(signal).catch(error => { starting = null; throw error; });
    await starting;
    try { return await sendRequest(path, signal, body, binary); }
    catch (error) {
      starting = null;
      if (signal.aborted) throw signal.reason;
      throw new Error('The Windows desktop controller did not complete the request.');
    }
  }

  return {
    send,
    async view(signal) {
      const result = await send('/screenshot/', undefined, signal);
      if (result.status_code !== 200 || result.body?.ok !== true) throw new Error('Could not capture the Windows desktop. Check that Windows is unlocked.');
      const state = result.body.data?.state;
      let screenshot = state?.image?.base64;
      const artifact = state?.image?.artifact_id;
      if (!screenshot && /^[\w-]{1,200}$/.test(artifact ?? '')) {
        const fetched = await send('/artifacts/' + artifact, undefined, signal, true);
        if (Buffer.isBuffer(fetched.body)) screenshot = fetched.body.toString('base64');
      }
      if (typeof screenshot !== 'string' || !screenshot.startsWith('iVBORw0KGgo')) throw new Error('The Windows controller returned no usable desktop image.');
      const png = Buffer.from(screenshot.slice(0, 32), 'base64');
      return { state_id: state.header?.state_id, width: png.readUInt32BE(16), height: png.readUInt32BE(20), screenshot };
    },
    close() {
      if (processHandle?.pid) spawnSync('taskkill.exe', ['/PID', String(processHandle.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 });
    }
  };
}
