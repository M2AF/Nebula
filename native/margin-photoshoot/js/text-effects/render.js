import {paint} from '../paint/gradient.js';
import {layout,setType} from './layout.js';

function glyphs(ctx,runs,stroke=false) {
  for (const run of runs) {
    ctx.save();
    ctx.translate(run.x,run.y);
    ctx.rotate(run.angle);
    ctx.scale(1,run.stretch);
    if (stroke) ctx.strokeText(run.text,0,0);
    else ctx.fillText(run.text,0,0);
    ctx.restore();
  }
}
function surface(width,height) {
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  return canvas.getContext('2d');
}
function silhouette(ctx,mask,color,blur,x,y) {
  // Cast only the shadow of a mask drawn outside the destination.
  ctx.save();
  ctx.shadowColor=color;ctx.shadowBlur=Math.max(0,blur);
  ctx.shadowOffsetX=x+mask.width;ctx.shadowOffsetY=y;
  ctx.drawImage(mask,-mask.width,0);
  ctx.restore();
}
export function drawText(ctx,layer,assets,scale) {
  const {fx,runs}=layout(ctx,layer);
  const {width:w,height:h,size}=layer;
  const image=layer.textureAsset && assets.get(layer.textureAsset);
  if (!layer.effects && !layer.colorGradient && !image) {
    ctx.fillStyle=layer.color;
    if (layer.shadow) {
      ctx.shadowColor='rgba(0,0,0,.45)';ctx.shadowBlur=size*.18*scale;
      ctx.shadowOffsetY=size*.06*scale;
    }
    glyphs(ctx,runs);
    return;
  }
  // Isolate the lettering so blend and opacity apply once to the whole style.
  // Limit transient surfaces for oversized layers, retaining full document dimensions.
  const ratio=Math.min(scale,16384/Math.max(w,h),Math.sqrt(16777216/(w*h)));
  const pw=Math.max(1,Math.ceil(w*ratio)),ph=Math.max(1,Math.ceil(h*ratio));
  const mask=surface(pw,ph),result=surface(pw,ph);
  function local(c) {
    c.setTransform(pw/w,0,0,ph/h,pw/2,ph/2);
    setType(c,layer,fx);
    c.lineJoin='round';
  }
  local(mask);glyphs(mask,runs);mask.resetTransform();
  const unit=size*ratio/100;
  if (layer.shadow) silhouette(result,mask.canvas,fx.shadowColor,fx.blur*unit,fx.offsetX*unit,fx.offsetY*unit);
  if (fx.glow>0) {
    for(let i=0;i<3;i++) silhouette(result,mask.canvas,fx.glowColor,fx.glow*unit,0,0);
  }
  if (fx.depth>0) {
    const theta=fx.direction*Math.PI/180;
    const steps=Math.min(128,Math.ceil(unit*fx.depth));
    mask.globalCompositeOperation='source-in';
    mask.fillStyle=fx.depthColor;mask.fillRect(0,0,pw,ph);
    for(let i=steps;i>=1;i--) {
      const d=unit*fx.depth*i/steps;
      result.drawImage(mask.canvas,d*Math.cos(theta),d*Math.sin(theta));
    }
  }
  local(result);
  for (const [amount,color] of [[fx.outerWidth?fx.outerWidth+fx.innerWidth:0,fx.outer],[fx.innerWidth,fx.edge]]) {
    if (amount<=0) continue;
    result.strokeStyle=color; result.lineWidth=2*amount*size/100;
    glyphs(result,runs,true);
  }
  local(mask);
  mask.globalCompositeOperation='source-in';
  if (image) {
    const fit=Math.max(w/image.width,h/image.height),iw=image.width*fit,ih=image.height*fit;
    mask.drawImage(image,-iw/2,-ih/2,iw,ih);
  } else {
    mask.fillStyle=paint(mask,layer.color,layer.colorGradient,w,h);
    mask.fillRect(-w/2,-h/2,w,h);
  }
  mask.resetTransform();
  if (fx.innerGlow>0 || fx.bevel>0) {
    const inverse=surface(pw,ph);
    inverse.fillRect(0,0,pw,ph);
    inverse.globalCompositeOperation='destination-out';
    inverse.drawImage(mask.canvas,0,0);
    mask.globalCompositeOperation='source-atop';
    if (fx.innerGlow>0) silhouette(mask,inverse.canvas,fx.glowColor,fx.innerGlow*unit,0,0);
    if (fx.bevel>0) {
      const b=fx.bevel*unit;
      silhouette(mask,inverse.canvas,'#000000aa',b,-b/2,-b);
      silhouette(mask,inverse.canvas,'#ffffffdd',b,b/2,b);
    }
  }
  result.resetTransform();result.drawImage(mask.canvas,0,0);
  ctx.drawImage(result.canvas,-w/2,-h/2,w,h);
}
