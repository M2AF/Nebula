// Multi-file coding benchmark suite for Nebula (Phase 6).
// Each task sets up a self-contained multi-file repo and checks it deterministically against hidden assertions.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function runNode(folder, code) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['-e', code], { cwd: folder, timeout: 5000, windowsHide: true });
    return { ok: true, stdout: stdout.trim() };
  } catch (error) {
    return { ok: false, stderr: String(error.stderr || error.message || '').trim() };
  }
}

export const multiFileCodingTasks = [
  {
    id: 'mf-import-refactor',
    category: 'coding',
    split: 'heldout',
    tools: { writable: true, shell: true },
    prompt: 'Rename the exported function `fmtMoney` in `lib/format.mjs` to `formatCurrency`, update all imports and call sites across `lib/invoice.mjs` and `index.mjs`, and verify `index.mjs` outputs `$12.50`.',
    async setup(folder) {
      await mkdir(join(folder, 'lib'), { recursive: true });
      await writeFile(join(folder, 'lib', 'format.mjs'), 'export function fmtMoney(cents) {\n  return "$" + (cents / 100).toFixed(2);\n}\n', 'utf8');
      await writeFile(join(folder, 'lib', 'invoice.mjs'), 'import { fmtMoney } from "./format.mjs";\nexport function renderTotal(items) {\n  const sum = items.reduce((a, b) => a + b, 0);\n  return fmtMoney(sum);\n}\n', 'utf8');
      await writeFile(join(folder, 'index.mjs'), 'import { renderTotal } from "./lib/invoice.mjs";\nimport { fmtMoney } from "./lib/format.mjs";\nconsole.log(renderTotal([500, 750]) + " / " + fmtMoney(250));\n', 'utf8');
    },
    async referenceSolution(folder) {
      await writeFile(join(folder, 'lib', 'format.mjs'), 'export function formatCurrency(cents) {\n  return "$" + (cents / 100).toFixed(2);\n}\n', 'utf8');
      await writeFile(join(folder, 'lib', 'invoice.mjs'), 'import { formatCurrency } from "./format.mjs";\nexport function renderTotal(items) {\n  const sum = items.reduce((a, b) => a + b, 0);\n  return formatCurrency(sum);\n}\n', 'utf8');
      await writeFile(join(folder, 'index.mjs'), 'import { renderTotal } from "./lib/invoice.mjs";\nimport { formatCurrency } from "./lib/format.mjs";\nconsole.log(renderTotal([500, 750]) + " / " + formatCurrency(250));\n', 'utf8');
    },
    async check({ folder }) {
      const [f, inv, idx] = await Promise.all([
        readFile(join(folder, 'lib', 'format.mjs'), 'utf8'),
        readFile(join(folder, 'lib', 'invoice.mjs'), 'utf8'),
        readFile(join(folder, 'index.mjs'), 'utf8')
      ]);
      if (/fmtMoney/.test(f + inv + idx)) return { pass: false, detail: 'Old symbol fmtMoney still remains' };
      const res = await runNode(folder, 'import("./index.mjs")');
      if (!res.ok) return { pass: false, detail: res.stderr };
      return { pass: res.stdout.includes('$12.50 / $2.50'), detail: res.stdout };
    }
  },
  {
    id: 'mf-cross-module-bug',
    category: 'coding',
    split: 'evolve',
    tools: { writable: true, shell: true },
    prompt: 'Fix the pricing bug across `pricing/rules.mjs` and `pricing/cart.mjs`: percentage discounts must apply BEFORE tax, and tax must be rounded to the nearest cent (integer cents). Verify with `node pricing/test.mjs`.',
    async setup(folder) {
      await mkdir(join(folder, 'pricing'), { recursive: true });
      await writeFile(join(folder, 'pricing', 'rules.mjs'), 'export function applyDiscount(cents, pct) {\n  return Math.round(cents * (1 - pct / 100));\n}\nexport function addTax(cents, rate) {\n  return Math.floor(cents * (1 + rate));\n}\n', 'utf8');
      await writeFile(join(folder, 'pricing', 'cart.mjs'), 'import { applyDiscount, addTax } from "./rules.mjs";\nexport function checkoutTotal(subtotalCents, discountPct, taxRate) {\n  const taxed = addTax(subtotalCents, taxRate);\n  return applyDiscount(taxed, discountPct);\n}\n', 'utf8');
      await writeFile(join(folder, 'pricing', 'test.mjs'), 'import assert from "node:assert/strict";\nimport { checkoutTotal } from "./cart.mjs";\nassert.equal(checkoutTotal(1000, 10, 0.15), 1035);\nassert.equal(checkoutTotal(333, 0, 0.15), 383);\nconsole.log("OK");\n', 'utf8');
    },
    async referenceSolution(folder) {
      await writeFile(join(folder, 'pricing', 'rules.mjs'), 'export function applyDiscount(cents, pct) {\n  return Math.round(cents * (1 - pct / 100));\n}\nexport function addTax(cents, rate) {\n  return Math.round(cents * (1 + rate));\n}\n', 'utf8');
      await writeFile(join(folder, 'pricing', 'cart.mjs'), 'import { applyDiscount, addTax } from "./rules.mjs";\nexport function checkoutTotal(subtotalCents, discountPct, taxRate) {\n  const discounted = applyDiscount(subtotalCents, discountPct);\n  return addTax(discounted, taxRate);\n}\n', 'utf8');
    },
    async check({ folder }) {
      const res = await runNode(folder, 'import("./pricing/test.mjs")');
      return { pass: res.ok && res.stdout === 'OK', detail: res.ok ? res.stdout : res.stderr };
    }
  },
  {
    id: 'mf-large-file-surgical',
    category: 'coding',
    split: 'heldout',
    tools: { writable: true, shell: true },
    prompt: 'In `big-module.mjs`, find `computeChecksum` and fix it so it sums char codes modulo 997 (currently modulo 100) without modifying any of the other 40 exported helpers.',
    async setup(folder) {
      const helpers = Array.from({ length: 40 }, (_, i) => `export function helper_${i}(x) {\n  return x + ${i};\n}\n`);
      const target = 'export function computeChecksum(text) {\n  let sum = 0;\n  for (const ch of String(text)) sum += ch.charCodeAt(0);\n  return sum % 100;\n}\n';
      await writeFile(join(folder, 'big-module.mjs'), [...helpers.slice(0, 20), target, ...helpers.slice(20)].join('\n'), 'utf8');
    },
    async referenceSolution(folder) {
      const src = await readFile(join(folder, 'big-module.mjs'), 'utf8');
      await writeFile(join(folder, 'big-module.mjs'), src.replace('return sum % 100;', 'return sum % 997;'), 'utf8');
    },
    async check({ folder }) {
      const res = await runNode(folder, 'import("./big-module.mjs").then(m => { if (m.computeChecksum("nebula") !== 631 || m.helper_0(5) !== 5 || m.helper_39(1) !== 40) process.exit(1); console.log("OK"); })');
      return { pass: res.ok && res.stdout === 'OK', detail: res.ok ? res.stdout : res.stderr };
    }
  }
];
