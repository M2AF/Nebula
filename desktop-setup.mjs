// Settings → Programs & models: which Ollama and ComfyUI the app uses (found, chosen by the user, or installed
// for them into the app's runtime folder), the image models, and the Gemma models picked for this PC. One job
// (an install or a set of downloads) runs at a time; its progress is sent as 'setup-progress' events.
import { access, mkdir, stat } from 'node:fs/promises';
import { modelsDirectory, readModelLibrary, restoreLayer } from './model-library.mjs';
import { basename, join } from 'node:path';
import { comfyFromFolder, findComfy } from './comfy-launcher.mjs';
import { catalogEntry, gemmaCatalog, isGemmaModel, rateCatalog, readHardware } from './gemma-models.mjs';
import { chatCatalogEntry, rateChatModels } from './chat-models.mjs';
import { cpuHost } from './dual-model.mjs';
import { ollamaHost } from './ollama-host.mjs';
import { isQwen4, qualityEnabled } from './model-profiles.mjs';
import { deleteModel, importGgufModel, installedModelDetails, installedModels, normalizeSettings, pullModel } from './ollama.mjs';
import { imageModels, installComfy, installImageModel, installOllama, missingImageFiles } from './program-installs.mjs';

/**
 * deps: handle, send, getState, save, dialog, getWindow, runtimeDir, ollamaExecutable, ensureOllama, ollamaUp,
 * requireIdle, comfyUp, onModelsChanged.
 */
