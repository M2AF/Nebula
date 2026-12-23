import {createHash} from 'node:crypto';
import {lstat, open, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {safeAssetPath} from './sdk/nebula-app-sdk/manifest.mjs';

const kinds = {
  png: {mime:'image/png', extension:'.png', max:16 * 1024 * 1024},
  glb: {mime:'model/gltf-binary', extension:'.glb', max:64 * 1024 * 1024}
};
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const filenamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/;

function validateBytes(data, kind) {
  if (kind === 'png') {
    return data.length >= 33 && data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && data.toString('ascii',12,16) === 'IHDR';
  }
  return data.length >= 20 && data.toString('ascii',0,4) === 'glTF' && data.readUInt32LE(4) === 2 && data.readUInt32LE(8) === data.length;
}

export class NativeArtifacts {
  #items = new Map();

  constructor({dataDir, appId}) {
    this.dataDir = dataDir;
    this.appId = appId;
  }

  register({jobId, filename, handle, kind, bytes, sha256, revision}) {
    const format = Object.hasOwn(kinds,kind) ? kinds[kind] : null;
    if (!format || !idPattern.test(jobId ?? '') || !idPattern.test(handle ?? '') ||
        !filenamePattern.test(filename ?? '') || !safeAssetPath(filename) || !filename.endsWith(format.extension) ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > format.max ||
        !/^[a-f0-9]{64}$/.test(sha256 ?? '') || !Number.isSafeInteger(revision) || revision < 0) {
      throw Error('Invalid native artifact receipt.');
    }
    const previous = this.#items.get(handle);
    if (previous && (previous.jobId !== jobId || previous.filename !== filename || previous.kind !== kind ||
        previous.bytes !== bytes || previous.sha256 !== sha256 || previous.revision !== revision)) {
      throw Error('A native artifact handle cannot be reassigned.');
    }
    if (!previous) {
      if (this.#items.size >= 128) this.#items.delete(this.#items.keys().next().value);
      this.#items.set(handle,{jobId, filename, kind, bytes, sha256, revision});
    }
    return {handle,kind,bytes,revision,url:'nebula-app://' + this.appId + '/_artifacts/' + handle};
  }

  clear() {
    this.#items.clear();
  }

  async get(appId, handle) {
    if (appId !== this.appId || !idPattern.test(handle)) return null;
    const item = this.#items.get(handle);
    if (!item) return null;
    const root = await realpath(this.dataDir);
    const file = join(root,'jobs',item.jobId,item.filename);
    if (await realpath(file) !== file || !(await lstat(file)).isFile()) return null;
    const descriptor = await open(file,'r');
    try {
      const info = await descriptor.stat();
      if (!info.isFile() || info.size !== item.bytes) return null;
      const target = Buffer.alloc(item.bytes);
      let offset = 0;
      while (offset < target.length) {
        const {bytesRead} = await descriptor.read(target,offset,target.length - offset,offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      if ((await descriptor.stat()).size !== item.bytes || !validateBytes(target,item.kind) ||
          createHash('sha256').update(target).digest('hex') !== item.sha256 || this.#items.get(handle) !== item) return null;
      return {data:target,mime:kinds[item.kind].mime};
    } finally {
      await descriptor.close();
    }
  }
}

