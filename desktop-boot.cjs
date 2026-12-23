// Synchronous Electron CJS entry: enables V8 on-disk bytecode compile cache and registers
// privileged schemes BEFORE Electron's `ready` event and before importing desktop.mjs's module graph.
const { enableCompileCache } = require('node:module');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { app, protocol } = require('electron');

try {
  const base = process.env.GEMMA_HARNESS_USER_DATA
    || (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Nebula') : tmpdir());
  enableCompileCache(join(base, 'v8-compile-cache'));
} catch {
  // Best-effort startup cache; never block app launch.
}

if (process.env.GEMMA_HARNESS_USER_DATA) app.setPath('userData', process.env.GEMMA_HARNESS_USER_DATA);
else app.setPath('userData', join(app.getPath('appData'), 'Gemma Harness'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'nebula-margin', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'nebula-photoshoot', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'nebula-video', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'nebula-word', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'nebula-ebooks', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'nebula-app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }
]);
globalThis.__nebulaSchemesRegistered = true;

import('./desktop.mjs').catch(error => {
  console.error(error);
  app.exit(1);
});
