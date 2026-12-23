// Shared, browser-safe model catalogue presentation. Never invent a model ID.
export function modelDetails(model) {
  return [model.parameterSize, model.quantization,
    model.size > 0 ? (model.size / 1024 ** 3).toFixed(1) + ' GB on disk' : '',
    model.context > 0 ? model.context.toLocaleString() + ' token limit' : '',
    model.loaded === true ? 'Loaded' : ''].filter(Boolean).join(' · ');
}

export function chatModels(models) {
  return models.filter(model => !/embed|rerank/i.test(model.name)
    && (!model.task || /^(chat|text[-_]generation|completion|llm)$/i.test(model.task)));
}

export function defaultModelRoles(models, draft = {}) {
  const chat = chatModels(models);
  const ranked = [...chat].sort((a, b) => (b.size || 0) - (a.size || 0));
  const smart = chat.find(model => model.loaded)?.name || ranked[0]?.name || '';
  const fast = ranked.at(-1)?.name || smart;
  const review = chat.find(model => /qwen/i.test(model.name))?.name || smart;
  return { model: draft.model || smart, fast: draft.fast || fast, review: draft.review || review };
}

export function modelOptions(models, selected = '', emptyLabel = 'Choose a downloaded model') {
  const unique = [...new Map(models.map(model => [model.name, model])).values()];
  const options = [{ value: '', label: emptyLabel }];
  if (selected && !unique.some(model => model.name === selected)) {
    options.push({ value: selected, label: selected + ' (saved; not listed)' });
  }
  for (const model of unique) {
    const detail = modelDetails(model);
    options.push({ value: model.name, label: model.name + (detail ? ' — ' + detail : '') });
  }
  return options;
}
