import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressTarget, createRequestPolicy, parseWebUrl } from './browser-policy.mjs';

test('address bar accepts a web URL, a hostname, or a search query', () => {
  assert.equal(addressTarget('x.com/example'), 'https://x.com/example');
  assert.equal(addressTarget('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/');
  assert.equal(new URL(addressTarget('IANA root zone')).searchParams.get('q'), 'IANA root zone');
  assert.throws(() => parseWebUrl('file:///C:/Windows'));
  assert.throws(() => parseWebUrl('https://username:password@example.com'));
});

test('public hosts allow any method and sockets; local destinations need an explicit origin', async () => {
  const resolved = {
    'cdn.example.com': [{ address: '93.184.215.14', family: 4 }],
    'mixed.example.com': [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.1', family: 4 }]
  };
  const permits = createRequestPolicy(async host => resolved[host] || []);
  const check = (url, method = 'GET', resourceType = 'stylesheet', localOrigin) =>
    permits({ url, method, resourceType }, localOrigin);
  assert.equal(await check('https://cdn.example.com/style.css'), true);
  assert.equal(await check('https://mixed.example.com/style.css'), false);
  assert.equal(await check('http://[::ffff:127.0.0.1]/'), false);
  assert.equal(await check('http://127.0.0.1:8000/'), false);
  assert.equal(await check('http://127.0.0.1:8000/', 'GET', 'mainFrame', 'http://127.0.0.1:8000'), true);
  assert.equal(await check('http://127.0.0.1:8001/', 'GET', 'script', 'http://127.0.0.1:8000'), false);
  assert.equal(await check('https://cdn.example.com/login', 'POST', 'xhr'), true);
  assert.equal(await check('wss://cdn.example.com/socket', 'GET', 'webSocket'), true);
  assert.equal(await check('http://127.0.0.1:8000/api', 'POST', 'xhr'), false);
  assert.equal(await check('ws://127.0.0.1:8000/socket', 'GET', 'webSocket'), false);
  assert.equal(await check('ws://127.0.0.1:8000/socket', 'GET', 'webSocket', 'http://127.0.0.1:8000'), true);
});
