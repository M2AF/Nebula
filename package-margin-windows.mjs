// Standalone Windows packager & NSIS installer builder for Margin Markdown, Margin PDF, Margin Photoshoot, and Margin E-Books.
// Reuses 100% of Nebula's shared Margin source files so every update ships to both Nebula and standalone Windows apps.
// Usage:
//   npm run package:margin                         (builds all 4 standalone apps + NSIS installers)
//   npm run package:margin -- --app margin-ebooks  (builds one app)
//   npm run package:margin -- --no-installer       (skips NSIS installers)
import { packager } from '@electron/packager';
import { PNG } from 'pngjs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dependencyNames, pdfAppDependencies } from './nebula-apps-build.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = pkg.version || '1.0.0';
const stageRoot = join(root, 'dist', '.package-stage');
const outRoot = join(root, 'dist', 'margin-standalone');
const installerOut = join(root, 'dist', 'installer');

const APPS = {
  'margin-markdown': {
    productName: 'Margin Markdown',
    exeName: 'MarginMarkdown',
    folderName: 'Margin-Markdown',
    installerName: `Margin-Markdown-Setup-${version}.exe`,
    appId: 'local.margin.markdown',
    main: 'standalone/margin-markdown/main.mjs',
    icon: 'standalone/margin-markdown/icon.ico',
    files: [
      'standalone/shared/window-shell.mjs',
      'standalone/margin-markdown',
      'native/margin',
      'margin-protocol.mjs',
      'margin-embedded.js',
      'margin-scroll.js',
      'margin-pro.js',
      'margin-pro.css',
      'margin-documents.mjs',
      'effect-intent.mjs',
      'margin-theme.mjs',
      'office-theme.mjs',
      'spelling-core.mjs',
      'spelling-ui.mjs',
      'spelling.css',
      'writing-ui.mjs',
      'writing.css'
    ],
    deps: [],
    fileAssociations: [
      { ext: 'md', name: 'Markdown Document', role: 'Editor' },
      { ext: 'markdown', name: 'Markdown Document', role: 'Editor' },
      { ext: 'mdown', name: 'Markdown Document', role: 'Editor' },
      { ext: 'mkd', name: 'Markdown Document', role: 'Editor' }
    ]
  },
  'margin-pdf': {
    productName: 'Margin PDF',
    exeName: 'MarginPDF',
    folderName: 'Margin-PDF',
    installerName: `Margin-PDF-Setup-${version}.exe`,
    appId: 'local.margin.pdf',
    main: 'standalone/margin-pdf/main.mjs',
    icon: 'standalone/margin-pdf/icon.ico',
    files: [
      'standalone/shared/window-shell.mjs',
      'standalone/margin-pdf',
      'native/margin/mark.png',
      'pdf-documents.mjs',
      'pdf-worker.mjs',
      'pdf-engine.mjs',
      'pdf-ui.mjs',
      'pdf-ocr.mjs',
      'pdf-signatures.mjs',
      'pdf-export.mjs',
      'pdf-print.mjs',
      'pdf-shell.mjs',
      'pdf.css',
      'native/pdf-ocr'
    ],
    deps: pdfAppDependencies,
    fileAssociations: [
      { ext: 'pdf', name: 'PDF Document', role: 'Editor' }
    ]
  },
  'margin-photoshoot': {
    productName: 'Margin Photoshoot',
    exeName: 'MarginPhotoshoot',
    folderName: 'Margin-Photoshoot',
    installerName: `Margin-Photoshoot-Setup-${version}.exe`,
    appId: 'local.margin.photoshoot',
    main: 'standalone/margin-photoshoot/main.mjs',
    icon: 'standalone/margin-photoshoot/icon.ico',
    files: [
      'standalone/shared/window-shell.mjs',
      'standalone/margin-photoshoot',
      'native/margin-photoshoot',
      'photoshoot-protocol.mjs',
      'photoshoot-host.mjs',
      'photoshoot-ui.mjs',
      'background-runtime.mjs',
      'background-removal.mjs',
      'image-transparency.mjs'
    ],
    deps: [],
    fileAssociations: [
      { ext: 'png', name: 'PNG Image', role: 'Editor' },
      { ext: 'jpg', name: 'JPEG Image', role: 'Editor' },
      { ext: 'jpeg', name: 'JPEG Image', role: 'Editor' },
      { ext: 'webp', name: 'WebP Image', role: 'Editor' },
      { ext: 'bmp', name: 'Bitmap Image', role: 'Editor' },
      { ext: 'gif', name: 'GIF Image', role: 'Editor' },
      { ext: 'mphoto', name: 'Margin Photoshoot Project', role: 'Editor' }
    ]
  },
  'margin-ebooks': {
    productName: 'Margin E-Books',
    exeName: 'MarginEBooks',
    folderName: 'Margin-EBooks',
    installerName: `Margin-EBooks-Setup-${version}.exe`,
    appId: 'local.margin.ebooks',
    main: 'standalone/margin-ebooks/main.mjs',
    icon: 'standalone/margin-ebooks/icon.ico',
    files: [
      'standalone/shared/window-shell.mjs',
      'standalone/margin-ebooks',
      'native/margin-ebooks',
      'ebooks-protocol.mjs',
      'ebooks-host.mjs',
      'video-host.mjs',
      'effect-intent.mjs',
      'office-theme.mjs',
      'kokoro-runtime.mjs',
      'kokoro-worker.mjs',
      'tts-catalog.mjs'
    ],
    deps: [],
    fileAssociations: [
      { ext: 'epub', name: 'EPUB E-Book', role: 'Viewer' },
      { ext: 'mobi', name: 'MOBI E-Book', role: 'Viewer' },
      { ext: 'azw3', name: 'Kindle AZW3 E-Book', role: 'Viewer' },
      { ext: 'azw', name: 'Kindle AZW E-Book', role: 'Viewer' },
      { ext: 'kf8', name: 'Kindle KF8 E-Book', role: 'Viewer' },
      { ext: 'prc', name: 'PRC E-Book', role: 'Viewer' },
      { ext: 'fb2', name: 'FictionBook E-Book', role: 'Viewer' },
      { ext: 'fbz', name: 'Compressed FictionBook', role: 'Viewer' },
      { ext: 'cbz', name: 'Comic Book Archive', role: 'Viewer' }
    ]
  }
};

