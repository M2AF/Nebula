import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {StremioTv} from './playback.mjs';
import {stremioMediaProbe} from './audio-probe.mjs';

const tv = new StremioTv({port:Number(process.env.STREMIO_TV_PORT || 11470),preferredDevice:process.env.STREMIO_TV_DEVICE,mediaProbe:stremioMediaProbe()});
const server = new McpServer({name:'stremio-tv',version:'0.2.0'});

function wrap(action) {
  return async (args, {signal}) => {
    try {
      return {content:[{type:'text',text:JSON.stringify(await action(args,signal))}]};
    } catch (error) {
      return {isError:true,content:[{type:'text',text:String(error.message).slice(0,500)}]};
    }
  };
}

const castResult = 'preparing means the TV will play the original file directly: Stremio is first downloading the start and end of the file, which can take a minute or two on a slow torrent, so check playback_status until it is playing. cast_requested means Stremio accepted it through its own converter (see conversionReason and warning).';

server.registerTool('devices', {
  description:'List compatible TVs discovered by the local Stremio desktop streaming server. Open Stremio Desktop if it is unavailable.',
  inputSchema:{},annotations:{readOnlyHint:true}
},wrap((_,signal) => tv.devices(signal)));

server.registerTool('play_movie', {
  description:`Find the exact movie title with Cinemeta, choose a Torrentio Lite stream suitable for TV, and send it to the Samsung or explicitly requested TV. Use when the user asks to play a movie on their TV. Ask for a year or device if the result requires selection. ${castResult} If a request times out, check status before retrying.`,
  inputSchema:{title:z.string().trim().min(1).max(150),year:z.number().int().min(1880).max(2199).optional(),device:z.string().min(1).max(200).optional()},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}
},wrap((args,signal) => tv.play(args,signal)));

server.registerTool('cast_current', {
  description:`Send the stream Stremio Desktop is playing on this PC to the TV. Use when the user asks to put what they are watching on the TV. nothing_playing or needs_stream_selection means Stremio is not playing exactly one stream; needs_file_selection lists files to pass back as fileIdx. ${castResult} Tell the user to pause Stremio on the PC once the TV plays.`,
  inputSchema:{device:z.string().min(1).max(200).optional(),fileIdx:z.number().int().min(0).max(65535).optional()},
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}
},wrap((args,signal) => tv.castCurrent(args,signal)));

server.registerTool('playback_status', {
  description:'Check playback for the most recent TV cast from this connector, or a device ID from devices. For direct play it reports preparing (with progressPercent), starting, loading, playing, paused, stopped, playback_error or failed (with error), read from the TV itself. Awaiting TV confirmation is not proof that the TV is playing.',
  inputSchema:{device:z.string().min(1).max(200).optional()},annotations:{readOnlyHint:true}
},wrap(({device},signal) => tv.status(device,signal)));

await server.connect(new StdioServerTransport());
