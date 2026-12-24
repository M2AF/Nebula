import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import * as M from './native/margin-photoshoot/js/model.js';
import {
  validateVector,
  drawVector,
  drawElementPreview,
  extractVectorColors,
  parseSvgToVector,
  getCatalogManifest,
  loadCategory,
  loadAllCategories,
  searchElements,
  createElementsStore,
  clearCatalogCache,
} from './native/margin-photoshoot/js/elements/index.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
}

function createMockCtx() {
  const ops = [];
  return {
    ops,
    fillStyle: null,
    strokeStyle: null,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    clearRect(...a) { ops.push(['clearRect', ...a]); },
    translate(...a) { ops.push(['translate', ...a]); },
    scale(...a) { ops.push(['scale', ...a]); },
    beginPath() { ops.push(['beginPath']); },
    closePath() { ops.push(['closePath']); },
    moveTo(...a) { ops.push(['moveTo', ...a]); },
    lineTo(...a) { ops.push(['lineTo', ...a]); },
    bezierCurveTo(...a) { ops.push(['bezierCurveTo', ...a]); },
    quadraticCurveTo(...a) { ops.push(['quadraticCurveTo', ...a]); },
    ellipse(...a) { ops.push(['ellipse', ...a]); },
    rect(...a) { ops.push(['rect', ...a]); },
    roundRect(...a) { ops.push(['roundRect', ...a]); },
    fill(rule) { ops.push(['fill', this.fillStyle, rule]); },
    stroke() { ops.push(['stroke', this.strokeStyle, this.lineWidth]); },
  };
}

// =============================================================================
// 1. Catalogue consistency, counts, licenses, and preserved shapes
// =============================================================================
test('manifest and catalogue meet asset counts, category coverage, and license manifest', async () => {
  clearCatalogCache();
  const manifest = await getCatalogManifest();
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.offline, true);
  assert.ok(Array.isArray(manifest.licenses) && manifest.licenses.length >= 1);
  assert.equal(manifest.categories.length, 12);
  assert.ok(manifest.counts.shapesAndDecorations >= 50, `Expected >= 50 shapes/decorations, got ${manifest.counts.shapesAndDecorations}`);
  assert.ok(manifest.counts.vectorGraphicsAndIcons >= 200, `Expected >= 200 vector graphics/icons, got ${manifest.counts.vectorGraphicsAndIcons}`);

  const chunks = await loadAllCategories();
  const seenIds = new Set();
  const seenGeoms = new Set();
  let total = 0;

  for (let i = 0; i < manifest.categories.length; i++) {
    const meta = manifest.categories[i];
    const chunk = chunks[i];
    assert.equal(chunk.category, meta.id);
    assert.equal(chunk.items.length, meta.count, `Category ${meta.id} count mismatch`);
    assert.ok(chunk.items.length > 0, `Category ${meta.id} must not be empty`);

    for (const item of chunk.items) {
      total++;
      assert.ok(!seenIds.has(item.id), `Duplicate ID: ${item.id}`);
      seenIds.add(item.id);
      assert.ok(item.license && item.source, `Missing license/source on ${item.id}`);
      assert.ok(Array.isArray(item.keywords) && item.keywords.length > 0, `Missing keywords on ${item.id}`);

      if (item.spec.kind === 'shape') {
        const layer = M.shapeLayer(item.spec);
        assert.equal(layer.type, 'shape');
        assert.equal(layer.shape, item.spec.shape);
      } else {
        assert.equal(item.spec.kind, 'vector');
        assert.equal(validateVector(item.spec), true, `Invalid vector spec: ${item.id}`);
        const geomSig = item.spec.paths.map(p => p.d).join('|');
        assert.ok(!seenGeoms.has(geomSig), `Duplicate recolour/geometry found: ${item.id}`);
        seenGeoms.add(geomSig);
      }
    }
  }

  assert.equal(total, manifest.counts.total);
  assert.equal(manifest.licenses.reduce((s, l) => s + l.assetCount, 0), total);
});

test('all 10 existing Photoshoot shape choices are preserved with shapeLayer compatibility', async () => {
  const shapesChunk = await loadCategory('shapes');
  const nativeShapes = shapesChunk.items.filter(it => it.spec.kind === 'shape');
  assert.equal(nativeShapes.length, 10);
  const expectedNames = [
    'Square', 'Rounded square', 'Circle', 'Triangle', 'Star',
    'Hexagon', 'Arrow', 'Pill badge', 'Line', 'Banner',
  ];
  assert.deepEqual(nativeShapes.map(it => it.name), expectedNames);
  for (const item of nativeShapes) {
    const layer = M.shapeLayer(item.spec);
    assert.equal(layer.type, 'shape');
    assert.ok(layer.width > 0 && layer.height > 0);
  }
});

