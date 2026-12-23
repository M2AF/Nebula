import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const preload = await readFile(new URL('./desktop-wallet-preload.cjs', import.meta.url), 'utf8');
const token = 'a'.repeat(48);
const publicKey = Array(32).fill(0);
const address = '1'.repeat(32);
const evmAddress = '0x' + '12'.repeat(20);
const clean = value => JSON.parse(JSON.stringify(value));
const ok = result => ({ ok: true, result });

function harness({ frame = true, flag = true, url = 'https://app.uniswap.org/', execute = true, response = () => ({
  ok: false, error: { code: 4200, message: 'Agent Wallet dApp support is not installed yet.' },
}), existingEthereum } = {}) {
  const listeners = new Map();
  const main = vm.createContext({ Uint8Array, console });
  main.window = main;
  main.addEventListener = (name, fn) => {
    const items = listeners.get(name) || new Set(); items.add(fn); listeners.set(name, items);
  };
  main.dispatchEvent = event => { for (const fn of listeners.get(event.type) || []) fn(event); return true; };
  main.CustomEvent = class { constructor(type, options = {}) { this.type = type; this.detail = options.detail; } };
  let earlyWallet;
  main.addEventListener('wallet-standard:register-wallet', event => event.detail({ register(value) { earlyWallet = value; } }));
  if (existingEthereum) main.ethereum = existingEthereum;
  const calls = [];
  const exposures = [];
  const push = new Map();
  let epoch = 1;
  let requireCount = 0;
  let installCount = 0;
  const electron = {
    contextBridge: {
      exposeInMainWorld(name, api) { exposures.push(name); main[name] = api; },
      ...(execute ? { executeInMainWorld({ func }) { installCount++; return vm.runInContext('(' + func.toString() + ')()', main); } } : {}),
    },
    ipcRenderer: {
      async invoke(channel, payload) {
        calls.push({ channel, payload });
        if (channel === 'agent-wallet:dapp-bootstrap') return ok({ epoch, documentToken: token });
        assert.equal(channel, 'agent-wallet:dapp-request', 'transport has no arbitrary channel');
        return response(payload);
      },
      on(channel, fn) { assert.equal(channel, 'agent-wallet:dapp-event'); push.set(channel, fn); },
    },
  };
  vm.runInNewContext(preload, {
    process: { isMainFrame: frame, argv: flag ? ['electron', '--nebula-agent-wallet'] : ['electron'] },
    location: { href: url }, URL, console,
    require(name) { requireCount++; assert.equal(name, 'electron'); return electron; },
  });
  const wallet = () => {
    let registered;
    main.dispatchEvent(new main.CustomEvent('wallet-standard:app-ready', { detail: { register(value) { registered = value; } } }));
    return registered;
  };
  return { main, calls, exposures, wallet, earlyWallet, requireCount, installCount, electron,
    setEpoch(value) { epoch = value; },
    push(event) { push.get('agent-wallet:dapp-event')?.({ sender: 'privileged-electron-event' }, event); },
  };
}

for (const [name, options] of [
  ['no installed-add-on flag', { flag: false }], ['subframe', { frame: false }],
  ['HTTP', { url: 'http://uniswap.org/' }], ['file', { url: 'file:///C:/secret' }],
  ['about:blank', { url: 'about:blank' }], ['data URL', { url: 'data:text/html,hello' }],
  ['unsupported synchronous runtime', { execute: false }],
]) test('provider exposes nothing for ' + name, () => {
  const h = harness(options);
  assert.deepEqual(h.exposures, []);
  assert.equal(h.main.ethereum, undefined); assert.equal(h.main.cardano, undefined);
  assert.equal(h.wallet(), undefined); assert.equal(h.calls.length, 0);
});

