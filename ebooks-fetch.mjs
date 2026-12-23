// Vendors the e-book engine behind Margin E-Books: foliate-js (MIT, https://github.com/johnfactotum/foliate-js) at a
// pinned commit, into native/margin-ebooks/foliate/. Only the modules the reader uses are copied (no PDF.js, OPDS,
// dictionary or demo reader); foliate.json records the commit and a SHA-256 for every file, and
// ebooks-protocol.test.mjs checks the vendored files against it.
//
//   node ebooks-fetch.mjs          (npm run fetch:foliate)
//
// The checkout lives under the OS temporary folder (NEBULA_FOLIATE_WORK to override).
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const foliatePin = Object.freeze({
  repo: 'https://github.com/johnfactotum/foliate-js',
  commit: '78914aef4466eb960965702401634c2cb348e9b1',
  // view.js imports these (statically or on demand); pdf.js is left out on purpose: PDFs open in Margin PDF.
  files: ['LICENSE', 'view.js', 'epubcfi.js', 'progress.js', 'overlayer.js', 'text-walker.js', 'epub.js', 'mobi.js', 'fb2.js',
    'comic-book.js', 'fixed-layout.js', 'paginator.js', 'search.js', 'tts.js', 'vendor/zip.js', 'vendor/fflate.js'],
});
export const foliateFolder = 'native/margin-ebooks/foliate';
const here = dirname(fileURLToPath(import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (dir, ...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']}).trim();

async function main() {
  const work = process.env.NEBULA_FOLIATE_WORK || join(tmpdir(), 'nebula-foliate');
  if (!existsSync(join(work, '.git'))) { await mkdir(work, {recursive: true}); git(work, 'init', '-q'); git(work, 'remote', 'add', 'origin', foliatePin.repo); }
  git(work, 'fetch', '-q', '--depth', '1', 'origin', foliatePin.commit);
  git(work, 'checkout', '-q', '-f', 'FETCH_HEAD');
  const commit = git(work, 'rev-parse', 'HEAD');
  if (commit !== foliatePin.commit) throw Error(`foliate-js checkout is ${commit}, expected ${foliatePin.commit}.`);
  const target = join(here, foliateFolder), hashes = {};
  await rm(target, {recursive: true, force: true});
  for (const file of foliatePin.files) {
    // The repository's own bytes (a checkout may have converted line endings).
    const data = execFileSync('git', ['show', `HEAD:${file}`], {cwd: work, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024});
    await mkdir(dirname(join(target, file)), {recursive: true});
    await writeFile(join(target, file), data);
    hashes[file] = sha(data);
  }
  await writeFile(join(here, 'native/margin-ebooks/foliate.json'), JSON.stringify({name: 'foliate-js', license: 'MIT', repo: foliatePin.repo, commit, files: hashes}, null, 2) + '\n');
  console.log(`foliate-js ${commit.slice(0, 12)}: ${foliatePin.files.length} files in ${foliateFolder}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
