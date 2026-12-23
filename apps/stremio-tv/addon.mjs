import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {movieStreams} from './playback.mjs';

const manifest = {
  id:'local.nebula.stremio-tv',version:'0.1.0',name:'Nebula TV Picks',
  description:'Movie streams ranked for TV playback. The separate Nebula MCP connector handles voice and chat requests.',
  resources:[{name:'stream',types:['movie'],idPrefixes:['tt']}],types:['movie'],catalogs:[]
};
export function createAddonServer() {
  return createServer(async (req,res) => {
  res.setHeader('access-control-allow-origin','*');
  res.setHeader('content-type','application/json; charset=utf-8');
  const respond = (status,value) => { res.writeHead(status); res.end(JSON.stringify(value)); };
  if (!['127.0.0.1','localhost'].some(host => req.headers.host === `${host}:${req.socket.localPort}`)) return respond(403,{error:'Use the local add-on address.'});
  if (req.method !== 'GET') return respond(405,{error:'Only GET is supported.'});
  const path = new URL(req.url,'http://127.0.0.1').pathname;
  if (path === '/manifest.json') return respond(200,manifest);
  const match = /^\/stream\/movie\/(tt\d{7,12})\.json$/.exec(path);
  if (!match) return respond(404,{error:'Unknown add-on resource.'});
  try {
    const streams = (await movieStreams(match[1])).slice(0,5).map(stream => ({
      name:'Nebula TV Picks',description:String(stream.title ?? stream.description ?? '').slice(0,500),
      infoHash:stream.infoHash,...(Number.isInteger(stream.fileIdx) && {fileIdx:stream.fileIdx})
    }));
    return respond(200,{streams});
  } catch {
    return respond(502,{error:'The movie stream provider is temporarily unavailable.'});
  }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.STREMIO_TV_ADDON_PORT || 11479);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Choose a valid add-on port from 1024 through 65535.');
  createAddonServer().listen(port,'127.0.0.1',() => console.log(`Stremio add-on manifest: http://127.0.0.1:${port}/manifest.json`));
}