test('providers are discoverable synchronously before bootstrap and never impersonate another wallet', () => {
  const h = harness();
  assert.equal(h.installCount, 1);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.exposures, ['__nebulaAgentWallet']);
  assert.deepEqual(Object.keys(h.main.__nebulaAgentWallet).sort(), ['onEvent', 'request']);
  assert.equal(h.main.ethereum.isNebulaAgentWallet, true);
  assert.equal(h.main.ethereum.isMetaMask, undefined);
  assert.equal(h.main.ethereum.selectedAddress, null);
  assert.equal(h.main.ethereum.isConnected(), false);
  let announcement;
  h.main.addEventListener('eip6963:announceProvider', event => { announcement = event.detail; });
  h.main.dispatchEvent(new h.main.CustomEvent('eip6963:requestProvider'));
  assert.equal(announcement.provider, h.main.ethereum);
  assert.equal(announcement.info.name, 'Nebula Agent Wallet');
  assert.equal(announcement.info.rdns, 'org.nebula.agentwallet');
  assert.match(announcement.info.uuid, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.match(announcement.info.icon, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/);
  const encodedIcon = announcement.info.icon.split(',')[1];
  const svg = Buffer.from(encodedIcon, 'base64').toString('utf8');
  assert.equal(Buffer.from(svg, 'utf8').toString('base64'), encodedIcon);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64"><rect [^<>]+\/><path [^<>]+\/><\/svg>$/);
  assert.ok(Object.isFrozen(announcement)); assert.ok(Object.isFrozen(announcement.info));
  assert.equal(h.wallet().name, 'Nebula Agent Wallet');
  assert.equal(h.wallet().icon, announcement.info.icon, 'Wallet Standard uses the base64 WalletIcon too');
  assert.equal(h.earlyWallet, h.wallet(), 'an already-listening app registers synchronously too');
  assert.deepEqual(clean(h.wallet().chains), ['solana:mainnet']);
  assert.equal(h.main.cardano.nebulaAgent.apiVersion, '1');
  assert.equal(h.main.cardano.vespr, undefined); assert.equal(h.main.cardano.magicmoney, undefined);
  assert.equal(h.main.unisat, undefined); assert.equal(h.main.injectedWeb3, undefined);
});

test('EIP-6963 still announces when another wallet owns window.ethereum', () => {
  const other = Object.freeze({ owner: 'existing wallet' });
  const h = harness({ existingEthereum: other });
  assert.equal(h.main.ethereum, other);
  let own;
  h.main.addEventListener('eip6963:announceProvider', event => { own = event.detail.provider; });
  h.main.dispatchEvent(new h.main.CustomEvent('eip6963:requestProvider'));
  assert.equal(own.isNebulaAgentWallet, true); assert.notEqual(own, other);
});

test('fixed IPC schema binds fresh bootstrap on every request and monotonically increasing correlation IDs', async () => {
  const h = harness({ response: input => ok(input.method === 'eth_accounts' ? [] : '0x1') });
  await h.main.ethereum.request({ method: 'eth_chainId' });
  h.setEpoch(2);
  await h.main.ethereum.request({ method: 'eth_accounts', params: [] });
  assert.deepEqual(h.calls.map(call => call.channel), ['agent-wallet:dapp-bootstrap', 'agent-wallet:dapp-request', 'agent-wallet:dapp-bootstrap', 'agent-wallet:dapp-request']);
  const requests = h.calls.filter(call => call.payload).map(call => clean(call.payload));
  assert.deepEqual(Object.keys(requests[0]).sort(), ['chainFamily', 'clientRequestId', 'documentToken', 'epoch', 'method', 'params']);
  assert.deepEqual(requests.map(request => request.epoch), [1, 2]);
  assert.deepEqual(requests.map(request => request.clientRequestId), ['1', '2']);
  assert.equal(requests[0].documentToken, token); assert.equal(requests[0].chainFamily, 'evm');
  assert.deepEqual(requests[0].params, []);
});

test('unsupported signing channels and malformed EVM requests never reach IPC', async () => {
  const h = harness();
  for (const method of ['eth_sign', 'eth_sendRawTransaction', 'wallet_addEthereumChain', 'workspace:terminal', '__proto__']) {
    await assert.rejects(h.main.ethereum.request({ method, params: [] }), error => error.code === 4200);
  }
  for (const input of [null, [], {}, { method: 'eth_accounts', params: {} }, { method: 'eth_accounts', origin: 'https://uniswap.org' }]) {
    await assert.rejects(h.main.ethereum.request(input), error => error.code === -32602);
  }
  assert.equal(h.calls.length, 0);
});

test('bridge refuses non-JSON, accessors, prototype keys, sparse and oversized/deep data before IPC', async () => {
  const h = harness();
  const bridge = h.main.__nebulaAgentWallet;
  const getter = {}; Object.defineProperty(getter, 'value', { get() { throw Error('must not execute'); }, enumerable: true });
  const hidden = {}; Object.defineProperty(hidden, 'secret', { value: 'not JSON' });
  const symbolic = { [Symbol('hidden')]: 'not JSON' };
  let deep = {}; for (let count = 0; count < 14; count++) deep = { deeper: deep };
  const cyclic = {}; cyclic.self = cyclic;
  const inputs = [[undefined], [1n], [NaN], [Infinity], [() => {}], [new Date()], [getter], [hidden], [symbolic],
    [JSON.parse('{"__proto__":{"spent":true}}')], [deep], [cyclic], [Array(3)], ['x'.repeat(65537)], Array(9).fill(null)];
  for (const params of inputs) {
    const result = await bridge.request('evm', 'eth_call', params);
    assert.equal(result.ok, false); assert.equal(result.error.code, -32602);
  }
  assert.equal(h.calls.length, 0);
  assert.equal((await bridge.request({}, 'eth_accounts', [])).ok, false);
});

