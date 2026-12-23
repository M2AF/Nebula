import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function newChat(previous = {}) {
  return { id: randomUUID(), title: previous.messages?.length ? 'Previous conversation' : 'New chat',
    messages: previous.messages || [], events: previous.events || [], activeSkill: previous.activeSkill || '',
    folder: '', context: null };
}

export function migrateWorkspace(previous = {}) {
  const chat = newChat(previous);
  return { chats: [chat], activeId: chat.id, skills: previous.skills || {}, memory: '' };
}

export function promptContext(history, skill, memory, folder, draft = '') {
  const estimate = value => Math.ceil(value.length / 4);
  return {
    Messages: estimate(history.map(message => message.content).join('\n') + draft),
    Skills: estimate(skill || ''),
    Memory: estimate(memory || ''),
    Workspace: estimate(folder || '')
  };
}


// Chats with no chosen folder work in their own project folder inside the artifacts folder (Documents\Nebula\Files
// by default), so each project stays separate. The name comes from the task: "an app called Pocket Tasks"
// gives pocket-tasks; otherwise its first few meaningful words.
const filler = new Set('a an the and or of to for in on with into this that these those my our your me us i we you it is are be please can could would will make build create write do new small simple quick little using use'.split(' '));

/** A folder name for a task: lower case words joined by hyphens, at most 40 characters. */
export function artifactFolderName(task) {
  const text = String(task ?? '').replace(/\s+/g, ' ').trim();
  const named = /\b(?:called|named|titled)\s+["“'`]?([A-Za-z0-9][\w .'-]{0,40}?)["”'`]?(?=[.,;:!?)]|\s+(?:in|using|with|that|which|for|to)\b|$)/i.exec(text);
  const words = (named ? named[1] : text).toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const kept = named ? words : words.filter(word => !filler.has(word));
  const slug = kept.slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '');
  return slug || 'project';
}

/** The first free path for name inside root: root\name, then root\name-2, root\name-3 and so on. */
export async function freeFolderPath(root, name, exists) {
  for (let index = 1; index < 1000; index++) {
    const path = join(root, index === 1 ? name : name + '-' + index);
    if (!(await exists(path))) return path;
  }
  throw new Error('No free folder name for ' + name + ' in ' + root + '.');
}
