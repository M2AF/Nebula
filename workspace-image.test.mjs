import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imageMetadata } from './workspace-image.mjs';
import { runWorkspace } from './workspace-tools.mjs';
import { runAgent } from './agent.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64');

test('PNG and JPEG dimensions are parsed and invalid/oversized inputs rejected', () => {
  assert.deepEqual(imageMetadata(png), { format: 'png', width: 1, height: 1 });
  const jpeg = Buffer.from([255,216,255,192,0,11,8,0,32,0,64,1,1,17,0,255,217]);
  assert.deepEqual(imageMetadata(jpeg), { format: 'jpeg', width: 64, height: 32 });
  jpeg[3] = 0xc2;
  assert.equal(imageMetadata(jpeg).width, 64);
  assert.throws(() => imageMetadata(jpeg.subarray(0, 8)), /valid PNG/);
  assert.throws(() => imageMetadata(Buffer.from('not an image')), /valid PNG/);
  const huge = Buffer.from(png);
  huge.writeUInt32BE(100000, 16);
  huge.writeUInt32BE(100000, 20);
  assert.throws(() => imageMetadata(huge), /megapixels/);
});

test('workspace image viewing is confined and delivers pixels to the next agent turn', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gemma-images-'));
  const outside = await mkdtemp(join(tmpdir(), 'gemma-outside-'));
  t.after(async () => {
    await rm(folder, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  await writeFile(join(folder, 'ref.png'), png);
  const viewed = await runWorkspace(folder, 'workspace_view_image', { path: 'ref.png' });
  assert.equal(viewed.data.width, 1);
  assert.deepEqual(viewed.image, png);
  await assert.rejects(runWorkspace(folder, 'workspace_view_image', { path: '../outside.png' }), /outside/);
  await assert.rejects(runWorkspace(folder, 'workspace_view_image', { path: join(folder, 'ref.png') }), /relative/);
  await symlink(outside, join(folder, 'escape'), 'junction');
  await writeFile(join(outside, 'ref.png'), png);
  await assert.rejects(runWorkspace(folder, 'workspace_view_image', { path: 'escape/ref.png' }), /outside/);
  await writeFile(join(folder, 'large.png'), Buffer.alloc(12 * 1024 * 1024 + 1));
  await assert.rejects(runWorkspace(folder, 'workspace_view_image', { path: 'large.png' }), /12 MiB/);
  let turn = 0;
  const trace = [];
  const answer = await runAgent({ folder, task: 'Inspect ref.png', record: event => trace.push(event),
    infer: async (messages, tools) => {
      if (turn++ === 0) {
        assert.ok(tools.some(tool => tool.function.name === 'workspace_view_image'));
        return { tool_calls: [{ function: { name: 'workspace_view_image', arguments: { path: 'ref.png' } } }] };
      }
      assert.equal(messages.at(-1).images[0], png.toString('base64'));
      return { content: 'Inspected the reference.' };
    }
  });
  assert.equal(answer, 'Inspected the reference.');
  assert.equal(trace[0].result.ok, true);
  assert.equal(trace[0].visual, true);
});