export function registerSetup(deps) {
  const { handle, send, getState, save, dialog, getWindow, runtimeDir } = deps;
  let hardware = null;
  let job = null;
  const settings = () => getState().settings;
  const update = async patch => {
    getState().settings = normalizeSettings({ ...settings(), ...patch });
    await save();
  };
  const comfyInstall = () => findComfy({ chosen: settings().comfyPath, runtimeDir });
  const ollamaModelsDir = modelsDirectory;

  async function setupState() {
    hardware ??= await (deps.readHardware || readHardware)();
    const executable = await deps.ollamaExecutable();
    const running = await deps.ollamaUp();
    const installedDetails = running ? await installedModelDetails() : null;
    const installed = installedDetails ? new Set(installedDetails.flatMap(entry => entry.name.endsWith(':latest') ? [entry.name, entry.name.slice(0, -7)] : [entry.name]))
      : running ? await installedModels() : null;
    const comfy = await comfyInstall();
    // Fit depends on the context size and the KV cache the app's Ollama uses (q8_0 with memory-saving long context).
    const kvCacheType = process.env.OLLAMA_KV_CACHE_TYPE || (settings().ollamaLongContext ? 'q8_0' : 'f16');
    const rated = rateCatalog(hardware, { numCtx: settings().numCtx, kvCacheType });
    const rows = rateChatModels(hardware, { numCtx: settings().numCtx, cpuContext: settings().cpuContext, kvCacheType, allowPaging: settings().cpuAllowPaging });
    const has = tag => Boolean(installed && (installed.has(tag) || installed.has(tag + ':latest')));
    const isInstalled = row => has(row.tag) || row.aliases.some(has);
    const images = [];
    for (const model of imageModels) {
      const missing = comfy?.modelsDir ? await missingImageFiles(comfy.modelsDir, model) : model.files;
      images.push({ id: model.id, label: model.label, purpose: model.purpose, missingGb: missing.reduce((sum, file) => sum + file.size, 0) / 1e9, ready: Boolean(comfy) && !missing.length });
    }
    const current = s => chatCatalogEntry(s)?.tag ?? s;
    return {
      hardware: { gpu: hardware.gpu, ram: hardware.ram },
      ollama: { path: executable, chosen: settings().ollamaPath, inApp: Boolean(executable && executable.startsWith(runtimeDir)), running, autoStart: settings().ollamaAutoStart, modelsDir: ollamaModelsDir() },
      comfy: comfy ? { kind: comfy.kind, name: comfy.name, folder: comfy.cwd, chosen: settings().comfyPath, inApp: comfy.cwd.startsWith(runtimeDir), running: await deps.comfyUp() } : null,
      images,
      installedModels: installedDetails || [],
      models: {
        rows: rows.map(row => ({ ...row, installed: isInstalled(row), versions: row.versions.map(version => ({ ...version, installed: has(version.tag) })) })),
        suggested: { ...rated.suggested, cpu: settings().cpuModel }, smart: current(settings().model), fast: current(settings().fastModel), cpu: current(settings().cpuModel), canCheck: Boolean(installed)
      },
      job: job ? { id: job.id } : null,
      setupDone: settings().setupDone
    };
  }

  /** Run one job at a time, reporting progress; resolves with the fresh setup state. */
  async function run(id, work) {
    if (job) throw new Error('Wait for ' + job.id + ' to finish first.');
    job = { id, controller: new AbortController() };
    const progress = info => send({ type: 'setup-progress', job: id, ...info });
    try {
      progress({ step: 'starting', completed: 0, total: 0 });
      await work(job.controller.signal, progress);
      progress({ step: 'done', completed: 0, total: 0 });
    } catch (error) {
      const cancelled = job.controller.signal.aborted;
      progress({ step: cancelled ? 'cancelled' : 'error', error: cancelled ? '' : error.message, completed: 0, total: 0 });
      if (!cancelled) throw error;
    } finally {
      job = null;
    }
    return setupState();
  }

  handle('setup-state', setupState);
  handle('setup-cancel', () => { job?.controller.abort(); return true; });
  handle('setup-done', async () => { await update({ setupDone: true }); return true; });
  handle('setup-ollama-autostart', async on => { await update({ ollamaAutoStart: on === true }); if (on) await deps.ensureOllama(); return setupState(); });

  handle('setup-choose-ollama', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { title: 'Choose ollama.exe', properties: ['openFile'], filters: [{ name: 'Ollama', extensions: ['exe'] }] });
    if (result.canceled || !result.filePaths[0]) return setupState();
    const file = result.filePaths[0];
    if (basename(file).toLowerCase() !== 'ollama.exe') throw new Error('Choose the file named ollama.exe (in the Ollama folder).');
    await access(file);
    await update({ ollamaPath: file });
    await deps.ensureOllama();
    return setupState();
  });
  handle('setup-clear-ollama', async () => { await update({ ollamaPath: '' }); await deps.ensureOllama(); return setupState(); });

  handle('setup-choose-comfy', async () => {
    const result = await dialog.showOpenDialog(getWindow(), { title: 'Choose your ComfyUI folder', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return setupState();
    const found = await comfyFromFolder(result.filePaths[0]);
    if (!found) throw new Error('No ComfyUI was found in that folder. Choose the ComfyUI_windows_portable folder, or a ComfyUI folder that has main.py and a venv. For ComfyUI Desktop, nothing needs choosing: it is found on its own.');
    await update({ comfyPath: found.cwd });
    return setupState();
  });
  handle('setup-clear-comfy', async () => { await update({ comfyPath: '' }); return setupState(); });

  handle('setup-open-models-folder', async () => {
    const dir = ollamaModelsDir();
    await mkdir(dir, { recursive: true }).catch(() => {});
    const err = await deps.openPath?.(dir);
    if (err) throw new Error(err);
    return dir;
  });

  handle('repair-model-file', async (name,digest) => {
    deps.requireIdle?.();
    const dir=modelsDirectory();
    const model=(await readModelLibrary(dir)).find(row=>row.name===name);
    const layer=model?.missing.find(item=>item.digest===digest && item.problem==='missing');
    if (!layer) throw Error('Refresh the model library. This file is no longer missing.');
    const chosen=await dialog.showOpenDialog(getWindow(),{title:'Restore '+(layer.file || name+' '+layer.kind),
      properties:['openFile'],filters:[{name:'GGUF weights',extensions:['gguf']},{name:'All files',extensions:['*']}]});
    if (chosen.canceled || !chosen.filePaths[0]) return setupState();
    deps.requireIdle?.();
    return run('Checking '+name,(signal,progress)=>restoreLayer(dir,layer,chosen.filePaths[0],{
      signal,onProgress:info=>progress({step:'download',name,status:'Verifying original file',...info})
    }));
  });

  handle('setup-pull-model', async tag => {
    const name = String(tag ?? '').trim();
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}(?::[A-Za-z0-9._-]{1,40})?$/.test(name)) {
      throw new Error('Enter a valid Ollama model name (for example gemma4:12b-it-q8_0 or qwen3.5:27b-q4_K_M).');
    }
    return run('Download ' + name, async (signal, progress) => {
      const running = await deps.ollamaUp();
      if (!running) {
        const started = await deps.ensureOllama?.();
        if (!started?.ok) throw new Error('Ollama is not running. Start or install Ollama above first.');
      }
      await pullModel(name, { signal, onProgress: info => progress({ step: 'download', name, status: info.status, completed: info.completed, total: info.total }) });
    });
  });

  handle('setup-delete-model', async tag => {
    deps.requireIdle?.();
    if (job) throw new Error('Wait for ' + job.id + ' to finish before deleting a model.');
    const name = String(tag ?? '').trim();
    if (!name) throw new Error('Missing model name.');
    await deleteModel(name);
    return setupState();
  });

  handle('setup-use-model', async choice => {
    deps.requireIdle?.();
    const role = String(choice?.role ?? '');
    const name = String(choice?.name ?? '').trim();
    if (!['smart', 'fast', 'qwen'].includes(role) || !name || !/^[\w.:/-]{1,100}$/.test(name)) {
      throw new Error('Choose a valid model and role.');
    }
    if (role === 'fast' && !isGemmaModel(name)) {
      throw new Error('Fast model must be a Gemma 4 model so voice input keeps working.');
    }
    const patch = role === 'smart' ? { model: name } : role === 'fast' ? { fastModel: name } : { cpuModel: name };
    await update(patch);
    await deps.onModelsChanged?.();
    return setupState();
  });

  handle('setup-pick-gguf', async kind => {
    const title = kind === 'projector' ? 'Choose optional vision projector (.gguf)' : 'Choose local GGUF model file';
    const result = await dialog.showOpenDialog(getWindow(), { title, properties: ['openFile'], filters: [{ name: 'GGUF model', extensions: ['gguf'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const path = result.filePaths[0];
    const info = await stat(path);
    const stem = basename(path).replace(/\.gguf$/i, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'local-model';
    return { path, size: info.size, suggestedName: stem + ':local' };
  });

  handle('setup-import-gguf', async payload => {
    deps.requireIdle?.();
    const name = String(payload?.name ?? '').trim();
    const ggufPath = String(payload?.ggufPath ?? '').trim();
    const projectorPath = String(payload?.projectorPath ?? '').trim();
    const preset = ['auto', 'qwen4', 'gemma4'].includes(payload?.preset) ? payload.preset : 'auto';
    return run('Import ' + (name || 'GGUF'), async (signal, progress) => {
      const running = await deps.ollamaUp();
      if (!running) {
        const started = await deps.ensureOllama?.();
        if (!started?.ok) throw new Error('Ollama is not running. Start or install Ollama above first.');
      }
      await importGgufModel({ name, ggufPath, projectorPath, preset, signal, onProgress: info => progress(info) });
    });
  });

  handle('setup-install', async (what, choice) => {
    hardware ??= await (deps.readHardware || readHardware)();
    const vendor = hardware.gpu?.vendor ?? 'other';
    if (what === 'ollama') {
      return run('Ollama', async (signal, progress) => {
        await installOllama({ runtimeDir, vendor, signal, onProgress: progress });
        await update({ ollamaPath: '' });
        const started = await deps.ensureOllama();
        if (!started.ok) throw new Error(started.error || 'Ollama was installed but did not start.');
      });
    }
    if (what === 'comfy') {
      return run('ComfyUI', async (signal, progress) => {
        await installComfy({ runtimeDir, vendor, signal, onProgress: progress });
        await update({ comfyPath: '' });
      });
    }
    if (typeof what === 'string' && what.startsWith('image:')) {
      const model = imageModels.find(item => item.id === what.slice(6));
      if (!model) throw new Error('Unknown image model.');
      const comfy = await comfyInstall();
      if (!comfy?.modelsDir) throw new Error('Set up ComfyUI first: the image models go into its models folder.');
      return run(model.label, (signal, progress) => installImageModel({ modelsDir: comfy.modelsDir, model, signal, onProgress: progress }));
    }
    if (what === 'models') {
      const smart = String(choice?.smart ?? '');
      const fast = String(choice?.fast ?? '');
      const cpu = String(choice?.cpu ?? settings().cpuModel);
      if (!chatCatalogEntry(smart) || !catalogEntry(fast) || !isGemmaModel(fast) || (choice?.cpu && !['qwen', 'muse'].includes(chatCatalogEntry(cpu)?.row.family))) throw new Error('Choose Smart, Fast and Quality models from the list. Fast must be Gemma for voice support.');
      const selectedRows = rateChatModels(hardware, { numCtx: settings().numCtx, kvCacheType: settings().ollamaLongContext ? 'q8_0' : 'f16' });
      const ratedChoice = tag => selectedRows.flatMap(row => [row, ...row.versions]).find(row => row.tag === chatCatalogEntry(tag)?.tag);
      // A yellow GPU choice needs automatic spillover; an earlier all-GPU profile must not force it into VRAM.
      const placement = settings().numGpu === 999 && [smart, fast].some(tag => ratedChoice(tag)?.fit !== 'fits') ? { numGpu: null } : {};
      if (isQwen4(smart) && !qualityEnabled(settings(), ollamaHost())) {
        const version = await fetch(ollamaHost() + '/api/version', { signal: AbortSignal.timeout(5000) }).then(response => response.json());
        const [major, minor, patch] = String(version.version || '').split('.').map(Number);
        if (!(major > 0 || minor > 40 || (minor === 40 && patch >= 21))) throw new Error('Qwen 4 on the GPU requires Ollama 0.40.21 or newer on the main server. Update Ollama in Programs & models first.');
      }
      deps.requireIdle?.();
      // Download first and switch after, so a cancelled or failed download leaves the working models in place.
      return run('Chat models', async (signal, progress) => {
        const names = await installedModels();
        if (!names) throw new Error('Ollama is not running, so the models cannot be downloaded yet. Set up Ollama above first.');
        for (const tag of [...new Set([smart, fast, cpu])]) {
          const known = chatCatalogEntry(tag);
          const already = [tag, ...(known?.row.tag === tag ? known.row.aliases : [])].some(name => names.has(name) || names.has(name + ':latest'));
          if (already) continue;
          if (tag.startsWith('qwen4-quality:')) throw new Error('This Unsloth model must be imported locally before selection. Its two GGUF shards cannot be pulled through the Ollama registry.');
          if (tag.startsWith('unsloth/')) throw new Error('This Unsloth model must be downloaded through Unsloth Desktop (or placed in the unified models folder) rather than pulled from the Ollama registry.');
          let host;
          if (tag === cpu) {
            const started = await deps.ensureCpuOllama();
            if (!started.ok) throw new Error(started.error || 'CPU Ollama could not start.');
            host = cpuHost;
          }
          await pullModel(tag, { host, signal, onProgress: info => progress({ step: 'download', name: tag, completed: info.completed, total: info.total }) });
        }
        deps.requireIdle?.();
        await update({ model: smart, fastModel: fast, cpuModel: cpu, ...placement });
        await deps.onModelsChanged?.();
      });
    }
    throw new Error('Unknown setup step.');
  });

  return { setupState, gemmaCatalog };
}
