# Agent Wallet dApp bridge: Nebula half

This half supplies provider discovery, an origin-bound Electron broker, and the owner's one-request cards. **Status (2026-12-01):** the wallet service half exists (Magic Money Wallet `src/agent-wallet/dapp.ts`, add-on 0.7.0) and `desktop.mjs` passes the broker a real adapter, the host channel client in `wallet-host-client.mjs` (see "Host channel" below). `walletDappRequest` in `desktop-wallet-bridge.mjs` stays as the broker's fail-safe default: without a running service it rejects with 4200. No HTTP endpoint, key material, or dApp MCP tool is added.

## Host channel (replaces the stub)

The service announces a **named pipe and a per-launch 32-byte key** on its stderr, which only Nebula's main process reads; `desktop.mjs` parses it beside the page address (`walletHostAddress`) and redacts it from any connector error text (`redactWalletHost`), exactly like the page URL. A web page cannot open a named pipe; Gemma's tools (MCP over stdio) never see the key; the 127.0.0.1 page server is not used. Protocol v1 (service: `src/agent-wallet/host.ts`; client: `wallet-host-client.mjs`):

- Handshake with fresh nonces both ways and **mutual proof**: S→H `hello {sn}`, H→S `auth {hn, launchId, proof=HMAC(key, "nebula-agent-wallet/host/v1|sn|hn|launchId")}`, S→H `ready {proof=HMAC(key, "nebula-agent-wallet/service/v1|sn|hn|launchId")}`. A squatting pipe instance without the key can neither impersonate the service nor reuse a host proof.
- Every later frame is `{seq, body, mac}` with `mac = HMAC(session, dir|seq|body)`, `session = HMAC(key, "nebula-agent-wallet/session/v1|sn|hn|launchId")`, `seq` +1 per direction: no injection, reordering, replay or alteration; a bad frame ends the session.
- One session per broker `launchId`. A broker reset (service restart, add-on change, uninstall) ends the session, and the service drops every document connection of the old session. A request carrying another `launchId` is refused.
- Bodies: `request {request}` (the contract above, unchanged), `cancel {requestId}` (sent when the broker's `signal` aborts), and `check {requestId, checkId}` from the service, answered with `current {checkId, current}` from the broker's `isCurrent()`. The service asks immediately before every signature and again before any broadcast; no answer within 10 s counts as not current. A dropped connection aborts everything in flight on both sides.
- The service recomputes the digest, re-classifies the origin with its own App Hub list (a mismatch is refused), requires `approvedByOwner` for unlisted connect/sign, requires its own per-document connection before reads and signatures, and keeps a durable journal keyed by `requestId` (same id and digest returns the stored outcome; a different digest is refused).

`wallet-host-client.test.mjs` covers the client against an in-test protocol peer; `wallet-host-e2e.test.mjs` drives this broker through the client into the real built add-on (throwaway folder, public test seed, nothing broadcast) when `NEBULA_AGENT_WALLET_BUNDLE` names `agent-wallet.mjs`.

## Single host-only service contract

```js
await walletDappRequest({
  requestId,       // host-generated UUID; durable action identity, never page-supplied
  launchId,       // fresh host process/service-generation UUID
  documentId,     // host webContents ID + document epoch
  epoch,          // incremented on navigation START, redirect, reload or revocation
  origin,         // actual registered Electron main-frame HTTPS origin
  trusted,        // host App Hub classification, never a page claim
  approvedByOwner,// true only after this unlisted request's one-use owner decision
  chainFamily,    // 'evm' | 'solana' | 'cardano'
  method, params, // validated, bounded JSON; exact immutable bytes bind the digest
  digest          // SHA256 of the canonical host request before approval
}, {
  signal,         // host AbortSignal, cancelled on document/service/view revocation
  isCurrent      // host-only callback; a future adapter must recheck before signing
});
```

`origin`, trust, owner authority, request identity, document identity and digest come exclusively from the main broker. The request is frozen and parameters are copied from validated JSON; the signing implementation must treat its parameters as untrusted input and must not mutate or replace them under that ID. The service independently verifies its authenticated host transport, origin/trust and per-request owner authorization. A public page must never invoke this function or reach a host endpoint. Any future HTTP adapter needs a distinct per-launch host capability, strict loopback Host/Origin checks, replay/digest binding and cancellation/document-lease operations; none are implemented by this stub.

Digest recipe is exactly `SHA256(UTF8(JSON.stringify({requestId,launchId,documentId,epoch,origin,trusted,chainFamily,method,params})))` in that field order. Validated params retain their JSON key order. `digest` and `approvedByOwner` are excluded. This is this protocol's explicit serialization recipe, not RFC 8785. All nested params are recursively frozen before dispatch. `isCurrent()` becomes false on abort, disconnect, request completion or document/service revocation; an adapter must honor both it and `signal`.

The service remains the final authority: persistent one-click Stop immediately before **every** signature, reviewed decoding and simulation, exact token/spender/amount approvals, refusal of Permit/Permit2 and equivalent spending authorizations, mainnet chain/account binding, and durable journal/idempotency. There are no spending caps. Owner approval and App Hub trust cannot bypass those checks. Cross-process navigation cancellation cannot recall an already-issued signature; a real adapter must serialize its final signing commitment with fresh document/Stop validation and report uncertain broadcasts under the same request ID without automatic retries.

## Protocol methods and JSON results

The exact bounded allowlist and schemas are `validateWalletRpc` in `desktop-wallet-bridge.mjs`. Unsupported methods, raw EVM signing (`eth_sign`), raw transaction broadcasting, arbitrary network additions and multi-signature batches are rejected before dispatch. Cardano `submitTx` is classified as consequential and needs its own owner decision on unlisted sites.

- EVM exposes EIP-1193 `request`/events and EIP-6963 discovery under the distinct **Nebula Agent Wallet** identity. Connection returns an array of full `0x` addresses; `wallet_requestPermissions` returns `eth_accounts` permissions with supported account caveats. Before a successful document connection, `eth_accounts` and `wallet_getPermissions` return empty arrays. Standard RPC values remain JSON (hex quantities/bytes, arrays, objects); successful void replies are `null`.
- Solana uses Wallet Standard registration, mainnet only, `standard:connect/disconnect/events`, `solana:signMessage`, `solana:signTransaction`, `solana:signAndSendTransaction`. `connect` returns `{address, publicKey: number[32]}`; `getAccounts` returns an array of those records, empty before connection. Signing accepts one `{message: number[], account?, chain?}` or `{transaction: number[], account?, chain?}`. Results are `{signature: number[64]}` or `{signedTransaction: number[]}`. No batches and no ignored signing options. `disconnect` returns `null` and revokes pending connect/sign requests for that family.
- Cardano exposes `window.cardano.nebulaAgent`: `enable` returns `true` to authorize the provider API; `isEnabled` is false before successful enable. Base methods cover network ID, balance, UTxOs, addresses, collateral, extensions, `signTx`, `signData`, `submitTx`; CBOR is hexadecimal without `0x`. `getUsedAddresses` supports optional `{page,limit}`; `getUtxos` uses `[amount|null,pagination]` when paginated. This is a delegated-agent CIP-30-compatible method surface; App Hub delegation differs from CIP-30's ordinary per-signature user-consent model.

Errors cross IPC as `{ok:false,error:{code,message}}`; success is `{ok:true,result}`. Common codes: 4001 owner rejection/expiry, 4100 missing document connection or invalid frame/capability, 4200 unsupported/uninstalled dApp service, -32602 invalid parameters, -32603 generic internal error. The Cardano provider translates this host envelope into CIP-30 `{code,info}` errors, including each signing method's user-declined code. EVM chain connectivity follows valid chain responses and host connect/disconnect events independently of whether a site has account permissions. No stack, service URL secret or page-selected IPC channel is exposed.

## Browser and owner boundaries

Only the registered research browser (`persist:gemma-browser`) opts into `desktop-wallet-preload.cjs`, and only after `installedAgentWallet` verifies the installed bundle. Main checks installation integrity again for bootstrap/dispatch. The shell, Office, wallet service page, OAuth popups, subframes and non-HTTPS documents receive no provider. Sandbox, context isolation, web security and disabled Node integration remain explicit. Providers install synchronously through Electron 45's `contextBridge.executeInMainWorld`, before document scripts; there is no network script tag or CSP bypass.

The preload has only fixed bootstrap/request/event channels. Main validates actual registered webContents, expected session, exact current main frame, HTTPS origin and epoch. The preload holds the document capability in its isolated closure; a page's correlation counter never becomes durable transaction identity. Navigation START/redirect/reload, destruction, service launch/path changes and uninstall revoke pending requests and document connections. A late response never reaches a replacement document. The active and retired wallet service ports are unconditionally denied in the research session's single existing network policy before manual-local-origin exceptions, including popup, iframe, subresource, worker and WebSocket traffic. The owner page keeps its separate locked partition.

App Hub connection/signature requests skip owner cards. Each unlisted connection/signature has its own digest-bound, expiring **Deny / Allow this request** card in the wallet tab. There is no Always allow or remembered permission. Cards use textContent and a dedicated exact-shell-main-frame IPC channel, outside phone, MCP, generic approvals and model tools. Real pointer/keyboard activation is required by the UI; Gemma's browser tools remain restricted to the research view and pause while a card is pending. The card strip reserves space above the owner service view so its existing Stop remains visible. This web boundary assumes a trusted shell/main process; unrestricted same-user native code or global OS input automation is outside its guarantees.

Unlisted document connections authorize subsequent passive reads for that document only. Successful service connection is required before granting this scope; default stub failures never connect. Existing generic browser preflight gates remain intact. Supported wallet-workflow click exemptions require future reviewed intent adapters; this stub does not broadly waive consequential-click confirmation on App Hub pages.

## Trust snapshot and validation

`wallet-dapp-trust.mjs` and the frozen 429-host `app-hub-hosts.mjs` are a type-erased port of Magic Money Wallet commit `7af0666bf7f58c79c12e7184141b9b7d3e1a99b2`. Their headers include original source SHA256 values. `wallet-dapp-trust.test.mjs` repeats the source classifier cases, checks every host/subdomain/suffix attack, and checks exact drift against that pinned Git source when available. Changes need deliberate regeneration/review of both repositories, never renderer imports or silent host additions.

Provider shapes are adapted with attribution from Magic Money `src/extension/provider-core.ts` snapshot `e58e1f27`; no owner's wallet transport, credentials or compatibility impersonation is copied. `desktop-wallet-provider.test.mjs`, `desktop-wallet-bridge.test.mjs` and `wallet-dapp-trust.test.mjs` run in `npm test`. A separate `_electron` dev smoke uses a throwaway profile, fake signed add-on and local fake Ollama endpoint; it performs no real wallet transaction and loads no model. The normal installed app/dist is untouched.
