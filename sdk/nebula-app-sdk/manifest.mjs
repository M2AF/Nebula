export const sdkVersion=1;
export const nativeSdkVersion=2;
export const blenderNativeAppId='nebula-blender';
export const manifestFile='nebula.app.json';
export const builtinIds=['agent-office','margin-markdown','margin-pdf','margin-photoshoot','margin-video','margin-word','margin-ebooks'];
const reservedIds=new Set([...builtinIds,'agent-wallet','agent-wallet-data']);
export const isAppId=id=>typeof id==='string'&&id.length<=40&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(id);
export const isVersion=value=>typeof value==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value);
export const isAppPackageFilename=file=>{const match=/^([a-z][a-z0-9-]+)-(\d+\.\d+\.\d+)\.nbaddon$/.exec(file);return !!match&&isAppId(match[1])&&isVersion(match[2])&&!['agent-wallet','agent-wallet-data'].includes(match[1]);};
export const safeAssetPath=path=>typeof path==='string'&&path.length<=240&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!/[\\:\x00-\x1f<>"|?*]/.test(part)&&!/[. ]$/.test(part)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))&&!path.startsWith('.nebula-');
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
function text(value,label,max){if(typeof value!=='string'||!value.trim()||value.length>max)throw Error(`Manifest ${label} must be a nonempty string up to ${max} characters.`);}
function onlyKeys(value,keys,label){if(!object(value)||Object.keys(value).some(key=>!keys.includes(key)))throw Error(`Invalid ${label} fields.`);}
export function validateManifest(value,{allowBuiltin=false}={}){
  if(!object(value)||JSON.stringify(value).length>65536)throw Error('Invalid or oversized app manifest.');
  const native=value.sdk===nativeSdkVersion;
  onlyKeys(value,['$schema','sdk','id','name','version','description','publisher','ui','files','permissions','agent',...(native?['native','skill']:[])],'manifest');
  if(value.$schema!==undefined&&(typeof value.$schema!=='string'||value.$schema.length>500))throw Error('Manifest $schema must be a schema path or URL string.');
  if(value.sdk!==sdkVersion&&!native)throw Error('This app requires an unsupported Nebula SDK version.');
  if(native ? value.id!==blenderNativeAppId : value.id===blenderNativeAppId)throw Error('The nebula-blender identifier is reserved for the official SDK 2 adapter.');
  if(!isAppId(value.id)||(!allowBuiltin&&reservedIds.has(value.id)))throw Error('Use a unique namespaced app id such as acme-notes (up to 40 characters); built-in ids are reserved.');
  if(!isVersion(value.version))throw Error('Manifest version must be x.y.z.');
  text(value.name,'name',80);text(value.description,'description',500);text(value.publisher,'publisher',120);
  onlyKeys(value.ui,['entry'],'UI');if(!safeAssetPath(value.ui.entry)||!value.ui.entry.endsWith('.html'))throw Error('Manifest ui.entry must be a relative HTML file.');
  if(!Array.isArray(value.files)||!value.files.length||value.files.length>30||value.files.some(path=>!safeAssetPath(path)||['nebula-sdk.js',manifestFile].includes(path)))throw Error('Manifest files must list up to 30 app asset files or directories.');
  const permissions=value.permissions||{};
  onlyKeys(permissions,native?['storage','projectFiles']:['storage','ai','network'],'permission');
  if(native){
    if(permissions.projectFiles!=='user-granted')throw Error('Blender requires the user-granted project files policy.');
    onlyKeys(value.native,['adapter','entry','protocol'],'native service');
    if(value.native.adapter!=='blender'||value.native.protocol!==1||value.native.entry!=='service/blender-service.mjs')throw Error('Unsupported native service descriptor.');
    if(value.skill!==undefined){
      onlyKeys(value.skill,['entry'],'native skill');
      if(value.skill.entry!=='skills/blender-studio/SKILL.md')throw Error('Unsupported Blender skill path.');
    }
  }
  for(const name of ['storage','ai'])if(permissions[name]!==undefined&&typeof permissions[name]!=='boolean')throw Error(`Permission ${name} must be true or false.`);
  if(permissions.network!==undefined){if(!Array.isArray(permissions.network)||permissions.network.length>12)throw Error('List up to 12 HTTPS network origins.');for(const origin of permissions.network){let url;try{url=new URL(origin);}catch{throw Error('Network permissions must be HTTPS origins.');}if(url.protocol!=='https:'||url.origin!==origin||url.username||url.password)throw Error('Network permissions must be exact HTTPS origins, without paths or wildcards.');}}
  if(native&&value.agent!==undefined){
    onlyKeys(value.agent,['backend','service'],'native agent');
    if(value.agent.backend!=='native'||value.agent.service!=='blender')throw Error('Unsupported native agent backend.');
  }
  if(!native&&value.agent!==undefined){onlyKeys(value.agent,['tools'],'agent');if(!Array.isArray(value.agent.tools)||value.agent.tools.length>20)throw Error('An app can expose up to 20 agent tools.');const seen=new Set();
    for(const tool of value.agent.tools){onlyKeys(tool,['name','description','parameters'],'agent tool');if(typeof tool.name!=='string'||!/^[a-z][a-z0-9_]{0,23}$/.test(tool.name)||`app_${value.id.replaceAll('-','_')}_${tool.name}`.length>64||seen.has(tool.name))throw Error('Use unique short snake_case agent tool names (combined host name up to 64 characters).');seen.add(tool.name);text(tool.description,'tool description',1000);
      if(!object(tool.parameters)||tool.parameters.type!=='object')throw Error('Agent tool parameters must be an object JSON Schema.');
      const visit=(x,depth=0)=>{if(depth>16)throw Error('Agent tool schema is too deep.');if(object(x))for(const [key,part] of Object.entries(x)){if(['$ref','$id','$async','pattern','patternProperties','__proto__','prototype','constructor'].includes(key))throw Error('Agent tool schemas cannot contain references, async validators, regular expressions or reserved object keys.');visit(part,depth+1);}else if(Array.isArray(x))for(const part of x)visit(part,depth+1);};visit(tool.parameters);
    }
  }
  return value;
}
export const defineManifest=validateManifest;
export function manifestPermissions(manifest){const p=manifest.permissions||{};return [p.storage&&'Persistent storage for this app',p.ai&&'Use the selected local model (no chat history or Nebula tools)',...(p.network||[]).map(origin=>'Network: '+origin),manifest.agent?.tools?.length&&`Expose ${manifest.agent.tools.length} tools to Nebula’s agent (normal approvals apply)`,manifest.sdk===nativeSdkVersion&&'Run a native Blender service and access user-granted Blender projects',manifest.agent?.backend==='native'&&'Expose Blender operations to Nebula’s agent under host approval rules'].filter(Boolean);}
