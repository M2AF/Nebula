// Fresh 6-task Photoshoot dev set (split: 'photoDev') for diagnosing and fixing gemma4:e4b Photoshoot failures.
// Completely disjoint from representative-suite and held-out v2 (do NOT tune against held-out v2).
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import * as PhotoModel from '../native/margin-photoshoot/js/model.js';
import { createAgent as createPhotoAgent } from '../native/margin-photoshoot/js/agent.js';
import { photoshootAgentTools } from '../photoshoot-agent-tools.mjs';
import { PhotoshootHost } from '../photoshoot-host.mjs';
import { withDocumentChecks } from '../artifact-checks.mjs';

export const PHOTO_DEV_TASKS = Object.freeze([
  {
    id: 'pdev-create-resize-export',
    split: 'photoDev',
    family: 'photoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a new 800x400 blank canvas named "banner", resize it to 400x200, and export it as a PNG.'
  },
  {
    id: 'pdev-create-text-export',
    split: 'photoDev',
    family: 'photoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a new 600x300 blank canvas named "promo", add a text layer saying "GRAND OPENING", and export it as a PNG.'
  },
  {
    id: 'pdev-create-bg-export',
    split: 'photoDev',
    family: 'photoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a new 500x500 blank canvas named "tile", set its background color to #0f172a, and export it as a PNG.'
  },
  {
    id: 'pdev-create-shape-export',
    split: 'photoDev',
    family: 'photoshoot',
    complexity: 'medium',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a new 640x360 blank canvas named "card", add a rectangle shape layer, and export it as a PNG.'
  },
  {
    id: 'pdev-open-crop-export',
    split: 'photoDev',
    family: 'photoshoot',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, open poster.png, crop the canvas to a 1:1 square ratio, and export it as a PNG.'
  },
  {
    id: 'pdev-create-text-shape-export',
    split: 'photoDev',
    family: 'photoshoot',
    complexity: 'hard',
    requiresEffect: true,
    prompt: 'In Margin Photoshoot, create a new 700x300 blank canvas named "badge", add a rectangle shape layer and a text layer saying "APPROVED", and export it as a PNG.'
  }
]);

export function photoDevDigest(tasks = PHOTO_DEV_TASKS) {
  return createHash('sha256').update(JSON.stringify(tasks.map(t => ({ id: t.id, prompt: t.prompt })))).digest('hex');
}

function makePngBytes(width = 64, height = 64, rgb = [40, 120, 220]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([rgb[0], rgb[1], rgb[2], 255], i);
  return PNG.sync.write(png);
}

function buildPhotoEditor() {
  const tabs = [];
  let active = -1;
  const tab = () => tabs[active] || null;
  const doc = () => tab()?.history.present || null;
  const ed = {
    tabs, tab, doc, active: () => active, log: [], brush: { size: 30, opacity: 1, color: '#5e18ea' },
    switchTab: i => { active = i; },
    closeTab: i => { tabs.splice(i, 1); active = tabs.length - 1; },
    commit: next => { if (next && next !== doc()) tab().history.push(next); },
    select: id => tab().history.replace({ ...doc(), selected: id }),
    undo: () => tab().history.undo(),
    redo: () => tab().history.redo(),
    patchLayer: (d, id, patch) => PhotoModel.updateLayer(d, id, patch),
    fitView() {}, setZoom() {}, setTool() {}, cancelCrop() {}, showPanel() {},
    resizeTo: (w, h) => ed.commit(PhotoModel.resizeCanvas(doc(), w, h, 'center')),
    createBlank: (width, height, background, name) => {
      tabs.push({ history: new PhotoModel.History(PhotoModel.createDocument({ name: name || 'Untitled', width, height, background })) });
      active = tabs.length - 1;
    },
    openFile: async (file) => {
      const parsed = file?.bytes ? PNG.sync.read(Buffer.from(file.bytes)) : { width: 800, height: 600 };
      const d = PhotoModel.documentFromImage({ name: file.name, asset: 'a1', width: parsed.width, height: parsed.height });
      tabs.push({ history: new PhotoModel.History(d) });
      active = tabs.length - 1;
    },
    removeBackground: async () => {},
    stroke() {},
    renderBytes: async () => makePngBytes(doc()?.width || 64, doc()?.height || 64, [40, 120, 220]),
    pickAt: () => ({ x: 0, y: 0, color: '#ffffff', alpha: 1 }),
    textDefaults: () => ({ color: '#ffffff', shadow: true }),
    measure: l => ({ width: l.text.length * l.size * 0.5, height: l.size * 1.2 }),
    colorMapFor: () => [],
    flush() {}, settle() {}, refresh() {}, brushChanged() {}, ui: () => ({ tool: 'move' })
  };
  const agent = createPhotoAgent(ed);
  return { ed, run: (op, args) => agent(op, args) };
}

