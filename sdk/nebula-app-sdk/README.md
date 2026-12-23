# Nebula App SDK

Build a regular web app, an app with its own local-model assistant, or an app that exposes tools to Nebula’s agent. All three use the same signed `.nbaddon` package format. You own your signing key; you do not need Nebula’s private publisher key.

SDK package version: **0.1.0**. Host API/manifest version: **1**. Node.js **20+** is required for the developer tools. Apps need a Nebula build with SDK 1 support; older builds that only understand the three built-in apps cannot load SDK apps.

The official Blender Studio adapter uses the SDK 2 native manifest. Nebula requires its official publisher signature and host approval before launching the service. Developers can continue to build apps with or without agent tools using SDK 1 and their own signing keys.

## Quick start

Install the SDK tarball supplied with the release. It is a normal npm package; no npm-registry publication is required:

```powershell
npm install --global ./nebula-app-sdk-0.1.0.tgz
nebula-app create my-notes --id acme-notes --name "My Notes" --template app
cd my-notes
nebula-app dev .
```

Open the displayed localhost URL. Edit the files under `web/` and refresh the browser to reload changes. The preview implements app storage and lets you test registered tools from the browser console. It does not access Nebula, its chats, its models or its user profile.

Use `--template agent` for the second starter, which adds a local-AI summary button and two tools Nebula’s agent can call. Ordinary apps need no model, agent framework, agent tools or AI permission.

Check, sign and install:

```powershell
nebula-app check .
nebula-app keygen --out C:/PRIVATE/acme-nebula.pem
nebula-app pack . --key C:/PRIVATE/acme-nebula.pem
nebula-app verify ./dist/acme-notes-0.1.0.nbaddon
```

Keep the private key outside your project and Git repositories. Key generation refuses to overwrite a key. It also writes a `.pub` file containing the public key. Back up the key; updates should keep the same app id and signing key.

In Nebula, choose **Settings → Add-ons → Install app file…**. Nebula shows the app id, publisher label, signing-key fingerprint and requested permissions. Installation proceeds only after the user chooses **Trust and install**. Close and reopen Nebula, then use **Apps** in the toolbar or **Open app** on the add-on card. A signature proves which key signed a package; it does not mean Nebula reviewed the app or verified its publisher’s brand name.

You can also install the SDK as a project dev dependency instead of globally. The generated `package.json` includes `dev`, `check` and `pack` scripts. Pass the signing argument with `npm run pack -- --key C:/PRIVATE/acme-nebula.pem`.

## Project layout

```text
my-notes/
  nebula.app.json
  package.json
  web/
    index.html
    app.js
    style.css
  dist/                 # generated packages; excluded from app assets
```

`files` is an explicit packaging allowlist. List your built web directory when using React, Vue, Svelte or another bundler. Bundle browser dependencies into that directory. Raw Node.js imports, native binaries and subprocesses are not part of the SDK 1 runtime. Browser frameworks work without any agent integration.

The packer adds `/nebula-sdk.js`. Do not include your own file at that reserved path. The host serves only signed package assets; app storage and the signed package record are never exposed as web assets.

## Manifest

```json
{
  "sdk": 1,
  "id": "acme-notes",
  "name": "My Notes",
  "version": "0.1.0",
  "description": "A personal notes app.",
  "publisher": "Acme",
  "ui": { "entry": "web/index.html" },
  "files": ["web"],
  "permissions": { "storage": true }
}
```

Use a unique publisher-prefixed id, such as `acme-notes`, up to 40 characters. Built-in app ids and Agent Wallet ids are reserved. Versions use `x.y.z`. A package’s manifest id and version must match its signed release record. The manifest can reference `nebula.app.schema.json` from this SDK for editor completion; `nebula-app check` performs the authoritative path, schema and asset checks.

All permissions default to off:

| Manifest field | Access |
| --- | --- |
| `permissions.storage: true` | Read/write this app’s JSON storage. |
| `permissions.ai: true` | Make tool-free calls to the selected local model. |
| `permissions.network: ["https://api.example.com"]` | Connect to these exact HTTPS origins from the app frame. Browser CORS still applies. |
| `agent.tools: [...]` | Register declared tools for Nebula’s agent. Normal tool approvals apply. |

The SDK does not provide chat history, workspace paths, Nebula secrets, wallet keys, shell commands or arbitrary filesystem access. The app frame has no Node.js, preload API, camera, microphone or clipboard grant. Keep server credentials on your own backend; the browser bundle and app JSON storage are not secret vaults.

## Browser API

Use an external module script in your HTML; the host’s content security policy blocks inline scripts, `eval` and remote scripts:

```javascript
import { nebula } from '/nebula-sdk.js';

const { app, permissions, theme } = await nebula.ready;
document.querySelector('h1').textContent = app.name;
await nebula.storage.set('draft', { text: 'Hello' });
const draft = await nebula.storage.get('draft');
```

The SDK supplies theme variables `--nebula-background`, `--nebula-surface`, `--nebula-text` and `--nebula-accent` and updates them when Nebula’s theme changes. Use semantic HTML, keyboard-accessible controls and responsive layouts. Each app has its own `nebula-app://<app-id>` origin.

### Storage

`storage.get(key)`, `set(key, value)`, `delete(key)` and `keys()` operate only on your app’s data. Values must be JSON-serializable. Keys use letters, numbers, dots, underscores and hyphens; they start with a letter or number and are at most 80 characters. Reserved object keys are rejected.

