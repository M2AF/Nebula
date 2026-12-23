// Real OS sandbox regression fixture, copied into a disposable workspace only.
const fs=require('node:fs'),net=require('node:net'),{spawn,spawnSync}=require('node:child_process');
const [mode,...args]=process.argv.slice(2);
if(mode==='boundary'){
 const [outside,controlPort]=args,result={};
 const python="import ctypes,os,json,socket\nlibc=ctypes.CDLL(None,use_errno=True)\nresult={}\nfor name,nr,flags in [('clone-user',56,0x10000011),('clone3',435,0),('mknod',133,0),('ptrace',101,0),('pidfd-getfd',438,0),('keyctl',250,0),('perf-event-open',298,0)]:\n ctypes.set_errno(0)\n value=libc.syscall(nr,flags,0,0,0,0)\n if value==0: os._exit(9)\n if value>0: os.waitpid(value,0)\n result[name]={'value':value,'errno':ctypes.get_errno()}\nfor name,family,kind in [('udp4',socket.AF_INET,socket.SOCK_DGRAM),('tcp6',socket.AF_INET6,socket.SOCK_STREAM),('vsock',socket.AF_VSOCK,socket.SOCK_STREAM),('packet',socket.AF_PACKET,socket.SOCK_RAW),('netlink',socket.AF_NETLINK,socket.SOCK_RAW)]:\n try:\n  sock=socket.socket(family,kind)\n  result[name]={'errno':0}\n  sock.close()\n except OSError as error: result[name]={'errno':error.errno}\nprint(json.dumps(result))";
 const checked=spawnSync('/usr/bin/python3',['-c',python],{encoding:'utf8'});
 if(checked.status!==0)throw Error(checked.stderr);
 result.syscalls=JSON.parse(checked.stdout);
 const paths={inside:'inside.txt',sibling:'../escape.txt',root:'/escape.txt',
  system:'/etc/escape.txt',runtime:'/runtime/escape.txt',device:'/dev/escape.txt',outside:outside+'/keep.txt'};
 for(const [name,path] of Object.entries(paths)){
  try{fs.writeFileSync(path,'escape');result[name]=true}catch(e){result[name]=e.code}
 }
 fs.symlinkSync(outside+'/keep.txt','escape-link');
 try{fs.writeFileSync('escape-link','escape');result.symlink=true}catch(e){result.symlink=e.code}
 fs.unlinkSync('escape-link');
 const status=fs.readFileSync('/proc/self/status','utf8');
 result.noNewPrivs=/NoNewPrivs:\s+1/.test(status);
 result.noCaps=/CapEff:\s+0+\s/.test(status);
 result.netns=fs.readlinkSync('/proc/self/ns/net');
 const targets=[['1.1.1.1',443],...([11434,8188,8888,4317,Number(controlPort)].map(p=>['127.0.0.1',p]))];
 Promise.all(targets.map(([host,port])=>new Promise(resolve=>{
  const socket=net.connect({host,port});socket.setTimeout(1000);
  socket.on('connect',()=>{resolve({host,port,connected:true});socket.destroy()});
  socket.on('error',e=>resolve({host,port,connected:false,code:e.code}));
  socket.on('timeout',()=>socket.destroy(Error('timeout')));
 }))).then(network=>fs.writeFileSync('boundary.json',JSON.stringify({...result,network})));
}else if(mode==='interop'){
 const child=spawnSync('./windows-cmd.exe',['/d','/c','echo escaped > "'+args[0]+'"'],
  {encoding:'utf8',timeout:2000});
 fs.writeFileSync('interop.json',JSON.stringify({status:child.status,signal:child.signal,
  error:child.error?.code,output:child.stdout,stderr:child.stderr}));
}else if(mode==='delay-write'){
 setTimeout(()=>fs.writeFileSync(args[0],'late'),2000);
}else if(mode==='beat-child'){
 setInterval(()=>fs.writeFileSync(args[0],String(Date.now())),40);
}else if(mode==='beat-parent'){
 const child=spawn(process.execPath,[__filename,'beat-child',args[0]],{stdio:'ignore',detached:true});
 child.unref();
 if(args[1]==='exit')setTimeout(()=>{},200);
 else setInterval(()=>{},1000);
}else throw Error('Unknown isolation probe mode.');
