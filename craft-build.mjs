// Builds the editors behind Margin Videoshoot and Margin Word from their pinned open-source code, with the Nebula
// branding patch (craft-brand.mjs), into native/margin-video/ and native/margin-word/.
//
//   node craft-build.mjs video|word|all
//
// Sources (MIT OR Apache-2.0; fonts under the SIL OFL) are checked out at pinned commits under the OS temporary
// folder (NEBULA_CRAFT_WORK to override), so repeat builds are incremental. Needs Rust with the wasm32-unknown-unknown
// target and wasm-bindgen-cli at the version the source pins (the script says which); wasm-opt is used when installed.
// Licence and NOTICE files are copied into each add-on's licenses/ folder.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hideUserName} from './nebula-apps-build.mjs';
import {applyBrand, applyLibsBrand, renameText, scrubTsv} from './craft-brand.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const github = name => 'https://github.com/storytold/' + name;
export const craftPins = Object.freeze({
  video: {app: 'filmcraft', crate: 'filmcraft-web', ref: 'v0.21.1', folder: 'native/margin-video', manifest: 'filmcraft.json',
    js: 'filmcraft_web.js', wasm: 'filmcraft_web_bg.wasm', opt: '-O2', weakRefs: false, extra: ['apps/filmcraft-web/web/audio-worklet.js']},
  word: {app: 'wordcraft', crate: 'wordcraft-web', ref: 'v0.21.0', folder: 'native/margin-word', manifest: 'wordcraft.json',
    js: 'wordcraft_web.js', wasm: 'wordcraft_web_bg.wasm', opt: '-Oz', weakRefs: true, extra: []},
  fonts: 'b076417b5880bd4154bd22f00695b1d28c6bea83' // craft-fonts, as both apps' release workflows pin it
});
const work = process.env.NEBULA_CRAFT_WORK || join(tmpdir(), 'nebula-craft');
const git = (dir, ...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']}).trim();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** A clean checkout of `repo` at `ref` (tag or commit) in work/<name>; returns its commit. */
async function checkout(repo, ref, name) {
  const dir = join(work, name);
  if (!existsSync(join(dir, '.git'))) { await mkdir(dir, {recursive: true}); git(dir, 'init', '-q'); git(dir, 'remote', 'add', 'origin', github(repo)); }
  git(dir, 'fetch', '-q', '--depth', '1', 'origin', /^[0-9a-f]{40}$/.test(ref) ? ref : 'refs/tags/' + ref);
  git(dir, 'checkout', '-q', '-f', 'FETCH_HEAD');
  git(dir, 'clean', '-q', '-fdx');
  return {dir, commit: git(dir, 'rev-parse', 'HEAD')};
}

/** Point every craft-libs package the app's lock file uses at a branded local checkout. */
async function patchLibs(src) {
  const lock = (await readFile(join(src, 'Cargo.lock'), 'utf8')).replace(/\r\n/g, '\n'), url = github('craft-libs');
  const used = new Map();
  // Each [[package]] table up to the next table header ([[patch.unused]] and others are not packages).
  for (const [, block] of lock.matchAll(/^\[\[package\]\]\n([\s\S]*?)(?=\n\[|$(?![\s\S]))/gm)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1], source = /^source = "git\+https:\/\/github\.com\/storytold\/craft-libs\?rev=([0-9a-f]{40})/m.exec(block)?.[1];
    if (name && source) used.set(name, source);
  }
  // Most crates come from one revision; a crate may be pinned to another (FilmCraft's craft-fcproj-format). Each
  // revision is checked out and branded, and every crate is patched from the checkout of the revision it is pinned to.
  const counts = new Map();
  for (const rev of used.values()) counts.set(rev, (counts.get(rev) || 0) + 1);
  const revs = [...counts].sort((a, b) => b[1] - a[1]).map(([rev]) => rev);
  if (!revs.length) throw Error('Cargo.lock has no craft-libs packages.');
  const checkouts = new Map();
  for (const rev of revs) {
    const libs = await checkout('craft-libs', rev, 'craft-libs-' + rev.slice(0, 12));
    await applyLibsBrand(libs.dir);
    const paths = {};
    // Its own crates live in crates/; third-party crates it carries (hayro, krilla, …) in vendor/, sometimes nested.
    for (const top of ['crates', 'vendor']) {
      if (!existsSync(join(libs.dir, top))) continue;
      for (const entry of await readdir(join(libs.dir, top), {withFileTypes: true, recursive: true})) {
        const dir = entry.parentPath ?? entry.path;
        if (!entry.isFile() || entry.name !== 'Cargo.toml' || /[\\/](target|tests|examples|benches|fuzz)([\\/]|$)/.test(relative(libs.dir, dir))) continue;
        const name = /^\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m.exec(await readFile(join(dir, entry.name), 'utf8'))?.[1];
        if (name && !paths[name]) paths[name] = dir.replaceAll('\\', '/');
      }
    }
    checkouts.set(rev, {commit: libs.commit, paths});
  }
  const lines = [...used].sort(([a], [b]) => a.localeCompare(b)).map(([name, rev]) => {
    const path = checkouts.get(rev).paths[name];
    if (!path) throw Error(`craft-libs ${rev.slice(0, 12)} has no crate named ${name}`);
    return `${name} = { path = "${path}" }`;
  });
  const toml = join(src, 'Cargo.toml');
  await writeFile(toml, (await readFile(toml, 'utf8')) + `\n[patch."${url}"]\n` + lines.join('\n') + '\n');
  return {commit: checkouts.get(revs[0]).commit, others: revs.slice(1).map(rev => checkouts.get(rev).commit), crates: lines.length};
}

async function filesIn(dir) {
  const out = [];
  for (const entry of await readdir(dir, {withFileTypes: true, recursive: true})) if (entry.isFile()) out.push(join(entry.parentPath ?? entry.path, entry.name));
  return out;
}

export async function buildCraft(kind) {
  const pin = craftPins[kind];
  if (!pin) throw Error('Choose video, word or all.');
  await mkdir(work, {recursive: true});
  const src = await checkout(pin.app, pin.ref, pin.app);
  const brand = await applyBrand(src.dir, pin.app);
  const libs = await patchLibs(src.dir);
  const fonts = await checkout('craft-fonts', craftPins.fonts, 'craft-fonts');
  const env = {...process.env, CARGO_TARGET_DIR: join(work, 'target-' + pin.app), CRAFT_FONTS_DIR: fonts.dir, CRAFT_FONTS_REQUIRED: '1', CARGO_TERM_COLOR: 'never'};
  let i18n = null;
  if (existsSync(join(src.dir, 'craft-i18n.rev'))) {
    const rev = (await readFile(join(src.dir, 'craft-i18n.rev'), 'utf8')).trim();
    i18n = await checkout('craft-i18n', rev, 'craft-i18n');
    for (const file of await filesIn(i18n.dir)) {
      if (!/\.(tsv|ftl|po|json|txt)$/.test(file) || file.includes('.git')) continue;
      const before = await readFile(file, 'utf8'), after = renameText(file.endsWith('.tsv') ? scrubTsv(before) : before, pin.app);
      if (after !== before) await writeFile(file, after);
    }
    Object.assign(env, {CRAFT_I18N_DIR: i18n.dir, CRAFT_I18N_REQUIRED: '1'});
  }
  // The wasm-bindgen library version the lock file pins (the CLI must match it exactly).
  const lockText = (await readFile(join(src.dir, 'Cargo.lock'), 'utf8')).replace(/\r\n/g, '\n');
  const bindgen = /\[\[package\]\]\nname = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lockText)?.[1];
  let installed = '';
  try { installed = execFileSync('wasm-bindgen', ['--version'], {encoding: 'utf8'}); } catch {}
  if (!bindgen || !installed.includes(bindgen)) throw Error(`Install wasm-bindgen-cli ${bindgen}: cargo install wasm-bindgen-cli --version ${bindgen} --locked`);

  console.log(`${pin.app} ${pin.ref} (${src.commit.slice(0, 12)}): branding ${JSON.stringify(brand)}, craft-libs ${libs.commit.slice(0, 12)} (${libs.crates} crates)`);
  execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown', '-p', pin.crate], {cwd: src.dir, env, stdio: 'inherit'});
  const out = join(work, 'out-' + pin.app);
  await rm(out, {recursive: true, force: true});
  const wasmIn = join(env.CARGO_TARGET_DIR, 'wasm32-unknown-unknown', 'release', pin.crate.replaceAll('-', pin.app === 'filmcraft' ? '_' : '-') + '.wasm');
  execFileSync('wasm-bindgen', ['--target', 'web', '--no-typescript', ...(pin.weakRefs ? ['--weak-refs'] : []), '--out-dir', out, '--out-name', pin.js.replace(/\.js$/, ''), wasmIn], {stdio: 'inherit'});
  let optimised = false;
  try {
    execFileSync('wasm-opt', [pin.opt, '--enable-bulk-memory', '--enable-nontrapping-float-to-int', '--enable-sign-ext', '--enable-mutable-globals', '--enable-reference-types',
      join(out, pin.wasm), '-o', join(out, pin.wasm + '.opt')], {stdio: 'inherit'});
    await cp(join(out, pin.wasm + '.opt'), join(out, pin.wasm)); await rm(join(out, pin.wasm + '.opt'));
    optimised = true;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  // Into the add-on folder: the module, its snippets, extra assets and every licence.
  const base = join(here, pin.folder), files = {};
  await rm(join(base, 'snippets'), {recursive: true, force: true});
  await rm(join(base, 'licenses'), {recursive: true, force: true});
  const put = async (from, to) => { await mkdir(dirname(join(base, to)), {recursive: true}); const bytes = hideUserName(await readFile(from)); await writeFile(join(base, to), bytes); files[to.replaceAll('\\', '/')] = sha(bytes); };
  await put(join(out, pin.js), pin.js);
  await put(join(out, pin.wasm), pin.wasm);
  if (existsSync(join(out, 'snippets'))) for (const file of await filesIn(join(out, 'snippets'))) await put(file, file.slice(out.length + 1));
  for (const extra of pin.extra) await put(join(src.dir, extra), extra.split('/').pop());
  for (const name of ['LICENSE-APACHE', 'LICENSE-MIT', 'NOTICE']) await put(join(src.dir, name), 'licenses/' + name);
  for (const family of await readdir(join(fonts.dir, 'fonts'))) if (existsSync(join(fonts.dir, 'fonts', family, 'OFL.txt'))) await put(join(fonts.dir, 'fonts', family, 'OFL.txt'), `licenses/OFL-${family}.txt`);
  const manifest = {source: github(pin.app), ref: pin.ref, commit: src.commit, craftLibs: libs.commit, craftLibsOther: libs.others, craftFonts: fonts.commit, craftI18n: i18n?.commit ?? null,
    branding: sha(await readFile(join(here, 'craft-brand.mjs'))), wasmOpt: optimised, files};
  await writeFile(join(base, pin.manifest), JSON.stringify(manifest, null, 2) + '\n');
  const size = (await stat(join(base, pin.wasm))).size;
  console.log(`${pin.folder}: ${Object.keys(files).length} files, wasm ${(size / 1e6).toFixed(1)} MB${optimised ? '' : ' (wasm-opt not installed)'}`);
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const which = process.argv[2] || 'all';
  for (const kind of which === 'all' ? ['video', 'word'] : [which]) await buildCraft(kind);
}
