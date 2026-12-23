function initializeAppearance(initial) {
  const {
    DEFAULT_TEMPLATE_ID,
    MAX_CUSTOM_SLOTS,
    TEMPLATES,
    sanitizeSlotName,
    normalize,
    colorsFor
  } = appearancePreferences;

  const root = document.documentElement;
  const get = id => document.getElementById(id);
  const templatesHost = get('theme-templates');
  const slotsHost = get('theme-slots');
  const activeBadge = get('theme-active-badge');
  const slotsCount = get('theme-slots-count');
  const slotNameInput = get('theme-slot-name');
  const slotSelect = get('theme-slot-select');
  const slotSaveBtn = get('theme-slot-save');
  const resetBtn = get('theme-reset');
  const status = get('theme-status');
  const inputs = Object.fromEntries(['background', 'surface', 'accent'].map(key => [key, get('theme-' + key)]));
  const hexLabels = Object.fromEntries(['background', 'surface', 'accent'].map(key => [key, get('theme-' + key + '-hex')]));

  let current = normalize(initial);
  let saved = current;
  let revision = 0;
  let selectedSlotIndex = defaultSlotIndex(current);

  function defaultSlotIndex(state) {
    if (Number.isInteger(state.activeSlot)) return state.activeSlot;
    const firstEmpty = state.slots.findIndex(slot => !slot);
    return firstEmpty >= 0 ? firstEmpty : 0;
  }

  function luminance(hex) {
    return hex.slice(1).match(/../g).reduce((total, part, index) => {
      const channel = Number.parseInt(part, 16) / 255;
      const linear = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      return total + linear * [.2126, .7152, .0722][index];
    }, 0);
  }

  function applySwatches(el, colors) {
    el.style.setProperty('--swatch-bg', colors.background);
    el.style.setProperty('--swatch-surface', colors.surface);
    el.style.setProperty('--swatch-accent', colors.accent);
  }

  function createMiniPreview(colors) {
    const preview = document.createElement('div');
    preview.className = 'theme-preview';
    preview.setAttribute('aria-hidden', 'true');
    applySwatches(preview, colors);
    const rail = document.createElement('div');
    rail.className = 'theme-preview-rail';
    const main = document.createElement('div');
    main.className = 'theme-preview-main';
    const bar = document.createElement('div');
    bar.className = 'theme-preview-bar';
    const pill = document.createElement('div');
    pill.className = 'theme-preview-pill';
    main.append(bar, pill);
    preview.append(rail, main);
    return preview;
  }

  function buildTemplates() {
    if (!templatesHost) return;
    templatesHost.textContent = '';
    for (const tpl of TEMPLATES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-card';
      btn.dataset.templateId = tpl.id;
      btn.setAttribute('aria-pressed', 'false');

      const preview = createMiniPreview(tpl);
      const meta = document.createElement('div');
      meta.className = 'theme-card-meta';
      const head = document.createElement('div');
      head.className = 'theme-card-head';
      const name = document.createElement('span');
      name.className = 'theme-card-name';
      name.textContent = tpl.name;
      head.append(name);
      if (tpl.isDefault) {
        const tag = document.createElement('span');
        tag.className = 'theme-card-tag';
        tag.textContent = 'Default';
        head.append(tag);
      }
      const desc = document.createElement('span');
      desc.className = 'theme-card-desc';
      desc.textContent = tpl.description;
      meta.append(head, desc);
      btn.append(preview, meta);

      btn.addEventListener('click', () => {
        const prevExisting = current.slots[selectedSlotIndex];
        const firstEmpty = current.slots.findIndex(slot => !slot);
        if (firstEmpty >= 0) selectedSlotIndex = firstEmpty;
        if (slotNameInput && prevExisting && slotNameInput.value.trim() === prevExisting.name) {
          slotNameInput.value = '';
          slotNameInput.placeholder = `Custom Theme ${selectedSlotIndex + 1}`;
        }
        void save({
          ...current,
          template: tpl.id,
          activeSlot: null,
          colors: { background: tpl.background, surface: tpl.surface, accent: tpl.accent }
        }, `Applied ${tpl.name} theme.`);
      });
      templatesHost.append(btn);
    }
  }

  function renderSlotOptions(state) {
    if (!slotSelect) return;
    slotSelect.textContent = '';
    for (let i = 0; i < MAX_CUSTOM_SLOTS; i++) {
      const slot = state.slots[i];
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = slot ? `Slot ${i + 1} — ${slot.name}` : `Slot ${i + 1} (Empty)`;
      slotSelect.append(opt);
    }
    slotSelect.value = String(selectedSlotIndex);
    if (slotSaveBtn) {
      slotSaveBtn.textContent = state.slots[selectedSlotIndex] ? 'Update slot' : 'Save theme';
    }
  }

  function renderSlots(state) {
    if (!slotsHost) return;
    slotsHost.textContent = '';
    const used = state.slots.filter(Boolean).length;
    if (slotsCount) slotsCount.textContent = `${used} / ${MAX_CUSTOM_SLOTS} saved`;

    for (let i = 0; i < MAX_CUSTOM_SLOTS; i++) {
      const slot = state.slots[i];
      const isActive = state.activeSlot === i && Boolean(slot);
      const isTargeted = selectedSlotIndex === i;

      const wrap = document.createElement('div');
      wrap.className = 'theme-slot' + (slot ? '' : ' is-empty') + (isActive ? ' is-active' : '') + (isTargeted && !isActive ? ' is-targeted' : '');
      wrap.dataset.slotIndex = String(i);

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'theme-slot-apply';
      applyBtn.setAttribute('aria-pressed', String(isActive));

      const dots = document.createElement('span');
      dots.className = 'theme-slot-dots';
      dots.setAttribute('aria-hidden', 'true');
      if (slot) applySwatches(dots, slot);
      for (const cls of ['dot-bg', 'dot-surface', 'dot-accent']) {
        const dot = document.createElement('span');
        dot.className = 'theme-slot-dot ' + cls;
        dots.append(dot);
      }

      const text = document.createElement('span');
      text.className = 'theme-slot-text';
      const title = document.createElement('span');
      title.className = 'theme-slot-title';
      title.textContent = slot ? slot.name : `Slot ${i + 1}`;
      const sub = document.createElement('span');
      sub.className = 'theme-slot-sub';
      sub.textContent = slot
        ? (isActive ? `Slot ${i + 1} · Active` : `Slot ${i + 1} · ${slot.accent.toUpperCase()}`)
        : 'Empty · Click to pick slot';
      text.append(title, sub);
      applyBtn.append(dots, text);

      if (slot) {
        applyBtn.addEventListener('click', () => {
          selectedSlotIndex = i;
          if (slotNameInput) slotNameInput.value = slot.name;
          void save({
            ...current,
            template: '',
            activeSlot: i,
            colors: { background: slot.background, surface: slot.surface, accent: slot.accent }
          }, `Applied custom theme "${slot.name}".`);
        });
      } else {
        applyBtn.addEventListener('click', () => {
          const prevExisting = current.slots[selectedSlotIndex];
          selectedSlotIndex = i;
          renderSlotOptions(current);
          renderSlots(current);
          if (slotNameInput) {
            if (prevExisting && slotNameInput.value.trim() === prevExisting.name) slotNameInput.value = '';
            slotNameInput.placeholder = `Custom Theme ${i + 1}`;
            slotNameInput.focus();
          }
          if (status) status.textContent = `Slot ${i + 1} selected — enter a name and click Save theme.`;
        });
      }

      wrap.append(applyBtn);

      if (slot) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'theme-slot-delete';
        delBtn.textContent = '×';
        delBtn.title = `Clear Slot ${i + 1} (${slot.name})`;
        delBtn.setAttribute('aria-label', `Clear Slot ${i + 1} (${slot.name})`);
        delBtn.addEventListener('click', event => {
          event.stopPropagation();
          const nextSlots = current.slots.slice();
          nextSlots[i] = null;
          const nextActive = current.activeSlot === i ? null : current.activeSlot;
          selectedSlotIndex = i;
          if (slotNameInput) slotNameInput.value = '';
          void save({
            ...current,
            activeSlot: nextActive,
            slots: nextSlots
          }, `Cleared Slot ${i + 1} ("${slot.name}").`);
        });
        wrap.append(delBtn);
      }

      slotsHost.append(wrap);
    }
  }

  function activeThemeLabel(state) {
    if (Number.isInteger(state.activeSlot) && state.slots[state.activeSlot]) {
      return `Slot ${state.activeSlot + 1}: ${state.slots[state.activeSlot].name}`;
    }
    const tpl = TEMPLATES.find(item => item.id === state.template);
    if (tpl) return tpl.name;
    return 'Custom (unsaved)';
  }

  function show(state) {
    current = normalize(state);
    const colors = colorsFor(current);
    root.dataset.workspaceStyle = 'modern';
    root.setAttribute('data-custom-theme', '');
    const light = luminance(colors.background) > .179;
    root.toggleAttribute('data-light-theme', light);

    for (const [key, input] of Object.entries(inputs)) {
      if (input) input.value = colors[key];
      if (hexLabels[key]) hexLabels[key].textContent = colors[key].toUpperCase();
      root.style.setProperty('--chosen-' + key, colors[key]);
    }
    const surface = luminance(colors.surface);
    const surfaceContrast = light ? (surface + .05) / .05 : 1.05 / (surface + .05);
    root.style.setProperty('--safe-surface', surfaceContrast < 4.5 ? colors.background : colors.surface);
    root.style.setProperty('--accent-ink', luminance(colors.accent) > .179 ? '#000' : '#fff');

    if (activeBadge) activeBadge.textContent = activeThemeLabel(current);
    if (templatesHost) {
      for (const btn of templatesHost.querySelectorAll('.theme-card')) {
        const matched = current.activeSlot === null && btn.dataset.templateId === current.template;
        btn.setAttribute('aria-pressed', String(matched));
      }
    }
    renderSlotOptions(current);
    renderSlots(current);
  }

  async function save(state, message = '') {
    show(state);
    if (status) status.textContent = message;
    const id = ++revision;
    try {
      saved = normalize(await window.workspace.saveAppearance(current));
      if (id === revision) show(saved);
    } catch (error) {
      if (id === revision) {
        show(saved);
        if (status) status.textContent = error.message;
      }
    }
  }

  function editedColorsState() {
    const colors = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.toLowerCase()]));
    return {
      ...current,
      template: '',
      activeSlot: null,
      colors
    };
  }

  function saveToSelectedSlot() {
    const idx = Math.max(0, Math.min(MAX_CUSTOM_SLOTS - 1, Number.parseInt(slotSelect?.value ?? String(selectedSlotIndex), 10) || 0));
    selectedSlotIndex = idx;
    const name = sanitizeSlotName(slotNameInput?.value, idx);
    const colors = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.toLowerCase()]));
    const nextSlots = current.slots.slice();
    nextSlots[idx] = { name, ...colors };
    if (slotNameInput) slotNameInput.value = name;
    void save({
      ...current,
      template: '',
      activeSlot: idx,
      colors,
      slots: nextSlots
    }, `Saved "${name}" to Slot ${idx + 1}.`);
  }

  buildTemplates();
  if (Number.isInteger(current.activeSlot) && current.slots[current.activeSlot] && slotNameInput) {
    slotNameInput.value = current.slots[current.activeSlot].name;
  }
  show(current);

  for (const input of Object.values(inputs)) {
    if (!input) continue;
    input.addEventListener('input', () => show(editedColorsState()));
    input.addEventListener('change', () => void save(editedColorsState()));
  }

  if (slotSelect) {
    slotSelect.addEventListener('change', () => {
      const prevExisting = current.slots[selectedSlotIndex];
      selectedSlotIndex = Math.max(0, Math.min(MAX_CUSTOM_SLOTS - 1, Number.parseInt(slotSelect.value, 10) || 0));
      const existing = current.slots[selectedSlotIndex];
      if (slotNameInput) {
        const typed = slotNameInput.value.trim();
        const wasPreviousSlotName = Boolean(prevExisting && typed === prevExisting.name);
        if (existing) {
          if (!typed || wasPreviousSlotName) slotNameInput.value = existing.name;
        } else if (wasPreviousSlotName) {
          slotNameInput.value = '';
        }
        slotNameInput.placeholder = existing ? existing.name : `Custom Theme ${selectedSlotIndex + 1}`;
      }
      renderSlotOptions(current);
      renderSlots(current);
    });
  }

  if (slotSaveBtn) {
    slotSaveBtn.addEventListener('click', saveToSelectedSlot);
  }
  if (slotNameInput) {
    slotNameInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveToSelectedSlot();
      }
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const def = TEMPLATES.find(item => item.id === DEFAULT_TEMPLATE_ID) || TEMPLATES[0];
      const prevExisting = current.slots[selectedSlotIndex];
      const firstEmpty = current.slots.findIndex(slot => !slot);
      if (firstEmpty >= 0) selectedSlotIndex = firstEmpty;
      if (slotNameInput && prevExisting && slotNameInput.value.trim() === prevExisting.name) {
        slotNameInput.value = '';
        slotNameInput.placeholder = `Custom Theme ${selectedSlotIndex + 1}`;
      }
      void save({
        ...current,
        template: def.id,
        activeSlot: null,
        colors: { background: def.background, surface: def.surface, accent: def.accent }
      }, `Reset colors to ${def.name} (custom slots kept).`);
    });
  }

  return 'modern';
}
