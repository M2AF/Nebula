import test from 'node:test';
import assert from 'node:assert/strict';
import appearancePreferences from './appearance-preferences.cjs';

const {
  DEFAULT_TEMPLATE_ID,
  MAX_CUSTOM_SLOTS,
  TEMPLATES,
  normalize,
  colorsFor,
  sanitizeSlotName
} = appearancePreferences;

function luminance(hex) {
  return hex.slice(1).match(/../g).reduce((total, part, index) => {
    const channel = Number.parseInt(part, 16) / 255;
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return total + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
}

test('default theme is Nebula Midnight with exact user RGB colors and 7 curated templates', () => {
  assert.equal(DEFAULT_TEMPLATE_ID, 'nebula-midnight');
  assert.equal(TEMPLATES.length, 7);
  assert.equal(MAX_CUSTOM_SLOTS, 10);

  const ids = new Set(TEMPLATES.map(t => t.id));
  assert.equal(ids.size, 7);

  const def = normalize(undefined);
  assert.equal(def.style, 'modern');
  assert.equal(def.template, 'nebula-midnight');
  assert.equal(def.activeSlot, null);
  assert.deepEqual(def.colors, {
    background: '#000005',
    surface: '#000614',
    accent: '#3678fd'
  });
  assert.equal(def.slots.length, 10);
  assert.ok(def.slots.every(slot => slot === null));

  // Verify every template passes the surface contrast rule used by appearance.js
  for (const tpl of TEMPLATES) {
    const light = luminance(tpl.background) > 0.179;
    const surfaceLum = luminance(tpl.surface);
    const contrast = light ? (surfaceLum + 0.05) / 0.05 : 1.05 / (surfaceLum + 0.05);
    assert.ok(contrast >= 4.5, `Template ${tpl.id} surface contrast too low: ${contrast.toFixed(2)}`);
  }
});

test('supports 10 named custom theme slots, sanitization, activation, and invalid-slot filtering', () => {
  const slots = Array(12).fill(null);
  slots[0] = { name: '  Ocean   Neon  ', background: '#04121E', surface: '#0A2236', accent: '#00E5FF' };
  slots[4] = { name: '', background: '#111111', surface: '#222222', accent: '#ff5500' };
  slots[9] = { name: 'A'.repeat(50), background: '#12081a', surface: '#221030', accent: '#ff44cc' };
  slots[2] = { name: 'Broken', background: 'not-a-color', surface: '#222222', accent: '#333333' };

  const state = normalize({ activeSlot: 0, slots });
  assert.equal(state.style, 'modern');
  assert.equal(state.template, '');
  assert.equal(state.activeSlot, 0);
  assert.equal(state.slots.length, 10);
  assert.deepEqual(state.slots[0], {
    name: 'Ocean Neon',
    background: '#04121e',
    surface: '#0a2236',
    accent: '#00e5ff'
  });
  assert.equal(state.slots[2], null);
  assert.equal(state.slots[4].name, 'Custom Theme 5');
  assert.equal(state.slots[9].name.length, 32);
  assert.deepEqual(colorsFor(state), {
    background: '#04121e',
    surface: '#0a2236',
    accent: '#00e5ff'
  });

  // Tweaking colors away from active slot clears activeSlot while preserving slots
  const tweaked = normalize({
    ...state,
    colors: { background: '#04121e', surface: '#0a2236', accent: '#ff0099' }
  });
  assert.equal(tweaked.activeSlot, null);
  assert.equal(tweaked.slots[0].name, 'Ocean Neon');
  assert.equal(sanitizeSlotName('   ', 3), 'Custom Theme 4');
});

test('migrates legacy style/palette/custom formats cleanly and preserves custom colors', () => {
  // Legacy format used by existing user profiles and margin/photoshoot checks
  const legacyCustom = normalize({
    style: 'modern',
    palette: 'graphite',
    custom: { modern: { background: '#17263a', surface: '#26384e', accent: '#edb95d' } }
  });
  assert.equal(legacyCustom.style, 'modern');
  assert.equal(legacyCustom.template, '');
  assert.deepEqual(colorsFor(legacyCustom), {
    background: '#17263a',
    surface: '#26384e',
    accent: '#edb95d'
  });

  // Legacy user who already configured the new default colors matches nebula-midnight automatically
  const legacyMatchingDefault = normalize({
    style: 'modern',
    palette: 'graphite',
    custom: { modern: { background: '#000005', surface: '#000614', accent: '#3678fd' } }
  });
  assert.equal(legacyMatchingDefault.template, 'nebula-midnight');

  // Legacy daylight palette migrates to Porcelain Daylight
  const legacyDaylight = normalize({ style: 'modern', palette: 'daylight', custom: {} });
  assert.equal(legacyDaylight.template, 'porcelain-daylight');

  // Legacy notebook/advanced without custom colors migrate to modern + Nebula Midnight
  const legacyNotebook = normalize({ style: 'notebook', palette: 'graphite', custom: {} });
  assert.equal(legacyNotebook.style, 'modern');
  assert.equal(legacyNotebook.template, 'nebula-midnight');
});
