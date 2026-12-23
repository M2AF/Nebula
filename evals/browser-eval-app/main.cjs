// Electron entry for the browser eval. CommonJS on purpose: an error while loading an ES module entry makes
// Electron exit silently, so the eval is imported here and any load error is written to the log.
const { app } = require('electron');
const { appendFileSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
import(pathToFileURL(join(__dirname, '..', 'browser-eval.mjs')).href).catch(error => {
  const text = 'EVAL LOAD FAILED: ' + (error && error.stack || error);
  console.error(text);
  try { appendFileSync(join(require('node:os').tmpdir(), 'nebula-browser-eval.log'), text + '\n'); } catch {}
  app.exit(1);
});
