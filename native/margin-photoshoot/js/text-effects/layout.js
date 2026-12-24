export const defaults = {
  tracking:0, kerning:true, path:'Straight', bend:50, start:0, warp:0,
  innerWidth:0, edge:'#ffc935', outerWidth:0, outer:'#391578',
  depth:0, depthColor:'#44119b', direction:55, glow:0, glowColor:'#ac55ff',
  innerGlow:0, bevel:0, shadowColor:'#00000088', blur:18, offsetX:0, offsetY:6,
};
export function settings(layer) {
  const fx={...defaults,...layer.effects};
  for (const key of Object.keys(defaults)) if (typeof defaults[key]==='number') {
    fx[key]=Number.isFinite(fx[key])?Math.max(-360,Math.min(360,fx[key])):defaults[key];
  }
  return fx;
}
export function fontString(layer,size=layer.size) {
  return (layer.italic?'italic ':'')+(layer.weight||400)+' '+size+'px '+layer.font;
}
export const textLines=layer=>String(layer.text??'').split('\n');
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'});
export function setType(ctx,layer,fx) {
  ctx.font=fontString(layer);
  ctx.fontKerning=layer.effects?(fx.kerning?'normal':'none'):'auto';
  ctx.letterSpacing=fx.tracking*layer.size/100+'px';
  ctx.textBaseline='middle';
  ctx.textAlign='center';
}
// Sample a user-selected vector contour at equal distances. Keep the path in
// the text layer so deleting the source graphic cannot change the type.
function contour(fx,width) {
  if (fx.path!=='Contour' || typeof fx.contour!=='string' || fx.contour.length>60000) return null;
  const path=document.createElementNS('http://www.w3.org/2000/svg','path');
  path.setAttribute('d',fx.contour);
  const length=path.getTotalLength();
  if (!length) return null;
  const scale=width/length;
  return t=>{
    const p=path.getPointAtLength(t*length),q=path.getPointAtLength(t*length+.01);
    return {x:p.x*scale,y:p.y*scale,angle:Math.atan2(q.y-p.y,q.x-p.x)};
  };
}
export function layout(ctx,layer) {
  const fx=settings(layer), size=layer.size, lines=textLines(layer), lh=size*layer.lineHeight;
  setType(ctx,layer,fx);
  const widths=lines.map(line=>Math.max(1,ctx.measureText(line||' ').width));
  const longest=Math.max(...widths), runs=[];
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  function place(text,x,y,angle,stretch,width) {
    const metrics=ctx.measureText(text);
    const w=Math.max(width/2,metrics.actualBoundingBoxLeft||0,metrics.actualBoundingBoxRight||0);
    const h=Math.max(lh/2,metrics.actualBoundingBoxAscent||0,metrics.actualBoundingBoxDescent||0)*stretch;
    const c=Math.abs(Math.cos(angle)),s=Math.abs(Math.sin(angle));
    const dx=w*c+h*s,dy=w*s+h*c;
    x0=Math.min(x0,x-dx);x1=Math.max(x1,x+dx);y0=Math.min(y0,y-dy);y1=Math.max(y1,y+dy);
    runs.push({text,x,y,angle,stretch});
  }
  const curve=contour(fx,longest);
  lines.forEach((line,i)=>{
    const width=widths[i], offset=(layer.align==='left'?-1:layer.align==='right'?1:0)*(longest-width)/2;
    if (fx.path==='Straight' && !fx.warp) {place(line,offset,i*lh,0,1,width);return;}
    const glyphs=Array.from(graphemes.segment(line||' '),item=>item.segment);
    const advances=glyphs.map(char=>Math.max(.01,ctx.measureText(char).width));
    const total=advances.reduce((a,b)=>a+b,0);
    let pos=0;
    glyphs.forEach((char,j)=>{
      const t=(pos+advances[j]/2)/total;
      pos+=advances[j];
      let x=(t-.5)*width+offset,y=i*lh,angle=0;
      if (curve) {
        const p=curve(t);
        x=p.x;y+=p.y;angle=p.angle;
      } else if (fx.path==='Circle' || fx.path==='Arc') {
        const span=fx.path==='Circle'?2*Math.PI:fx.bend*Math.PI/100;
        if (Math.abs(span)>.001) {
          angle=(t-.5)*span+fx.start*Math.PI/180;
          const radius=width/span+(lines.length-i-1)*lh;
          x=radius*Math.sin(angle); y=-radius*Math.cos(angle);
        }
      } else if (fx.path==='Wave') {
        const amplitude=size*fx.bend/100;
        y+=Math.sin(t*2*Math.PI)*amplitude;
        angle=Math.atan(2*Math.PI*amplitude*Math.cos(t*2*Math.PI)/width);
      }
      place(char,x,y,angle,Math.max(.1,1+fx.warp/100*Math.sin(Math.PI*t)),advances[j]);
    });
  });
  const pad=size*(.15+(fx.innerWidth+fx.outerWidth+fx.depth+2*fx.glow+
    (layer.shadow && layer.effects?2*fx.blur+Math.max(Math.abs(fx.offsetX),Math.abs(fx.offsetY)):0))/100);
  const cx=(x1+x0)/2,cy=(y1+y0)/2;
  for (const run of runs) {run.x-=cx;run.y-=cy;}
  return {width:Math.ceil(x1-x0+2*pad),height:Math.ceil(y1-y0+2*pad),runs,fx};
}
export function measureText(ctx,layer) {
  ctx.save();
  try {
    const {width,height}=layout(ctx,layer);
    return {width,height};
  } finally {ctx.restore();}
}
