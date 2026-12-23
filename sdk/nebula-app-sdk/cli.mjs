#!/usr/bin/env node
import {readFile,writeFile,mkdir,lstat,cp} from 'node:fs/promises';
import {join,resolve,dirname,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createPrivateKey,generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:http';
import {buildApp,readProject} from './index.mjs';
import {rawPublicKey,keyId,verifyPackage,packageHeader} from './format.mjs';
import {validateManifest,manifestFile} from './manifest.mjs';
export async function createApp(directory,{id='example-notes',name='My Notes',template='app'}={}){
  if(!['app','agent'].includes(template))throw Error('Choose --template app or agent.');
  const root=resolve(directory);if(await lstat(root).catch(()=>null))throw Error('The target folder already exists. Choose a new folder.');
  const manifest={sdk:1,id,name,version:'0.1.0',description:template==='agent'?'Notes with optional local AI and Nebula agent tools.':'A simple notes app with no agents or model required.',publisher:'Your name or organization',ui:{entry:'web/index.html'},files:['web'],permissions:{storage:true,...(template==='agent'?{ai:true}:{})},...(template==='agent'?{agent:{tools:[{name:'list_notes',description:'List the notes stored inside this app.',parameters:{type:'object',properties:{},additionalProperties:false}},{name:'add_note',description:'Add a note to this app and show it to the user.',parameters:{type:'object',properties:{text:{type:'string',minLength:1,maxLength:4000}},required:['text'],additionalProperties:false}}]}}:{})};validateManifest(manifest);
  await mkdir(join(root,'web'),{recursive:true});await cp(fileURLToPath(new URL('./templates/'+template+'/',import.meta.url)),join(root,'web'),{recursive:true});
  await writeFile(join(root,manifestFile),JSON.stringify(manifest,null,2)+'\n');
  await writeFile(join(root,'package.json'),JSON.stringify({name:id,version:manifest.version,private:true,type:'module',scripts:{dev:'nebula-app dev .',check:'nebula-app check .',pack:'nebula-app pack .'}},null,2)+'\n');
  await writeFile(join(root,'README.md'),`# ${name}\n\nGenerated with the Nebula App SDK.\n\n1. Install the SDK tarball globally or as a local dev dependency.\n2. Run \`nebula-app dev .\` for a browser preview (refresh to reload edits).\n3. Edit \`nebula.app.json\`, the web assets, publisher and permissions.\n4. Run \`nebula-app check .\`.\n5. Create a signing key outside the project with \`nebula-app keygen --out C:/PRIVATE/developer.pem\`.\n6. Run \`nebula-app pack . --key C:/PRIVATE/developer.pem\`.\n7. Install the resulting .nbaddon in Nebula Settings > Add-ons and review its publisher and permissions. Restart Nebula, then Open the app.\n\nBrowser preview provides app storage and \`window.nebulaDev.invokeTool(name, args)\` for testing handlers. Local AI requires installation in Nebula.\n\nOnly files listed by the manifest are packaged. Never include credentials in browser assets. Keep the signing key private; future updates must use the same key.\n`);
  return root;
}
export async function generateKey(file){
  if(!isAbsolute(file))throw Error('Use an absolute key path outside your app project and any Git repository.');const target=resolve(file);
  for(let current=dirname(target);;current=dirname(current)){if(await lstat(join(current,'.git')).catch(()=>null)||await lstat(join(current,manifestFile)).catch(()=>null))throw Error('Signing keys must stay outside app projects and Git repositories.');if(dirname(current)===current)break;}
  await mkdir(dirname(target),{recursive:true});const pair=generateKeyPairSync('ed25519');await writeFile(target,pair.privateKey.export({format:'pem',type:'pkcs8'}),{flag:'wx',mode:0o600});const publicKey=rawPublicKey(pair.privateKey);await writeFile(target+'.pub',publicKey+'\n',{flag:'wx'});return {file:target,publicKey,keyId:keyId(publicKey)};
}
const mime=path=>({'html':'text/html; charset=utf-8','js':'text/javascript; charset=utf-8','mjs':'text/javascript; charset=utf-8','css':'text/css; charset=utf-8','json':'application/json','svg':'image/svg+xml','png':'image/png','jpg':'image/jpeg','jpeg':'image/jpeg','woff2':'font/woff2','wasm':'application/wasm'}[path.split('.').pop()]||'application/octet-stream');
export async function serveApp(directory,{port=5173}={}){
  await readProject(directory);
  const server=createServer(async(req,res)=>{try{if(req.method!=='GET'){res.writeHead(405);return res.end();}const project=await readProject(directory);let path=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1);if(!path){res.writeHead(302,{Location:'/'+project.manifest.ui.entry.split('/').map(encodeURIComponent).join('/')});return res.end();}
    const data=path===manifestFile?Buffer.from(JSON.stringify(project.manifest)):Object.hasOwn(project.files,path)?Buffer.from(project.files[path],'base64'):null;
    res.writeHead(data?200:404,{'Content-Type':mime(path),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' "+(project.manifest.permissions?.network||[]).join(' ')+"; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"});res.end(data||'Not found');
  }catch(error){res.writeHead(400,{'Content-Type':'text/plain'});res.end(error.message);}});
  await new Promise((resolvePromise,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolvePromise);});return server;
}
async function main(){const args=process.argv.slice(2),command=args[0],option=(name,fallback)=>{const i=args.indexOf(name);if(i<0)return fallback;if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing value for '+name);return args[i+1];},directory=args[1]&&!args[1].startsWith('--')?args[1]:'.';
  if(command==='create'){const root=await createApp(directory,{id:option('--id','example-notes'),name:option('--name','My Notes'),template:option('--template','app')});console.log('Created '+root);return;}
  if(command==='keygen'){const path=option('--out');if(!path)throw Error('Use keygen --out <absolute-private-key.pem>.');console.log(JSON.stringify(await generateKey(path),null,2));return;}
  if(command==='check'){const p=await readProject(directory);console.log(`Valid: ${p.manifest.id} ${p.manifest.version}; ${p.count} assets, ${p.bytes} bytes; SDK ${p.manifest.sdk}.`);return;}
  if(command==='pack'){const keyFile=option('--key');if(!keyFile)throw Error('Use pack <project> --key <private.pem>.');const pkg=await buildApp(directory,{keyFile}),out=resolve(option('--out',join(directory,'dist')));await mkdir(out,{recursive:true});const file=join(out,`${pkg.manifest.id}-${pkg.manifest.version}.nbaddon`);await writeFile(file,pkg.text);await writeFile(join(out,pkg.manifest.id+'.release.json'),JSON.stringify(pkg.release,null,2)+'\n');console.log(file);return;}
  if(command==='verify'){const text=await readFile(directory,'utf8'),header=packageHeader(text),pkg=verifyPackage(text,option('--public-key',header.publicKey));console.log(JSON.stringify({id:pkg.id,version:pkg.release.version,publisher:pkg.manifest?.publisher,keyId:pkg.release.keyId,signature:'valid',note:'Signature verification does not grant Nebula installation trust.'},null,2));return;}
  if(command==='dev'){const port=Number(option('--port','5173'));if(!Number.isInteger(port)||port<0||port>65535)throw Error('Choose a port from 0 to 65535.');const server=await serveApp(directory,{port});console.log('Preview: http://127.0.0.1:'+server.address().port+'/ (refresh to reload; local AI requires Nebula)');return;}
  console.log('Nebula App SDK 0.1.0\n\nnebula-app create <new-folder> --id acme-notes --name Notes --template app|agent\nnebula-app dev [project] [--port 5173]\nnebula-app check [project]\nnebula-app keygen --out <absolute-private-key.pem>\nnebula-app pack [project] --key <private.pem> [--out dist]\nnebula-app verify <file.nbaddon> [--public-key <raw-base64>]');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main().catch(error=>{console.error(error.message);process.exitCode=1;});
