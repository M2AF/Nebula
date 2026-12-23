import {mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const out=fileURLToPath(new URL('./output/sdk/',import.meta.url));
await mkdir(out,{recursive:true});
if(!process.env.npm_execpath)throw Error('Run this packager through npm run package:sdk.');
const result=spawnSync(process.execPath,[process.env.npm_execpath,'pack',fileURLToPath(new URL('./sdk/nebula-app-sdk/',import.meta.url)),'--pack-destination',out],{stdio:'inherit',windowsHide:true});
if(result.status!==0)throw Error('The SDK tarball could not be built.');
