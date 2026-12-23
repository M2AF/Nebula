// Host-only dApp boundary. No service transport, signer, MCP tool or key access.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { dappTrust } from './wallet-dapp-trust.mjs';

export class WalletDappError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const deny = message => { throw new WalletDappError(4100, message); };
const malformed = message => { throw new WalletDappError(-32602, message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const address = value => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
const hex = value => typeof value === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(value);
const cbor = value => typeof value === 'string' && value.length > 0 && value.length <= 32_768 && /^(?:[0-9a-fA-F]{2})+$/.test(value);
const bytes = (value, max = 1232) => Array.isArray(value) && value.length > 0 && value.length <= max && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
const hasOnly = (value, keys) => Object.keys(value).every(key => keys.includes(key));

/** Bounded JSON only; rejects getters, prototypes and ambiguous serialization. */
export function boundedWalletJson(value) {
  let count = 0;
  function visit(item, depth) {
    if (++count > 4096 || depth > 12) malformed('Wallet request is too complex.');
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) {
      if (Object.getPrototypeOf(item) !== Array.prototype || Reflect.ownKeys(item).some(key => typeof key !== 'string' || (key !== 'length' && !/^(0|[1-9][0-9]*)$/.test(key)))) malformed('Unsafe array fields.');
      for (let n = 0; n < item.length; n++) { const descriptor = Object.getOwnPropertyDescriptor(item, n); if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) malformed('Sparse/accessor arrays are refused.'); visit(descriptor.value, depth + 1); }
      return;
    }
    if (!object(item)) malformed('Wallet requests must contain JSON data only.');
    if (Object.getOwnPropertySymbols(item).length) malformed('Symbol fields are refused.');
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
      if (['__proto__', 'constructor', 'prototype'].includes(key) || !('value' in descriptor) || !descriptor.enumerable) malformed('Unsafe wallet request field.');
      visit(descriptor.value, depth + 1);
    }
  }
  visit(value, 0);
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > 65_536) malformed('Wallet request is too large.');
  return JSON.parse(json);
}

const methods = {
  evm: {
    eth_requestAccounts: 'connect', wallet_requestPermissions: 'connect', wallet_switchEthereumChain: 'connect',
    eth_accounts: 'passive', wallet_getPermissions: 'passive', eth_chainId: 'public', net_version: 'public',
    eth_getBalance: 'read', eth_call: 'read', eth_estimateGas: 'read', eth_getTransactionCount: 'read',
    eth_getTransactionReceipt: 'read', eth_getTransactionByHash: 'read', eth_blockNumber: 'read', eth_gasPrice: 'read', eth_feeHistory: 'read',
    eth_sendTransaction: 'sign', eth_signTransaction: 'sign', personal_sign: 'sign', eth_signTypedData_v4: 'sign',
  },
  solana: { connect: 'connect', disconnect: 'disconnect', getAccounts: 'passive', signMessage: 'sign', signTransaction: 'sign', signAndSendTransaction: 'sign' },
  cardano: { enable: 'connect', isEnabled: 'passive', getNetworkId: 'read', getBalance: 'read', getUtxos: 'read', getUsedAddresses: 'read',
    getUnusedAddresses: 'read', getChangeAddress: 'read', getRewardAddresses: 'read', getCollateral: 'read', getExtensions: 'read',
    signTx: 'sign', signData: 'sign', submitTx: 'sign' },
};

