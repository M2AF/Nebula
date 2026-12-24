import { packager } from '@electron/packager';
import { access, mkdir, readFile, rm } from 'node:fs/promises';
import {pdfOnlyDependencies,pdfAppModules} from './nebula-apps-build.mjs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertPackageTargetClosed } from './package-guard.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));
const out = fileURLToPath(new URL('./dist/chat-workspace/', import.meta.url));
const executable = join(out, 'Nebula-win32-x64', 'Nebula.exe');
assertPackageTargetClosed(executable);

// Optional apps are signed .nbaddon downloads; core excludes their payloads.
const pdfOnly = await pdfOnlyDependencies(root);
const optionalModules = new Set(pdfAppModules.map(name => '/' + name));
// The core Photoshoot host reads project metadata before the optional app loads.
const photoshootProjectModule = 'native/margin-photoshoot/js/project.js';
const photoshootFontHost = ['host.mjs','fontsource.mjs','parse.js'].map(name=>'native/margin-photoshoot/js/fonts/'+name);
const photoshootCorePaths = new Set(['/native/margin-photoshoot', '/native/margin-photoshoot/js', '/' + photoshootProjectModule, '/native/margin-photoshoot/package.json', '/native/margin-photoshoot/js/fonts', ...photoshootFontHost.map(path=>'/'+path)]);
const audioBuild=spawnSync(process.execPath,[join(root,'native/desktop-audio/build.mjs')],{stdio:'inherit',windowsHide:true});
if(audioBuild.status!==0)throw Error('Could not build native audio helper.');
// The app is built in a staging folder and then mirrored into dist/chat-workspace. Replacing the files (rather than
// deleting the folder) still works when Windows holds the app folder itself open, for example as some program's
// working directory, which otherwise fails the build with EBUSY.
const stage = fileURLToPath(new URL('./dist/.package-stage/', import.meta.url));
const staged = await packager({
  dir: root, name: 'Nebula', out: stage, platform: 'win32', arch: 'x64',
  icon: join(root, 'nebula-icon.ico'),
  overwrite: true, asar: true,
  extraResource: [join(root,'native/desktop-audio/bin'),join(root,'native/converter/converter-engine'),join(root,'native/spritelift'),join(root,'scripts/start-nebula-local-vm.sh'),join(root,'LICENSE'),join(root,'THIRD-PARTY-NOTICES.md')],
  ignore: path => !photoshootCorePaths.has(path) && (['/model-stability-check.mjs', '/model-loading-check.mjs', '/simple-latency-check.mjs', '/model-latency-options-check.mjs', '/docs/LATENCY2.md', '/connector-recovery-check.mjs', '/export-recovery-check.mjs', '/fast-model-check.mjs', '/fast-model-report.mjs', '/fast-model-memory.mjs', '/fast-model-audit.mjs', '/docs/FAST-MODEL-BAKEOFF.md', '/real-app-validation-check.mjs', '/paired-latency-check.mjs', '/latency3-gate.mjs', '/latency3-quality.mjs', '/latency3-report.mjs', '/latency3-acceptance.mjs', '/docs/LATENCY3.md'].includes(path) || /^\/apps\/blender(?:\/|$)/.test(path) || optionalModules.has(path) || /^\/native\/(?:pdf-ocr(?:\/|$)|margin-photoshoot(?:\/|$)|margin-video(?:\/|$)|margin-word(?:\/|$)|margin-ebooks(?:\/|$)|eval-container(?:\/|$)|margin\/(?!mark[.]png$))/.test(path) || /^\/node_modules\/playwright(?:-core)?(?:\/|$)/.test(path) || pdfOnly.some(name => path === '/node_modules/'+name || path.startsWith('/node_modules/'+name+'/')) || /^\/(?:dist|output|android|runs|sdk\/nebula-app-sdk\/(?:test|templates)|native\/desktop-audio\/bin|native\/converter|native\/spritelift|converter-integration|apps\/stremio-tv\/playback[.]test[.]mjs|(?:unsloth|app-update|changes-card|app-drawer|appearance-themes|chat-formatting|code-explorer|coding-modes|kokoro-tts|doc-reader|transcript-memory|browser-pro|context-settings|assistant-overlay|ui-details|upscaler|margin|margin-agent|margin-production|advanced-layout|dashboard|panel-layout|terminal-tabs|wsl-agent|phone-ui|file-transfer|spelling|writing|pdf|pdf-viewer|pdf-agent|pdf-shell|pdf-real|rembg|photoshoot|photoshoot-agent|video|video-agent|word|word-agent|gpu-overlap|ebooks|cpu-helper-routing|export-edge|office|telemetry-layout|pdf-intent|repetition|retention|eval-container|eval-wsl|cpu-repetition)-check[.]mjs|fetch-filmcraft[.]mjs|ebooks-fetch[.]mjs|fetch-wordcraft[.]mjs|craft-(?:brand|build)[.]mjs|(?:backend-benchmark|benchmark-fixtures)[.]mjs|evals|eval[.]mjs|eval-sandbox[.]mjs|repetition-report[.]mjs|learned\/history[.]jsonl|(?:desktop|workspace|agent|agent-roadmap|knowledge|browser|learning|merge|media|modes|generated-image|markdown-agent|comfy-background|workflow|dual-model|model-presence|model-picker|calculator|desktop-tools|pc-assistant|everything)-check[.]mjs|[^/]+[.]test[.]mjs|everything-fixture[.]mjs|check-output[.]mjs|scripts|[^/]*IMPROVEMENT[ _]PLAN[.]md|CODEX-VERSION-REDESIGN[.]md|taskboard[.]md|plan[.]md|AGENTS[.]md|mcp-fixture-server[.]mjs|HANDOFF[^/]*|[.](?:git|claude|codex|codex-attachments)|nebula-apps-build[.]mjs|nebula-app-release[.]mjs|nebula-apps-check[.]mjs|nebula-sdk-check[.]mjs|package-sdk[.]mjs|package-guard[.]mjs|package-windows[.]mjs|package-margin-windows[.]mjs)(?:\/|$)/.test(path)),
  afterCopy: [async ({ buildPath }) => {
    for (const path of [photoshootProjectModule,...photoshootFontHost]) await access(join(buildPath,path));
  }]
});
const outputs = [];
// The user may have opened the previous app while staging was being built.
assertPackageTargetClosed(executable);
for (const built of staged) {
  const target = join(out, basename(built));
  await mkdir(target, { recursive: true });
  // robocopy /MIR makes the target match the staged build; exit codes below 8 mean success.
  const result = spawnSync('robocopy', [built, target, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:1'], { stdio: 'inherit' });
  if (result.status === null || result.status >= 8) throw new Error('Could not copy the build into ' + target + ' (robocopy exit ' + result.status + '). Close the app and any window using that folder, then try again.');
  outputs.push(target);
}
await rm(stage, { recursive: true, force: true });
for (const output of outputs) console.log(output);

// The Windows installer (dist/installer/Nebula-Setup-<version>.exe) wraps the packaged app. It lets the
// user choose where to install, adds Start menu and desktop shortcuts, and opens the app at the end, where
// Settings → Programs & models finds or installs Ollama and ComfyUI and picks the Gemma models for the PC.
// Skip it with --no-installer.
if (!process.argv.includes('--no-installer')) {
  const { build, Platform, Arch } = await import('electron-builder');
  const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
  const installers = await build({
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    prepackaged: outputs[0],
    config: {
      appId: 'local.gemma-harness',
      productName: 'Nebula',
      executableName: 'Nebula',
      directories: { output: fileURLToPath(new URL('./dist/installer/', import.meta.url)) },
      win: { icon: join(root, 'nebula-icon.ico') },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: 'Nebula',
        installerIcon: join(root, 'nebula-icon.ico'),
        uninstallerIcon: join(root, 'nebula-icon.ico'),
        runAfterFinish: true,
        deleteAppDataOnUninstall: false,
        artifactName: 'Nebula-Setup-' + version + '.exe'
      }
    }
  });
  for (const file of installers) if (file.endsWith('.exe')) console.log(file);
}