const appFlagIdx = process.argv.indexOf('--app');
const requested = appFlagIdx >= 0 ? [process.argv[appFlagIdx + 1]] : Object.keys(APPS);
const skipInstaller = process.argv.includes('--no-installer');

async function copyInto(srcRel, destBase) {
  const src = join(root, srcRel);
  const dest = join(destBase, srcRel);
  await mkdir(dirname(dest), { recursive: true });
  await cp(src, dest, { recursive: true, force: true });
}

async function ensure256Icon(srcPath, destPath) {
  const raw = await readFile(srcPath);
  const src = PNG.sync.read(raw);
  await mkdir(dirname(destPath), { recursive: true });
  if (src.width >= 256 && src.height >= 256) {
    await writeFile(destPath, raw);
    return destPath;
  }
  const size = 256;
  const dst = new PNG({ width: size, height: size });
  const scaleX = (src.width - 1) / (size - 1);
  const scaleY = (src.height - 1) / (size - 1);
  for (let y = 0; y < size; y++) {
    const sy = y * scaleY;
    const y0 = Math.floor(sy);
    const y1 = Math.min(src.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < size; x++) {
      const sx = x * scaleX;
      const x0 = Math.floor(sx);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const fx = sx - x0;
      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;
      const out = (y * size + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = src.data[i00 + c] * (1 - fx) + src.data[i10 + c] * fx;
        const bot = src.data[i01 + c] * (1 - fx) + src.data[i11 + c] * fx;
        dst.data[out + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  await writeFile(destPath, PNG.sync.write(dst));
  return destPath;
}

try {
  await rm(stageRoot, { recursive: true, force: true });
  await mkdir(stageRoot, { recursive: true });

  for (const id of requested) {
    const spec = APPS[id];
    if (!spec) throw new Error('Unknown standalone Margin app: ' + id);
    console.log(`\n=== Packaging ${spec.productName} ===`);

    const srcStage = join(stageRoot, id + '-src');
    const outStage = join(stageRoot, id + '-out');
    await mkdir(srcStage, { recursive: true });

    for (const rel of spec.files) await copyInto(rel, srcStage);
    if (spec.deps.length) {
      const allDeps = await dependencyNames(root, spec.deps);
      for (const dep of allDeps) await copyInto(join('node_modules', dep), srcStage);
    }

    await writeFile(join(srcStage, 'package.json'), JSON.stringify({
      name: id,
      productName: spec.productName,
      version,
      type: 'module',
      main: spec.main,
      private: true
    }, null, 2), 'utf8');

    const appIcon = join(root, spec.icon);
    const builtPaths = await packager({
      dir: srcStage,
      name: spec.exeName,
      out: outStage,
      platform: 'win32',
      arch: 'x64',
      icon: appIcon,
      overwrite: true,
      asar: id === 'margin-pdf' ? { unpack: '{**/native/pdf-ocr/**,**/tesseract.js/**}' } : true,
      electronVersion: pkg.devDependencies.electron.replace(/^[^0-9]*/, '')
    });

    const targetDir = join(outRoot, spec.folderName);
    await mkdir(targetDir, { recursive: true });
    const mirror = spawnSync('robocopy', [builtPaths[0], targetDir, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:1'], { stdio: 'inherit' });
    if (mirror.status === null || mirror.status >= 8) {
      throw new Error(`Could not mirror ${spec.productName} into ${targetDir} (robocopy exit ${mirror.status}). Close the app if it is running.`);
    }
    console.log('Packaged app:', join(targetDir, spec.exeName + '.exe'));

    if (!skipInstaller) {
      const { build, Platform, Arch } = await import('electron-builder');
      const installers = await build({
        targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
        prepackaged: targetDir,
        config: {
          appId: spec.appId,
          productName: spec.productName,
          executableName: spec.exeName,
          directories: { output: installerOut },
          win: { icon: appIcon },
          fileAssociations: spec.fileAssociations.map(assoc => ({ ...assoc, icon: appIcon })),
          nsis: {
            oneClick: false,
            perMachine: false,
            allowToChangeInstallationDirectory: true,
            createDesktopShortcut: true,
            createStartMenuShortcut: true,
            shortcutName: spec.productName,
            installerIcon: appIcon,
            uninstallerIcon: appIcon,
            runAfterFinish: true,
            deleteAppDataOnUninstall: false,
            artifactName: spec.installerName
          }
        }
      });
      for (const file of installers) if (file.endsWith('.exe')) console.log('Installer:', file);
    }
  }
} finally {
  await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
}
