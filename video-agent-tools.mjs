// Gemma's hands in Margin Videoshoot. FilmCraft exposes its whole editor as engine commands (the same ids and parameters
// as its menus); video_command runs any of them, video_commands finds them. Edits behave like the user's clicks: one
// undo step each and unsaved until saved, so they run without a prompt and are left out in plan mode. Commands that
// discard work or change the user's settings ask first. Files open only from this chat's folder or the Files folder
// (other PC files ask), and saves and exports are new files that never replace anything.
//
// `editor(op, args, timeoutMs)` reaches the Margin Videoshoot frame; `host` is the main-process VideoHost.
import {readdir, realpath, stat} from 'node:fs/promises';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {videoMediaExtensions} from './video-host.mjs';
import {isProtected} from './pc-files.mjs';

const MEDIA = new RegExp('\\.(' + videoMediaExtensions.join('|') + ')$', 'i'), PROJECT = /\.fcproj$/i;
const SKIP = new Set(['node_modules', '.git', 'dist', '.package-stage', '$RECYCLE.BIN']);
const inside = (root, path) => { const r = relative(root, path); return r === '' || (!!r && !r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r)); };
const MINUTE = 60000, RENDER = 2 * 3600 * 1000;

// Commands with a dedicated tool (they move files between FilmCraft and this computer).
const redirect = {'file.open': 'video_open', 'file.import': 'video_import', 'file.importImageSequence': 'video_import', 'file.importFromMediaBrowser': 'video_import',
  'file.save': 'video_save', 'file.saveAs': 'video_save', 'file.saveCopy': 'video_save', 'file.saveAll': 'video_save', 'file.exportMedia': 'video_export'};
// Commands that throw away work or change the user's saved settings: the user decides.
const discards = new Set(['file.close', 'file.closeProject', 'file.closeAllProjects', 'file.closeAllOtherProjects', 'file.revert', 'file.discardRecovery',
  'history.clear', 'history.deleteRedoable', 'mediaCache.clean', 'edit.removeUnused', 'media.offlineAll', 'media.makeOffline']);
const settings = /^(prefs\.(set|reset)|shortcuts\.(set|clear|loadPreset|import|deletePreset)|presets\.(delete|import)|export\.presets\.(delete|import)|labels\.(deletePreset|importPreset)|lut\.remove|graphics\.template\.(install|remove))$/;

