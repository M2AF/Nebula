import { calculate } from './calculator.mjs';
import { standaloneMath } from './chat-context.mjs';
import { succeeded } from './run-outcome.mjs';

const vmTask = /\b(noca|ubuntu|vm|virtual machine)\b/i;
export const isVmTask = text => vmTask.test(text);

const groups = [
  ['code', /\b(code|debug|refactor|bug|build|tests?|repo|function|implement|compile|lint|typescript|javascript|python|npm)\b|\.(?:m?js|tsx?|py|rs|cpp)\b/i, /^(workspace_|shell_|wsl_|explore_codebase|review_changes|github)/],
  ['photo', /\b(photoshoot|layers?|crop|resize|retouch|rotate|filter)\b/i, /^(photo_|image_layers_)/],
  ['image', /\b(images?|draw|picture|illustration|background|logo|photos?|transparent|3d|render|blender)\b/i, /^(image_|background_|model3d|blender|.*_blender_)/],
  ['pdf', /\bpdf\b/i, /^pdf_/],
  ['markdown', /\b(?:markdown|md|margin\s+markdown)\b|\.(?:md|markdown)\b/i, /^md_/],
  ['word', /\b(word|docx|document)\b/i, /^word_/],
  ['video', /\b(video|mp4|timeline|clip)\b/i, /^video_/],
  ['web', /\b(web|browse|browser|online|research|website|internet|sources?|search the web)\b|https?:\/\//i, /^browser_/],
  ['office', /\b(office|delegate|delegation|swarm)\b/i, /office|^swarm_/],
  ['files', /\b(file|folder|directory|save|create|write|edit|rename|delete|copy|move)\b/i, /^(workspace_|pc_find|pc_read)/],
  ['desktop-vm', vmTask, /^mcp_noca_/]
];
export function categoryFor(task) {
  return groups.find(([, pattern]) => pattern.test(task))?.[0] || 'general';
}

// Offered whenever a large tool set is routed, if the run has them.
export const baseTools = ['calculate','tool_search','todo_write','skill_load','memory_search','second_opinion','cpu_second_opinion',
  'workspace_list','workspace_read','workspace_search'];

// "Post it to Slack" or "query my-db" names a connected server; its words may be joined by a space, - or _.
function namesServer(server, text) {
  const parts = String(server).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return parts.length > 0 && new RegExp('\\b' + parts.join('[\\s_-]?') + '\\b', 'i').test(text);
}

// Preserve tiny custom tool sets. Filtering a handler never grants or changes permissions.
// context: the previous request, so a follow-up ("now do the same for page 3") keeps its apps after the current
// request's own. servers: tool name -> connector server, so a server the user names gets its tools first.
// base, limit and bytes size the set; limit counts the base names, bytes only the tools routing adds.
// Essential tools ranked first within each routed group so interleaved truncation never drops save/export/open.
const groupPriority = {
  browser: ['browser_search', 'browser_open', 'browser_observe', 'browser_read', 'browser_follow_link'],
  markdown: ['md_open', 'md_read', 'md_replace', 'md_save', 'md_new', 'md_list'],
  word: ['word_open', 'word_read', 'word_command', 'word_save', 'word_commands', 'word_state', 'word_files'],
  pdf: ['pdf_list', 'pdf_open', 'pdf_read_page', 'pdf_find', 'pdf_save', 'pdf_edit_text'],
  photo: ['photo_new', 'photo_open', 'photo_canvas', 'photo_add_text', 'photo_add_shape', 'photo_edit_layer', 'photo_export', 'photo_save', 'photo_layer_action', 'photo_state', 'photo_files'],
  video: ['video_open', 'video_import', 'video_command', 'video_export', 'video_save', 'video_state', 'video_files'],
  office: ['mcp_office_delegate_task', 'mcp_office_read_task', 'mcp_office_wait_for_task', 'mcp_office_list_tasks'],
  files: ['workspace_read', 'workspace_write', 'workspace_edit', 'workspace_list', 'workspace_search']
};

function orderQueue(groupId, list) {
  const rank = groupPriority[groupId];
  if (!rank || list.length <= 1) return list;
  const index = new Map(rank.map((name, i) => [name, i]));
  return [...list].sort((a, b) => (index.get(a) ?? 999) - (index.get(b) ?? 999));
}

export function routeTools(task, handlers, { target, github, skill, activeApp, context = '', servers = new Map(), base = baseTools, limit = 28, bytes: budget = 14500 } = {}) {
  const selected = new Set([...base].filter(name => handlers.has(name)));
  const query = task + (target ? ' browser' : '') + (skill ? ' ' + String(skill).slice(0,180) : '');
  const matches = groups.filter(([,pattern]) => pattern.test(query));
  const active = groups.find(([id]) => id === ({ margin:'markdown', photoshoot:'photo', pdf:'pdf', word:'word', video:'video' })[activeApp]);
  // An ambiguous edit can refer to the visible tab. A named editor or coding task wins.
  if (active && !matches.some(([id])=>!['files','word'].includes(id)) &&
      /\b(this|that|here|current|selection|selected|it|page|layer|clip|document|heading|paragraph|tab|caption)\b/i.test(task) &&
      !/\b(?:docx|word|source code)\b/i.test(task)) {
    if (matches.includes(active)) matches.splice(matches.indexOf(active),1);
    matches.unshift(active);
  }
  const carried = context ? groups.filter(group => !matches.includes(group) && group[1].test(context)) : [];
  const names = [...handlers.keys()];
  const explicit = new Set(query.toLowerCase().match(/\b\w+_\w+\b/g));
  for (const name of names) if (explicit.has(name.toLowerCase()) || (github && name.startsWith('github'))) selected.add(name);
  const named = [...new Set(servers.values())].filter(server => namesServer(server, task));
  // Interleave groups so a cross-app request sees tools for each requested app.
  const queues = [...named.map(server => { const list = names.filter(name => servers.get(name) === server); return budget > 6000 ? orderQueue(server, list) : list; }),
    ...[...matches, ...carried].map(([id, , prefix]) => { const list = names.filter(name => prefix.test(name)); return budget > 6000 ? orderQueue(id, list) : list; })];
  let bytes = 0;
  for (let i=0; i<names.length && selected.size<limit; i++) for (const queue of queues) {
    const name = queue[i];
    if (!name || selected.has(name) || selected.size >= limit) continue;
    const size = JSON.stringify(handlers.get(name).definition).length;
    if (bytes + size > budget) continue;
    bytes += size;
    selected.add(name);
  }
  return selected;
}

// Only carry a failure across turns when the user is retrying that task.
export function retryCount(messages,task,regenerate=false) {
  if (!regenerate && !/^(?:again|retry|try again|continue|keep going|still (?:broken|fails)|fix that)\b/i.test(task) &&
      messages.findLast(m=>m.role==='user')?.content!==task) return 0;
  const prior=messages.findLast(m=>m.role==='assistant')?.telemetry;
  return ['failed','partial','blocked'].includes(prior?.outcome) && prior.reason!=='denied'
    ? 1 + Number(!!(prior.stalls || prior.corrections || prior.toolErrors)) : 0;
}

// Avoid unloading a warm Smart model when recent successful runs show that
// even loading Fast would take longer than completing comparable Smart work.
export function preferWarmSmart(rows, {backend,smart,fast,task}) {
  const eligible=rows.filter(r=>r.schema===2 && r.backend===backend && !r.peerCalls &&
    succeeded(r.outcome) && r.category===categoryFor(task));
  const warm=eligible.filter(r=>r.model===smart && r.profile==='smart' && !r.initialLoads &&
    !r.modelReloads && r.wallTimeMs>0).map(r=>r.wallTimeMs);
  const cold=eligible.filter(r=>r.model===fast && r.profile==='fast' && r.initialLoads===1 &&
    !r.modelReloads && r.loadMs>0).map(r=>r.loadMs);
  const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  return warm.length>=3 && cold.length>=3 && median(cold)>=median(warm);
}

export async function availableProfile(settings, task, options, inventory, switchCost) {
  const proposed=chooseProfile(settings,task,options);
  if (proposed===settings || proposed.deterministic) return proposed;
  const unsloth=settings.inferenceBackend==='unsloth';
  const model=proposed.useFast ? (unsloth?settings.unslothFastModel:settings.fastModel)
    : (unsloth?settings.unslothReviewModel:settings.cpuModel);
  // An unreachable catalogue or absent model must never change the saved selection.
  try {
    if (!(await inventory())?.has(model)) return settings;
    if (proposed.useFast && await switchCost?.(model)) return settings;
    return proposed;
  }
  catch { return settings; }
}

// Check auto-selected models before sending a user prompt or invoking tools.
// A manual selection remains authoritative even if its model cannot load.
export async function prepareAdaptiveRoute(preferred, fallback, { prepare, probe, signal, onFallback }) {
  if (!fallback) {
    await prepare(preferred);
    return preferred;
  }
  try {
    await prepare(preferred);
    await probe(preferred);
    signal?.throwIfAborted();
    return preferred;
  } catch (error) {
    signal?.throwIfAborted();
    onFallback?.(preferred, fallback, error);
    await prepare(fallback);
    signal?.throwIfAborted();
    return fallback;
  }
}

/** Whether the configured CPU helper can take a chat: second opinions on, an Ollama CPU model set, not Quality mode. */
export const cpuHelperConfigured = settings => Boolean(settings.cpuAdvisor && settings.cpuModel && !settings.qualityMode
  && (settings.inferenceBackend ?? 'ollama') === 'ollama');

/**
 * Auto routing (`adaptive`) for one task. A manual choice (adaptive off, a forced skill, an explicit Fast or CPU
 * model, a peer request or attachments) is returned unchanged. Clearly cheap tasks avoid the GPU:
 * - a message that is only arithmetic is answered by the calculator, without loading a model ({ deterministic });
 * - a simple chat while another workload holds the GPU (`gpuReserved`) goes to the configured CPU helper.
 */
export function chooseProfile(settings, task, { adaptive, simple, attached, forced, peer, failures = 0, gpuReserved = false } = {}) {
  if (!adaptive || forced || peer || attached || settings.useCpuModel || settings.useFast) return settings;
  const expression = standaloneMath(task);
  if (expression) {
    try { return { ...settings, deterministic: { tool: 'calculate', expression, result: calculate(expression).result } }; }
    catch { /* not computable here (division by zero, overflow): the model explains it */ }
  }
  if (gpuReserved && simple && cpuHelperConfigured(settings)) return { ...settings, useCpuModel: true, useFast: false, cpuHelperRoute: true };
  const unsloth = settings.inferenceBackend === 'unsloth';
  const fast = unsloth ? settings.unslothFastModel : settings.fastModel;
  const quality = unsloth ? settings.unslothReviewModel : settings.cpuModel;
  if (settings.qualityMode && quality && (failures >= 2 || /\b(complex|architecture|root cause|race condition|multi.file|deep review)\b/i.test(task))) {
    return { ...settings, useCpuModel: true, useFast: false };
  }
  if (fast && (simple || /^(?:classify|summari[sz]e|extract|translate)\b/i.test(task) && task.length < 1200)) {
    return { ...settings, useFast: true, numPredict: Math.min(settings.numPredict, 2048) };
  }
  return settings;
}

/**
 * Inference for a deterministic route: calls the routed tool through the normal agent loop (so the run records a
 * receipt and approval rules apply), then answers with the tool's own result. No model is loaded.
 */
export function deterministicInfer(route) {
  let step = 0;
  return async messages => {
    if (step++ === 0) return { tool_calls: [{ function: { name: route.tool, arguments: { expression: route.expression } } }] };
    let result = null;
    try { result = JSON.parse(messages.at(-1)?.content ?? 'null'); } catch {}
    if (!result?.ok) throw new Error('The calculator could not evaluate ' + route.expression + (result?.error ? ': ' + result.error : '.'));
    return { content: route.expression.replace(/\s+/g, ' ').trim() + ' = ' + result.result };
  };
}
