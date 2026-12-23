/* Deterministic RGBA resampling. No generative processing. */
(function(root){
function upscale(src,w,h,scale,mode='nearest',cols=1,rows=1,options={}){
 if(!Number.isInteger(scale)||scale<2||scale>8)throw Error('Choose an integer scale from 2 to 8.');
 if(!['nearest','scale','hybrid','xbrz','linear','mitchell','lanczos'].includes(mode))throw Error('Unknown filter.');
 if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<1||rows<1||w%cols||h%rows)throw Error('Grid must divide the source width and height exactly.');
 const W=w*scale,H=h*scale;
 if(W>65535||H>65535||W*H>512000000)throw Error('Output exceeds 512 megapixels or 65,535 pixels per side. Choose a smaller scale.');
 if(mode==='xbrz'&&(scale>6||scale<2))throw Error('xBRZ supports 2×–6×. Choose another scale.');
 if(mode==='scale'&&![2,3,4,6,8].includes(scale))throw Error('ScaleNx supports 2×, 3×, 4×, 6× and 8×.');
 if(mode==='scale'&&scale>3){const first=upscale(src,w,h,2,'scale',cols,rows);return upscale(first.data,first.width,first.height,scale/2,'scale',cols,rows);}
 if(mode==='hybrid'&&scale>3){if(![4,6,8].includes(scale))throw Error('Hybrid supports 2×, 3×, 4×, 6× and 8×.');const first=upscale(src,w,h,2,'hybrid',cols,rows);return upscale(first.data,first.width,first.height,scale/2,'nearest',cols,rows);}
 const out=new Uint8ClampedArray(W*H*4), cw=w/cols,ch=h/rows;
 if(mode==='xbrz'){
  if(cw>8188||ch>8188)throw Error('xBRZ source cells must be at most 8,188 pixels per side (plus a 2-pixel border on each edge). Use another method or a smaller sheet grid cell.');
  const pw=cw+4,ph=ch+4,scaler=new globalThis.XbrzScaler(pw,ph,scale),cell=new Uint8ClampedArray(pw*ph*4);
  for(let cy=0;cy<rows;cy++)for(let cx=0;cx<cols;cx++){
   // Replicate a 2-pixel border so the library never reads artificial
   // transparent pixels outside a cell; crop the padded result afterward.
   for(let y=0;y<ph;y++)for(let x=0;x<pw;x++){
    const s=((cy*ch+Math.max(0,Math.min(ch-1,y-2)))*w+cx*cw+Math.max(0,Math.min(cw-1,x-2)))*4;cell.set(src.subarray(s,s+4),(y*pw+x)*4);
   }
   // Hidden RGB must not influence contours at fully transparent boundaries.
   for(let i=0;i<cell.length;i+=4)if(cell[i+3]===0)cell[i]=cell[i+1]=cell[i+2]=0;
   const scaled=scaler.scale(cell),sw=cw*scale;
   for(let y=0;y<ch*scale;y++){const start=((y+2*scale)*pw*scale+2*scale)*4;out.set(scaled.subarray(start,start+sw*4),((cy*ch*scale+y)*W+cx*sw)*4);}
  }
  return {data:out,width:W,height:H};
 }
 if(mode==='scale'||mode==='hybrid'){
  const same=(i,j)=>mode==='hybrid'?(src[i+3]>0)===(src[j+3]>0):src[i+3]===src[j+3]&&(src[i+3]===0||(src[i]===src[j]&&src[i+1]===src[j+1]&&src[i+2]===src[j+2]));
  for(let cy=0;cy<rows;cy++)for(let cx=0;cx<cols;cx++)for(let y=0;y<ch;y++)for(let x=0;x<cw;x++){
   const at=(dx,dy)=>((cy*ch+Math.max(0,Math.min(ch-1,y+dy)))*w+cx*cw+Math.max(0,Math.min(cw-1,x+dx)))*4;
   const A=at(-1,-1),B=at(0,-1),C=at(1,-1),D=at(-1,0),E=at(0,0),F=at(1,0),G=at(-1,1),H=at(0,1),I=at(1,1);let p=Array(scale*scale).fill(E);
   const protectedInterior=mode==='hybrid'&&src[E+3]>0&&[A,B,C,D,F,G,H,I].every(i=>src[i+3]>0);
   if(!protectedInterior&&!same(B,H)&&!same(D,F)){
    if(scale===2)p=[same(D,B)?D:E,same(B,F)?F:E,same(D,H)?D:E,same(H,F)?F:E];
    else p=[same(D,B)?D:E,((same(D,B)&&!same(E,C))||(same(B,F)&&!same(E,A)))?B:E,same(B,F)?F:E,((same(D,B)&&!same(E,G))||(same(D,H)&&!same(E,A)))?D:E,E,((same(B,F)&&!same(E,I))||(same(H,F)&&!same(E,C)))?F:E,same(D,H)?D:E,((same(D,H)&&!same(E,I))||(same(H,F)&&!same(E,G)))?H:E,same(H,F)?F:E];
   }
   for(let dy=0;dy<scale;dy++)for(let dx=0;dx<scale;dx++){const s=p[dy*scale+dx],d=(((cy*ch+y)*scale+dy)*W+(cx*cw+x)*scale+dx)*4;out.set(src.subarray(s,s+4),d);}
  }
  return {data:out,width:W,height:H};
 }
 if(mode==='nearest'){
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
   const a=(Math.floor(y/scale)*w+Math.floor(x/scale))*4,b=(y*W+x)*4;
   out[b]=src[a];out[b+1]=src[a+1];out[b+2]=src[a+2];out[b+3]=src[a+3];
  }
  return {data:out,width:W,height:H};
 }
 const sinc=x=>x===0?1:Math.sin(Math.PI*x)/(Math.PI*x);
 const mitchell=x=>{x=Math.abs(x);return x<1?((7*x-12)*x*x+16/3)/6:x<2?(((-7/3*x+12)*x-20)*x+32/3)/6:0;};
 const kernel=mode==='linear'?x=>Math.max(0,1-Math.abs(x)):mode==='mitchell'?mitchell:x=>Math.abs(x)<3?sinc(x)*sinc(x/3):0;
 const radius=mode==='linear'?1:mode==='mitchell'?2:3;
 const linear=!!options.linearLight,antiring=!!options.antiRinging&&mode==='lanczos';
 const decode=Array.from({length:256},(_,v)=>{const c=v/255;return linear?255*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4):v;});
 const encode=v=>{const c=Math.max(0,Math.min(255,v))/255;return linear?255*(c<=.0031308?12.92*c:1.055*c**(1/2.4)-.055):v;};
 function weights(size){return Array.from({length:size*scale},(_,d)=>{
  const p=(d+.5)/scale-.5,a=[];let sum=0;
  for(let k=Math.floor(p)-radius+1;k<=Math.floor(p)+radius;k++){
   const v=kernel(p-k);if(v){a.push([Math.max(0,Math.min(size-1,k)),v]);sum+=v;}
  }
  return a.map(([i,v])=>[i,v/sum]);
 });}
 const wx=weights(cw),wy=weights(ch),tw=cw*scale;
 for(let cy=0;cy<rows;cy++)for(let cx=0;cx<cols;cx++){
  // Keep only the source rows needed by this filter, rather than a full
  // floating-point intermediate image (which grows rapidly on large sheets).
  const cache=new Map();
  for(let y=0;y<ch*scale;y++){
   const needed=new Set(wy[y].map(([sy])=>sy));
   for(const sy of cache.keys())if(!needed.has(sy))cache.delete(sy);
   for(const sy of needed)if(!cache.has(sy)){
    const line=new Float32Array(tw*4);
    for(let x=0;x<tw;x++)for(const [sx,v] of wx[x]){
     const t=x*4,s=((cy*ch+sy)*w+cx*cw+sx)*4,alpha=src[s+3]/255;
     for(let c=0;c<3;c++)line[t+c]+=decode[src[s+c]]*alpha*v;
     line[t+3]+=alpha*v;
    }
    cache.set(sy,line);
   }
   const lines=wy[y].map(([sy,v])=>[cache.get(sy),v]);
   for(let x=0;x<tw;x++){
   let r=0,g=0,b=0,a=0;
   for(const [line,v] of lines){const t=x*4;r+=line[t]*v;g+=line[t+1]*v;b+=line[t+2]*v;a+=line[t+3]*v;}
   const d=((cy*ch*scale+y)*W+cx*tw+x)*4;
   if(a>1/510){
    let colors=[r/a,g/a,b/a],opacity=a*255;
    if(antiring){
     const px=Math.floor((x+.5)/scale-.5),py=Math.floor((y+.5)/scale-.5),lo=[Infinity,Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity,-Infinity];
     for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
      const s=((cy*ch+Math.max(0,Math.min(ch-1,py+dy)))*w+cx*cw+Math.max(0,Math.min(cw-1,px+dx)))*4;
      lo[3]=Math.min(lo[3],src[s+3]);hi[3]=Math.max(hi[3],src[s+3]);
      if(src[s+3])for(let c=0;c<3;c++){lo[c]=Math.min(lo[c],decode[src[s+c]]);hi[c]=Math.max(hi[c],decode[src[s+c]]);}
     }
     colors=colors.map((v,c)=>Number.isFinite(lo[c])?Math.max(lo[c],Math.min(hi[c],v)):0);opacity=Math.max(lo[3],Math.min(hi[3],opacity));
    }
    if(opacity>=.5){for(let c=0;c<3;c++)out[d+c]=encode(colors[c]);out[d+3]=opacity;}
   }
   }
  }
 }
 return {data:out,width:W,height:H};
}
root.upscale=upscale;
if(typeof module!=='undefined')module.exports={upscale};
})(globalThis);
