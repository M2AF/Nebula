import {fileURLToPath} from 'node:url';
const config = {mcpServers:{stremio_tv:{command:process.execPath,args:[fileURLToPath(new URL('./mcp.mjs',import.meta.url))],timeoutSeconds:150,env:{STREMIO_TV_DEVICE:'[TV] Samsung 7 Series {55" 4K}'}}}};
console.log(JSON.stringify(config,null,2));