export function validateWalletRpc(input) {
  const request = boundedWalletJson(input);
  if (!object(request) || !hasOnly(request, ['chainFamily', 'method', 'params']) || typeof request.chainFamily !== 'string' || typeof request.method !== 'string' || !Object.hasOwn(methods, request.chainFamily) ||
      !Object.hasOwn(methods[request.chainFamily], request.method)) throw new WalletDappError(4200, 'Unsupported Agent Wallet method.');
  const { chainFamily: family, method, params: p } = request;
  if (!Array.isArray(p) || p.length > 8) malformed('Wallet parameters must be a bounded array.');
  const count = (min, max = min) => { if (p.length < min || p.length > max) malformed('Wrong wallet parameter count.'); };
  if (family === 'evm') {
    if (['eth_requestAccounts', 'eth_accounts', 'wallet_getPermissions', 'eth_chainId', 'net_version', 'eth_blockNumber', 'eth_gasPrice'].includes(method)) count(0);
    else if (method === 'wallet_requestPermissions') {
      count(1); if (!object(p[0]) || !hasOnly(p[0], ['eth_accounts']) || !object(p[0].eth_accounts) || Object.keys(p[0].eth_accounts).length) malformed('Only account connection permission is supported.');
    } else if (method === 'wallet_switchEthereumChain') {
      count(1); if (!object(p[0]) || !hasOnly(p[0], ['chainId']) || typeof p[0].chainId !== 'string' || !/^0x[1-9a-fA-F][0-9a-fA-F]*$/.test(p[0].chainId)) malformed('Invalid chain request.');
    } else if (['eth_sendTransaction', 'eth_signTransaction', 'eth_call', 'eth_estimateGas'].includes(method)) {
      count(1, method === 'eth_call' ? 2 : 1);
      if (!object(p[0]) || !hasOnly(p[0], ['from', 'to', 'data', 'value', 'gas', 'gasPrice', 'maxFeePerGas', 'maxPriorityFeePerGas', 'nonce', 'chainId', 'type']) || !address(p[0].to)) malformed('Invalid transaction object.');
      for (const [key, value] of Object.entries(p[0])) {
        if (['to', 'from'].includes(key) ? !address(value) : key === 'data' ? !hex(value) : !(typeof value === 'string' && /^0x[0-9a-fA-F]+$/.test(value))) malformed('Invalid transaction field.');
      }
      if (p.length === 2 && !(typeof p[1] === 'string' && /^(latest|pending|earliest|safe|finalized|0x[0-9a-fA-F]+)$/.test(p[1]))) malformed('Invalid block tag.');
    } else if (method === 'personal_sign') { count(2); if (!hex(p[0]) || !address(p[1])) malformed('Invalid message-signing parameters.'); }
    else if (method === 'eth_signTypedData_v4') { count(2); if (!address(p[0]) || !(typeof p[1] === 'string' || object(p[1]))) malformed('Invalid typed-data parameters.'); if (typeof p[1] === 'string') { try { if (!object(JSON.parse(p[1]))) malformed('Invalid typed data.'); } catch { malformed('Invalid typed data.'); } } }
    else if (['eth_getBalance', 'eth_getTransactionCount'].includes(method)) { count(1, 2); if (!address(p[0]) || (p[1] !== undefined && typeof p[1] !== 'string')) malformed('Invalid account query.'); }
    else if (['eth_getTransactionReceipt', 'eth_getTransactionByHash'].includes(method)) { count(1); if (typeof p[0] !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(p[0])) malformed('Invalid transaction hash.'); }
    else if (method === 'eth_feeHistory') { count(3); if (typeof p[0] !== 'string' || !/^0x[0-9a-fA-F]+$/.test(p[0]) || typeof p[1] !== 'string' || !Array.isArray(p[2]) || p[2].length > 32 || !p[2].every(n => typeof n === 'number' && n >= 0 && n <= 100)) malformed('Invalid fee query.'); }
  } else if (family === 'solana') {
    if (['connect', 'disconnect', 'getAccounts'].includes(method)) count(0);
    else {
      count(1);
      if (!object(p[0]) || !hasOnly(p[0], method === 'signMessage' ? ['message', 'account', 'chain'] : ['transaction', 'account', 'chain']) ||
          (p[0].chain !== undefined && p[0].chain !== 'solana:mainnet') ||
          (p[0].account !== undefined && !(typeof p[0].account === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p[0].account))) ||
          !bytes(p[0][method === 'signMessage' ? 'message' : 'transaction'], method === 'signMessage' ? 8192 : 1232)) malformed('Invalid Solana signing request; batches are unsupported.');
    }
  } else {
    if (['signTx', 'signData'].includes(method)) {
      count(2); if (!cbor(p[0]) || (method === 'signTx' ? typeof p[1] !== 'boolean' : !cbor(p[1]))) malformed('Invalid Cardano signing request.');
    } else if (method === 'submitTx') { count(1); if (!cbor(p[0])) malformed('Invalid Cardano transaction.'); }
    else if (method === 'getCollateral') { count(0, 1); if (p[0] !== undefined && !cbor(p[0])) malformed('Invalid collateral amount.'); }
    else if (method === 'getUsedAddresses') { count(0, 1); if (p[0] !== undefined && (!object(p[0]) || !hasOnly(p[0], ['page', 'limit']) || !Number.isSafeInteger(p[0].page) || p[0].page < 0 || !Number.isSafeInteger(p[0].limit) || p[0].limit < 1 || p[0].limit > 100)) malformed('Invalid address pagination.'); }
    else if (method === 'getUtxos') { count(0, 2); if (p[0] !== undefined && p[0] !== null && !cbor(p[0])) malformed('Invalid UTxO amount.'); if (p[1] !== undefined && (!object(p[1]) || !hasOnly(p[1], ['page', 'limit']) || !Number.isSafeInteger(p[1].page) || p[1].page < 0 || !Number.isSafeInteger(p[1].limit) || p[1].limit < 1 || p[1].limit > 100)) malformed('Invalid UTxO pagination.'); }
    else count(0);
  }
  return { ...request, kind: methods[family][method] };
}

