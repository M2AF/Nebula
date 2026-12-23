const extensions=/\.(?:md|markdown|mdown|mkd)(?:#(?:L?\d+(?:-L?\d+)?)?)?$/i;
export function markdownDocumentLink(value){
 if(typeof value!=='string'||value.length>4096||/[\x00-\x1f]/.test(value))return false;
 let path;try{path=decodeURIComponent(value);}catch{return false;}
 if(!extensions.test(path)||path.startsWith('#')||path.startsWith('//')||path.startsWith('\\\\'))return false;
 const scheme=path.match(/^([a-z][a-z\d+.-]*):/i)?.[1];
 return !scheme||scheme.toLowerCase()==='file'||/^[a-z]$/i.test(scheme);
}
