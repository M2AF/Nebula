import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync} from 'node:crypto';
import {createApp,generateKey} from '../cli.mjs';
import {readProject,buildApp,verifyPackage,rawPublicKey} from '../index.mjs';
import {isAppPackageFilename} from '../manifest.mjs';
test('both templates produce valid independently signed app packages',async()=>{
  assert.equal(isAppPackageFilename('agent-wallet-0.1.0.nbaddon'),false);assert.equal(isAppPackageFilename('agent-wallet-analyzer-0.1.0.nbaddon'),true);assert.equal(isAppPackageFilename('acme-notes-0.1.0.nbaddon'),true);
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk-portable-'));try{const key=generateKeyPairSync('ed25519');assert.equal(rawPublicKey(key.privateKey),rawPublicKey(key.publicKey));
    for(const template of ['app','agent']){const dir=join(root,template);await createApp(dir,{id:'portable-'+template,template});const project=await readProject(dir),pkg=await buildApp(dir,{privateKey:key.privateKey});assert.equal(verifyPackage(pkg.text,pkg.publicKey).manifest.id,project.manifest.id);assert.equal(!!project.manifest.agent,template==='agent');
      const bad=JSON.parse(pkg.text);bad.release.version='9.0.0';assert.throws(()=>verifyPackage(JSON.stringify(bad),pkg.publicKey),/signature/);
    }
  }finally{await rm(root,{recursive:true,force:true});}
});
test('key generation never overwrites an existing key',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nebula-sdk-key-'));try{const path=join(root,'developer.pem'),generated=await generateKey(path);assert.equal(Buffer.from(generated.publicKey,'base64').length,32);await assert.rejects(generateKey(path),/EEXIST/);}finally{await rm(root,{recursive:true,force:true});}
});
