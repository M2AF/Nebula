// Where *-check.mjs scripts put screenshots and logs: the system temp folder, never the project folder.
// Delete a check's folder once its evidence has been looked at (see AGENTS.md).
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const checkRoot = join(tmpdir(), 'nebula-checks');
/** A per-check evidence folder, created if missing. */
export function checkDir(name) {
  const dir = join(checkRoot, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
/** Nebula's own Ollama build (AMD ROCm), installed in its runtime folder. */
export const nebulaOllama = join(process.env.APPDATA ?? '', 'Gemma Harness', 'runtime', 'ollama', 'ollama.exe');
/** Nebula's installed background-removal runtime. */
export const nebulaImageBackground = join(process.env.APPDATA ?? '', 'Gemma Harness', 'runtime', 'image-background');
/** The browser the phone checks drive: NEBULA_CHROMIUM, or the newest Chromium that Playwright installed. */
export function checkChromium() {
  if (process.env.NEBULA_CHROMIUM) return process.env.NEBULA_CHROMIUM;
  const root = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  const builds = existsSync(root) ? readdirSync(root).filter(name => /^chromium-\d+$/.test(name)) : [];
  builds.sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  const found = builds.map(name => join(root, name, 'chrome-win64', 'chrome.exe')).find(existsSync);
  if (!found) throw Error('No Chromium for the phone checks. Run "npx playwright install chromium" or set NEBULA_CHROMIUM.');
  return found;
}
