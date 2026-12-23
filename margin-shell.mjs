// Command-line opening for Margin Word and Margin Videoshoot, like --open-pdf for Margin PDF:
//   Nebula.exe --open-word "C:\path\report.docx"
//   Nebula.exe --open-video "C:\path\clip.mp4"   (media is imported; a .fcproj project is opened)
// A second launch hands its arguments to the running Nebula, which opens the file there.
import {isAbsolute} from 'node:path';
import {wordExtensions} from './word-host.mjs';
import {videoMediaExtensions} from './video-host.mjs';

const pattern = extensions => new RegExp('\\.(' + extensions.join('|') + ')$', 'i');
const kinds = {
  '--open-word': {app: 'word', test: pattern(wordExtensions)},
  '--open-video': {app: 'video', test: pattern([...videoMediaExtensions, 'fcproj'])}
};

/** Files to open from a Nebula command line: [{app: 'word'|'video', path}], in argv order. Chromium moves switches ahead
 *  of plain arguments, so a flag does not stand next to its path: with a flag present, every absolute path of that
 *  editor's file types is taken (as --open-pdf does). */
export function marginShellPaths(argv) {
  const found = [];
  if (!Array.isArray(argv)) return found;
  const flags = Object.entries(kinds).filter(([flag]) => argv.includes(flag)).map(([, kind]) => kind);
  for (const path of argv) {
    if (typeof path !== 'string' || path.length > 32768 || !isAbsolute(path)) continue;
    const kind = flags.find(k => k.test.test(path));
    if (kind) found.push({app: kind.app, path});
  }
  return found;
}

/** The arguments that open `path` in a Margin app (for launching Nebula from another program). */
export const marginShellArgs = (app, path) => [app === 'word' ? '--open-word' : '--open-video', path];