test('service stub and user-denied errors retain codes; no provider fabricates an account', async () => {
  const h = harness();
  await assert.rejects(h.main.ethereum.request({ method: 'eth_requestAccounts' }), error => error.code === 4200 && /not installed yet/.test(error.message));
  await assert.rejects(h.wallet().features['standard:connect'].connect(), error => error.code === 4200);
  await assert.rejects(h.main.cardano.nebulaAgent.enable(), error => error.code === -3 && /not installed yet/.test(error.info));
  assert.equal(h.main.ethereum.selectedAddress, null); assert.deepEqual(clean(h.wallet().accounts), []);
  const denied = harness({ response: () => ({ ok: false, error: { code: 4001, message: 'Owner denied this request.' } }) });
  await assert.rejects(denied.main.ethereum.request({ method: 'eth_requestAccounts' }), error => error.code === 4001);
});

test('bootstrap refusal or malformed document token never sends a wallet RPC', async () => {
  for (const boot of [{ ok: false, error: { code: 4100, message: 'Not installed.' } }, ok({ epoch: 1, documentToken: 'short' })]) {
    const h = harness();
    h.electron.ipcRenderer.invoke = async channel => { h.calls.push({ channel }); return boot; };
    await assert.rejects(h.main.ethereum.request({ method: 'eth_accounts' }));
    assert.deepEqual(h.calls.map(call => call.channel), ['agent-wallet:dapp-bootstrap']);
  }
});

test('push relay drops stale epochs and never exposes Electron event objects', async () => {
  const h = harness({ response: () => ok([]) });
  await h.main.ethereum.request({ method: 'eth_accounts' });
  let received;
  const unsubscribe = h.main.__nebulaAgentWallet.onEvent(event => { received = event; });
  h.push({ epoch: 0, chainFamily: 'evm', event: 'accountsChanged', data: [evmAddress] });
  assert.equal(received, undefined);
  h.push({ epoch: 1, chainFamily: 'evm', event: 'accountsChanged', data: [evmAddress] });
  assert.deepEqual(clean(received), { chainFamily: 'evm', event: 'accountsChanged', data: [evmAddress] });
  assert.equal(received.sender, undefined); assert.equal(h.main.ethereum.selectedAddress, evmAddress);
  unsubscribe(); received = undefined;
  h.push({ epoch: 1, chainFamily: 'evm', event: 'accountsChanged', data: [] });
  assert.equal(received, undefined);
});

function solanaHarness(extra = () => undefined) {
  return harness({ response: input => {
    const custom = extra(input); if (custom !== undefined) return custom;
    if (input.method === 'connect') return ok({ address, publicKey });
    if (input.method === 'getAccounts') return ok([]);
    if (input.method === 'disconnect') return ok(null);
    if (input.method === 'signMessage' || input.method === 'signAndSendTransaction') return ok({ signature: Array(64).fill(7) });
    if (input.method === 'signTransaction') return ok({ signedTransaction: [2, 3, 4] });
    return ok(null);
  } });
}

test('Wallet Standard supports canonical early/late registration, mainnet accounts and byte-encoded signing results', async () => {
  const h = solanaHarness(); const wallet = h.wallet();
  assert.deepEqual(clean((await wallet.features['standard:connect'].connect({ silent: true })).accounts), []);
  const { accounts: [account] } = await wallet.features['standard:connect'].connect();
  assert.equal(account.address, address); assert.equal(account.publicKey.length, 32);
  let changes = 0;
  const unsubscribe = wallet.features['standard:events'].on('change', () => changes++);
  const message = new Uint8Array([1, 2, 255]);
  const [signed] = await wallet.features['solana:signMessage'].signMessage({ account, message });
  assert.deepEqual(Array.from(signed.signedMessage), [1, 2, 255]); assert.equal(signed.signature.length, 64);
  assert.equal(signed.signatureType, 'ed25519');
  const request = h.calls.at(-1).payload;
  assert.equal(request.method, 'signMessage'); assert.deepEqual(clean(request.params), [{ account: address, chain: 'solana:mainnet', message: [1, 2, 255] }]);
  const [transaction] = await wallet.features['solana:signTransaction'].signTransaction({ account, transaction: new Uint8Array([1]) });
  assert.deepEqual(Array.from(transaction.signedTransaction), [2, 3, 4]);
  const [broadcast] = await wallet.features['solana:signAndSendTransaction'].signAndSendTransaction({ account, chain: 'solana:mainnet', transaction: new Uint8Array([1]) });
  assert.equal(broadcast.signature.length, 64);
  await wallet.features['standard:disconnect'].disconnect();
  assert.equal(changes, 1); assert.deepEqual(clean(wallet.accounts), []); unsubscribe();
});

