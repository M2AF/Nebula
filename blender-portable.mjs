import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, mkdir, mkdtemp, realpath, rename, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {download, extract} from './program-installs.mjs';

const run = promisify(execFile);
const base = 'https://download.blender.org/release/Blender5.0';
export const portableBlender = Object.freeze({
  version:'5.0.1',
  architecture:'win32-x64',
  name:'blender-5.0.1-windows-x64.zip',
  url:base+'/blender-5.0.1-windows-x64.zip',
  checksums:base+'/blender-5.0.1.sha256',
  sha256:'921d77f6c505a35b2c2f6e67d4ad1c10b72418338ba0e0d3ea7f582a5e5fe46e',
  bytes:401385182,
  build:'a3db93c5b259',
  directory:'blender-5.0.1-windows-x64',
  license:'https://www.blender.org/about/license/'
});

const supported = () => process.platform === 'win32' && process.arch === 'x64';
const managedExecutable = root => join(root,portableBlender.directory,'blender.exe');

export async function installedPortableBlender(root) {
  if (!supported()) return null;
  const executable = managedExecutable(root);
  try {
    const cleanRoot = await realpath(root);
    const expected = managedExecutable(cleanRoot);
    if (await realpath(executable) !== expected || !(await lstat(expected)).isFile()) return null;
    return expected;
  } catch (error) {
    if (['ENOENT','ENOTDIR'].includes(error.code)) return null;
    throw error;
  }
}

async function verifyExecutable(executable, signal) {
  const {stdout}=await run(executable,['--factory-startup','--version'],{
    windowsHide:true,timeout:30000,maxBuffer:1024*1024,signal
  });
  if (!/^Blender 5\.0\.1\b/m.test(stdout) || !stdout.includes(portableBlender.build)) {
    throw Error('The downloaded Blender executable did not report the expected version and build.');
  }
}

/** Publish a verified runtime with one rename. Failed attempts only remove their own staging directory. */
export async function installPortableBlender(root, {signal,onProgress,fetchFile=download,unpack=extract}={}) {
  if (!supported()) throw Error('This portable Blender build is for Windows x64.');
  const installed = await installedPortableBlender(root);
  if (installed) return installed;
  await mkdir(root,{recursive:true});
  const physicalRoot = await realpath(root);
  const staging = await mkdtemp(join(physicalRoot,'.install-'));
  try {
    const archive = join(staging,portableBlender.name);
    const extracted = join(staging,'unpacked');
    const target = join(physicalRoot,portableBlender.directory);
    await fetchFile(portableBlender.url,archive,{size:portableBlender.bytes,signal,
      onProgress:progress=>onProgress?.({stage:'download',...progress})});
    signal?.throwIfAborted();
    onProgress?.({stage:'verify'});
    if ((await stat(archive)).size !== portableBlender.bytes) throw Error('The Blender archive has an unexpected size.');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive,{signal})) hash.update(chunk);
    if (hash.digest('hex') !== portableBlender.sha256) throw Error('The Blender archive checksum did not match.');
    signal?.throwIfAborted();
    onProgress?.({stage:'extract'});
    await unpack(archive,extracted);
    signal?.throwIfAborted();
    const executable = await installedPortableBlender(extracted);
    if (!executable) throw Error('The Blender archive did not contain the expected executable.');
    await verifyExecutable(executable,signal);
    signal?.throwIfAborted();
    const source=join(extracted,portableBlender.directory);
    for (let attempt=0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        await rename(source,target);
        return managedExecutable(physicalRoot);
      } catch (error) {
        const concurrent=await installedPortableBlender(physicalRoot);
        if (concurrent) return concurrent;
        // Windows can briefly retain a handle after the version probe or antivirus scan.
        if (!['EPERM','EBUSY','EACCES'].includes(error.code) || attempt>=11) throw error;
        await delay(Math.min(1500,250*(attempt+1)),undefined,{signal});
      }
    }
  } finally {
    await rm(staging,{recursive:true,force:true,maxRetries:3,retryDelay:150});
  }
}

export const portableBlenderSupported = supported;
