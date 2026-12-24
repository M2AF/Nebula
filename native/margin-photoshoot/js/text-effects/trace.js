import {layout} from './layout.js';

// Trace the rendered glyph silhouette instead of reading proprietary font tables.
// A closed outline includes its counters (the holes in letters such as O and A).
function simplify(points,tolerance) {
  const keep=new Set([0,points.length-1]);
  const ranges=[[0,points.length-1]];
  while (ranges.length) {
    const [a,b]=ranges.pop(),[x,y]=points[a],dx=points[b][0]-x,dy=points[b][1]-y;
    let best=tolerance*tolerance,split=-1;
    for (let i=a+1;i<b;i++) {
      const u=points[i][0]-x,v=points[i][1]-y;
      const t=Math.min(1,Math.max(0,(u*dx+v*dy)/(dx*dx+dy*dy||1)));
      const d=(u-t*dx)**2+(v-t*dy)**2;
      if (d>best) {split=i;best=d;}
    }
    if (split>0) {keep.add(split);ranges.push([a,split],[split,b]);}
  }
  return points.filter((_,i)=>keep.has(i)).slice(0,-1);
}
export function traceAlpha(data,w,h) {
  const stride=w+1,edges=new Map();
  const inside=(x,y)=>x>=0 && y>=0 && x<w && y<h && data[(y*w+x)*4+3]>=128;
  const complex=()=>Error('Too much detail for one path. Trace a shorter line of text.');
  function add(a,b) {
    if (edges.size>120000) throw complex();
    if (!edges.has(a)) edges.set(a,[]);
    edges.get(a).push(b);
  }
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    if (!inside(x,y)) continue;
    const p=y*stride+x;
    if (!inside(x,y-1)) add(p,p+1);
    if (!inside(x+1,y)) add(p+1,p+1+stride);
    if (!inside(x,y+1)) add(p+1+stride,p+stride);
    if (!inside(x-1,y)) add(p+stride,p);
  }
  let d='',commands=0;
  const keys=edges.keys();
  while (edges.size) {
    const start=keys.next().value,points=[];
    let p=start;
    do {
      points.push([p%stride,Math.floor(p/stride)]);
      const next=edges.get(p),q=next.pop();
      if (!next.length) edges.delete(p);
      p=q;
    } while (p!==start);
    points.push(points[0]);
    const path=simplify(points,1.1);
    if (path.length<3) continue;
    commands+=path.length+1;
    if (commands>2000) throw complex();
    d+='M'+path.map(p=>p.join(' ')).join('L')+'Z';
  }
  if (!d) throw Error('No visible lettering to trace.');
  return d;
}
export function traceText(layer) {
  const canvas=document.createElement('canvas');
  const scale=Math.min(6,3072/Math.max(layer.width,layer.height));
  canvas.width=Math.ceil(layer.width*scale);
  canvas.height=Math.ceil(layer.height*scale);
  const c=canvas.getContext('2d');
  c.translate(canvas.width/2,canvas.height/2);
  c.scale(scale,scale);
  const {runs}=layout(c,layer);
  for(const {x,y,text,angle,stretch} of runs) {
    c.save();c.translate(x,y);c.rotate(angle);c.scale(1,stretch);c.fillText(text,0,0);c.restore();
  }
  const d=traceAlpha(c.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height);
  return {kind:'vector',name:'Lettering',viewBox:[0,0,canvas.width,canvas.height],
    paths:[{d,fill:layer.color.slice(0,7),stroke:'none',strokeWidth:0,fillRule:'evenodd'}]};
}