test('Solana rejects disconnected/mismatched accounts, unsupported chains, large transactions and batches locally', async () => {
  const h = solanaHarness(); const wallet = h.wallet(); const signer = wallet.features['solana:signTransaction'];
  await assert.rejects(signer.signTransaction({ account: { address }, transaction: new Uint8Array([1]) }), error => error.code === 4100);
  const { accounts: [account] } = await wallet.features['standard:connect'].connect();
  const before = h.calls.length;
  const input = { account, chain: 'solana:mainnet', transaction: new Uint8Array([1]) };
  for (const badInput of [{ ...input, chain: 'solana:devnet' }, { ...input, account: { address: 'other' } },
    { ...input, transaction: new Uint8Array(1233) }, { ...input, options: { skipPreflight: true } }]) {
    await assert.rejects(signer.signTransaction(badInput));
  }
  await assert.rejects(signer.signTransaction(input, input), error => error.code === 4200);
  assert.equal(h.calls.length, before);
});

test('Solana refuses malformed response bytes or inconsistent address/public-key pairs', async () => {
  const badAccount = solanaHarness(input => input.method === 'connect' ? ok({ address: 'bad', publicKey }) : undefined);
  await assert.rejects(badAccount.wallet().features['standard:connect'].connect());
  const badSignature = solanaHarness(input => input.method === 'signMessage' ? ok({ signature: [1, 256] }) : undefined);
  const wallet = badSignature.wallet(); const { accounts: [account] } = await wallet.features['standard:connect'].connect();
  await assert.rejects(wallet.features['solana:signMessage'].signMessage({ account, message: new Uint8Array([1]) }));
});

test('Cardano base CIP-30 calls use the fixed family/method contract and enable only after service permission', async () => {
  const h = harness({ response: input => ok(input.method === 'enable' ? true : input.method === 'isEnabled' ? false : 'response') });
  const provider = h.main.cardano.nebulaAgent;
  assert.equal(await provider.isEnabled(), false);
  const api = await provider.enable();
  await api.getNetworkId(); await api.getBalance(); await api.getUtxos('1864', { page: 0, limit: 2 });
  await api.getUsedAddresses({ page: 1, limit: 2 });
  await api.signTx('aabb', true); await api.signData('0011', '2233'); await api.submitTx('aabb');
  const requests = h.calls.filter(call => call.payload).map(call => clean(call.payload));
  assert.ok(requests.every(request => request.chainFamily === 'cardano'));
  assert.deepEqual(requests.find(request => request.method === 'getUtxos').params, ['1864', { page: 0, limit: 2 }]);
  assert.deepEqual(requests.find(request => request.method === 'getUsedAddresses').params, [{ page: 1, limit: 2 }]);
  assert.deepEqual(requests.find(request => request.method === 'signTx').params, ['aabb', true]);
  assert.deepEqual(requests.find(request => request.method === 'signData').params, ['0011', '2233']);
  await assert.rejects(provider.enable({ extensions: [{ cip: 95 }] }), error => error.code === -1 && typeof error.info === 'string');
  const denied = harness({ response: () => ok(false) });
  await assert.rejects(denied.main.cardano.nebulaAgent.enable(), error => error.code === -3 && /not granted/.test(error.info));
});

test('Cardano maps explicit owner rejection to method-specific CIP-30 code/info errors', async () => {
  const denied = () => ({ ok: false, error: { code: 4001, message: 'The owner rejected this request.' } });
  const initial = harness({ response: denied });
  await assert.rejects(initial.main.cardano.nebulaAgent.enable(), error => error.code === -3 && /owner rejected/.test(error.info));
  const h = harness({ response: input => input.method === 'enable' ? ok(true) : denied() });
  const api = await h.main.cardano.nebulaAgent.enable();
  await assert.rejects(api.signTx('aabb'), error => error.code === 2 && /owner rejected/.test(error.info));
  await assert.rejects(api.signData('0011', '2233'), error => error.code === 3 && /owner rejected/.test(error.info));
  await assert.rejects(api.submitTx('aabb'), error => error.code === 1 && /owner rejected/.test(error.info));
});

