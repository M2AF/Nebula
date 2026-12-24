import * as M from '../model.js';
import {paint} from './gradient.js';
import {extensions} from './extensions.js';

// P3 validates opaque source swatches. Edited paints can additionally carry
// alpha or gradients, so pass opaque keys and resolve them by path index.
export function vectorGeometry(vector) {
  if (!Array.isArray(vector?.paths) || vector.paths.length>128) return null;
  const key=value=>typeof value==='string' && /^#[a-f\d]{8}$/i.test(value)?value.slice(0,7):value;
  return {...vector,paths:vector.paths.map(p=>({...p,fill:key(p?.fill),stroke:key(p?.stroke)}))};
}
export function drawGraphic(ctx,layer) {
  const api=extensions.elements, spec=vectorGeometry(layer.vector);
  if (!api?.validateVector(spec)) return;
  const [x,y,w,h]=spec.viewBox;
  ctx.save();
  ctx.translate(-layer.width/2,-layer.height/2);
  ctx.scale(layer.width/w,layer.height/h);
  ctx.translate(-x,-y);
  api.drawVector(ctx,spec,(_,index,key)=>{
    const path=layer.vector.paths[index];
    return paint(ctx,path[key],path[key+'Gradient'],w,h,x,y);
  });
  ctx.restore();
}
export function elementLayer(doc,spec) {
  const base=Math.min(doc.width,doc.height);
  if (spec.kind==='shape') {
    const props=spec.props||spec;
    const scale=base/1000;
    const width=Number(props.width)*scale||base*.35;
    const height=Number(props.height)*scale||(props.shape==='line'?base*.012:base*.35);
    return M.shapeLayer({...props,radius:(props.radius||0)*scale,strokeWidth:(props.strokeWidth||0)*scale,width,height,x:(doc.width-width)/2,y:(doc.height-height)/2});
  }
  if (spec.kind!=='vector'||!extensions.elements?.validateVector(spec)) throw Error('Invalid graphic.');
  const [,,w,h]=spec.viewBox;
  const scale=base*.4/Math.max(w,h);
  const width=w*scale,height=h*scale;
  const layer=M.shapeLayer({name:spec.name,width,height,x:(doc.width-width)/2,y:(doc.height-height)/2});
  return {...layer,type:'vector',vector:structuredClone(spec)};
}