/** THE ONLY SERVICE INTERFACE. Production deliberately has no real adapter. */
export async function walletDappRequest(_request, _lifecycle) {
  throw new WalletDappError(4200, 'Agent Wallet dApp support is not installed yet.');
}
function freezeJson(value) {
  if (value && typeof value === 'object') { for (const item of Object.values(value)) freezeJson(item); Object.freeze(value); }
  return value;
}
function validSolanaConnection(value) {
  if (!object(value) || !bytes(value.publicKey, 32) || value.publicKey.length !== 32 || typeof value.address !== 'string') return false;
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let integer = value.publicKey.reduce((sum, byte) => sum * 256n + BigInt(byte), 0n), encoded = '';
  while (integer) { encoded = alphabet[Number(integer % 58n)] + encoded; integer /= 58n; }
  for (const byte of value.publicKey) { if (byte !== 0) break; encoded = '1' + encoded; }
  return encoded === value.address;
}

export function isWalletServiceRequest(input, reservedPorts) {
  try { const url = new URL(input.replace(/^ws(s?):/i, 'http$1:')); return reservedPorts.has(url.port || (url.protocol === 'https:' ? '443' : '80')); }
  catch { return false; }
}

export function walletProviderEnabled({ installed, lockedOrigin = '', partition }) {
  return installed === true && !lockedOrigin && partition === 'persist:gemma-browser';
}

