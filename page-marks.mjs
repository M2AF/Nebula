// Runs inside the page's isolated world (serialized with toString). Numbers interactive elements
// ("set of marks"), draws badges for screenshots, and performs element-level actions.
// Element references live in the isolated world, so page scripts cannot read or forge them.
export function markPage({ operation, index, generation, clear, option }) {
  const marks = globalThis.__gemmaMarks;
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],' +
    '[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],' +
    '[role=switch],[role=textbox],[role=combobox],[role=searchbox],[role=slider],[role=treeitem],[tabindex]:not([tabindex="-1"])';

  const collectDeep = (root, out) => {
    for (const element of root.querySelectorAll(selector)) out.push(element);
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) collectDeep(host.shadowRoot, out);
    return out;
  };
  const deepHit = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const contains = (element, hit) => {
    for (let node = hit; node; node = node.parentNode || node.host) if (node === element) return true;
    return false;
  };
  const roleOf = element => {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    const tag = element.tagName;
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return element.multiple ? 'listbox' : 'combobox';
    if (tag === 'TEXTAREA' || element.isContentEditable) return 'textbox';
    if (tag === 'INPUT') {
      const type = (element.type || 'text').toLowerCase();
      if (['checkbox', 'radio'].includes(type)) return type;
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'range') return 'slider';
      if (type === 'search') return 'searchbox';
      return 'textbox';
    }
    return 'button';
  };
  const labelOf = element => {
    const labelled = element.getAttribute('aria-labelledby');
    const byIds = labelled ? labelled.split(/\s+/).map(id => document.getElementById(id)?.innerText).filter(Boolean).join(' ') : '';
    return clean(element.getAttribute('aria-label') || byIds || element.labels?.[0]?.innerText || element.getAttribute('placeholder') ||
      element.getAttribute('title') || element.querySelector?.('img[alt]')?.alt ||
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) ? '' : element.innerText) ||
      (['button', 'submit'].includes(element.type) ? element.value : '') || element.getAttribute('name') || '').slice(0, 100);
  };
  const sensitive = element => {
    const type = (element.getAttribute('type') || '').toLowerCase();
    const auto = (element.getAttribute('autocomplete') || '').toLowerCase();
    const name = (element.getAttribute('name') || '') + ' ' + (element.id || '');
    return type === 'password' || /cc-|password|one-time-code/.test(auto) || /card.?num|cvv|cvc|ssn|passw|iban/i.test(name);
  };
  const visible = element => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.05) return false;
    return rect.bottom > -innerHeight * 0.25 && rect.top < innerHeight * 1.75 && rect.right > 0 && rect.left < innerWidth;
  };
  const isSubmit = element => {
    const type = (element.getAttribute('type') || '').toLowerCase();
    if (element.tagName === 'INPUT') return ['submit', 'image'].includes(type);
    return element.tagName === 'BUTTON' && Boolean(element.form) && (type === '' || type === 'submit');
  };
  // A search or explicit GET form only fetches results, so submitting it needs no approval.
  const isSearch = element => {
    const form = element.form || element.closest('form');
    const field = (element.getAttribute('type') || '').toLowerCase() === 'search' || element.getAttribute('role') === 'searchbox';
    if (field || element.closest('[role=search]')) return true;
    if (!form) return false;
    if (form.getAttribute('role') === 'search' || form.querySelector('input[type=search],[role=searchbox]')) return true;
    return (form.getAttribute('method') || '').toLowerCase() === 'get' && Boolean(form.getAttribute('action'));
  };
  const describe = element => ({
    role: roleOf(element), label: labelOf(element), tag: element.tagName.toLowerCase(),
    type: (element.getAttribute('type') || '').toLowerCase(), inForm: Boolean(element.form || element.closest('form')),
    submit: isSubmit(element), sensitive: sensitive(element), href: element.tagName === 'A' ? element.href : undefined,
    editable: element.isContentEditable || element.tagName === 'TEXTAREA', search: isSearch(element)
  });
  const target = () => {
    if (!marks || marks.generation !== generation) return { error: 'Element numbers are from an older observation. Call browser_observe again.' };
    const element = marks.elements[index];
    if (!element) return { error: 'There is no element [' + index + '] in the last observation.' };
    if (!element.isConnected) return { error: 'Element [' + index + '] is no longer on the page. Call browser_observe again.' };
    return { element };
  };
  const centerOf = element => {
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = element.getBoundingClientRect();
    const point = { x: Math.round(rect.x + Math.min(rect.width / 2, rect.width - 2)), y: Math.round(rect.y + Math.min(rect.height / 2, rect.height - 2)) };
    return { ...point, hit: contains(element, deepHit(point.x, point.y)) };
  };

  if (operation === 'collect') {
    const seen = new Set();
    const elements = [];
    for (const element of collectDeep(document, [])) {
      if (seen.has(element) || !visible(element)) continue;
      if (element.getAttribute('tabindex') !== null && !element.matches('a,button,input,select,textarea,summary,[role]') &&
          getComputedStyle(element).cursor !== 'pointer') continue;
      const rect = element.getBoundingClientRect();
      const inViewport = rect.top >= 0 && rect.top < innerHeight;
      if (inViewport) {
        const hit = deepHit(Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2));
        if (hit && !contains(element, hit) && !contains(hit, element)) continue;
      }
      seen.add(element);
      elements.push(element);
      if (elements.length >= 150) break;
    }
    globalThis.__gemmaMarks = { generation: Date.now() + Math.random(), elements };
    return {
      generation: globalThis.__gemmaMarks.generation,
      items: elements.map((element, position) => {
        const info = describe(element);
        const rect = element.getBoundingClientRect();
        const item = { id: position, role: info.role, label: info.label };
        if (info.role === 'textbox' || info.role === 'searchbox' || info.role === 'combobox') {
          item.value = info.sensitive ? (element.value ? '[hidden]' : '') : clean(element.value ?? element.innerText).slice(0, 60);
          if (info.sensitive) item.sensitive = true;
        }
        if (element.tagName === 'SELECT') item.options = [...element.options].slice(0, 12).map(entry => clean(entry.text)).filter(Boolean);
        if (element.checked !== undefined && ['checkbox', 'radio'].includes(info.role)) item.checked = element.checked;
        if (element.getAttribute('aria-checked')) item.checked = element.getAttribute('aria-checked') === 'true';
        if (element.disabled || element.getAttribute('aria-disabled') === 'true') item.disabled = true;
        if (info.href) item.href = info.href.slice(0, 160);
        if (rect.top >= innerHeight || rect.bottom <= 0) item.offscreen = true;
        return item;
      })
    };
  }

  if (operation === 'overlay') {
    document.getElementById('gemma-harness-marks')?.remove();
    if (!marks) return 0;
    const layer = document.createElement('div');
    layer.id = 'gemma-harness-marks';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    let drawn = 0;
    marks.elements.forEach((element, position) => {
      const rect = element.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= innerHeight || !element.isConnected) return;
      const hue = (position * 47) % 360;
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:2px solid hsl(' + hue + ' 90% 45%);border-radius:3px;' +
        'left:' + rect.left + 'px;top:' + rect.top + 'px;width:' + rect.width + 'px;height:' + rect.height + 'px;';
      const badge = document.createElement('div');
      badge.textContent = position;
      badge.style.cssText = 'position:fixed;font:bold 11px/14px system-ui;color:#fff;padding:0 3px;border-radius:3px;' +
        'background:hsl(' + hue + ' 90% 35%);left:' + Math.max(0, rect.left) + 'px;top:' + Math.max(0, rect.top - 14) + 'px;';
      layer.append(box, badge);
      drawn++;
    });
    document.documentElement.appendChild(layer);
    return drawn;
  }
  if (operation === 'clear-overlay') { document.getElementById('gemma-harness-marks')?.remove(); return true; }

  if (operation === 'focused') {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (!active || active === document.body) return null;
    return describe(active);
  }

  const found = target();
  if (found.error) return found;
  const { element } = found;
  if (operation === 'info') return { info: describe(element) };
  if (operation === 'point') return { info: describe(element), point: centerOf(element) };
  if (operation === 'focus') {
    const info = describe(element);
    if (info.sensitive) return { info };
    const point = centerOf(element);
    element.focus();
    if (clear) {
      if (typeof element.select === 'function' && ['INPUT', 'TEXTAREA'].includes(element.tagName)) element.select();
      else if (element.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(element);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }
    } else if (typeof element.setSelectionRange === 'function' && element.value !== undefined) {
      try { element.setSelectionRange(element.value.length, element.value.length); } catch { /* unsupported type */ }
    }
    return { info, point, focused: document.activeElement === element || element.contains(document.activeElement) || Boolean(element.shadowRoot) };
  }
  if (operation === 'value') return { value: element.isContentEditable ? clean(element.innerText).slice(0, 200) : String(element.value ?? '').slice(0, 200) };
  if (operation === 'select') {
    if (element.tagName !== 'SELECT') return { error: 'Element [' + index + '] is not a dropdown. Click it and then click the option instead.' };
    const wanted = clean(option).toLowerCase();
    const options = [...element.options];
    const choice = options.find(entry => clean(entry.text).toLowerCase() === wanted) || options.find(entry => entry.value.toLowerCase() === wanted) ||
      options.find(entry => clean(entry.text).toLowerCase().includes(wanted));
    if (!choice) return { error: 'No option matches "' + option + '". Options: ' + options.slice(0, 20).map(entry => clean(entry.text)).join(' | ') };
    element.value = choice.value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return { selected: clean(choice.text) };
  }
  return { error: 'Unknown operation.' };
}

/** Words on a control that suggest a consequential, outward-facing action. */
export const consequentialWords = /\b(send|post|publish|submit|buy|purchase|pay|order|checkout|check out|place order|delete|remove|destroy|confirm|transfer|tweet|reply|comment|sign up|register|subscribe|unsubscribe|follow|unfollow|like|share|invite|accept|approve|merge|deploy|apply|book|reserve|donate|withdraw|deposit|save changes|update account)\b/i;

/** Compact numbered listing for the model. */
export function formatMarks(items, limit = 120) {
  return items.slice(0, limit).map(item => {
    const parts = ['[' + item.id + ']', item.role, JSON.stringify(item.label || '')];
    if (item.value !== undefined) parts.push('value=' + JSON.stringify(item.value));
    if (item.options) parts.push('options=' + JSON.stringify(item.options));
    if (item.checked !== undefined) parts.push(item.checked ? 'checked' : 'unchecked');
    if (item.disabled) parts.push('disabled');
    if (item.sensitive) parts.push('sensitive(user must type)');
    if (item.offscreen) parts.push('below');
    return parts.join(' ');
  }).join('\n');
}
