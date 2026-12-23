import {isAbsolute} from 'node:path';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
export function pdfShellPath(argv){if(!argv.includes('--open-pdf'))return null;return argv.findLast(path=>typeof path==='string'&&path.length<=32768&&isAbsolute(path)&&/\.pdf$/i.test(path))||null;}
export async function registerPdfApplication(executable,{exec=promisify(execFile),platform=process.platform}={}){
 if(platform!=='win32'||!isAbsolute(executable)||!/[\\/]Nebula\.exe$/i.test(executable)||executable.includes('"'))throw Error('Use the packaged Windows Nebula application to register PDF opening.');
 const base='HKCU\\Software\\Classes\\Nebula.PDF',capabilities='Software\\Nebula\\PDFCapabilities',command='"'+executable+'" --open-pdf "%1"';
 const entries=[[base,null,'Margin PDF document'],[base+'\\DefaultIcon',null,'"'+executable+'",0'],[base+'\\shell\\open\\command',null,command],['HKCU\\'+capabilities,'ApplicationName','Margin PDF'],['HKCU\\'+capabilities,'ApplicationDescription','Read and edit PDFs in Nebula'],['HKCU\\'+capabilities+'\\FileAssociations','.pdf','Nebula.PDF'],['HKCU\\Software\\RegisteredApplications','Margin PDF',capabilities]];
 for(const [key,value,data]of entries)await exec('reg.exe',['ADD',key,...(value?['/v',value]:['/ve']),'/t','REG_SZ','/d',data,'/f'],{windowsHide:true,timeout:10000});return {registered:true};
}