test('Cardano maps malformed/unavailable/internal transport failures to bounded APIError details', async () => {
  for (const [source, expected] of [[-32602, -1], [4100, -3], [4200, -3], [-32603, -2]]) {
    const h = harness({ response: input => input.method === 'enable' ? ok(true)
      : { ok: false, error: { code: source, message: 'Bounded diagnostic. ' + 'x'.repeat(1000) } } });
    const api = await h.main.cardano.nebulaAgent.enable();
    await assert.rejects(api.getBalance(), error => error.code === expected && error.info.length === 300 && error.message === error.info);
  }
});

test('successful EVM RPCs emit actual account and chain changes once without implicit extra calls', async () => {
  let exposed = [];
  let chainId = '0x1';
  const h = harness({ response: input => {
    if (input.method === 'eth_accounts' || input.method === 'eth_requestAccounts') return ok(exposed);
    if (input.method === 'eth_chainId') return ok(chainId);
    if (input.method === 'wallet_switchEthereumChain') { chainId = input.params[0].chainId; return ok(null); }
    return ok(null);
  } });
  const accountEvents = [], chainEvents = [];
  h.main.ethereum.on('accountsChanged', value => accountEvents.push(clean(value)));
  h.main.ethereum.on('chainChanged', value => chainEvents.push(value));
  await h.main.ethereum.request({ method: 'eth_accounts' });
  assert.deepEqual(accountEvents, []);
  exposed = [evmAddress];
  await h.main.ethereum.request({ method: 'eth_requestAccounts' });
  await h.main.ethereum.request({ method: 'eth_accounts' });
  assert.deepEqual(accountEvents, [[evmAddress]]);
  exposed = [];
  await h.main.ethereum.request({ method: 'eth_accounts' });
  assert.deepEqual(accountEvents, [[evmAddress], []]);
  await h.main.ethereum.request({ method: 'eth_chainId' });
  assert.deepEqual(chainEvents, [], 'the initial query only discovers the initial chain');
  const before = h.calls.length;
  await h.main.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x89' }] });
  await h.main.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x89' }] });
  assert.deepEqual(chainEvents, ['0x89']);
  assert.equal(h.calls.length, before + 4, 'each requested call makes one bootstrap and one RPC only');
  assert.equal(h.main.ethereum.chainId, '0x89'); assert.equal(h.main.ethereum.networkVersion, '137');
  h.push({ epoch: 1, chainFamily: 'evm', event: 'chainChanged', data: '0x89' });
  assert.deepEqual(chainEvents, ['0x89'], 'a later matching host event does not duplicate the RPC notification');
});

test('EVM chain connectivity is independent of account permissions and recovers on reconnect', async () => {
  const h = harness({ response: input => ok(input.method === 'eth_accounts' ? [] : '0x1') });
  const connectedEvents = [];
  h.main.ethereum.on('connect', value => connectedEvents.push(clean(value)));
  await h.main.ethereum.request({ method: 'eth_accounts' });
  assert.equal(h.main.ethereum.isConnected(), false, 'empty permission discovery is not a chain connection');
  h.push({ epoch: 1, chainFamily: 'evm', event: 'connect', data: { chainId: '0x1' } });
  assert.equal(h.main.ethereum.isConnected(), true);
  assert.equal(h.main.ethereum.chainId, '0x1');
  await h.main.ethereum.request({ method: 'eth_accounts' });
  assert.equal(h.main.ethereum.isConnected(), true, 'empty account permissions do not disconnect the chain');
  h.push({ epoch: 1, chainFamily: 'evm', event: 'disconnect', data: { code: 4900, message: 'Offline' } });
  assert.equal(h.main.ethereum.isConnected(), false);
  h.push({ epoch: 1, chainFamily: 'evm', event: 'connect', data: { chainId: '0x89' } });
  assert.equal(h.main.ethereum.isConnected(), true);
  assert.equal(h.main.ethereum.chainId, '0x89');
  assert.equal(h.main.ethereum.networkVersion, '137');
  h.push({ epoch: 1, chainFamily: 'evm', event: 'connect', data: { chainId: '0x89' } });
  assert.deepEqual(connectedEvents, [{ chainId: '0x1' }, { chainId: '0x89' }]);
  h.push({ epoch: 1, chainFamily: 'evm', event: 'disconnect', data: { code: 4900 } });
  await h.main.ethereum.request({ method: 'eth_chainId' });
  assert.equal(h.main.ethereum.isConnected(), true, 'a successful chain query also restores transport state');
  assert.deepEqual(connectedEvents.at(-1), { chainId: '0x1' });
});
