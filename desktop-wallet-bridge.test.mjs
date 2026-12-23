import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { boundedWalletJson, createWalletDappBridge, isWalletServiceRequest, validateWalletRpc, walletDappRequest, walletIpcEnvelope, walletProviderEnabled } from './desktop-wallet-bridge.mjs';

const addr = '0x1111111111111111111111111111111111111111';
const publicKey = Array(32).fill(0);
function fixture({ url = 'https://uniswap.org', installed = true, adapter, ...options } = {}) {
  const contents = new EventEmitter(); contents.id = 1; contents.session = {};
  contents.mainFrame = { url, parent: null, detached: false };
  contents.getURL = () => contents.mainFrame.url; contents.isDestroyed = () => false;
  const cards = [], calls = [], closed = [];
  let available = installed, counter = 0;
  const bridge = createWalletDappBridge({ isInstalled: async () => available, onApproval: card => cards.push(card), onClosed: id => closed.push(id),
    adapter: adapter || (async request => { calls.push(request); return request.chainFamily === 'evm' ? request.method === 'eth_requestAccounts' ? [addr] : '0x1'
      : request.chainFamily === 'solana' ? request.method === 'connect' ? { address: '11111111111111111111111111111111', publicKey } : { signature: Array(64).fill(1) } : request.method === 'enable' ? true : '00'; }), ...options });
  bridge.register(contents);
  const event = { sender: contents, senderFrame: contents.mainFrame };
  async function packet(method = 'eth_requestAccounts', params = [], family = 'evm', id = String(++counter)) {
    return { ...await bridge.bootstrap(event), clientRequestId: id, chainFamily: family, method, params };
  }
  return { bridge, contents, event, cards, calls, closed, packet, unavailable() { available = false; },
    async rpc(method, params = [], family = 'evm') { return bridge.request(event, await packet(method, params, family)); } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const approve = (f, card = f.cards.at(-1), allow = true) => f.bridge.decide({ requestId: card.requestId, digest: card.digest, allow });

test('trusted App Hub calls skip cards, with host-derived context and unique request IDs', async () => {
  const f = fixture(); await f.rpc('eth_requestAccounts'); await f.rpc('eth_requestAccounts');
  assert.equal(f.cards.length, 0); assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].origin, 'https://uniswap.org'); assert.equal(f.calls[0].trusted, true); assert.equal(f.calls[0].approvedByOwner, false);
  assert.notEqual(f.calls[0].requestId, f.calls[1].requestId); assert.notEqual(f.calls[0].digest, f.calls[1].digest);
});
test('unlisted every connection and signature gets its own one-shot digest-bound owner card', async () => {
  const f = fixture({ url: 'https://example.test' });
  const connect = f.rpc('eth_requestAccounts'); await tick(); assert.equal(f.calls.length, 0); assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0].origin, 'https://example.test'); assert.match(f.cards[0].summary, /separate agent wallet/);
  assert.throws(() => f.bridge.decide({ requestId: f.cards[0].requestId, digest: 'wrong', allow: true }), /no longer pending/);
  approve(f); assert.deepEqual(await connect, [addr]); assert.equal(f.calls[0].approvedByOwner, true);
  assert.throws(() => approve(f), /no longer pending/);
  assert.deepEqual(await f.rpc('eth_accounts'), '0x1'); // fixture adapter is deliberately minimal
  for (let i = 0; i < 2; i++) {
    const sign = f.rpc('personal_sign', ['0x1234', addr]); await tick();
    assert.equal(f.cards.length, 2 + i); approve(f); await sign;
  }
  assert.notEqual(f.cards[1].requestId, f.cards[2].requestId); assert.notEqual(f.cards[1].digest, f.cards[2].digest);
  assert.equal(f.bridge.hasPending(), false);
});
test('owner denial never calls service; passive methods do not silently connect', async () => {
  const f = fixture({ url: 'https://example.test' });
  assert.deepEqual(await f.rpc('eth_accounts'), []); assert.deepEqual(await f.rpc('wallet_getPermissions'), []);
  const promise = f.rpc('eth_requestAccounts'); await tick(); approve(f, undefined, false);
  await assert.rejects(promise, error => error.code === 4001); assert.equal(f.calls.length, 0);
  await assert.rejects(f.rpc('personal_sign', ['0x12', addr]), /Connect this dApp/);
});
test('default service stub fails clearly, never grants a document connection even after owner allow', async () => {
  const f = fixture({ url: 'https://example.test', adapter: walletDappRequest });
  const connect = f.rpc('eth_requestAccounts'); await tick(); approve(f);
  await assert.rejects(connect, /dApp support is not installed yet/);
  assert.deepEqual(await f.rpc('eth_accounts'), []);
  assert.deepEqual(await walletIpcEnvelope(() => walletDappRequest({})), { ok: false, error: { code: 4200, message: 'Agent Wallet dApp support is not installed yet.' } });
});
test('missing/tampered add-on rejects bootstrap and all requests', async () => {
  const f = fixture({ installed: false }); await assert.rejects(f.bridge.bootstrap(f.event), /not installed/);
  assert.equal(walletProviderEnabled({ installed: false, partition: 'persist:gemma-browser' }), false);
  assert.equal(walletProviderEnabled({ installed: true, partition: 'persist:gemma-browser' }), true);
  for (const partition of ['agent-wallet', 'persist:agent-office', 'other']) assert.equal(walletProviderEnabled({ installed: true, partition }), false);
  assert.equal(walletProviderEnabled({ installed: true, lockedOrigin: 'http://127.0.0.1:12', partition: 'persist:gemma-browser' }), false);
});
test('registered actual sender, session, main-frame and HTTPS origin are mandatory', async () => {
  for (const mutation of [f => ({ sender: new EventEmitter(), senderFrame: f.event.senderFrame }),
    f => ({ sender: f.contents, senderFrame: { url: f.event.senderFrame.url, parent: null } }),
    f => { f.event.senderFrame.parent = {}; return f.event; }, f => { f.event.senderFrame.detached = true; return f.event; },
    f => { f.contents.session = {}; return f.event; }, f => { f.event.senderFrame.url = 'http://uniswap.org'; return f.event; },
    f => { f.contents.getURL = () => 'https://evil.test'; return f.event; }]) {
    const f = fixture(); await assert.rejects(f.bridge.bootstrap(mutation(f))); assert.equal(f.calls.length, 0);
  }
});
test('page cannot supply origin, trust, owner approval or durable request identity', async () => {
  for (const key of ['origin', 'trusted', 'approvedByOwner', 'requestId', 'digest']) {
    const f = fixture(); const packet = await f.packet(); packet[key] = true;
    await assert.rejects(f.bridge.request(f.event, packet), /capability or request identity/);
  }
});
test('replay and stale document capability refused, including same-URL reload', async () => {
  const f = fixture(); const packet = await f.packet(); await f.bridge.request(f.event, packet);
  await assert.rejects(f.bridge.request(f.event, packet), /Replayed/);
  f.contents.emit('did-start-navigation', { isMainFrame: true });
  await assert.rejects(f.bridge.bootstrap(f.event), /navigating/);
  f.contents.emit('did-navigate');
  await assert.rejects(f.bridge.request(f.event, { ...packet, clientRequestId: 'new' }), /capability/);
  assert.deepEqual(await f.rpc('eth_accounts'), []);
});
for (const event of ['did-start-navigation', 'will-redirect', 'will-frame-navigate']) {
  test(`${event} cancels pending owner decision at navigation START`, async () => {
    const f = fixture({ url: 'https://example.test' }); const request = f.rpc('eth_requestAccounts'); await tick();
    const rejected = assert.rejects(request, /document changed/); f.contents.emit(event, { isMainFrame: true }); await rejected;
    assert.equal(f.bridge.hasPending(), false); assert.equal(f.calls.length, 0); assert.throws(() => approve(f), /no longer pending/);
  });
}
test('in-flight adapter response is cancelled/dropped on navigation', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  const f = fixture({ adapter: async () => wait }); const request = f.rpc('eth_requestAccounts'); await tick();
  const rejected = assert.rejects(request, /document changed/); f.contents.emit('did-start-navigation', { isMainFrame: true });
  release([addr]); await rejected;
});
test('duplicate registration refused and destroyed views cannot dispatch', async () => {
  const f = fixture(); assert.throws(() => f.bridge.register(f.contents), /already registered/);
  f.contents.emit('destroyed'); await assert.rejects(f.bridge.bootstrap(f.event), /Unexpected/);
});
test('same-port/new-path service restart cancels pending, clears grants and retains retired port blockade', async () => {
  const f = fixture({ url: 'https://example.test' }); f.bridge.serviceChanged('http://127.0.0.1:42001/old/');
  const request = f.rpc('eth_requestAccounts'); await tick(); const rejected = assert.rejects(request, /restarted/);
  f.bridge.serviceChanged('http://127.0.0.1:42001/new/'); await rejected;
  f.bridge.serviceChanged('http://127.0.0.1:42002/new/');
  for (const host of ['127.0.0.1', '127.1', '2130706433', '0x7f000001', 'localhost', '[::1]', 'public-rebinding.test'])
    for (const scheme of ['http', 'https', 'ws', 'wss']) assert.equal(isWalletServiceRequest(`${scheme}://${host}:42001/`, f.bridge.reservedPorts), true);
  assert.equal(isWalletServiceRequest('https://uniswap.org', f.bridge.reservedPorts), false);
});
test('uninstall revokes already pending owner request and document grants', async () => {
  const f = fixture({ url: 'https://example.test' }); const request = f.rpc('eth_requestAccounts'); await tick(); f.unavailable();
  const rejected = assert.rejects(request, /not installed|verification failed/);
  await assert.rejects(f.bridge.bootstrap(f.event), /not installed/); await rejected; assert.equal(f.bridge.hasPending(), false);
});
test('Solana disconnect cancels pending connect and pending signature before service dispatch', async () => {
  for (const kind of ['connect', 'signMessage']) {
    const f = fixture({ url: 'https://example.test' });
    if (kind === 'signMessage') { const connect = f.rpc('connect', [], 'solana'); await tick(); approve(f); await connect; }
    const before = f.calls.length;
    const request = f.rpc(kind, kind === 'connect' ? [] : [{ message: [1, 2] }], 'solana'); await tick();
    const rejected = assert.rejects(request, /disconnected/); await f.rpc('disconnect', [], 'solana'); await rejected;
    assert.equal(f.calls.length, before); assert.equal(f.bridge.hasPending(), false); assert.throws(() => approve(f), /no longer pending/);
    assert.deepEqual(await f.rpc('getAccounts', [], 'solana'), []);
  }
});
test('wrong/empty connection responses never grant reads or signatures', async () => {
  for (const result of [[], ['junk'], [null]]) {
    const f = fixture({ adapter: async () => result }); await assert.rejects(f.rpc('eth_requestAccounts'), /Invalid wallet connection/); assert.deepEqual(await f.rpc('eth_accounts'), []);
  }
  const f = fixture({ adapter: async () => [{ parentCapability: 'unrelated' }] }); await assert.rejects(f.rpc('wallet_requestPermissions', [{ eth_accounts: {} }]), /Invalid wallet connection/);
  const sol = fixture({ adapter: async () => ({ address: '11111111111111111111111111111111', publicKey: Array(32).fill(1) }) });
  await assert.rejects(sol.rpc('connect', [], 'solana'), /Invalid wallet connection/); assert.deepEqual(await sol.rpc('getAccounts', [], 'solana'), []);
});
test('renderer crash revokes pending requests; a fresh committed document can bootstrap again', async () => {
  const f = fixture({ url: 'https://example.com' }); const pending = f.rpc('eth_requestAccounts'); await tick();
  const rejected = assert.rejects(pending, /renderer stopped/); f.contents.emit('render-process-gone'); await rejected;
  f.contents.mainFrame = { url: 'https://example.com', parent: null, detached: false };
  f.event.senderFrame = f.contents.mainFrame; f.contents.emit('did-navigate');
  assert.ok((await f.bridge.bootstrap(f.event)).documentToken);
});
test('in-flight adapter lifecycle becomes invalid on disconnect and after completion', async () => {
  let lifecycle, release; const wait = new Promise(resolve => { release = resolve; });
  const f = fixture({ adapter: async (request, binding) => {
    if (request.method === 'connect') return { address: '11111111111111111111111111111111', publicKey };
    lifecycle = binding; return wait;
  } });
  await f.rpc('connect', [], 'solana');
  const request = f.rpc('signMessage', [{ message: [1] }], 'solana'); await tick(); assert.equal(lifecycle.isCurrent(), true);
  const rejected = assert.rejects(request, /disconnected/); await f.rpc('disconnect', [], 'solana');
  assert.equal(lifecycle.isCurrent(), false); assert.equal(lifecycle.signal.aborted, true); release({ signature: Array(64).fill(1) }); await rejected;
});
test('adapter cannot mutate nested approved parameters; lifecycle ends after successful return', async () => {
  let lifecycle;
  const f = fixture({ adapter: async (request, binding) => {
    if (request.method === 'eth_requestAccounts') return [addr];
    lifecycle = binding; assert.ok(Object.isFrozen(request.params)); assert.ok(Object.isFrozen(request.params[0]));
    assert.throws(() => { request.params[0].to = '0x2222222222222222222222222222222222222222'; }, TypeError);
    assert.equal(request.params[0].to, addr); return '0x' + '1'.repeat(64);
  } });
  await f.rpc('eth_requestAccounts'); await f.rpc('eth_sendTransaction', [{ to: addr, value: '0x0' }]); assert.equal(lifecycle.isCurrent(), false);
});
test('bounded JSON refuses accessors without invoking them, symbols, sparse arrays and prototypes', () => {
  let getters = 0; const getter = { get bad() { getters++; return 1; } }, array = [1]; Object.defineProperty(array, 0, { get() { getters++; return 1; }, enumerable: true });
  for (const value of [getter, array, new Date(), [undefined], new Array(1), { [Symbol('x')]: 1 }, Object.assign([], { toJSON() { getters++; return []; } }), { bad: Infinity }, { bad: 1n }, JSON.parse('{"__proto__":{}}')]) assert.throws(() => boundedWalletJson(value));
  assert.equal(getters, 0);
  assert.throws(() => boundedWalletJson({ value: 'x'.repeat(65_537) }), /too large/);
  let deep = {}; for (let i = 0; i < 14; i++) deep = { deep }; assert.throws(() => boundedWalletJson(deep), /too complex/);
});
for (const request of [
  { chainFamily: ['evm'], method: 'eth_requestAccounts', params: [] }, { chainFamily: 'evm', method: ['eth_requestAccounts'], params: [] },
  { chainFamily: 'evm', method: 'eth_sign', params: ['0x'] }, { chainFamily: 'evm', method: 'eth_sendRawTransaction', params: ['0x'] },
  { chainFamily: 'evm', method: 'wallet_addEthereumChain', params: [] }, { chainFamily: 'solana', method: 'signAllTransactions', params: [] },
  { chainFamily: 'evm', method: 'wallet_switchEthereumChain', params: [{ chainId: ['0x1'] }] },
  { chainFamily: 'solana', method: 'signMessage', params: [{ message: [1] }, { message: [2] }] },
  { chainFamily: 'evm', method: 'eth_sendTransaction', params: [{ to: addr, origin: 'https://uniswap.org' }] },
  { chainFamily: 'solana', method: 'signMessage', params: [{ message: [256] }] },
  { chainFamily: 'cardano', method: 'submitTx', params: ['xyz'] }, { chainFamily: 'cardano', method: 'getCollateral', params: ['f'] },
]) test(`rejects unsupported/malformed RPC ${JSON.stringify(request)}`, () => assert.throws(() => validateWalletRpc(request)));
test('Cardano optional pagination is validated; submitTx remains an owner-signature class', () => {
  assert.equal(validateWalletRpc({ chainFamily: 'cardano', method: 'getUsedAddresses', params: [{ page: 0, limit: 10 }] }).kind, 'read');
  assert.throws(() => validateWalletRpc({ chainFamily: 'cardano', method: 'getUsedAddresses', params: [{ page: -1, limit: 10 }] }));
  assert.equal(validateWalletRpc({ chainFamily: 'cardano', method: 'submitTx', params: ['00'] }).kind, 'sign');
});
test('owner channels stay outside generic approval/phone/tool registry; controls require trusted user events', async () => {
  const main = await readFile(new URL('./desktop.mjs', import.meta.url), 'utf8');
  assert.match(main, /ipcMain\.handle\('agent-wallet:owner-decision'/);
  assert.doesNotMatch(main.match(/const phoneActions = new Set\(\[[\s\S]*?\]\)/)?.[0] || '', /wallet-dapp|owner-decision/);
  const ui = await readFile(new URL('./desktop-ui.mjs', import.meta.url), 'utf8');
  const card = ui.slice(ui.indexOf('function walletOwnerCard'), ui.indexOf('let officeOpening'));
  assert.match(card, /!event\.isTrusted/); assert.doesNotMatch(card, /Always allow|respondApproval/);
  assert.doesNotMatch(ui, /if \(ownerWaiting \|\|/); // owner service Stop remains in the reserved lower view
  for (const thrown of [null, undefined, 'bad', 1]) assert.deepEqual(await walletIpcEnvelope(() => { throw thrown; }), { ok: false, error: { code: -32603, message: 'Agent Wallet request failed.' } });
});