export function videoAgentTools({editor, host, folder = '', filesRoot = '', approve, planOnly = false, allowPcFiles = false}) {
  const roots = () => [folder, filesRoot].filter(Boolean).map(r => resolve(r));
  let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  const where = path => { for (const root of roots()) if (inside(root, path)) return relative(root, path) || basename(path); return basename(path); };
  const ask = async (title, detail) => {
    const allowed = approve && await approve({name: 'video_change', args: {}, risk: 'write', title, detail, undoable: false, alwaysAsk: true});
    if (!allowed) throw Error('The user declined this. Do not retry it; ask the user how to proceed.');
  };
  async function allowedPath(path, pattern, kind) {
    const bases = roots();
    const candidates = isAbsolute(path) ? [resolve(path)] : bases.map(root => resolve(root, path));
    if (!candidates.length) throw Error('No folder is open in this chat. Ask the user to import the file in Margin Videoshoot.');
    for (const candidate of candidates) {
      let real; try { real = await realpath(candidate); } catch { continue; }
      if (!pattern.test(real)) throw Error('Choose ' + kind + '.');
      for (const root of bases) { let realRoot = root; try { realRoot = await realpath(root); } catch {} if (inside(realRoot, real)) return real; }
      if (allowPcFiles && isAbsolute(path) && approve) {
        if (isProtected(real)) throw Error('Refusing to open a protected secret file.');
        await ask('Open ' + basename(real) + ' in Margin Videoshoot?', 'Allow the assistant to use this file from your PC in Margin Videoshoot:\n' + real);
        return real;
      }
      throw Error('That file is outside this chat\'s folder and the Files folder. Ask the user to import it in Margin Videoshoot.');
    }
    throw Error('File not found: ' + path + '. Use video_files to see what can be opened.');
  }
  async function listFiles() {
    const found = [];
    const walk = async (root, dir, depth) => {
      if (found.length >= 300 || depth > 4) return;
      let entries; try { entries = await readdir(dir, {withFileTypes: true}); } catch { return; }
      for (const entry of entries) {
        if (found.length >= 300) return;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) await walk(root, path, depth + 1); }
        else if (entry.isFile() && (MEDIA.test(entry.name) || PROJECT.test(entry.name))) {
          const info = await stat(path).catch(() => null);
          found.push({file: relative(root, path), kind: PROJECT.test(entry.name) ? 'project' : 'media', sizeMB: info ? Math.round(info.size / 104857.6) / 10 : null});
        }
      }
    };
    for (const root of roots()) await walk(root, root, 0);
    return found;
  }
  const target = choice => {
    const dir = choice === 'chat' ? folder : filesRoot;
    if (!dir) throw Error(choice === 'chat' ? 'No folder is open in this chat. Use the Files folder instead.' : 'The Files folder is not available.');
    return dir;
  };
  const call = (op, args, timeout = MINUTE) => editor(op, args, timeout);

  // [name, description, properties, run, required, edits]
  const definitions = [
    ['video_state', 'See what is open in Margin Videoshoot: the project (name, bins and items with their ids, unsaved state), the active sequence with every video and audio track, clip, effect and transition (times are in ticks of 1/254016000000 s; frame numbers are given too), and media that is offline.', {},
      async () => ({data: await call('state', {})})],
    ['video_commands', 'Find Margin Videoshoot editor commands by words (for example "razor", "transition", "lumetri", "caption", "speed", "marker"). Returns command ids, their menu location and their parameters. Margin Videoshoot has about 750 commands covering its menus: editing, trimming, effects and keyframes, colour, audio mixing, captions, graphics, markers and multicam.', {
      query: {type: 'string', maxLength: 200, description: 'Words that must all appear in the id, label or menu path. Empty lists the first commands.'},
      limit: {type: 'integer', minimum: 1, maximum: 100, description: 'How many to return (default 40).'}
    }, async args => ({data: await call('commands', args)})],
    ['video_view', 'Look at Margin Videoshoot: a picture of the whole editor (Program monitor, timeline and panels), or of one panel, so you can check your edits.', {
      panel: {type: 'string', maxLength: 60, description: 'Optional panel name, for example "program", "source", "timeline", "project", "effectControls".'}
    }, async args => {
      const r = await call('view', args);
      return {data: {width: r.width, height: r.height}, image: Buffer.from(r.bytes)};
    }],
    ['video_files', 'List the video, audio, image and caption files and Margin Videoshoot projects (.fcproj) in this chat\'s folder and the Files folder.', {},
      async () => ({data: {files: await listFiles()}})],
    ['video_command', 'Run one Margin Videoshoot editor command (find ids and parameters with video_commands; item, sequence, track and clip ids come from video_state). Examples: file.newSequence {"name":"Edit","fromItem":1}; timeline.razor; sequence.applyVideoTransition; effects.apply; effects.setParam; captions.add; markers.add; playhead.set. Each command is one undo step; long jobs are waited for. Opening, importing, saving and exporting files have their own video_ tools.', {
      command: {type: 'string', minLength: 3, maxLength: 80, pattern: '^[A-Za-z0-9_.]+$'},
      params: {type: 'object', additionalProperties: true, description: 'The command\'s parameters, as listed by video_commands.'}
    }, async args => {
      const id = args.command;
      if (/^(ui|command)\./.test(id)) throw Error('Use video_view to look at the editor; UI commands are not available here.');
      if (redirect[id]) throw Error('Use ' + redirect[id] + ' for ' + id + '.');
      if (discards.has(id)) await ask('Let the assistant run ' + id + ' in Margin Videoshoot?', 'This can discard unsaved work or remove media from the project.');
      if (settings.test(id)) await ask('Let the assistant change Margin Videoshoot settings (' + id + ')?', 'This changes saved preferences, shortcuts or presets.');
      return {data: await call('run', {command: id, params: args.params || {}}, RENDER)};
    }, ['command'], true],
    ['video_import', 'Import video, audio, image or caption files into the open project (into the Project panel).', {
      paths: {type: 'array', minItems: 1, maxItems: 50, items: {type: 'string', minLength: 1, maxLength: 1000}, description: 'Paths relative to the chat folder or the Files folder.'}
    }, async args => {
      const files = [];
      for (const path of args.paths) files.push(await host.issue(await allowedPath(path, MEDIA, 'a video, audio, image or caption file')));
      return {data: await call('import', {files}, 30 * MINUTE)};
    }, ['paths'], true],
    ['video_open', 'Open a Margin Videoshoot project (.fcproj) from this chat\'s folder or the Files folder. Media the project uses is reconnected when this computer still has it.', {
      path: {type: 'string', minLength: 1, maxLength: 1000}
    }, async args => {
      const file = await host.readProject(await allowedPath(args.path, PROJECT, 'a Margin Videoshoot project (.fcproj)'));
      return {data: await call('open-project', file, 30 * MINUTE)};
    }, ['path'], true],
    ['video_save', 'Save the open project as a new .fcproj file (never replaces a file) in the Files folder, or in this chat\'s folder with folder "chat".', {
      name: {type: 'string', maxLength: 120, description: 'File name without extension (default: the project name).'}, folder: {type: 'string', enum: ['files', 'chat']}
    }, async args => {
      const dir = target(args.folder), r = await call('save-project', {}, 5 * MINUTE);
      const saved = await host.saveProjectCopy({name: args.name || r.name, bytes: r.bytes, folder: dir});
      return {savedPath:saved.path, data: {saved: where(saved.path), folder: args.folder === 'chat' ? 'chat folder' : 'Files', sizeKB: Math.round(saved.bytes / 1024)}};
    }, [], true],
    ['video_export', 'Render a sequence to a new video file (never replaces a file) in the Files folder, or the chat folder with folder "chat". mp4 is H.264/AAC; mov is the full-quality Motion JPEG render. Long sequences take a while.', {
      sequence: {type: 'integer', description: 'Sequence item id from video_state (default: the active sequence).'},
      range: {type: 'string', enum: ['entire', 'inOut', 'workArea'], description: 'Part of the sequence (default entire).'},
      format: {type: 'string', enum: ['mp4', 'mov']}, name: {type: 'string', maxLength: 120, description: 'File name without extension (default: the sequence name).'},
      folder: {type: 'string', enum: ['files', 'chat']}
    }, async args => {
      const dir = target(args.folder), r = await call('render', {sequence: args.sequence, range: args.range}, RENDER);
      const saved = await host.exportCopy({name: args.name || r.name, bytes: r.bytes, folder: dir, format: args.format || 'mp4'});
      const info = await stat(saved.path);
      return {savedPath:saved.path, data: {saved: where(saved.path), folder: args.folder === 'chat' ? 'chat folder' : 'Files', sizeMB: Math.round(info.size / 104857.6) / 10, encoder: saved.encoder}};
    }, [], true],
  ];
  return definitions.filter(([, , , , , edits]) => !(planOnly && edits)).map(([name, description, properties, run, required = [], edits = false]) => ({
    risk: 'read',
    definition: {type: 'function', function: {name, description, parameters: {type: 'object', properties, required, additionalProperties: false}}},
    run: args => serial(() => run(args ?? {}))
  }));
}
