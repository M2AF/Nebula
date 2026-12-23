// Owned, unprivileged Everything index for integration checks; never edits the user's configuration.
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {spawn,spawnSync} from 'node:child_process';
import {DesktopAudio} from './desktop-audio.mjs';
export async function everythingFixture(){
 const native=new DesktopAudio('native/desktop-audio/bin/NebulaAudio.exe');if((await native.everythingStatus()).available){native.stop();throw Error('An existing Everything instance is running; isolated test will not replace its configuration.');}
 const profile=await mkdtemp(join(tmpdir(),'nebula-everything-ui-')),files=join(profile,'files'),folder=join(files,'Nebula Search Folder');await mkdir(folder,{recursive:true});await writeFile(join(files,'Nebula Search Probe.txt'),'owned test');
 const config=join(profile,'Everything.ini');await writeFile(config,'[Everything]\r\napp_data=0\r\nrun_as_admin=0\r\nrun_in_background=1\r\nallow_http_server=0\r\nallow_etp_server=0\r\nhttp_server_enabled=0\r\netp_server_enabled=0\r\nfolders='+JSON.stringify(files)+'\r\nfolder_monitor_changes=1\r\n');
 const executable='C:/Program Files/Everything/Everything.exe';const configured=spawnSync(executable,['-config',config,'-choose-volumes'],{windowsHide:true});if(configured.status!==0){native.stop();throw Error('Could not configure isolated Everything index.');}
 const child=spawn(executable,['-config',config,'-db',join(profile,'Everything.db'),'-startup'],{stdio:'ignore',windowsHide:true});
 try{for(let i=0;i<60;i++){const result=await native.everythingSearch('Nebula Search','any',30).catch(()=>null);if(result?.results?.length>=2){native.stop();return {profile,files,folder,stop:()=>child.kill()};}await new Promise(r=>setTimeout(r,100));}throw Error('Isolated Everything index did not load.');}catch(error){native.stop();child.kill();throw error;}
}
