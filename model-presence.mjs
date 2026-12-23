export function modelFamily(name = '') {
  return /muse[-_]?glimmer/i.test(name) ? 'muse' : /qwen/i.test(name) ? 'qwen' : /gemma/i.test(name) ? 'gemma' : 'other';
}
export function createModelPresence(root, model) {
  const sources = new Map();
  let selected = model, settleTimer;
  function render() {
    const primary = modelFamily(selected);
    for (const family of ['gemma', 'qwen', 'muse', 'other']) {
      const item = root.querySelector('[data-family="' + family + '"]');
      if (!item) continue;
      const activity = [...sources.values()].filter(value => modelFamily(value.model) === family);
      item.hidden = family !== primary && !activity.length;
      const state = ['thinking', 'speaking', 'loading', 'working', 'complete'].find(state => activity.some(value => value.state === state)) || 'idle';
      item.dataset.state = state;
      const name = family === 'other' ? selected : family === 'muse' ? 'Muse' : family === 'qwen' ? 'Qwen' : 'Gemma';
      item.title = name + ' · ' + state + (family === primary ? ' · main chat model' : ' · consulting');
      item.setAttribute('aria-label', item.title);
    }
    root.dataset.dual = String([...root.children].filter(item => !item.hidden).length > 1);
  }
  render();
  return {
    select(value) { if (value !== selected) { sources.delete('settle'); clearTimeout(settleTimer); } selected = value; render(); },
    activity({ source = 'chat', model, state }) {
      if (state === 'idle') sources.delete(source); else sources.set(source, { model, state });
      render();
    },
    finish() {
      sources.clear(); sources.set('settle', { model: selected, state: 'complete' }); render();
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => { sources.delete('settle'); render(); }, 1800);
    }
  };
}
