// Nebula's agent-wallet page bridge. Provider/discovery shapes adapted from
// Magic Money Wallet src/extension/provider-core.ts (snapshot e58e1f27).
// The owner's wallet transport, brands and keys are deliberately not copied.
// Only a host-registered HTTPS research main frame receives this preload flag.
(() => {
  if (!process.isMainFrame || !process.argv.includes('--nebula-agent-wallet')) return;
  try { if (new URL(location.href).protocol !== 'https:') return; } catch { return; }
  const { contextBridge, ipcRenderer } = require('electron');
  // Electron 45 provides synchronous main-world execution. Fail closed on an
  // older runtime instead of racing a script-tag or asynchronous injection.
  if (typeof contextBridge.executeInMainWorld !== 'function') return;

  const methods = {
    evm: new Set(['eth_requestAccounts', 'eth_accounts', 'wallet_requestPermissions', 'wallet_getPermissions',
      'eth_chainId', 'net_version', 'eth_getBalance', 'eth_call', 'eth_estimateGas', 'eth_getTransactionCount',
      'eth_getTransactionReceipt', 'eth_getTransactionByHash', 'eth_blockNumber', 'eth_gasPrice', 'eth_feeHistory',
      'eth_sendTransaction', 'eth_signTransaction', 'personal_sign', 'eth_signTypedData_v4', 'wallet_switchEthereumChain']),
    solana: new Set(['connect', 'disconnect', 'getAccounts', 'signMessage', 'signTransaction', 'signAndSendTransaction']),
    cardano: new Set(['enable', 'isEnabled', 'getNetworkId', 'getBalance', 'getUtxos', 'getUsedAddresses',
      'getUnusedAddresses', 'getChangeAddress', 'getRewardAddresses', 'getCollateral', 'getExtensions', 'signTx', 'signData', 'submitTx']),
  };
  const bad = (code, message) => ({ ok: false, error: { code, message } });
  const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(Object.getPrototypeOf(value)) === null);
  function jsonCopy(value) {
    let nodes = 0;
    const walk = (input, depth) => {
      if (++nodes > 4096 || depth > 12) throw new Error('Request is too complex.');
      if (input === null || typeof input === 'boolean') return input;
      if (typeof input === 'number' && Number.isFinite(input)) return input;
      if (typeof input === 'string' && input.length <= 65536) return input;
      if (!Array.isArray(input) && !plain(input)) throw new Error('Only plain JSON data is supported.');
      if (Object.getOwnPropertySymbols(input).length) throw new Error('Symbol fields are not supported.');
      const descriptors = Object.getOwnPropertyDescriptors(input);
      if (Object.values(descriptors).some(item => !Object.hasOwn(item, 'value'))) throw new Error('Accessors are not supported.');
      if (Array.isArray(input)) {
        if (input.length > 8192 || Object.keys(descriptors).some(key => key !== 'length' && !/^(0|[1-9][0-9]*)$/.test(key))) throw new Error('Malformed array.');
        return Array.from({ length: input.length }, (_, index) => {
          if (!Object.hasOwn(input, index) || !descriptors[index].enumerable) throw new Error('Sparse arrays are not supported.');
          return walk(descriptors[index].value, depth + 1);
        });
      }
      const output = {};
      for (const [key, descriptor] of Object.entries(descriptors)) {
        if (!descriptor.enumerable || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Unsafe JSON key.');
        output[key] = walk(descriptor.value, depth + 1);
      }
      return output;
    };
    const copy = walk(value, 0);
    if (JSON.stringify(copy).length > 65536) throw new Error('Request is too large.');
    return copy;
  }
  let counter = 0;
  let currentDocument = null;
  const listeners = new Set();
  contextBridge.exposeInMainWorld('__nebulaAgentWallet', {
    async request(chainFamily, method, params) {
      try {
        if (typeof chainFamily !== 'string' || typeof method !== 'string' ||
            !Object.hasOwn(methods, chainFamily) || !methods[chainFamily].has(method)) return bad(4200, 'Unsupported Agent Wallet method.');
        if (!Array.isArray(params) || params.length > 8) return bad(-32602, 'Parameters must be a bounded array.');
        const clean = jsonCopy(params);
        // Refresh on every call: history/navigation can revoke an otherwise
        // still-live preload's document. Never reuse a stale cached bootstrap.
        const bootstrap = await ipcRenderer.invoke('agent-wallet:dapp-bootstrap');
        if (!bootstrap?.ok) return bad(bootstrap?.error?.code ?? 4100, String(bootstrap?.error?.message || 'Agent Wallet is unavailable.').slice(0, 300));
        const document = bootstrap.result;
        if (!plain(document) || !Number.isSafeInteger(document.epoch) || document.epoch < 0 ||
            typeof document.documentToken !== 'string' || document.documentToken.length < 16 || document.documentToken.length > 256) {
          return bad(-32603, 'Invalid Agent Wallet document binding.');
        }
        currentDocument = { epoch: document.epoch, documentToken: document.documentToken };
        const envelope = await ipcRenderer.invoke('agent-wallet:dapp-request', {
          epoch: document.epoch, documentToken: document.documentToken, clientRequestId: String(++counter), chainFamily, method, params: clean,
        });
        if (envelope?.ok === true) return { ok: true, result: jsonCopy(envelope.result) };
        return bad(Number.isSafeInteger(envelope?.error?.code) ? envelope.error.code : -32603,
          String(envelope?.error?.message || 'Agent Wallet request failed.').slice(0, 300));
      } catch { return bad(-32602, 'Malformed or unavailable Agent Wallet request.'); }
    },
    onEvent(listener) {
      if (typeof listener !== 'function' || listeners.size >= 32) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  ipcRenderer.on('agent-wallet:dapp-event', (_electronEvent, event) => {
    try {
      if (!currentDocument || !plain(event) || event.epoch !== currentDocument.epoch ||
          !Object.hasOwn(methods, event.chainFamily) || typeof event.event !== 'string') return;
      const clean = jsonCopy({ chainFamily: event.chainFamily, event: event.event, data: event.data });
      for (const listener of listeners) { try { listener(clean); } catch { /* a page listener cannot break the relay */ } }
    } catch { /* malformed or stale push event */ }
  });

  contextBridge.executeInMainWorld({ func: function installNebulaAgentProviders() {
    // Self-contained: Electron serializes this function into the page's realm.
    const bridge = window.__nebulaAgentWallet;
    if (!bridge || typeof bridge.request !== 'function') return;
    const name = 'Nebula Agent Wallet';
    const icon = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTQiIGZpbGw9IiMyNDEzM2YiLz48cGF0aCBkPSJtMzIgOCA2IDE3IDE4IDctMTggNi02IDE4LTctMTgtMTctNiAxNy03WiIgZmlsbD0iI2I5OGFmZiIvPjwvc3ZnPg==';
    function error(code, message) { const value = new Error(message); value.code = code; return value; }
    async function send(family, method, params = []) {
      const envelope = await bridge.request(family, method, params);
      if (!envelope || envelope.ok !== true) throw error(envelope?.error?.code ?? -32603, envelope?.error?.message || 'Agent Wallet request failed.');
      return envelope.result;
    }
    const evmListeners = new Map();
    const emitEvm = (event, data) => { for (const fn of evmListeners.get(event) || []) { try { fn(data); } catch { /* page callback */ } } };
    let connected = false;
    let evmAccounts = [];
    let evmChainId = null;
    function updateAccounts(result) {
      if (!Array.isArray(result) || result.some(address => typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address))) throw error(-32603, 'Invalid wallet account response.');
      const changed = result.length !== evmAccounts.length || result.some((value, index) => value.toLowerCase() !== evmAccounts[index].toLowerCase());
      evmAccounts = result.slice();
      ethereum.selectedAddress = evmAccounts[0] || null;
      if (changed) emitEvm('accountsChanged', evmAccounts.slice());
    }
    function updateChain(result, notify = true) {
      if (typeof result !== 'string' || !/^0x[0-9a-fA-F]+$/.test(result)) throw error(-32603, 'Invalid wallet chain response.');
      const canonical = '0x' + BigInt(result).toString(16);
      const changed = canonical !== evmChainId;
      const wasConnected = connected;
      evmChainId = canonical; ethereum.chainId = canonical; ethereum.networkVersion = BigInt(canonical).toString();
      connected = true;
      if (!wasConnected) emitEvm('connect', { chainId: canonical });
      if (notify && changed) emitEvm('chainChanged', canonical);
    }
    const ethereum = {
      isNebulaAgentWallet: true, chainId: null, selectedAddress: null, networkVersion: null,
      async request(input) {
        if (!input || Array.isArray(input) || typeof input.method !== 'string' ||
            Object.keys(input).some(key => !['method', 'params'].includes(key)) || (input.params !== undefined && !Array.isArray(input.params))) {
          throw error(-32602, 'Expected an EIP-1193 method and parameter array.');
        }
        const params = input.params === undefined ? [] : input.params;
        const result = await send('evm', input.method, params);
        if (['eth_requestAccounts', 'eth_accounts'].includes(input.method)) updateAccounts(result);
        // An initial chain query discovers state; later observed changes and
        // successful switches notify listeners without an implicit extra RPC.
        if (input.method === 'eth_chainId') updateChain(result, evmChainId !== null);
        if (input.method === 'net_version') ethereum.networkVersion = result;
        if (input.method === 'wallet_switchEthereumChain' && /^0x[0-9a-fA-F]+$/.test(params[0]?.chainId || '')) {
          updateChain(params[0].chainId);
        }
        return result;
      },
      on(event, fn) {
        if (!['connect', 'disconnect', 'chainChanged', 'accountsChanged', 'message'].includes(event) || typeof fn !== 'function') throw error(-32602, 'Unsupported provider event.');
        const items = evmListeners.get(event) || new Set();
        if (items.size >= 32) throw error(-32602, 'Too many provider listeners.');
        items.add(fn); evmListeners.set(event, items); return ethereum;
      },
      removeListener(event, fn) { evmListeners.get(event)?.delete(fn); return ethereum; },
      isConnected: () => connected,
      enable: () => ethereum.request({ method: 'eth_requestAccounts' }),
      send: (method, params = []) => ethereum.request({ method, params }),
      sendAsync: (request, callback) => {
        ethereum.request({ method: request?.method, params: request?.params || [] }).then(
          result => callback(null, { id: request?.id, jsonrpc: '2.0', result }), failure => callback(failure, null));
      },
    };
    if (typeof window.ethereum === 'undefined') { try { Object.defineProperty(window, 'ethereum', { value: ethereum, configurable: true }); } catch { /* EIP-6963 remains available */ } }
    const info = Object.freeze({ uuid: 'f42c5d4b-87f3-4d3d-9719-87cfd9f18fa3', name, icon, rdns: 'org.nebula.agentwallet' });
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider: ethereum }) }));
    window.addEventListener('eip6963:requestProvider', announce);
    announce();

    const solanaChain = 'solana:mainnet';
    const solanaFeatures = Object.freeze(['solana:signMessage', 'solana:signTransaction', 'solana:signAndSendTransaction']);
    let solanaAccount = null;
    const solanaListeners = new Set();
    const accounts = () => solanaAccount ? [solanaAccount] : [];
    const change = () => { for (const fn of solanaListeners) { try { fn({ accounts: accounts() }); } catch { /* page callback */ } } };
    function bytes(value, maximum, exact) {
      if (!(value instanceof Uint8Array) && !Array.isArray(value)) throw error(-32602, 'Expected byte array.');
      const result = Array.from(value);
      if (result.length > maximum || (exact !== undefined && result.length !== exact) ||
          result.some(item => !Number.isInteger(item) || item < 0 || item > 255)) throw error(-32602, 'Malformed byte array.');
      return result;
    }
    function base58(value) {
      const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
      let integer = 0n; for (const byte of value) integer = integer * 256n + BigInt(byte);
      let output = ''; while (integer > 0n) { output = alphabet[Number(integer % 58n)] + output; integer /= 58n; }
      for (const byte of value) { if (byte !== 0) break; output = '1' + output; }
      return output;
    }
    function setSolanaAccount(result) {
      if (!result || typeof result.address !== 'string') throw error(-32603, 'Invalid Solana account response.');
      const publicKey = bytes(result.publicKey, 32, 32);
      if (base58(publicKey) !== result.address) throw error(-32603, 'Solana address and public key differ.');
      solanaAccount = Object.freeze({ address: result.address, publicKey: new Uint8Array(publicKey), chains: Object.freeze([solanaChain]), features: solanaFeatures });
      change();
    }
    async function solanaConnect(options = {}) {
      if (options.silent === true) {
        const result = await send('solana', 'getAccounts');
        if (!Array.isArray(result) || result.length > 1) throw error(-32603, 'Invalid Solana account response.');
        if (result.length) setSolanaAccount(result[0]);
        else { solanaAccount = null; change(); }
      } else setSolanaAccount(await send('solana', 'connect'));
      return { accounts: accounts() };
    }
    async function solanaSign(method, inputs) {
      if (inputs.length !== 1) throw error(4200, 'Solana batches are not supported; each request needs its own decision.');
      const input = inputs[0];
      if (!solanaAccount || !input || input.account?.address !== solanaAccount.address ||
          (input.chain !== undefined && input.chain !== solanaChain)) throw error(4100, 'Connect this Solana account on mainnet first.');
      const signingMessage = method === 'signMessage';
      if (Object.keys(input).some(key => !['account', 'chain', signingMessage ? 'message' : 'transaction'].includes(key))) {
        throw error(-32602, 'Unsupported Solana signing option.');
      }
      const payload = bytes(signingMessage ? input.message : input.transaction, signingMessage ? 8192 : 1232);
      const params = { account: solanaAccount.address, chain: solanaChain, [signingMessage ? 'message' : 'transaction']: payload };
      const result = await send('solana', method, [params]);
      if (method === 'signTransaction') return [{ signedTransaction: new Uint8Array(bytes(result?.signedTransaction, 1232)) }];
      const signature = new Uint8Array(bytes(result?.signature, 64, 64));
      return signingMessage ? [{ signedMessage: new Uint8Array(payload), signature, signatureType: 'ed25519' }] : [{ signature }];
    }
    const solanaWallet = Object.freeze({
      version: '1.0.0', name, icon, chains: Object.freeze([solanaChain]), get accounts() { return accounts(); },
      features: Object.freeze({
        'standard:connect': Object.freeze({ version: '1.0.0', connect: solanaConnect }),
        'standard:disconnect': Object.freeze({ version: '1.0.0', disconnect: async () => {
          try { await send('solana', 'disconnect'); } finally { solanaAccount = null; change(); }
        } }),
        'standard:events': Object.freeze({ version: '1.0.0', on: (event, fn) => {
          if (event !== 'change' || typeof fn !== 'function' || solanaListeners.size >= 32) throw error(-32602, 'Unsupported wallet event.');
          solanaListeners.add(fn); return () => solanaListeners.delete(fn);
        } }),
        'solana:signMessage': Object.freeze({ version: '1.0.0', signMessage: (...inputs) => solanaSign('signMessage', inputs) }),
        'solana:signTransaction': Object.freeze({ version: '1.0.0', supportedTransactionVersions: Object.freeze(['legacy', 0]), signTransaction: (...inputs) => solanaSign('signTransaction', inputs) }),
        'solana:signAndSendTransaction': Object.freeze({ version: '1.0.0', supportedTransactionVersions: Object.freeze(['legacy', 0]), signAndSendTransaction: (...inputs) => solanaSign('signAndSendTransaction', inputs) }),
      }),
    });
    const register = api => { const fn = typeof api === 'function' ? api : api?.register; if (typeof fn === 'function') fn(solanaWallet); };
    window.addEventListener('wallet-standard:app-ready', event => register(event.detail));
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));

    // CIP-30 errors use {code, info}, not EIP-1193's codes/message. Access or
    // unavailable-adapter refusals map to APIError.Refused(-3), bad RPC input to
    // InvalidRequest(-1), and internal failures to InternalError(-2). An explicit
    // owner rejection maps to the method's own UserDeclined/TxSend.Refused code.
    function cardanoFailure(method, failure) {
      const source = failure?.code;
      const methodCodes = method === 'signTx' ? [1, 2] : method === 'signData' ? [1, 2, 3] : method === 'submitTx' ? [1, 2] : [];
      let code = -2;
      if ([-1, -2, -3, -4].includes(source) || methodCodes.includes(source)) code = source;
      else if (source === 4001) code = method === 'signTx' ? 2 : method === 'signData' ? 3 : method === 'submitTx' ? 1 : -3;
      else if ([-32600, -32601, -32602, -32700].includes(source)) code = -1;
      else if ([4100, 4200, 4900, 4901].includes(source)) code = -3;
      const info = (typeof failure?.info === 'string' ? failure.info : typeof failure?.message === 'string' ? failure.message : 'Agent Wallet request failed.').slice(0, 300);
      const result = error(code, info); result.info = info; return result;
    }
    const cardanoSend = async (method, params = []) => {
      try { return await send('cardano', method, params); }
      catch (failure) { throw cardanoFailure(method, failure); }
    };
    const cardanoApi = Object.freeze({
      getNetworkId: () => cardanoSend('getNetworkId'), getBalance: () => cardanoSend('getBalance'),
      getUtxos: (amount, paginate) => cardanoSend('getUtxos', paginate === undefined ? (amount === undefined ? [] : [amount]) : [amount ?? null, paginate]),
      getUsedAddresses: paginate => cardanoSend('getUsedAddresses', paginate === undefined ? [] : [paginate]),
      getUnusedAddresses: () => cardanoSend('getUnusedAddresses'), getChangeAddress: () => cardanoSend('getChangeAddress'),
      getRewardAddresses: () => cardanoSend('getRewardAddresses'), getCollateral: options => cardanoSend('getCollateral', options?.amount === undefined ? [] : [options.amount]),
      getExtensions: () => cardanoSend('getExtensions'), signTx: (tx, partialSign = false) => cardanoSend('signTx', [tx, partialSign]),
      signData: (address, payload) => cardanoSend('signData', [address, payload]), submitTx: tx => cardanoSend('submitTx', [tx]),
    });
    try {
      if (window.cardano === undefined) window.cardano = {};
      if (window.cardano && typeof window.cardano === 'object' && !Object.hasOwn(window.cardano, 'nebulaAgent')) {
        window.cardano.nebulaAgent = Object.freeze({ name, icon, apiVersion: '1',
          isEnabled: () => cardanoSend('isEnabled'), enable: async (options = {}) => {
            if (!options || Array.isArray(options) || Object.keys(options).some(key => key !== 'extensions') ||
                (options.extensions !== undefined && (!Array.isArray(options.extensions) || options.extensions.length > 0))) {
              throw cardanoFailure('enable', error(-1, 'Only the base CIP-30 API is supported.'));
            }
            if (await cardanoSend('enable') !== true) throw cardanoFailure('enable', error(4100, 'Cardano connection was not granted.'));
            return cardanoApi;
          },
        });
      }
    } catch { /* another wallet may lock its namespace */ }
    bridge.onEvent(event => {
      if (event.chainFamily === 'evm') {
        if (event.event === 'accountsChanged') updateAccounts(event.data);
        else if (event.event === 'chainChanged') updateChain(event.data);
        else if (event.event === 'connect') updateChain(event.data?.chainId, false);
        else if (event.event === 'disconnect') { connected = false; emitEvm('disconnect', event.data); }
        else if (event.event === 'message') emitEvm(event.event, event.data);
      } else if (event.chainFamily === 'solana' && event.event === 'disconnect') { solanaAccount = null; change(); }
    });
  } });
})();