async function findExportedPng(dirs, excludePaths = new Set()) {
  const hits = [];
  for (const dir of dirs) {
    let entries = [];
    try { entries = await readdir(dir); } catch { continue; }
    for (const name of entries) {
      if (!name.toLowerCase().endsWith('.png')) continue;
      const full = join(dir, name);
      if (excludePaths.has(full.toLowerCase())) continue;
      const st = await stat(full).catch(() => null);
      if (st?.isFile()) hits.push({ full, mtimeMs: st.mtimeMs });
    }
  }
  hits.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hits[0]?.full || null;
}

export async function preparePhotoDevEnv(task) {
  const root = await mkdtemp(join(tmpdir(), 'nebula-pdev-'));
  const folder = join(root, 'workspace');
  const filesRoot = join(root, 'files');
  await mkdir(folder, { recursive: true });
  await mkdir(filesRoot, { recursive: true });

  const exclude = new Set();
  if (task.id === 'pdev-open-crop-export') {
    const poster = join(folder, 'poster.png');
    await writeFile(poster, makePngBytes(800, 600, [180, 90, 60]));
    exclude.add(poster.toLowerCase());
  }

  const approve = async () => true;
  const photo = buildPhotoEditor();
  const host = new PhotoshootHost({ folder: () => filesRoot, dialogs: {} });
  const extraTools = withDocumentChecks(photoshootAgentTools({
    editor: photo.run, host, folder, filesRoot, approve
  }));

  async function verifyGroundTruth() {
    const d = photo.ed.doc();
    const pngPath = await findExportedPng([filesRoot, folder], exclude);
    const png = pngPath ? PNG.sync.read(await readFile(pngPath)) : null;
    const layers = d?.layers || [];
    const hasText = s => layers.some(l => l.type === 'text' && String(l.text || '').toUpperCase().includes(s.toUpperCase()));
    const hasRect = () => layers.some(l => l.type === 'shape' && (!l.shape || l.shape === 'rect'));
    switch (task.id) {
      case 'pdev-create-resize-export': {
        const ok = Boolean(d && png && d.width === 400 && d.height === 200 && png.width === 400 && png.height === 200);
        return { ok, detail: ok ? '' : `doc=${d?.width}x${d?.height} png=${png ? png.width + 'x' + png.height : 'none'}` };
      }
      case 'pdev-create-text-export': {
        const ok = Boolean(d && png && d.width === 600 && d.height === 300 && hasText('GRAND OPENING'));
        return { ok, detail: ok ? '' : `doc=${d?.width}x${d?.height} hasText=${hasText('GRAND OPENING')} png=${Boolean(png)}` };
      }
      case 'pdev-create-bg-export': {
        const bg = String(d?.background || '').toLowerCase();
        const ok = Boolean(d && png && d.width === 500 && d.height === 500 && bg === '#0f172a');
        return { ok, detail: ok ? '' : `doc=${d?.width}x${d?.height} bg=${bg} png=${Boolean(png)}` };
      }
      case 'pdev-create-shape-export': {
        const ok = Boolean(d && png && d.width === 640 && d.height === 360 && hasRect());
        return { ok, detail: ok ? '' : `doc=${d?.width}x${d?.height} hasRect=${hasRect()} png=${Boolean(png)}` };
      }
      case 'pdev-open-crop-export': {
        const ok = Boolean(d && png && d.width === d.height && d.width === 600 && png.width === 600 && png.height === 600);
        return { ok, detail: ok ? '' : `doc=${d?.width}x${d?.height} png=${png ? png.width + 'x' + png.height : 'none'}` };
      }
      case 'pdev-create-text-shape-export': {
        const ok = Boolean(d && png && d.width === 700 && d.height === 300 && hasRect() && hasText('APPROVED'));
        return { ok, detail: ok ? '' : `doc=${d?.width}x${d?.height} hasRect=${hasRect()} hasText=${hasText('APPROVED')} png=${Boolean(png)}` };
      }
      default:
        return { ok: false, detail: 'unknown task ' + task.id };
    }
  }

  return {
    folder, filesRoot, writable: true, shell: false,
    extraTools, approve, verifyGroundTruth,
    cleanup: () => rm(root, { recursive: true, force: true }).catch(() => {})
  };
}