test('module boundary rules: no app.js imports and scoped styles.css', async () => {
  const dir = path.resolve('native/margin-photoshoot/js/elements');
  const files = await fs.readdir(dir);
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const src = await fs.readFile(path.join(dir, file), 'utf8');
    assert.ok(!/from\s+['"][^'"]*app\.js['"]/.test(src), `${file} must not import app.js`);
  }
  const css = await fs.readFile(path.join(dir, 'styles.css'), 'utf8');
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...stripped.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim()).filter(Boolean);
  assert.ok(selectors.length > 10);
  for (const selGroup of selectors) {
    for (const sel of selGroup.split(',').map(s => s.trim())) {
      assert.ok(sel.startsWith('.ps-el'), `CSS selector must be scoped under .ps-el, got: ${sel}`);
    }
  }
});

// =============================================================================
// 2. Vector validation & rendering contract
// =============================================================================
test('validateVector accepts valid specs and rejects invalid/relative/unsafe specs', () => {
  const valid = {
    kind: 'vector',
    name: 'Diamond',
    viewBox: [0, 0, 100, 100],
    paths: [{d: 'M50 10 L90 50 L50 90 L10 50 Z', fill: '#5e18ea', stroke: 'none', strokeWidth: 0, fillRule: 'nonzero'}],
  };
  assert.equal(validateVector(valid), true);
  // Layer object omitting kind is also valid
  const layerLike = {name: 'Diamond', viewBox: [0, 0, 100, 100], paths: valid.paths};
  assert.equal(validateVector(layerLike), true);

  // Reject relative commands
  assert.equal(validateVector({...valid, paths: [{...valid.paths[0], d: 'M10 10 l20 20 z'}]}), false);
  // Reject non-hex colors
  assert.equal(validateVector({...valid, paths: [{...valid.paths[0], fill: 'red'}]}), false);
  assert.equal(validateVector({...valid, paths: [{...valid.paths[0], fill: '#fff'}]}), false);
  assert.equal(validateVector({...valid, paths: [{...valid.paths[0], stroke: 'url(#grad)'}]}), false);
  // Reject bad strokeWidth or fillRule
  assert.equal(validateVector({...valid, paths: [{...valid.paths[0], strokeWidth: -1}]}), false);
  assert.equal(validateVector({...valid, paths: [{...valid.paths[0], fillRule: 'invalid'}]}), false);
  // Reject bad viewBox
  assert.equal(validateVector({...valid, viewBox: [0, 0, 0, 100]}), false);
  assert.equal(validateVector({...valid, viewBox: [0, 0, -10, 100]}), false);
  assert.equal(validateVector({...valid, viewBox: [0, 0, NaN, 100]}), false);
  // Reject empty paths or wrong kind
  assert.equal(validateVector({...valid, paths: []}), false);
  assert.equal(validateVector({...valid, kind: 'shape'}), false);
  assert.equal(validateVector(null), false);
});

test('drawVector calls resolvePaint for visible fills/strokes and supports recolouring', () => {
  const spec = {
    kind: 'vector',
    name: 'Two-tone badge',
    viewBox: [0, 0, 100, 100],
    paths: [
      {d: 'M10 10 L90 10 L90 90 L10 90 Z', fill: '#5e18ea', stroke: 'none', strokeWidth: 0, fillRule: 'nonzero'},
      {d: 'M20 50 L80 50', fill: 'none', stroke: '#ffffff', strokeWidth: 4, fillRule: 'nonzero'},
      {d: 'M0 0 L10 10', fill: 'none', stroke: '#123456', strokeWidth: 0, fillRule: 'nonzero'}, // invisible stroke
    ],
  };

  assert.deepEqual(extractVectorColors(spec), ['#5e18ea', '#ffffff']);

  const ctx = createMockCtx();
  const calls = [];
  const ok = drawVector(ctx, spec, (hex, pathIndex, kind) => {
    calls.push({hex, pathIndex, kind});
    if (kind === 'fill' && hex === '#5e18ea') return 'MOCK_GRADIENT_PAINT';
    return '#ff00aa';
  });
  assert.equal(ok, true);
  assert.deepEqual(calls, [
    {hex: '#5e18ea', pathIndex: 0, kind: 'fill'},
    {hex: '#ffffff', pathIndex: 1, kind: 'stroke'},
  ]);
  const fillOps = ctx.ops.filter(o => o[0] === 'fill');
  const strokeOps = ctx.ops.filter(o => o[0] === 'stroke');
  assert.equal(fillOps.length, 1);
  assert.equal(fillOps[0][1], 'MOCK_GRADIENT_PAINT');
  assert.equal(strokeOps.length, 1);
  assert.equal(strokeOps[0][1], '#ff00aa');
  assert.equal(strokeOps[0][2], 4);

  // Preview helper handles both vector and native shape specs
  const previewCtx = createMockCtx();
  assert.equal(drawElementPreview(previewCtx, spec, 64, 64), true);
  assert.equal(drawElementPreview(previewCtx, {kind: 'shape', shape: 'star', width: 100, height: 100, fill: '#5e18ea'}, 64, 64), true);
});

