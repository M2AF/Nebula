import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { artifactFolderName, freeFolderPath } from './workspace-state.mjs';

test('names a project folder after the task', () => {
  assert.equal(artifactFolderName('Build a small to-do web app called Pocket Tasks in this folder, using plain HTML'), 'pocket-tasks');
  assert.equal(artifactFolderName('This is a task for you, do NOT delegate:\n\nBuild a to-do app called Pocket Tasks in this folder'), 'pocket-tasks');
  assert.equal(artifactFolderName('Create a CLI named "git-stats" that counts commits'), 'git-stats');
  assert.equal(artifactFolderName('Make a snake game in python'), 'snake-game-python');
  assert.equal(artifactFolderName('???'), 'project');
  assert.ok(artifactFolderName('word '.repeat(50)).length <= 40);
});

test('picks the first free folder name so projects never share a folder', async () => {
  const taken = new Set([join('C:\\A', 'pocket-tasks'), join('C:\\A', 'pocket-tasks-2')]);
  assert.equal(await freeFolderPath('C:\\A', 'pocket-tasks', async path => taken.has(path)), join('C:\\A', 'pocket-tasks-3'));
  assert.equal(await freeFolderPath('C:\\A', 'other', async path => taken.has(path)), join('C:\\A', 'other'));
});
