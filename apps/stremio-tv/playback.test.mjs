import test from 'node:test';
import assert from 'node:assert/strict';
import {StremioTv,resolveMovie,rankStreams,streamSource,streamDetails,lookupUrl} from './playback.mjs';
import {directPlayCheck,lanAddressFor,prebuffer} from './direct-play.mjs';
import {avTransportControl,DlnaRenderer,rendererLocation,didlFor,upnpTimeMs,isPrivateIPv4} from './dlna.mjs';
import {mediaSummary,audioEvidence} from './audio-probe.mjs';

const movie = {id:'tt0063350',name:'Night of the Living Dead',releaseInfo:'1968'};
const remake = {id:'tt0100258',name:movie.name,releaseInfo:'1990'};
const samsung = {id:'samsung-7',name:'[TV] Samsung 7 Series',type:'tv'};
const stream = {infoHash:'b'.repeat(40),fileIdx:2,title:'1080p x264 👤 120 🇬🇧'};

// Lookups go through Stremio's /proxy/d=<origin>/<path> route by default; map them back for the fakes.
const real = url => {
  const match = /^\/proxy\/d=([^/]+)\/(.*)$/.exec(url.pathname);
  return url.hostname === '127.0.0.1' && match ? new URL(match[2] + url.search, decodeURIComponent(match[1]) + '/') : url;
};

test('ranks plain English 4K by seeders and falls back to seeded English 1080p', () => {
  const entry = (hash,name,title) => ({infoHash:hash.repeat(40),name:`Torrentio\n${name}`,title});
  const hdr = entry('a','4k DV | HDR10+','2160p 🇬🇧 👤 9000');
  const en4k = entry('b','4k','2160p 🇬🇧 / 🇯🇵 👤 1,026');
  const en4k2 = entry('c','4k','2160p SDR English 👤 243');
  const low = entry('d','4k','2160p 🇬🇧 👤 2');
  const es = entry('e','4k','2160p 🇪🇸 👤 8000');
  const en1080 = entry('f','1080p','1080p DS4K 🇬🇧 👤 5000');
  const subs = entry('0','1080p','1080p English subtitles 🇪🇸 👤 9000');
  assert.deepEqual(rankStreams([hdr,es,low,en1080,en4k2,en4k,subs]),[en4k,en4k2,en1080]);
  assert.deepEqual(rankStreams([hdr,es,low,en1080]),[en1080]);
});

test('listings with no language are allowed after flagged English, and foreign-language listings stay out', () => {
  const entry = (hash,name,title) => ({infoHash:hash.repeat(40),name:`Torrentio\n${name}`,title});
  const yts = entry('1','4k','Inception 2010 2160p BluRay\n👤 100 💾 6.64 GB ⚙️ YTS');
  const flagged = entry('2','4k','Inception 2160p x265 🇬🇧 👤 40');
  const plain1080 = entry('3','1080p','Inception.2010.1080p.BluRay.x265 👤 208');
  const hindi = entry('4','1080p','Inception (2010) 1080p HinDi Audio AAC 👤 500');
  const italian = entry('5','4k','Inception 2160p 👤 900 🇮🇹');
  const hdrPlain = entry('6','4k HDR','Inception 2160p HDR10 👤 312');
  assert.deepEqual(rankStreams([plain1080,hindi,italian,hdrPlain,yts,flagged]),[flagged,yts,plain1080]);
  assert.deepEqual(['english','unlisted','other'].map(language => [flagged,yts,hindi].map(streamDetails).find(details => details.language === language)?.language),['english','unlisted','other']);
});

test('exact title matches require a year for remakes, and a near match never casts automatically', async () => {
  const fetcher = async () => Response.json({metas:[movie,remake]});
  assert.equal((await resolveMovie(movie.name,null,{fetcher})).status,'needs_title_confirmation');
  assert.equal((await resolveMovie(movie.name+' (1968)',null,{fetcher})).movie.id,movie.id);
  assert.equal((await resolveMovie('Night of the Living',{},{fetcher}).catch(error => error.message)),'Enter a four-digit release year.');
  assert.equal((await resolveMovie('Night of the Living',null,{fetcher})).status,'needs_title_confirmation');
});

