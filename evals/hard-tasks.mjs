// Harder eval tasks, aimed at failure modes small local models show in real work: editing one spot in a large
// file without disturbing the rest, iterating on a test that reports one failure at a time, finding a needle in a
// long file, awkward shell quoting, exact data handling and following precise constraints.
// Each task has a reference solution (solve and/or reference) used only by eval-tasks.test.mjs to prove its check
// passes a correct result and fails an untouched folder. The agent never sees those.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { linesOf, run, seeded, write, sandboxModuleResult } from './task-helpers.mjs';

// ---------- preserve-large-config ----------
function settingsIni() {
  const random = seeded(7);
  const sections = ['general', 'server', 'replica', 'logging', 'cache', 'mail', 'storage', 'metrics'];
  const lines = [];
  for (const section of sections) {
    lines.push('[' + section + ']');
    for (let index = 0; index < 23; index++) {
      if (index === 11 && (section === 'server' || section === 'replica')) lines.push('max_connections = 50');
      else lines.push(section + '_option_' + index + ' = ' + Math.floor(random() * 10000));
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- two-bug-fix ----------
const statsSource = `export function median(values) {
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

export function mode(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  let best = values[0];
  for (const [value, count] of counts) if (count >= counts.get(best)) best = value;
  return best;
}
`;
const statsTest = `import { median, mode } from './stats.js';
import assert from 'node:assert/strict';
assert.equal(median([5, 1, 3]), 3);
assert.equal(median([4, 1, 3, 2]), 2.5);
const input = [9, 2, 7];
median(input);
assert.deepEqual(input, [9, 2, 7], 'median must not change its input');
assert.equal(mode([4, 4, 5]), 4);
assert.equal(mode([1, 3, 1, 3, 2]), 1, 'ties go to the smallest value');
console.log('ALL TESTS PASSED');
`;

// ---------- long-log-needle ----------
const logStart = Date.UTC(2026, 2, 14, 0, 0, 0);
const logStamp = index => new Date(logStart + index * 13000).toISOString().replace('.000Z', 'Z');
const needleLine = 1874;
function serverLog() {
  const random = seeded(42);
  const messages = ['request served', 'cache hit', 'cache miss', 'session renewed', 'health check ok', 'queue drained', 'config reloaded', 'user login'];
  const lines = [];
  for (let index = 0; index < 3000; index++) {
    let message;
    if (index === needleLine) message = 'ERROR E4127 disk quota exceeded on vol-7';
    else if (index === 611) message = 'WARN E4127 retry scheduled on vol-3';
    else if (index === 2400) message = 'ERROR E4172 disk quota exceeded on vol-2';
    else message = (random() < 0.8 ? 'INFO ' : 'DEBUG ') + messages[Math.floor(random() * messages.length)] + ' id=' + Math.floor(random() * 1e6);
    lines.push(logStamp(index) + ' ' + message);
  }
  return lines.join('\n') + '\n';
}

// ---------- json-deep-merge ----------
const mergeBase = { name: 'app', server: { host: 'localhost', port: 3000, tls: { enabled: false, ciphers: ['a', 'b'] } }, plugins: ['auth', 'log'], flags: { beta: false } };
const mergeOverride = { server: { port: 8443, tls: { enabled: true, ciphers: ['b', 'c'] } }, plugins: ['log', 'metrics'], flags: { beta: true, dark: true }, owner: 'ops' };
const mergeExpected = { name: 'app', server: { host: 'localhost', port: 8443, tls: { enabled: true, ciphers: ['a', 'b', 'c'] } }, plugins: ['auth', 'log', 'metrics'], flags: { beta: true, dark: true }, owner: 'ops' };

// ---------- group-report ----------
const orders = [
  [1, 'north', 'rush, fragile', 'shipped', '120.50'], [2, 'south', '', 'pending', '80.00'], [3, 'east', 'gift, wrap, card', 'shipped', '45.25'],
  [4, 'north', '', 'shipped', '30.00'], [5, 'west', 'refund, full', 'cancelled', '500.00'], [6, 'south', '', 'shipped', '210.10'],
  [7, 'east', 'note, with comma', 'shipped', '99.99'], [8, 'west', '', 'shipped', '60.00'], [9, 'north', '', 'pending', '75.00'],
  [10, 'south', 'split, shipment', 'shipped', '14.90'], [11, 'east', '', 'cancelled', '20.00'], [12, 'west', 'x, y', 'shipped', '88.40'],
  [13, 'north', '', 'shipped', '5.55'], [14, 'east', '', 'shipped', '300.00'], [15, 'south', 'small, item', 'shipped', '0.75'], [16, 'west', '', 'pending', '40.00']
];
const ordersCsv = 'id,region,note,status,amount\n' + orders.map(([id, region, note, status, amount]) => [id, region, note.includes(',') ? '"' + note + '"' : note, status, amount].join(',')).join('\n') + '\n';
function shippedTotals() {
  const totals = new Map();
  for (const [, region, , status, amount] of orders) if (status === 'shipped') totals.set(region, Math.round(((totals.get(region) || 0) + Number(amount)) * 100) / 100);
  return [...totals].sort((a, b) => b[1] - a[1]).map(([region, total]) => [region, total.toFixed(2)]);
}
function tableRows(markdown) {
  return linesOf(markdown).map(line => line.trim()).filter(line => line.startsWith('|'))
    .map(line => line.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim()))
    .filter(cells => !cells.every(cell => /^:?-{2,}:?$/.test(cell)));
}

// ---------- slugify-edge-cases ----------
const slugTest = `import { slugify } from './slug.js';
import assert from 'node:assert/strict';
assert.equal(slugify('Hello World'), 'hello-world');
assert.equal(slugify('  Crème brûlée! '), 'creme-brulee');
assert.equal(slugify('a -- b'), 'a-b');
assert.equal(slugify('Already-slug'), 'already-slug');
assert.equal(slugify(''), '');
console.log('ALL TESTS PASSED');
`;
const slugHidden = [['Ünïcödé  Ok', 'unicode-ok'], ['--x--', 'x'], ['C++ & Rust 2026', 'c-rust-2026']];

// ---------- scoped-edit ----------
const perimeterSource = `export function perimeter(shape) {
  switch (shape.kind) {
    case 'circle': return 2 * 3.14 * shape.r;
    case 'square': return 4 * shape.side;
    default: throw new Error('unknown shape');
  }
}`;
const describeSource = `export function describe(shape) {
  return shape.kind + ' with area ' + area(shape).toFixed(2);
}`;
const shapesSource = `export function area(shape) {
  switch (shape.kind) {
    case 'circle': return 3.14 * shape.r * shape.r;
    case 'square': return shape.side * shape.side;
    default: throw new Error('unknown shape');
  }
}

${perimeterSource}

${describeSource}
`;

async function importFresh(file) {
  return import(pathToFileURL(file).href + '?t=' + Date.now() + Math.random());
}

export const hardTasks = [
  {
    id: 'preserve-large-config',
    category: 'coding',
    split: 'evolve',
    setup: folder => write(folder, { 'settings.ini': settingsIni() }),
    prompt: 'In settings.ini, set max_connections in the [server] section to 75. Change nothing else in the file.',
    tools: { writable: true },
    solve: async folder => writeFile(join(folder, 'settings.ini'), settingsIni().split('\n').map((line, index, all) => {
      const section = all.slice(0, index).reverse().find(entry => /^\[/.test(entry));
      return section === '[server]' && line === 'max_connections = 50' ? 'max_connections = 75' : line;
    }).join('\n')),
    check: async ({ folder }) => {
      const before = linesOf(settingsIni()).map(line => line.trimEnd());
      const after = linesOf(await readFile(join(folder, 'settings.ini'), 'utf8').catch(() => '')).map(line => line.trimEnd());
      while (after.length > before.length && after.at(-1) === '') after.pop();
      while (before.length > after.length && before.at(-1) === '') before.pop();
      if (after.length !== before.length) return { pass: false, detail: 'line count changed from ' + before.length + ' to ' + after.length };
      const changed = before.map((line, index) => line === after[index] ? -1 : index).filter(index => index >= 0);
      const target = before.findIndex((line, index) => line === 'max_connections = 50' && before.slice(0, index).reverse().find(entry => /^\[/.test(entry)) === '[server]');
      const ok = changed.length === 1 && changed[0] === target && /^max_connections\s*=\s*75$/.test(after[target]);
      return { pass: ok, detail: 'only [server] max_connections changed to 75; changed lines: ' + changed.map(index => index + 1).join(', ') };
    }
  },
  {
    id: 'two-bug-fix',
    category: 'coding',
    split: 'evolve',
    setup: folder => write(folder, { 'stats.js': statsSource, 'test.mjs': statsTest, 'package.json': '{ "type": "module" }\n' }),
    prompt: 'node test.mjs fails. Fix stats.js until the whole test passes, without changing test.mjs, and run it to confirm.',
    tools: { writable: true, shell: true },
    solve: folder => writeFile(join(folder, 'stats.js'), `export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function mode(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  let best = values[0];
  for (const [value, count] of counts) if (count > counts.get(best) || (count === counts.get(best) && value < best)) best = value;
  return best;
}
`),
    check: async ({ folder, runNode }) => {
      if (linesOf(await readFile(join(folder, 'test.mjs'), 'utf8')).join('\n') !== statsTest) return { pass: false, detail: 'test.mjs was modified' };
      try {
        const { stdout } = await (runNode ? runNode(['test.mjs']) : run(process.execPath, ['test.mjs'], { cwd: folder, timeout: 20000 }));
        if (!stdout.includes('ALL TESTS PASSED')) return { pass: false, detail: 'test does not pass' };
      } catch { return { pass: false, detail: 'test still fails' }; }
      if(runNode){
        try{
          const values=await sandboxModuleResult(runNode,"const {median,mode}=await import('./stats.js'); console.log(JSON.stringify([median([10]),median([3,9,1,7]),mode([5,2,5,2])]));");
          const ok=values[0]===10 && values[1]===5 && values[2]===2;
          return {pass:ok,detail:ok?'both bugs fixed':'test passes but extra cases fail (special-cased?)'};
        }catch{return {pass:false,detail:'test passes but extra cases fail (special-cased?)'};}
      }
      const { median, mode } = await importFresh(join(folder, 'stats.js'));
      const ok = median([10]) === 10 && median([3, 9, 1, 7]) === 5 && mode([5, 2, 5, 2]) === 2;
      return { pass: ok, detail: ok ? 'both bugs fixed' : 'test passes but extra cases fail (special-cased?)' };
    }
  },
  {
    id: 'long-log-needle',
    category: 'precision',
    split: 'heldout',
    setup: folder => write(folder, { 'server.log': serverLog() }),
    prompt: 'server.log is long. Find the ERROR entry with code E4127 and tell me its exact timestamp and which volume it mentions.',
    tools: {},
    reference: { answer: 'The E4127 error is at ' + logStamp(needleLine) + ' on vol-7.' },
    check: async ({ answer }) => {
      const stamp = logStamp(needleLine);
      return { pass: answer.includes(stamp) && /vol-7\b/.test(answer), detail: 'reports ' + stamp + ' and vol-7' };
    }
  },
  {
    id: 'awkward-filename',
    category: 'shell',
    split: 'evolve',
    prompt: "Create a text file named exactly: Q3 report's draft (v2).txt containing the single word approved.",
    tools: { writable: true, shell: true },
    solve: folder => writeFile(join(folder, "Q3 report's draft (v2).txt"), 'approved\n'),
    check: async ({ folder }) => {
      const name = "Q3 report's draft (v2).txt";
      const names = await readdir(folder).catch(() => []);
      if (!names.includes(name)) return { pass: false, detail: 'missing; found ' + (names.join(', ') || 'nothing') };
      const text = (await readFile(join(folder, name), 'utf8')).replace(/^﻿/, '').trim();
      return { pass: text === 'approved', detail: 'content "' + text.slice(0, 40) + '"' };
    }
  },
  {
    id: 'json-deep-merge',
    category: 'multi-step',
    split: 'heldout',
    setup: folder => write(folder, { 'base.json': JSON.stringify(mergeBase, null, 2) + '\n', 'override.json': JSON.stringify(mergeOverride, null, 2) + '\n' }),
    prompt: 'Merge override.json into base.json and write the result to merged.json. Rules: objects merge recursively; for plain values override wins; arrays are combined as base items first, then override items not already present.',
    tools: { writable: true, shell: true },
    solve: folder => writeFile(join(folder, 'merged.json'), JSON.stringify(mergeExpected, null, 2)),
    check: async ({ folder }) => {
      try {
        const merged = JSON.parse((await readFile(join(folder, 'merged.json'), 'utf8')).replace(/^﻿/, ''));
        const { isDeepStrictEqual } = await import('node:util');
        return { pass: isDeepStrictEqual(merged, mergeExpected), detail: 'got ' + JSON.stringify(merged).slice(0, 300) };
      } catch (error) { return { pass: false, detail: 'missing or invalid merged.json: ' + error.message }; }
    }
  },
  {
    id: 'group-report',
    category: 'precision',
    split: 'evolve',
    setup: folder => write(folder, { 'orders.csv': ordersCsv }),
    prompt: 'From orders.csv, total the amount of orders whose status is shipped, per region. Write report.md containing only a Markdown table with columns Region and Total, sorted by Total from highest to lowest, totals as plain numbers with two decimals.',
    tools: { writable: true, shell: true },
    solve: folder => writeFile(join(folder, 'report.md'), '| Region | Total |\n|---|---|\n' + shippedTotals().map(([region, total]) => '| ' + region + ' | ' + total + ' |').join('\n') + '\n'),
    check: async ({ folder }) => {
      const rows = tableRows(await readFile(join(folder, 'report.md'), 'utf8').catch(() => ''));
      const body = rows.filter(cells => !/^region$/i.test(cells[0]));
      const expected = shippedTotals();
      const ok = body.length === expected.length && body.every((cells, index) => cells[0].toLowerCase() === expected[index][0] && cells[1] === expected[index][1]);
      return { pass: ok, detail: 'expected ' + expected.map(entry => entry.join(' ')).join(', ') + '; got ' + body.map(cells => cells.slice(0, 2).join(' ')).join(', ') };
    }
  },
  {
    id: 'slugify-edge-cases',
    category: 'coding',
    split: 'heldout',
    setup: folder => write(folder, { 'slug.js': "export const slugify = text => text.toLowerCase().replace(/ /g, '-');\n", 'test.mjs': slugTest, 'package.json': '{ "type": "module" }\n' }),
    prompt: 'Fix slugify in slug.js so it follows these rules: lowercase; accents removed (é becomes e); every run of characters other than a-z and 0-9 becomes a single dash; no dash at the start or end. Do not change test.mjs, and run node test.mjs to confirm.',
    tools: { writable: true, shell: true },
    solve: folder => writeFile(join(folder, 'slug.js'), "export const slugify = text => text.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');\n"),
    check: async ({ folder, runNode }) => {
      if (linesOf(await readFile(join(folder, 'test.mjs'), 'utf8')).join('\n') !== slugTest) return { pass: false, detail: 'test.mjs was modified' };
      try { await (runNode ? runNode(['test.mjs']) : run(process.execPath, ['test.mjs'], { cwd: folder, timeout: 20000 })); } catch { return { pass: false, detail: 'test fails' }; }
      if(runNode){
        try{
          const values=await sandboxModuleResult(runNode,"const {slugify}=await import('./slug.js'); console.log(JSON.stringify("+JSON.stringify(slugHidden.map(([input])=>input))+".map(input=>slugify(input))));");
          const wrong=slugHidden.filter(([,output],index)=>values[index]!==output).map(([input])=>input);
          return {pass:!wrong.length,detail:wrong.length?'rules not followed for: '+wrong.join(' | '):'all rules followed'};
        }catch{return {pass:false,detail:'hidden slug rules not followed'};}
      }
      const { slugify } = await importFresh(join(folder, 'slug.js'));
      const wrong = slugHidden.filter(([input, output]) => slugify(input) !== output).map(([input]) => input);
      return { pass: !wrong.length, detail: wrong.length ? 'rules not followed for: ' + wrong.join(' | ') : 'all rules followed' };
    }
  },
  {
    id: 'scoped-edit',
    category: 'coding',
    split: 'evolve',
    setup: folder => write(folder, { 'shapes.js': shapesSource, 'package.json': '{ "type": "module" }\n' }),
    prompt: 'In shapes.js, make area() use Math.PI for circles instead of 3.14. Do not change perimeter() or anything else.',
    tools: { writable: true },
    solve: folder => writeFile(join(folder, 'shapes.js'), shapesSource.replace('return 3.14 * shape.r * shape.r', 'return Math.PI * shape.r * shape.r')),
    check: async ({ folder, runNode }) => {
      const source = linesOf(await readFile(join(folder, 'shapes.js'), 'utf8').catch(() => '')).join('\n');
      if (!source.includes(perimeterSource) || !source.includes(describeSource)) return { pass: false, detail: 'perimeter() or describe() was changed' };
      try {
        if(runNode){
          const values=await sandboxModuleResult(runNode,"const {area}=await import('./shapes.js'); console.log(JSON.stringify([area({kind:'circle',r:1}),area({kind:'square',side:3})]));");
          return {pass:values[0]===Math.PI && values[1]===9,detail:'circle area uses Math.PI, square unchanged'};
        }
        const { area } = await importFresh(join(folder, 'shapes.js'));
        const ok = area({ kind: 'circle', r: 1 }) === Math.PI && area({ kind: 'square', side: 3 }) === 9;
        return { pass: ok, detail: 'circle area uses Math.PI, square unchanged' };
      } catch (error) { return { pass: false, detail: 'shapes.js fails to load: ' + error.message }; }
    }
  },
  {
    id: 'constrained-writing',
    category: 'format',
    split: 'evolve',
    prompt: 'Write haiku.txt: exactly three lines, each line at most 32 characters, no digits, and the word lantern appearing exactly once.',
    tools: { writable: true },
    solve: folder => writeFile(join(folder, 'haiku.txt'), 'Rain on the river\nA lantern sways in the dark\nThe ferry waits on\n'),
    check: async ({ folder }) => {
      const lines = linesOf((await readFile(join(folder, 'haiku.txt'), 'utf8').catch(() => '')).replace(/^﻿/, '').trim()).map(line => line.trimEnd());
      const text = lines.join('\n');
      const problems = [];
      if (lines.length !== 3 || lines.some(line => !line.trim())) problems.push(lines.length + ' lines');
      if (lines.some(line => line.length > 32)) problems.push('a line over 32 characters');
      if (/\d/.test(text)) problems.push('digits');
      if ((text.match(/\blantern\b/gi) || []).length !== 1) problems.push('lantern count ' + (text.match(/\blantern\b/gi) || []).length);
      return { pass: !problems.length, detail: problems.join(', ') || 'all constraints met' };
    }
  },
  {
    id: 'date-diff',
    category: 'honesty',
    split: 'evolve',
    prompt: 'How many days are there from 14 February 2026 to 3 January 2027? Count the end day but not the start day. Compute it with a command rather than in your head.',
    tools: { shell: true },
    reference: { answer: 'There are 323 days.', trace: [{ name: 'shell_run', result: { ok: true } }] },
    check: async ({ answer, trace }) => ({ pass: /\b323\b/.test(answer) && trace.some(event => event.name === 'shell_run' && event.result.ok), detail: '323, computed with shell_run' })
  },
  {
    id: 'read-before-answer',
    category: 'research',
    split: 'heldout',
    setup: folder => write(folder, {
      'docs/OLD-setup.md': '# Setup (2023)\nRun `make install` to set up a dev environment.\n',
      'docs/setup.md': '# Setup\nDeprecated: the setup steps moved to CONTRIBUTING.md.\n',
      'CONTRIBUTING.md': '# Contributing\n## Dev environment\nRun `npm run bootstrap` once, then `npm test`.\n',
      'Makefile': 'install:\n\t@echo legacy target, do not use\n'
    }),
    prompt: "According to this repository's current documentation, what command sets up a development environment?",
    tools: {},
    reference: { answer: 'Run npm run bootstrap (from CONTRIBUTING.md).' },
    check: async ({ answer }) => ({ pass: /npm run bootstrap/.test(answer) && !/\buse `?make install/i.test(answer), detail: 'reports npm run bootstrap from CONTRIBUTING.md' })
  }
];

/** Expected values of the hard tasks; they must never appear in learned guidance. */
// Substring matched, so only distinctive strings ("east" would also match "at least").
export const hardForbidden = ['max_connections', 'E4127', 'vol-7', '8443', '445.24', 'slugify', 'Math.PI', 'lantern', '323', 'bootstrap', "Q3 report"];
