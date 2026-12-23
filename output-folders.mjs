import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, rmdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export function outputFolders({ pictures, documents, userData, artifactsFolder = '', outputRoot = '' }) {
  return {
    // Everything Nebula agents make lives under Documents/Nebula. Images used to be saved in Pictures/Nebula/Images.
    images: outputRoot ? join(outputRoot, 'Images') : join(documents, 'Nebula', 'Images'),
    files: artifactsFolder || (outputRoot ? join(outputRoot, 'Files') : join(documents, 'Nebula', 'Files')),
    legacyImages: join(userData, 'images'),
    picturesImages: join(pictures, 'Nebula', 'Images'),
    legacyFiles: join(documents, 'Gemma Artifacts')
  };
}

// Preserve chat IDs and filenames so historical chat links keep working. Never overwrite a destination.
// Copy exclusively before unlinking also works when the old folder is on another drive.
export async function migrateGeneratedImages(source, target) {
  const result = { moved: 0, warnings: [] };
  if (resolve(source) === resolve(target)) return result;
  async function move(from, to) {
    const entries = await readdir(from, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      const old = join(from, entry.name), next = join(to, entry.name);
      if (entry.isDirectory()) await move(old, next);
      else if (entry.isFile()) {
        try {
          await mkdir(to, { recursive: true });
          await copyFile(old, next, constants.COPYFILE_EXCL);
          await unlink(old);
          result.moved++;
        } catch (error) {
          result.warnings.push('Kept original image at ' + old + ': ' + error.message);
        }
      }
    }
    await rmdir(from).catch(() => {}); // Only empty directories; never remove an unprocessed original.
  }
  try { await move(source, target); }
  catch (error) { result.warnings.push('Some older images remain at ' + source + ': ' + error.message); }
  return result;
}