// =============================================================================
// 3. Safe SVG parsing & malicious SVG rejection
// =============================================================================
test('parseSvgToVector parses valid SVG shapes, relative paths, and nested transforms', () => {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <title>Custom Star Badge</title>
    <g transform="translate(10, 20) scale(2)" fill="#f0a">
      <rect x="0" y="0" width="20" height="10" rx="2"/>
      <circle cx="15" cy="15" r="5" style="fill: rgb(16, 185, 129); stroke: white; stroke-width: 1.5"/>
      <path d="m 0 0 l 10 5 h 5 v -5 z" fill="gold"/>
    </g>
  </svg>`;

  const res = parseSvgToVector(svg, {name: 'fallback.svg'});
  assert.equal(res.ok, true, res.error);
  assert.equal(res.spec.kind, 'vector');
  assert.equal(res.spec.name, 'Custom Star Badge');
  assert.deepEqual(res.spec.viewBox, [0, 0, 100, 100]);
  assert.equal(res.spec.paths.length, 3);
  assert.equal(res.spec.paths[0].fill, '#ff00aa');
  assert.equal(res.spec.paths[1].fill, '#10b981');
  assert.equal(res.spec.paths[1].stroke, '#ffffff');
  assert.equal(res.spec.paths[1].strokeWidth, 3); // 1.5 * scale(2)
  assert.equal(res.spec.paths[2].fill, '#ffd700');
  assert.equal(validateVector(res.spec), true);
  // Ensure no lowercase relative commands survive
  for (const p of res.spec.paths) {
    assert.ok(!/[mlhvcsqtaz]/.test(p.d.replace(/e[+-]?\d+/gi, '')), `Found relative command in: ${p.d}`);
  }
});

test('parseSvgToVector rejects scripts, events, remote refs, XXE, style urls, and oversize input', () => {
  const maliciousCases = [
    ['script tag', '<svg viewBox="0 0 10 10"><script>alert(1)</script><rect width="10" height="10"/></svg>'],
    ['onclick handler', '<svg viewBox="0 0 10 10"><rect width="10" height="10" onclick="alert(1)"/></svg>'],
    ['onload handler', '<svg viewBox="0 0 10 10" onload="fetch(1)"><circle cx="5" cy="5" r="4"/></svg>'],
    ['foreignObject', '<svg viewBox="0 0 10 10"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src=x onerror=alert(1)></body></foreignObject></svg>'],
    ['external image', '<svg viewBox="0 0 10 10"><image href="https://evil.example/tracker.png" width="10" height="10"/></svg>'],
    ['use xlink', '<svg viewBox="0 0 10 10"><use xlink:href="https://evil.example/a.svg#x"/></svg>'],
    ['DOCTYPE/ENTITY XXE', '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'],
    ['xml-stylesheet', '<?xml-stylesheet type="text/css" href="https://evil.example/x.css"?><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'],
    ['CSS url() in style', '<svg viewBox="0 0 10 10"><rect width="10" height="10" style="fill: url(https://evil.example/p)"/></svg>'],
    ['animate tag', '<svg viewBox="0 0 10 10"><rect width="10" height="10"><animate attributeName="x" from="0" to="10"/></rect></svg>'],
    ['style tag', '<svg viewBox="0 0 10 10"><style>@import url(https://evil.example/a.css);</style><rect width="10" height="10"/></svg>'],
    ['javascript link', '<svg viewBox="0 0 10 10"><a href="javascript:alert(1)"><rect width="10" height="10"/></a></svg>'],
    ['CDATA block', '<svg viewBox="0 0 10 10"><![CDATA[raw]]><rect width="10" height="10"/></svg>'],
    ['empty svg', '<svg viewBox="0 0 10 10"></svg>'],
    ['malformed xml', '<svg viewBox="0 0 10 10"><rect width="10" height="10"></svg>'],
    ['oversized svg', '<svg viewBox="0 0 10 10">' + ' '.repeat(270 * 1024) + '<rect width="10" height="10"/></svg>'],
    ['too many paths', '<svg viewBox="0 0 10 10">' + '<rect width="1" height="1"/>'.repeat(140) + '</svg>'],
  ];

  for (const [label, payload] of maliciousCases) {
    const res = parseSvgToVector(payload);
    assert.equal(res.ok, false, `Expected "${label}" to be rejected`);
    assert.ok(typeof res.error === 'string' && res.error.length > 0);
  }
});

// =============================================================================
// 4. Search & offline persistence store
// =============================================================================
test('searchElements finds built-in and uploaded items by name and keyword', async () => {
  const starResults = await searchElements('sparkle');
  assert.ok(starResults.length >= 2);
  assert.ok(starResults.some(r => r.id === 'sh-sparkle-4'));

  const shapesOnly = await searchElements('circle', {categoryId: 'shapes'});
  assert.ok(shapesOnly.some(r => r.id === 'shape-circle'));
  assert.ok(shapesOnly.every(r => r.category === 'shapes'));

  const customUpload = {
    id: 'svg-custom-1',
    name: 'Brand Mascot Logo',
    category: 'uploads',
    keywords: ['upload', 'mascot', 'brand'],
    spec: {
      kind: 'vector',
      name: 'Brand Mascot Logo',
      viewBox: [0, 0, 50, 50],
      paths: [{d: 'M10 10 L40 10 L40 40 L10 40 Z', fill: '#5e18ea', stroke: 'none', strokeWidth: 0, fillRule: 'nonzero'}],
    },
  };
  const customResults = await searchElements('mascot', {customItems: [customUpload]});
  assert.equal(customResults.length, 1);
  assert.equal(customResults[0].id, 'svg-custom-1');
});

test('elements store persists recents, favourites, personal collections, and SVG uploads offline', () => {
  const storage = createMemoryStorage();
  const store1 = createElementsStore(storage);

  // Recents deduplication and MRU order
  store1.recordRecent('shape-square');
  store1.recordRecent('stk-rocket');
  store1.recordRecent('shape-square');
  assert.deepEqual(store1.getRecents(), ['shape-square', 'stk-rocket']);

  // Favourites toggle
  assert.equal(store1.toggleFavourite('stk-rocket'), true);
  assert.equal(store1.isFavourite('stk-rocket'), true);

  // Personal collections
  const col = store1.createCollection('Social Launch');
  assert.ok(col && col.id);
  assert.equal(store1.addToCollection(col.id, 'stk-rocket'), true);
  assert.equal(store1.addToCollection(col.id, 'bdg-award-seal'), true);
  assert.equal(store1.renameCollection(col.id, 'Launch Kit'), true);

  // Uploaded SVG
  const parsed = parseSvgToVector('<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="15" fill="#5e18ea"/></svg>', {name: 'Dot.svg'});
  assert.equal(parsed.ok, true);
  const uploaded = store1.addUpload(parsed.spec, 'Brand Dot');
  assert.ok(uploaded && uploaded.id);
  store1.addToCollection(col.id, uploaded.id);

  // Simulate app restart with fresh store instance on same storage
  const store2 = createElementsStore(storage);
  assert.deepEqual(store2.getRecents(), ['shape-square', 'stk-rocket']);
  assert.deepEqual(store2.getFavourites(), ['stk-rocket']);
  const cols2 = store2.getCollections();
  assert.equal(cols2.length, 1);
  assert.equal(cols2[0].name, 'Launch Kit');
  assert.deepEqual(cols2[0].itemIds, [uploaded.id, 'bdg-award-seal', 'stk-rocket']);
  assert.equal(store2.getUploads().length, 1);
  assert.equal(store2.getUploads()[0].name, 'Brand Dot');

  // Removing upload cleans up collection references too
  assert.equal(store2.removeUpload(uploaded.id), true);
  assert.equal(store2.getUploads().length, 0);
  assert.ok(!store2.getCollections()[0].itemIds.includes(uploaded.id));
});
