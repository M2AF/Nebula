const appearancePreferences = (() => {
  const MAX_CUSTOM_SLOTS = 10;
  const MAX_SLOT_NAME = 32;
  const DEFAULT_TEMPLATE_ID = 'nebula-midnight';

  const TEMPLATES = [
    {
      id: 'nebula-midnight',
      name: 'Nebula Midnight',
      description: 'Deep obsidian & electric cobalt',
      isDefault: true,
      background: '#000005',
      surface: '#000614',
      accent: '#3678fd'
    },
    {
      id: 'cosmic-violet',
      name: 'Cosmic Violet',
      description: 'Ultraviolet dark & amethyst',
      background: '#090612',
      surface: '#140f24',
      accent: '#a855f7'
    },
    {
      id: 'emerald-noir',
      name: 'Emerald Noir',
      description: 'Forest carbon & crisp jade',
      background: '#060d0b',
      surface: '#0d1b16',
      accent: '#10b981'
    },
    {
      id: 'obsidian-amber',
      name: 'Obsidian Amber',
      description: 'Warm charcoal & molten gold',
      background: '#0c0a09',
      surface: '#191512',
      accent: '#f59e0b'
    },
    {
      id: 'crimson-dusk',
      name: 'Crimson Dusk',
      description: 'Velvet plum & vivid rose',
      background: '#0e080c',
      surface: '#1c1118',
      accent: '#f43f5e'
    },
    {
      id: 'nordic-frost',
      name: 'Nordic Frost',
      description: 'Soft slate & icy sky blue',
      background: '#0f172a',
      surface: '#1e293b',
      accent: '#38bdf8'
    },
    {
      id: 'porcelain-daylight',
      name: 'Porcelain Daylight',
      description: 'Crisp light & royal cobalt',
      background: '#f8fafc',
      surface: '#eef2f7',
      accent: '#2563eb'
    }
  ];

  const templateMap = Object.fromEntries(TEMPLATES.map(item => [item.id, item]));
  const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

  function cleanColors(colors) {
    if (!colors || !hex(colors.background) || !hex(colors.surface) || !hex(colors.accent)) return null;
    return {
      background: colors.background.toLowerCase(),
      surface: colors.surface.toLowerCase(),
      accent: colors.accent.toLowerCase()
    };
  }

  function sanitizeSlotName(name, index = 0) {
    const cleaned = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_SLOT_NAME);
    return cleaned || `Custom Theme ${index + 1}`;
  }

  function sameColors(a, b) {
    return Boolean(a && b && a.background === b.background && a.surface === b.surface && a.accent === b.accent);
  }

  function matchTemplate(colors) {
    const clean = cleanColors(colors);
    if (!clean) return null;
    return TEMPLATES.find(item => sameColors(item, clean)) || null;
  }

  function templateColors(id) {
    const entry = templateMap[id] || templateMap[DEFAULT_TEMPLATE_ID];
    return { background: entry.background, surface: entry.surface, accent: entry.accent };
  }

  function normalizeSlots(rawSlots) {
    const slots = Array(MAX_CUSTOM_SLOTS).fill(null);
    if (!Array.isArray(rawSlots)) return slots;
    for (let i = 0; i < MAX_CUSTOM_SLOTS; i++) {
      const entry = rawSlots[i];
      if (!entry || typeof entry !== 'object') continue;
      const colors = cleanColors(entry);
      if (!colors) continue;
      slots[i] = {
        name: sanitizeSlotName(entry.name, i),
        background: colors.background,
        surface: colors.surface,
        accent: colors.accent
      };
    }
    return slots;
  }

  function normalize(value) {
    const slots = normalizeSlots(value?.slots);
    let template = '';
    let activeSlot = null;
    let colors = null;

    if (value && typeof value === 'object') {
      // 1. New format: explicit colors / template / activeSlot
      const directColors = cleanColors(value.colors);
      const validSlotIndex = Number.isInteger(value.activeSlot) && value.activeSlot >= 0 && value.activeSlot < MAX_CUSTOM_SLOTS && slots[value.activeSlot];

      if (validSlotIndex) {
        activeSlot = value.activeSlot;
        const slot = slots[activeSlot];
        colors = directColors || { background: slot.background, surface: slot.surface, accent: slot.accent };
        // If user tweaked colors away from the slot, keep activeSlot only if colors still match
        if (!sameColors(colors, slot)) activeSlot = null;
      } else if (directColors) {
        colors = directColors;
      }

      if (!colors && typeof value.template === 'string' && Object.hasOwn(templateMap, value.template)) {
        template = value.template;
        colors = templateColors(template);
      }

      // 2. Legacy format compatibility ({ style, palette, custom: { modern: { background, surface, accent } } })
      if (!colors && value.custom && typeof value.custom === 'object') {
        const legacyStyle = typeof value.style === 'string' ? value.style : 'modern';
        const legacyCustom = cleanColors(value.custom[legacyStyle]) || cleanColors(value.custom.modern);
        if (legacyCustom) colors = legacyCustom;
      }

      // 3. Legacy flat format ({ background, accent })
      if (!colors && !value.style && hex(value.background) && hex(value.accent)) {
        const bg = value.background.toLowerCase();
        const ac = value.accent.toLowerCase();
        const retired = ['#151817/#b4e8c6', '#101827/#80b8f8', '#21192b/#c6a5f2', '#241b18/#ffae81'];
        const pair = bg + '/' + ac;
        if (pair === '#edf0f5/#2258ab') {
          template = 'porcelain-daylight';
          colors = templateColors(template);
        } else if (!retired.includes(pair)) {
          colors = { background: bg, surface: hex(value.surface) ? value.surface.toLowerCase() : bg, accent: ac };
        }
      }

      // 4. Legacy daylight palette without custom colors migrates to Porcelain Daylight
      if (!colors && value.palette === 'daylight') {
        template = 'porcelain-daylight';
        colors = templateColors(template);
      }
    }

    if (!colors) {
      template = DEFAULT_TEMPLATE_ID;
      colors = templateColors(DEFAULT_TEMPLATE_ID);
    }

    if (activeSlot === null) {
      if (typeof value?.template === 'string' && Object.hasOwn(templateMap, value.template) && sameColors(colors, templateMap[value.template])) {
        template = value.template;
      } else {
        const matched = matchTemplate(colors);
        template = matched ? matched.id : '';
      }
    } else {
      template = '';
    }

    return {
      style: 'modern',
      template,
      activeSlot,
      colors,
      slots
    };
  }

  function colorsFor(state) {
    const normalized = normalize(state);
    return { ...normalized.colors };
  }

  return {
    DEFAULT_TEMPLATE_ID,
    MAX_CUSTOM_SLOTS,
    MAX_SLOT_NAME,
    TEMPLATES,
    sanitizeSlotName,
    matchTemplate,
    normalize,
    colorsFor
  };
})();
if (typeof module === 'object') module.exports = appearancePreferences;