/** Electron-free broker; dependencies are injected only in unit/dev fixtures. */
export function createWalletDappBridge({ isInstalled, onApproval = () => {}, onClosed = () => {}, adapter = walletDappRequest,
  now = Date.now, approvalMs = 120_000 } = {}) {
  const views = new Map(), active = new Map(), pending = new Map(), reservedPorts = new Set();
  let launchId = randomUUID();
  const closed = entry => { if (pending.delete(entry.id)) onClosed(entry.id); };
  const invalidate = (state, reason = 'The dApp document changed.') => {
    state.epoch++; state.token = ''; state.frame = null; state.connected.clear(); state.seen.clear();
    for (const entry of active.values()) if (entry.state === state) { closed(entry); entry.controller.abort(); entry.cancel(new WalletDappError(4100, reason)); }
  };
  function reset(reason = 'Agent Wallet restarted or was removed.') {
    launchId = randomUUID(); for (const state of views.values()) invalidate(state, reason);
  }
  function register(contents, expectedSession = contents.session) {
    if (views.has(contents)) deny('This dApp view is already registered.');
    const state = { contents, session: expectedSession, epoch: 0, token: '', frame: null, origin: '', navigating: false, connected: new Set(), seen: new Set() };
    views.set(contents, state);
    const start = (event, _url, _inPlace, main) => { if (event.isMainFrame ?? main) { state.navigating = true; invalidate(state); } };
    const commit = () => { state.navigating = false; state.frame = contents.mainFrame; state.origin = ''; state.token = ''; };
    const destroy = () => { invalidate(state, 'The dApp view closed.'); views.delete(contents); };
    contents.on('did-start-navigation', start); contents.on('will-redirect', start); contents.on('will-frame-navigate', start);
    contents.on('did-navigate', commit); contents.on('did-navigate-in-page', (_event, _url, main) => { if (main) commit(); });
    contents.on('render-process-gone', () => { state.navigating = true; invalidate(state, 'The dApp renderer stopped.'); });
    contents.once('destroyed', destroy);
    return () => destroy();
  }
  function authority(event) {
    const state = views.get(event.sender), frame = event.senderFrame;
    if (!state || state.contents.isDestroyed() || state.contents.session !== state.session || !frame || frame.detached ||
        frame !== state.contents.mainFrame || frame.parent || state.navigating) deny('Unexpected or navigating dApp frame.');
    let url, top;
    const frameUrl = frame.url;
    try { url = new URL(frameUrl); top = new URL(state.contents.getURL()); } catch { deny('Invalid dApp origin.'); }
    if (url.protocol !== 'https:' || url.username || url.password || top.origin !== url.origin || isWalletServiceRequest(url.href, reservedPorts)) deny('Only the current HTTPS dApp document may use the wallet.');
    if (state.frame && state.frame !== frame) deny('The dApp frame changed.');
    if (state.origin && state.origin !== url.origin) deny('The dApp origin changed.');
    state.frame = frame; state.origin = url.origin;
    return { state, frame, epoch: state.epoch, origin: url.origin, url: frameUrl, launchId };
  }
  function current(snapshot) {
    try { const check = authority({ sender: snapshot.state.contents, senderFrame: snapshot.frame });
      return check.state === snapshot.state && check.epoch === snapshot.epoch && check.origin === snapshot.origin && snapshot.launchId === launchId;
    } catch { return false; }
  }
  async function enabled(snapshot) {
    if (!await isInstalled?.()) { reset('Agent Wallet is not installed or its verification failed.'); deny('Agent Wallet is not installed.'); }
    if (!current(snapshot)) deny('The dApp document changed.');
  }
  async function bootstrap(event) {
    const snapshot = authority(event); await enabled(snapshot);
    snapshot.state.token ||= randomBytes(32).toString('hex');
    return { epoch: snapshot.epoch, documentToken: snapshot.state.token };
  }
  async function request(event, input) {
    const snapshot = authority(event); await enabled(snapshot);
    const packet = boundedWalletJson(input);
    if (!object(packet) || !hasOnly(packet, ['epoch', 'documentToken', 'clientRequestId', 'chainFamily', 'method', 'params']) ||
        packet.epoch !== snapshot.epoch || !snapshot.state.token || packet.documentToken !== snapshot.state.token ||
        typeof packet.clientRequestId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(packet.clientRequestId)) deny('Invalid document capability or request identity.');
    if (snapshot.state.seen.has(packet.clientRequestId)) deny('Replayed wallet request.');
    if (snapshot.state.seen.size >= 512 || active.size >= 32) deny('Too many wallet requests; reload the document.');
    snapshot.state.seen.add(packet.clientRequestId);
    const rpc = validateWalletRpc({ chainFamily: packet.chainFamily, method: packet.method, params: packet.params });
    const connected = snapshot.state.connected.has(rpc.chainFamily);
    if (rpc.kind === 'disconnect') {
      snapshot.state.connected.delete(rpc.chainFamily);
      for (const entry of active.values()) if (entry.state === snapshot.state && entry.chainFamily === rpc.chainFamily) {
        closed(entry); entry.controller.abort(); entry.cancel(new WalletDappError(4100, 'The dApp disconnected.'));
      }
      return null;
    }
    if (rpc.kind === 'passive' && !connected) return rpc.method === 'isEnabled' ? false : [];
    if (['read', 'sign'].includes(rpc.kind) && !connected) deny('Connect this dApp document before using the wallet.');
    const trust = dappTrust(snapshot.url), requestId = randomUUID();
    const base = { requestId, launchId, documentId: `${snapshot.state.contents.id}:${snapshot.epoch}`, epoch: snapshot.epoch,
      origin: snapshot.origin, trusted: trust.trusted, chainFamily: rpc.chainFamily, method: rpc.method, params: freezeJson(rpc.params) };
    const digest = createHash('sha256').update(JSON.stringify(base)).digest('hex');
    const entry = { id: requestId, state: snapshot.state, chainFamily: rpc.chainFamily, digest, controller: new AbortController(), expiresAt: now() + approvalMs };
    const cancelled = new Promise((_resolve, reject) => { entry.cancel = reject; });
    // Cancellation can occur before Promise.race installs handlers.
    void cancelled.catch(() => {});
    active.set(requestId, entry);
    let timer;
    try {
      let approvedByOwner = false;
      if (!trust.trusted && ['connect', 'sign'].includes(rpc.kind)) {
        const decision = new Promise(resolve => { entry.decide = resolve; });
        pending.set(requestId, entry);
        timer = setTimeout(() => { closed(entry); entry.controller.abort(); entry.cancel(new WalletDappError(4001, 'Owner approval expired.')); }, approvalMs);
        timer.unref?.();
        onApproval(Object.freeze({ requestId, digest, origin: snapshot.origin, chainFamily: rpc.chainFamily, method: rpc.method,
          kind: rpc.kind, expiresAt: entry.expiresAt, summary: summarizeWalletRequest(rpc), reason: trust.reason }));
        const allowed = await Promise.race([decision, cancelled]);
        if (!allowed) throw new WalletDappError(4001, 'The owner rejected this wallet request.');
        approvedByOwner = true;
      }
      if (!current(snapshot)) deny('The dApp document changed.');
      await enabled(snapshot);
      if (['read', 'sign'].includes(rpc.kind) && !snapshot.state.connected.has(rpc.chainFamily)) deny('The dApp connection was revoked.');
      const result = await Promise.race([adapter(Object.freeze({ ...base, digest, approvedByOwner }),
        { signal: entry.controller.signal, isCurrent: () => active.get(requestId) === entry && !entry.controller.signal.aborted && current(snapshot) &&
          (!['read', 'sign'].includes(rpc.kind) || snapshot.state.connected.has(rpc.chainFamily)) }), cancelled]);
      if (!current(snapshot)) deny('The dApp document changed before the response.');
      const clean = boundedWalletJson(result);
      if (rpc.kind === 'connect' && rpc.method !== 'wallet_switchEthereumChain') {
        const valid = rpc.chainFamily === 'evm' ? Array.isArray(clean) && clean.length > 0 && (rpc.method === 'wallet_requestPermissions'
          ? clean.every(permission => object(permission) && permission.parentCapability === 'eth_accounts' && (!permission.caveats || Array.isArray(permission.caveats))) : clean.every(address))
          : rpc.chainFamily === 'cardano' ? clean === true
            : validSolanaConnection(clean);
        if (!valid) throw new WalletDappError(-32603, 'Invalid wallet connection response.');
        snapshot.state.connected.add(rpc.chainFamily);
      }
      return clean;
    } finally { clearTimeout(timer); closed(entry); active.delete(requestId); }
  }
  function decide({ requestId, digest, allow }) {
    const entry = pending.get(requestId);
    if (!entry || typeof allow !== 'boolean' || digest !== entry.digest || now() >= entry.expiresAt) deny('That owner request is no longer pending.');
    closed(entry); entry.decide(allow);
    return { ok: true };
  }
  function serviceChanged(url = '') {
    if (url) { const parsed = new URL(url); if (parsed.hostname !== '127.0.0.1' || parsed.protocol !== 'http:') deny('Invalid wallet service address.'); reservedPorts.add(parsed.port || '80'); }
    reset();
  }
  return { register, bootstrap, request, decide, reset, serviceChanged, reservedPorts,
    hasPending: () => pending.size > 0, pendingCards: () => [...pending.values()].map(entry => ({ requestId: entry.id, digest: entry.digest })),
    close() { reset('Nebula closed.'); views.clear(); } };
}