Limits: **64 KiB per value/message**, **1 MiB total app storage**, **1,000 keys**. Writes are serialized and atomic. Reads of missing keys return `null`. Keep your own version field if you need to migrate stored data. Removal keeps storage; reinstalling the same app id restores it. Browser preview storage is separate from Nebula storage.

### Local AI / your own app agent

```javascript
const controller = new AbortController();
const reply = await nebula.ai.complete({
  system: 'Summarize the supplied notes. Do not invent facts.',
  prompt: notes.join('\n\n'),
  maxTokens: 512,
  temperature: 0.3
}, { signal: controller.signal });
answer.textContent = reply.text;
```

This call uses the user’s selected local model through Nebula’s existing model route. It receives only your supplied prompt/system text. Nebula chat history, memory and tools are not passed to it. Apps can implement their own chat UI or bounded agent loop around this API; the host does not run an autonomous loop for them.

Calls are serialized across apps and rejected while a main Nebula task is running. A main chat task also waits for app AI to finish or be stopped. Tool handlers called by Nebula’s agent must therefore avoid making nested `ai.complete` calls. Use **Stop app tasks**, the example’s **Stop AI** button, or an `AbortSignal` to cancel.

Limits: prompt **24,000 UTF-8 bytes**, optional system text **4,000 bytes**, output **256–4,096 tokens**, temperature **0–2**, host timeout **120 seconds**. The selected model’s context/admission limits still apply. AI is unavailable in browser preview; install the signed package to test it in Nebula.

### Let Nebula’s agent use your app

Add tools to your manifest:

```json
"agent": {
  "tools": [{
    "name": "add_note",
    "description": "Add a note inside this app and show it to the user.",
    "parameters": {
      "type": "object",
      "properties": { "text": { "type": "string", "maxLength": 4000 } },
      "required": ["text"],
      "additionalProperties": false
    }
  }]
}
```

Register matching handlers in your app:

```javascript
nebula.tools.register('add_note', async ({ text }, { signal }) => {
  signal.throwIfAborted();
  const notes = await nebula.storage.get('notes') || [];
  await nebula.storage.set('notes', [...notes, text]);
  render();
  return { saved: true };
});
```

The host validates arguments, applies normal external-tool approvals, opens the app so the user can watch, and routes the result back to the agent. A tool named `add_note` in `acme-notes` becomes `app_acme_notes_add_note`. It is discoverable through Nebula’s normal tool search. All SDK tools are excluded in **Plan only** mode; apps cannot declare themselves exempt from approvals.

Tool schemas must be object JSON Schemas. References, async validators, regular-expression keywords and reserved object keys are rejected. Use types, required fields, lengths, ranges, enums, arrays and nested objects. Up to **20 tools per app**; short `snake_case` names, combined host tool name at most **64 characters**. Results must fit **64 KiB** of JSON. Handlers have a **30-second** response window and should honor their cancellation signal. Keep long-running inference in an explicit app UI action instead.

In browser preview, test a registered handler with `await window.nebulaDev.invokeTool('add_note', {text: 'Test'})`. This development helper is not exposed in a hosted app.

## Build API and TypeScript

The package exports `defineManifest`, `validateManifest`, `readProject`, `buildApp`, `verifyPackage`, `rawPublicKey` and `keyId`. Type declarations are included for both the Node build API and the browser API:

```javascript
import { buildApp } from '@nebula/app-sdk';
const { text, release } = await buildApp('./my-notes', {
  keyFile: 'C:/PRIVATE/acme-nebula.pem'
});
```

For browser bundlers, the SDK also exports `@nebula/app-sdk/browser`. The generated no-build templates import the packer’s `/nebula-sdk.js` file directly. Node build API TypeScript projects should install `@types/node`.

## Distribution and updates

`pack` writes `<id>-<version>.nbaddon` and `<id>.release.json`. The package uses the existing Nebula multi-file v2 envelope: signed canonical release metadata, compressed JSON file map, byte count and SHA-256. Your raw Ed25519 public key is included so the user can review its fingerprint. Signature verification does not automatically grant installation trust.

Publish the `.nbaddon` on your own GitHub Releases or website and let users install it from Settings. Apps already trusted with the same key and permissions can update through Nebula’s Add-ons drop folder using the standard filename. New publishers, key changes, added network/model/storage permissions and tool changes require a fresh native review through **Install app file…**. Existing three official app downloads remain in the curated Nebula catalog; SDK packages do not silently join it.

Updates and removals take effect on restart. A signature/hash failure leaves the active installation intact. Uninstalling keeps app data and publisher pins. A key change is shown prominently during manual review; it cannot silently replace an installed publisher. Built-in native apps and Agent Wallet retain their separate pinned-owner trust rules.

SDK 1 targets Nebula desktop and supports sandboxed browser apps with the capabilities above. Paired-phone hosting is limited to Nebula’s official native apps (Blender Studio); developer apps stay on the PC. It does not load third-party Node.js servers, Python environments, native add-ins or arbitrary MCP subprocesses. Existing first-party native integrations remain supported by Nebula’s own integration modules.

## Commands

```text
nebula-app create <new-folder> --id acme-notes --name Notes --template app|agent
nebula-app dev [project] [--port 5173]
nebula-app check [project]
nebula-app keygen --out <absolute-private-key.pem>
nebula-app pack [project] --key <private.pem> [--out dist]
nebula-app verify <file.nbaddon> [--public-key <raw-base64>]
```

To work on the SDK itself, install its dependencies and run `npm test` from the SDK directory. MIT licensed; see `LICENSE`.
