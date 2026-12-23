import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outputFolders, migrateGeneratedImages } from './output-folders.mjs';

test('outputs default to visible user folders, with explicit file destinations preserved', () => {
  const paths = { pictures: '/pictures', documents: '/documents', userData: '/private' };
  assert.equal(outputFolders(paths).images, join('/documents', 'Nebula', 'Images'));
  assert.equal(outputFolders(paths).picturesImages, join('/pictures', 'Nebula', 'Images'));
  assert.equal(outputFolders(paths).files, join('/documents', 'Nebula', 'Files'));
  assert.equal(outputFolders({ ...paths, artifactsFolder: '/chosen' }).files, '/chosen');
});

test('migration preserves links, nested originals and collisions; reruns are safe', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-output-test-'));
  try {
    const source = join(root, 'old'), target = join(root, 'new');
    await mkdir(join(source, 'chat'), { recursive: true });
    await mkdir(join(target, 'chat'), { recursive: true });
    await writeFile(join(source, 'chat', 'image.png'), 'original');
    await writeFile(join(source, 'chat', 'collision.png'), 'older');
    await writeFile(join(target, 'chat', 'collision.png'), 'newer');
    const result = await migrateGeneratedImages(source, target);
    assert.equal(result.moved, 1);
    assert.equal(result.warnings.length, 1);
    assert.equal(await readFile(join(target, 'chat', 'image.png'), 'utf8'), 'original');
    await assert.rejects(access(join(source, 'chat', 'image.png')));
    assert.equal(await readFile(join(source, 'chat', 'collision.png'), 'utf8'), 'older');
    assert.equal(await readFile(join(target, 'chat', 'collision.png'), 'utf8'), 'newer');
    assert.equal((await migrateGeneratedImages(source, target)).moved, 0);
    assert.deepEqual(await migrateGeneratedImages(join(root, 'missing'), target), { moved: 0, warnings: [] });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a destination failure retains the original image', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nebula-output-test-'));
  try {
    const source = join(root, 'old'), target = join(root, 'blocked');
    await mkdir(source);
    await writeFile(join(source, 'image.png'), 'original');
    await writeFile(target, 'not a directory');
    const result = await migrateGeneratedImages(source, target);
    assert.equal(result.moved, 0);
    assert.equal(result.warnings.length, 1);
    assert.equal(await readFile(join(source, 'image.png'), 'utf8'), 'original');
  } finally { await rm(root, { recursive: true, force: true }); }
});