export function summarizeWalletRequest({ chainFamily, method, params, kind }) {
  if (method === 'wallet_switchEthereumChain') return `Switch this dApp document to EVM chain ${params[0].chainId}.`;
  if (kind === 'connect') return 'Connect this site to the separate agent wallet for this document.';
  if (chainFamily === 'evm' && ['eth_sendTransaction', 'eth_signTransaction'].includes(method)) {
    const tx = params[0]; return `Transaction to ${tx.to}. Value: ${tx.value || '0x0'} (raw native units). Data: ${Math.max(0, ((tx.data || '0x').length - 2) / 2)} bytes. Wallet-side decoding and exact approvals remain required.`;
  }
  if (method === 'eth_signTypedData_v4') { let typed = params[1]; try { if (typeof typed === 'string') typed = JSON.parse(typed); } catch {} return `Typed-data signature: ${String(typed?.primaryType || 'unknown').slice(0, 80)}. Spending permits remain refused by the wallet service.`; }
  if (method === 'personal_sign') return `Sign a message for ${params[1]} (${(params[0].length - 2) / 2} bytes).`;
  if (chainFamily === 'solana') return `Solana ${method}: ${params[0]?.message?.length ?? params[0]?.transaction?.length ?? 0} bytes. No batch signatures.`;
  return `Cardano ${method}: review this one request. The wallet service must decode it before signing or broadcasting.`;
}

export async function walletIpcEnvelope(operation) {
  try { return { ok: true, result: await operation() }; }
  catch (error) { return { ok: false, error: { code: Number.isInteger(error?.code) ? error.code : -32603,
    message: error instanceof WalletDappError ? error.message : 'Agent Wallet request failed.' } }; }
}