test('selects a TV-friendly torrent and posts one request to the discovered Samsung receiver', async () => {
  const calls = [];
  const tv = new StremioTv({fetcher:async (url,options) => {
    calls.push({url,options});
    const target = real(url);
    if (target.hostname === 'v3-cinemeta.strem.io') return Response.json({metas:[movie]});
    if (target.hostname === 'torrentio.strem.fun') return Response.json({streams:[{infoHash:'a'.repeat(40),title:'2160p HEVC 👤 130'},stream]});
    if (url.pathname === '/casting') return Response.json([samsung,{id:'vlc',name:'VLC',type:'external'}]);
    assert.equal(url.pathname,'/casting/samsung-7/player');
    return Response.json({state:3,realStatus:options.method === 'POST' ? 'TRANSITIONING' : 'PLAYING',time:1000});
  }});
  const result = await tv.play({title:movie.name,year:1968});
  assert.equal(result.status,'cast_requested');
  assert.equal(result.mode,'stremio_converter');
  assert.deepEqual(calls.filter(call => call.options.method === 'POST').map(call => JSON.parse(call.options.body)), [{source:`http://127.0.0.1:11470/${stream.infoHash}/2`,time:0}]);
  assert.equal((await tv.status()).status,'playing');
});

test('movie and stream lookups leave through the Stremio proxy unless direct lookups are chosen', async () => {
  const seen = [];
  const fetcher = async url => {
    seen.push(url.href);
    if (real(url).hostname === 'v3-cinemeta.strem.io') return Response.json({metas:[movie]});
    if (url.pathname === '/casting') return Response.json([]);
    throw Error(`unexpected ${url}`);
  };
  assert.equal((await new StremioTv({fetcher}).play({title:movie.name,year:1968})).status,'no_cast_receiver');
  assert.match(seen[0],/^http:\/\/127\.0\.0\.1:11470\/proxy\/d=https%3A%2F%2Fv3-cinemeta\.strem\.io\/catalog\/movie\/top\/search=Night%20of%20the%20Living%20Dead\.json$/);
  assert.equal(lookupUrl('https://torrentio.strem.fun','lite/stream/movie/tt0063350.json','http://127.0.0.1:11470/').href,'http://127.0.0.1:11470/proxy/d=https%3A%2F%2Ftorrentio.strem.fun/lite/stream/movie/tt0063350.json');
  seen.length = 0;
  await new StremioTv({fetcher,lookups:'direct'}).play({title:movie.name,year:1968});
  assert.match(seen[0],/^https:\/\/v3-cinemeta\.strem\.io\/catalog\//);
  assert.throws(() => new StremioTv({lookups:'other'}),/Lookups/);
});

test('missing receivers stop before stream lookup, and non-torrent URLs never become cast sources', async () => {
  const tv = new StremioTv({fetcher:async url => {
    if (real(url).hostname === 'v3-cinemeta.strem.io') return Response.json({metas:[movie]});
    assert.equal(url.pathname,'/casting');
    return Response.json([{id:'vlc',name:'VLC',type:'external'}]);
  }});
  assert.equal((await tv.play({title:movie.name})).status,'no_cast_receiver');
  assert.deepEqual(rankStreams([{url:'https://example.com/movie.m3u8'},{...stream,fileIdx:-1}]),[]);
  assert.throws(() => streamSource({infoHash:'../casting'},'http://127.0.0.1:11470/'),/Invalid/);
});

const hevc = {container:'matroska,webm',video:{codec:'hevc',profile:'Main 10',pixFmt:'yuv420p10le',width:3240,height:2160},audio:{codec:'eac3',channels:6,language:'eng'}};

test('direct play accepts the formats the TV handles and names what forces conversion', () => {
  assert.deepEqual(directPlayCheck(hevc),{direct:true,mime:'video/x-mkv'});
  assert.deepEqual(directPlayCheck({container:'mov,mp4,m4a,3gp,3g2,mj2',video:{codec:'h264',profile:'High',pixFmt:'yuv420p'},audio:{codec:'aac'}}),{direct:true,mime:'video/mp4'});
  assert.equal(directPlayCheck({...hevc,video:{codec:'av1',height:1080}}).reason,'av1 video');
  assert.equal(directPlayCheck({...hevc,audio:{codec:'dts'}}).reason,'dts audio');
  assert.equal(directPlayCheck({...hevc,video:{codec:'hevc',profile:'Rext'}}).reason,'HEVC Rext video');
  assert.equal(directPlayCheck({...hevc,video:{codec:'h264',profile:'High 10',pixFmt:'yuv420p10le'}}).reason,'H.264 High 10 video');
  assert.equal(directPlayCheck({...hevc,container:'avi'}).reason,'the avi file type');
  assert.equal(directPlayCheck(null).direct,false);
});

test('the TV is given the PC address on its own subnet, never the VPN or Tailscale address', () => {
  const interfaces = {
    Mullvad:[{family:'IPv4',address:'10.132.67.28',netmask:'255.255.255.255',internal:false}],
    Tailscale:[{family:'IPv4',address:'100.101.102.103',netmask:'255.255.255.255',internal:false}],
    WSL:[{family:'IPv4',address:'172.21.240.1',netmask:'255.255.240.0',internal:false}],
    Ethernet:[{family:'IPv6',address:'fe80::1',netmask:'ffff:ffff:ffff:ffff::',internal:false},{family:'IPv4',address:'192.168.4.13',netmask:'255.255.255.0',internal:false}],
    Loopback:[{family:'IPv4',address:'127.0.0.1',netmask:'255.0.0.0',internal:true}]
  };
  assert.equal(lanAddressFor('192.168.4.14',interfaces),'192.168.4.13');
  assert.equal(lanAddressFor('192.168.7.20',interfaces),null);
  assert.equal(lanAddressFor('not-an-ip',interfaces),null);
});

const description = `<?xml version="1.0"?><root><device><friendlyName>[TV] Samsung 7 Series</friendlyName><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/upnp/control/RenderingControl1</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/AVTransport1</controlURL></service>
</serviceList></device></root>`;

test('only plain-http TVs on the home network are controlled, through their own AVTransport address', async () => {
  const tvDevice = {host:'192.168.4.14',location:'http://192.168.4.14:9197/dmr'};
  assert.equal(rendererLocation(tvDevice).href,'http://192.168.4.14:9197/dmr');
  assert.throws(() => rendererLocation({host:'8.8.8.8',location:'http://8.8.8.8:9197/dmr'}),/home network/);
  assert.throws(() => rendererLocation({host:'192.168.4.99',location:'http://192.168.4.14:9197/dmr'}),/does not match/);
  assert.throws(() => rendererLocation({location:'https://192.168.4.14/dmr'}),/plain http/);
  assert.equal(isPrivateIPv4('172.32.0.1'),false);
  const fetcher = async () => new Response(description);
  assert.equal((await avTransportControl(rendererLocation(tvDevice),{fetcher})).href,'http://192.168.4.14:9197/upnp/control/AVTransport1');
  const foreign = description.replace('/upnp/control/AVTransport1','http://192.168.4.50/steal');
  await assert.rejects(avTransportControl(rendererLocation(tvDevice),{fetcher:async () => new Response(foreign)}),/another host/);
});

const soapReply = (action,inner = '') => new Response(`<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action}Response xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">${inner}</u:${action}Response></s:Body></s:Envelope>`);

test('loading a URL stops the TV, sets the escaped DIDL item with Samsung\'s MKV type, then plays', async () => {
  const actions = [];
  const renderer = new DlnaRenderer(new URL('http://192.168.4.14:9197/upnp/control/AVTransport1'),{fetcher:async (url,options) => {
    const action = /#(\w+)"$/.exec(options.headers.soapaction)[1];
    actions.push({action,body:options.body,type:options.headers['content-type']});
    return soapReply(action);
  }});
  const url = 'http://192.168.4.13:11470/abc/0?x=1&y=2';
  await renderer.load(url,{title:'Night & Day <1968>',mime:'video/x-mkv'});
  assert.deepEqual(actions.map(item => item.action),['Stop','SetAVTransportURI','Play']);
  assert.equal(actions[1].type,'text/xml; charset="utf-8"');
  assert.match(actions[1].body,/<CurrentURI>http:\/\/192\.168\.4\.13:11470\/abc\/0\?x=1&amp;y=2<\/CurrentURI>/);
  assert.match(actions[1].body,/protocolInfo=&quot;http-get:\*:video\/x-mkv:DLNA\.ORG_OP=01/);
  assert.match(actions[1].body,/Night &amp;amp; Day &amp;lt;1968&amp;gt;/);
  assert.match(didlFor({url,title:'t'}),/<res protocolInfo="http-get:\*:video\/x-mkv:[^"]+">http:\/\/192\.168\.4\.13:11470\/abc\/0\?x=1&amp;y=2<\/res>/);
  assert.equal(upnpTimeMs('1:48:53'),6533000);
  assert.equal(upnpTimeMs('0:00:01.554'),1554);
  assert.equal(upnpTimeMs('NOT_IMPLEMENTED'),null);
});

function fileServer(size,{chunk = 256,stall = false} = {}) {
  const ranges = [];
  return {ranges, fetch:async (url,options) => {
    const range = /bytes=(\d+)-(\d+)/.exec(options.headers.range);
    const start = Number(range[1]), end = Math.min(Number(range[2]),size - 1);
    ranges.push([start,end]);
    const length = end - start + 1;
    let sent = 0;
    const body = new ReadableStream({async pull(controller) {
      if (stall && start > 0) return new Promise(() => {});
      const next = Math.min(chunk,length - sent);
      if (next <= 0) return controller.close();
      sent += next;
      controller.enqueue(new Uint8Array(next));
    }});
    return new Response(body,{status:206,headers:{'content-range':`bytes ${start}-${end}/${size}`}});
  }};
}

test('pre-buffering reads the start and the end of the file, and gives up on a stalled torrent', async () => {
  const server = fileServer(10000);
  const progress = [];
  const result = await prebuffer('http://127.0.0.1:11470/h/0',{fetcher:server.fetch,headBytes:1000,tailBytes:500,onProgress:value => progress.push(value)});
  assert.deepEqual(server.ranges,[[0,0],[0,999],[9500,9999]]);
  assert.deepEqual(result,{size:10000,bytes:1500});
  assert.equal(progress.at(-1),1);
  const small = fileServer(800);
  await prebuffer('http://127.0.0.1:11470/h/0',{fetcher:small.fetch,headBytes:1000,tailBytes:500});
  assert.deepEqual(small.ranges,[[0,0],[0,799]]);
  const stalled = fileServer(10000,{stall:true});
  await assert.rejects(prebuffer('http://127.0.0.1:11470/h/0',{fetcher:stalled.fetch,headBytes:1000,tailBytes:500,timeoutMs:150}),/too slow/);
});

test('the media probe summary skips cover art and keeps the English evidence rules', () => {
  const parsed = {format:{format_name:'matroska,webm'},streams:[
    {codec_type:'video',codec_name:'mjpeg',disposition:{attached_pic:1}},
    {codec_type:'video',codec_name:'hevc',profile:'Main 10',pix_fmt:'yuv420p10le',width:3840,height:2160,disposition:{attached_pic:0}},
    {codec_type:'audio',codec_name:'eac3',channels:6,tags:{language:'eng'}},
    {codec_type:'audio',codec_name:'ac3',channels:6,tags:{language:'fre'}}
  ]};
  const {audio,media} = mediaSummary(parsed);
  assert.equal(media.video.codec,'hevc');
  assert.equal(media.audio.codec,'eac3');
  assert.equal(audioEvidence(audio),'track-tag');
  assert.equal(audioEvidence([{tags:{language:'und'}}]),'single-track-listing');
  assert.equal(audioEvidence([{tags:{language:'fre'}},{tags:{language:'eng'}}]),null);
});

const lanInterfaces = {Ethernet:[{family:'IPv4',address:'192.168.4.13',netmask:'255.255.255.0',internal:false}]};
const dlnaSamsung = {...samsung,host:'192.168.4.14',location:'http://192.168.4.14:9197/dmr'};

// A fake LAN: Cinemeta, Torrentio, Stremio's server (casting list, stats, file ranges) and the TV's DLNA service.
function home({streams,engines = {},tvState = 'PLAYING'}) {
  const log = {posts:[],soap:[],ranges:[]};
  const files = fileServer(50000);
  const fetcher = async (input,options = {}) => {
    const url = new URL(input);
    const target = real(url);
    if (target.hostname === 'v3-cinemeta.strem.io') return Response.json({metas:[movie]});
    if (target.hostname === 'torrentio.strem.fun') return Response.json({streams});
    if (url.href === 'http://192.168.4.14:9197/dmr') return new Response(description);
    if (url.href === 'http://192.168.4.14:9197/upnp/control/AVTransport1') {
      const action = /#(\w+)"$/.exec(options.headers.soapaction)[1];
      log.soap.push({action,body:options.body});
      if (action === 'GetTransportInfo') return soapReply(action,`<CurrentTransportState>${tvState}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus>`);
      if (action === 'GetPositionInfo') return soapReply(action,'<RelTime>0:00:12.500</RelTime><TrackDuration>1:48:53</TrackDuration>');
      return soapReply(action);
    }
    if (url.pathname === '/casting') return Response.json([dlnaSamsung]);
    if (url.pathname === '/stats.json') return Response.json(engines);
    if (url.pathname === '/casting/samsung-7/player') { log.posts.push(JSON.parse(options.body)); return Response.json({state:2}); }
    if (/^\/[a-f0-9]{40}\/\d+$/.test(url.pathname) && options.headers?.range) { log.ranges.push(url.href); return files.fetch(url,options); }
    throw Error(`unexpected ${options.method || 'GET'} ${url}`);
  };
  return {fetcher,log};
}

const en = (hash,title) => ({infoHash:hash.repeat(40),fileIdx:0,name:'Torrentio\n4k',title:`${title} 🇬🇧 👤 300`});

test('a TV-playable stream is pre-buffered and sent to the TV directly at the PC LAN address', async () => {
  const {fetcher,log} = home({streams:[en('c','2160p HEVC')]});
  const tv = new StremioTv({fetcher,interfaces:lanInterfaces,prebufferOptions:{headBytes:1000,tailBytes:500},mediaProbe:async () => ({evidence:'track-tag',media:hevc})});
  const result = await tv.play({title:movie.name,year:1968});
  assert.equal(result.status,'preparing');
  assert.equal(result.mode,'direct');
  assert.equal(result.selection.resolution,'4K');
  const early = await tv.status(); assert.ok(['preparing','starting'].includes(early.status), JSON.stringify(early));
  await tv.job.done;
  assert.deepEqual(log.posts,[]);
  assert.ok(log.ranges.every(href => href.startsWith('http://127.0.0.1:11470/')));
  const set = log.soap.find(item => item.action === 'SetAVTransportURI');
  assert.match(set.body,new RegExp(`<CurrentURI>http://192\\.168\\.4\\.13:11470/${'c'.repeat(40)}/0</CurrentURI>`));
  assert.deepEqual(log.soap.map(item => item.action),['Stop','SetAVTransportURI','Play']);
  assert.deepEqual(await tv.status(),{device:samsung.name,mode:'direct',status:'playing',receiverStatus:'PLAYING',timeMs:12500,durationMs:6533000});
});

test('formats the TV cannot play go to Stremio\'s converter with the reason, and a playable second pick wins', async () => {
  const av1 = {...hevc,video:{codec:'av1',profile:'Main',height:2160}};
  const probeFor = map => async url => ({evidence:'track-tag',media:map[url.split('/').at(-2)[0]]});
  const only = home({streams:[en('a','2160p AV1')]});
  const tv = new StremioTv({fetcher:only.fetcher,interfaces:lanInterfaces,mediaProbe:probeFor({a:av1})});
  const result = await tv.play({title:movie.name,year:1968});
  assert.equal(result.status,'cast_requested');
  assert.equal(result.conversionReason,'av1 video');
  assert.match(result.warning,/too slow/);
  assert.deepEqual(only.log.posts,[{source:`http://127.0.0.1:11470/${'a'.repeat(40)}/0`,time:0}]);
  const both = home({streams:[en('a','2160p AV1'),en('c','2160p HEVC')]});
  const tv2 = new StremioTv({fetcher:both.fetcher,interfaces:lanInterfaces,prebufferOptions:{headBytes:1000,tailBytes:500},mediaProbe:probeFor({a:av1,c:hevc})});
  assert.equal((await tv2.play({title:movie.name,year:1968})).status,'preparing');
  await tv2.job.done;
  assert.match(both.log.soap.find(item => item.action === 'SetAVTransportURI').body,new RegExp(`/${'c'.repeat(40)}/0<`));
  const away = home({streams:[en('c','2160p HEVC')]});
  const tv3 = new StremioTv({fetcher:away.fetcher,interfaces:{},mediaProbe:probeFor({c:hevc})});
  assert.equal((await tv3.play({title:movie.name,year:1968})).conversionReason,'this PC has no address on the TV network');
});

test('cast_current sends the one stream Stremio is playing and asks when it is ambiguous', async () => {
  const engine = (hash,name,files,priority) => ({infoHash:hash.repeat(40),name,files,selections:[{from:0,to:9,priority}]});
  const playing = engine('d','Movie.2025.2160p.HEVC.mkv',[{name:'Movie.2025.2160p.HEVC.mkv'},{name:'Sample.txt'}],1);
  const idle = engine('e','Other.mkv',[{name:'Other.mkv'}],0);
  const {fetcher,log} = home({streams:[],engines:{[playing.infoHash]:playing,[idle.infoHash]:idle}});
  const tv = new StremioTv({fetcher,interfaces:lanInterfaces,prebufferOptions:{headBytes:1000,tailBytes:500},mediaProbe:async () => ({evidence:null,media:hevc})});
  const result = await tv.castCurrent();
  assert.deepEqual([result.status,result.mode,result.stream],['preparing','direct','Movie.2025.2160p.HEVC.mkv']);
  await tv.job.done;
  assert.match(log.soap.find(item => item.action === 'SetAVTransportURI').body,new RegExp(`/${'d'.repeat(40)}/0<`));
  const none = home({streams:[],engines:{[idle.infoHash]:idle}});
  assert.equal((await new StremioTv({fetcher:none.fetcher}).castCurrent()).status,'nothing_playing');
  const pack = engine('f','Show.S01',[{name:'E01.mkv'},{name:'E02.mkv'}],1);
  const season = home({streams:[],engines:{[pack.infoHash]:pack}});
  const asked = await new StremioTv({fetcher:season.fetcher}).castCurrent();
  assert.deepEqual(asked,{status:'needs_file_selection',stream:'Show.S01',files:[{fileIdx:0,name:'E01.mkv'},{fileIdx:1,name:'E02.mkv'}]});
});
