import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {installWordProtocol, wordAssets, wordCsp} from './word-protocol.mjs';

async function root() {
  const dir = await mkdtemp(join(tmpdir(), 'word-protocol-')), base = join(dir, 'native', 'margin-word');
  await mkdir(join(base, 'snippets', 'x'), {recursive: true});
  for (const name of ['index.html', 'margin-word.js', 'wordcraft_web.js', 'wordcraft_web_bg.wasm', 'snippets/x/inline0.js', 'secret.exe']) await writeFile(join(base, name), name);
  return dir;
}

test('serves only the word processor files, with the right types and policy', async () => {
  const dir = await root();
  let handle; await installWordProtocol({handle: (scheme, fn) => { assert.equal(scheme, 'nebula-word'); handle = fn; }}, {root: dir});
  const get = (url, init) => handle(new Request(url, init));
  const page = await get('nebula-word://app/');
  assert.equal(page.status, 200); assert.equal(await page.text(), 'index.html');
  assert.equal(page.headers.get('Content-Security-Policy'), wordCsp);
  assert.match(wordCsp, /'wasm-unsafe-eval'/); assert.doesNotMatch(wordCsp, /'unsafe-eval'|https?:/);
  assert.equal((await get('nebula-word://app/wordcraft_web_bg.wasm?v=1')).headers.get('Content-Type'), 'application/wasm');
  assert.equal((await get('nebula-word://app/snippets/x/inline0.js')).status, 200);
  assert.equal((await get('nebula-word://app/secret.exe')).status, 404);
  assert.equal((await get('nebula-word://app/../package.json')).status, 404);
  assert.equal((await get('nebula-word://app/index.html', {method: 'POST', body: 'x'})).status, 404);
});

test('refuses to start without the WordCraft build', async () => {
  const dir = await root();
  await rm(join(dir, 'native', 'margin-word', 'wordcraft_web_bg.wasm'));
  await assert.rejects(wordAssets(dir), /Margin Word is incomplete/);
});
