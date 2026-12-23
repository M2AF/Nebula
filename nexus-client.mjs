import {readFile} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
export class NexusClient {
 constructor(file){this.file=file;this.knownGames=new Map();this.queue=Promise.resolve();}
 async descriptor(){let descriptor;try{descriptor=JSON.parse(await readFile(this.file,'utf8'));}catch{throw Error('The Nexus is not running or its local assistant controls are disabled. Open The Nexus and enable Local assistant controls in its settings.');}
  if(descriptor.version!==1||!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(descriptor.url)||!/^[a-f0-9]{64}$/.test(descriptor.token))throw Error('Invalid Nexus connector descriptor.');return descriptor;
 }
 async connect(descriptor){descriptor??=await this.descriptor();await this.close();
  const client=new Client({name:'nebula',version:'1.0.0'});try{await client.connect(new StreamableHTTPClientTransport(new URL(descriptor.url),{requestInit:{headers:{Authorization:'Bearer '+descriptor.token}},reconnectionOptions:{maxRetries:0}}));this.client=client;this.identity=descriptor.url+'|'+descriptor.token;return {connected:true};}catch{await client.close().catch(()=>{});throw Error('The Nexus connection is unavailable. Open the updated launcher and make sure Local assistant controls are enabled.');}
 }
 call(name,args={},signal){const run=this.queue.then(()=>this.performCall(name,args,signal));this.queue=run.catch(()=>{});return run;}
 async performCall(name,args={},signal){
  signal?.throwIfAborted();
  // The launcher chooses a new port/token when restarted. Model changes must not retain a dead transport.
  const descriptor=await this.descriptor();if(!this.client||this.identity!==descriptor.url+'|'+descriptor.token)await this.connect(descriptor);
  let result;try{result=await this.client.callTool({name,arguments:args},undefined,{timeout:120000,signal});}
  catch(error){await this.close();if(signal?.aborted)throw error;
   if(['status','search_library'].includes(name)){await this.connect();try{result=await this.client.callTool({name,arguments:args},undefined,{timeout:120000,signal});}catch{await this.close();throw Error('The Nexus connection was lost. Reopen the launcher, check Local assistant controls, and retry.');}}
   else throw Error('The Nexus disconnected before confirming this action. It was not retried; check whether the app/game opened before trying again.');
  }
  if(result.isError)throw Error(result.content?.find(c=>c.type==='text')?.text||'Nexus action failed.');let data;try{data=JSON.parse(result.content.find(c=>c.type==='text').text);}catch{throw Error('Invalid Nexus response.');}if(name==='search_library'&&Array.isArray(data.games))for(const game of data.games)this.knownGames.set(game.id,game);return data;
 }
 async close(){const client=this.client;this.client=null;this.identity=null;if(client)await client.close().catch(()=>{});}
 tools({releaseGpu,restoreGpu}) {
  const make=(name,description,properties,required,risk,run,terminal=false)=>({hidden:true,terminal,risk,definition:{type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}},run,describe:a=>({title:name==='nexus_launch_game'?'Launch Nexus game and release model VRAM':description,detail:name==='nexus_launch_game'?(this.knownGames.get(a.id)?.name||a.id)+'\n\nRelease Nebula model GPU memory, launch this game and finish the reply.':JSON.stringify(a),undoable:false})});
  const id={type:'string',minLength:1,maxLength:300};return [
   make('nexus_search_library','Search The Nexus game library by name.',{query:{type:'string',maxLength:200}},[],'read',async a=>({data:await this.call('search_library',a)})),
   make('nexus_status','Read The Nexus connection and game-library status.',{},[],'read',async()=>({data:await this.call('status')})),
   make('nexus_set_favorite','Set a Nexus game favorite.',{id,favorite:{type:'boolean'}},['id','favorite'],'write',async a=>({data:await this.call('set_favorite',a)})),
   make('nexus_rescan','Rescan The Nexus installed game libraries.',{},[],'write',async()=>({data:await this.call('rescan')})),
   make('nexus_launch_game','Launch a Nexus game by ID and release model GPU memory. Finish all other work first. This tool must be called alone and completes your reply with a launch receipt; no further model inference runs.',{id},['id'],'exec',async a=>{
    // Validate before unloading. Never unload arbitrary runtimes or kill user applications.
    const known=this.knownGames.get(a.id);if(!known)throw Error('Search the game by name first.');
    const {games}=await this.call('search_library',{query:known.name});const game=games.find(g=>g.id===a.id);
    if(!game)throw Error('This game is no longer in the library.');
    try{await releaseGpu();const result=await this.call('launch_game',a);if(result.launched!==true)throw Error('Nexus did not confirm the launch.');return {data:result,final:'Opened '+result.name+' in The Nexus. Model GPU memory has been released.'};}catch(error){await restoreGpu().catch(()=>{});throw error;}
   },true)
  ];
 }
}
