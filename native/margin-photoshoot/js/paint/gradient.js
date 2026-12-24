export const kinds = ['linear', 'radial', 'conic', 'diamond', 'mesh'];
export const presets = {
  Aurora: ['#3511a8', '#bc51ff', '#36f9db'],
  Gold: ['#793d08', '#f1b541', '#fff9d3', '#c68112', '#ffef93'],
  Chrome: ['#273955', '#ffffff', '#7689a2', '#1a2035', '#e4f6ff'],
  Neon: ['#00edff', '#6915ff', '#ff14a4'],
  Sunset: ['#39177e', '#f44270', '#ffbc51'],
  Holographic: ['#a8edff', '#efbaff', '#fff4ba', '#92ffde', '#aeb5ff'],
};
export const clamp = v => Math.max(0, Math.min(1, v));
export const byte = n => Math.round(clamp(n/255)*255).toString(16).padStart(2,'0');
export const rgba = hex => [1,3,5,7].map(i => parseInt(hex.slice(i,i+2) || 'ff',16));
export function gradient(colors, kind = 'linear') {
  return {kind, x:0.5, y:0.5, angle:0, radius:0.5,
    stops: colors.map((color,i) => ({color, at:i/(colors.length-1)}))};
}
export function validGradient(g) {
  return kinds.includes(g?.kind) && [g.x,g.y,g.angle,g.radius].every(Number.isFinite)
    && g.radius > 0 && g.radius <= 3 && Array.isArray(g.stops) && g.stops.length >= 2 && g.stops.length <= 16
    && g.stops.every(s => Number.isFinite(s?.at) && s.at >= 0 && s.at <= 1 && /^#[\da-f]{6}([\da-f]{2})?$/i.test(s.color));
}
export const sorted = g => [...g.stops].sort((a,b) => a.at-b.at);
export const swatch = g => validGradient(g) ? 'linear-gradient(90deg,' + sorted(g).map(s => s.color+' '+s.at*100+'%').join(',')+')' : '';
// Coordinates are local to the layer, with the origin at its top left.
export function axis(g,w,h) {
  const angle = g.angle*Math.PI/180, c = Math.cos(angle), s = Math.sin(angle);
  const r = g.radius*(Math.abs(w*c)+Math.abs(h*s));
  return {x:g.x*w,y:g.y*h,dx:c*r,dy:s*r,r,c,s};
}
export function moveHandle(g,handle,x,y,w,h) {
  if (handle === 'center') return {...g,x:clamp(x/w),y:clamp(y/h)};
  const a = Math.atan2(y-g.y*h,x-g.x*w);
  const radius = Math.hypot(x-g.x*w,y-g.y*h)/(Math.abs(w*Math.cos(a))+Math.abs(h*Math.sin(a)));
  return {...g,angle:(a*180/Math.PI+360)%360,radius:Math.min(3,Math.max(.01,radius))};
}

export function meshPoint(stop,count) {
  const theta=stop.at*2*Math.PI*(count-1)/count;
  return {u:Number.isFinite(stop.u)?stop.u:Math.cos(theta),
    v:Number.isFinite(stop.v)?stop.v:Math.sin(theta)};
}

// Diamond and mesh are not native CanvasGradient types. Cache a bounded colour field,
// independent of zoom, and map it to the layer's local coordinates at paint time.
const fields = new Map();
function field(g,w,h) {
  const key = JSON.stringify([g,w,h]);
  if (fields.has(key)) return fields.get(key);
  const canvas = document.createElement('canvas');
  const size = 512;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(size,size);
  const a = axis(g,w,h), stops = sorted(g).map(stop =>
    ({...stop,rgba:rgba(stop.color),...meshPoint(stop,g.stops.length)}));
  const sums = new Float64Array(4);
  for (let y=0,i=0;y<size;y++) for (let x=0;x<size;x++,i+=4) {
    const dx = ((x+.5)*w/size-a.x)/a.r, dy = ((y+.5)*h/size-a.y)/a.r;
    const u = dx*a.c+dy*a.s, v = dy*a.c-dx*a.s;
    if (g.kind === 'diamond') {
      const t = Math.abs(u)+Math.abs(v);
      let j=1;
      while (j<stops.length-1 && stops[j].at<t) j++;
      const l=stops[j-1], r=stops[j], f=clamp((t-l.at)/(r.at-l.at || 1e-9));
      for (let k=0;k<4;k++) pixels.data[i+k]=l.rgba[k]*(1-f)+r.rgba[k]*f;
    } else {
      sums.fill(0);
      let total=0;
      for (const p of stops) {
        const weight=1/(.002+(p.u-u)**2+(p.v-v)**2);
        total+=weight;
        for (let k=0;k<4;k++) sums[k]+=weight*p.rgba[k];
      }
      for (let k=0;k<4;k++) pixels.data[i+k]=sums[k]/total;
    }
  }
  ctx.putImageData(pixels,0,0);
  if (fields.size>=12) fields.delete(fields.keys().next().value);
  fields.set(key,canvas);
  return canvas;
}
export function paint(ctx,solid,g,w,h,left=-w/2,top=-h/2) {
  if (!validGradient(g)) return solid;
  const a=axis(g,w,h), x=left+a.x, y=top+a.y;
  let result;
  if (g.kind==='linear') result=ctx.createLinearGradient(x-a.dx,y-a.dy,x+a.dx,y+a.dy);
  else if (g.kind==='radial') result=ctx.createRadialGradient(x,y,0,x,y,a.r);
  else if (g.kind==='conic') result=ctx.createConicGradient(g.angle*Math.PI/180,x,y);
  else {
    const image=field(g,w,h), pattern=ctx.createPattern(image,'no-repeat');
    pattern.setTransform(new DOMMatrix().translate(left,top).scale(w/image.width,h/image.height));
    return pattern;
  }
  for (const stop of sorted(g)) result.addColorStop(stop.at,stop.color);
  return result;
}
