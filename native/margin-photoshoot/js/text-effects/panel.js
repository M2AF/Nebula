import {gradient,presets} from '../paint/gradient.js';
import {settings} from './layout.js';

export const styles = {
  Retro:{color:'#ffffff',innerWidth:1.6,edge:'#ffc42e',depth:4,depthColor:'#4111b9',direction:105},
  Gold:{metal:'Gold',innerWidth:1.4,edge:'#784313',bevel:3,depth:4,depthColor:'#6a3611'},
  Chrome:{metal:'Chrome',innerWidth:1,edge:'#263350',bevel:2},
  Neon:{color:'#fffaff',innerWidth:1,edge:'#f640ff',glow:12,glowColor:'#fa14ff',innerGlow:3},
  Pop:{color:'#ffdb36',innerWidth:2,edge:'#141120',outerWidth:3,outer:'#ff4080',depth:7,depthColor:'#141120'},
  Ice:{metal:'Holographic',innerWidth:1.2,edge:'#66b7ff',bevel:4,glowColor:'#00caff',glow:6},
};
export function stylePatch(name) {
  const {color,metal,...effects}=styles[name];
  const g=metal?{...gradient(presets[metal]),angle:90}:null;
  return {color:color||g.stops[0].color,colorGradient:g,shadow:false,textureAsset:null,effects};
}
const expanded=new Set();
export function effectsPanel({h,layer,doc,apply,render,editColor}) {
  const root=h('section',{class:'ps-fx'});
  const fx=settings(layer);
  function set(key,value,preview=false) {
    apply({effects:{...layer.effects,[key]:value}},preview);
  }
  function group(name,...fields) {
    const details=h('details',{open:expanded.has(name)},h('summary',{},name),...fields);
    details.addEventListener('toggle',()=>{
      if (details.isConnected) {
        if (details.open) expanded.add(name);else expanded.delete(name);
      }
    });
    root.append(details);
  }
  function range(label,key,min,max,suffix='%',step=1) {
    const out=h('output',{},fx[key]+suffix);
    return h('label',{class:'ink-control'},label,h('input',{type:'range',min,max,step,value:fx[key],'aria-label':label,
      oninput:e=>{out.textContent=e.target.value+suffix;set(key,+e.target.value,true);},
      onchange:()=>apply(null)}),out);
  }
  function color(label,key) {
    const button=h('button',{type:'button',class:'ink-target',onclick:()=>editColor(key,fx[key],label)},
      h('i'),label);
    button.firstChild.style.background=fx[key];
    return button;
  }
  function dropdown(label,items,selected,onchange) {
    return h('label',{class:'field'},h('span',{},label),h('select',{'aria-label':label,onchange:e=>onchange(e.target.value)},
      items.map(([id,name])=>h('option',{value:id,selected:id===selected},name))));
  }
  function check(label,value,onchange) {
    return h('label',{class:'fx-check'},h('input',{type:'checkbox',checked:value,onchange:e=>onchange(e.target.checked)}),label);
  }
  root.append(h('h3',{},'Text effects'),h('div',{class:'fx-presets'},Object.keys(styles).map(name=>{
    const canvas=h('canvas',{width:148,height:92});
    render(canvas,stylePatch(name));
    return h('button',{type:'button',onclick:()=>apply(stylePatch(name))},canvas,name);
  })));
  const contours=doc.layers.filter(l=>l.type==='vector' && l.vector?.paths[0]?.d?.length<=60000);
  const pathOptions=['Straight','Arc','Circle','Wave'].map(name=>[name,name]);
  if(fx.contour) pathOptions.push(['Contour','Saved contour']);
  group('Spacing & path',
    range('Tracking','tracking',-15,80),check('Pair kerning',fx.kerning,v=>set('kerning',v)),
    dropdown('Path',[...pathOptions,...contours.map(l=>[l.id,l.name+' outline'])],fx.path,id=>{
      const source=contours.find(l=>l.id===id);
      if (source) apply({effects:{...layer.effects,path:'Contour',contour:source.vector.paths[0].d}});
      else set('path',id);
    }),
    ['Arc','Wave'].includes(fx.path)?range('Bend','bend',-100,100):null,
    ['Arc','Circle'].includes(fx.path)?range('Start','start',-180,180,'°'):null,
    range('Warp','warp',-80,100));
  group('Double outline',color('First outline','edge'),range('Width 1','innerWidth',0,18,'%',.1),
    color('Second outline','outer'),range('Width 2','outerWidth',0,18,'%',.1));
  group('Shadow & glow',
    check('Drop shadow',layer.shadow,v=>apply({shadow:v})),
    ...(layer.shadow?[color('Shadow colour','shadowColor'),range('Blur','blur',0,60),range('Across','offsetX',-80,80),range('Down','offsetY',-80,80)]:[]),
    color('Glow colour','glowColor'),range('Outer glow','glow',0,50),range('Inner glow','innerGlow',0,25));
  group('Bevel & extrusion',range('Bevel','bevel',0,15,'%',.5),color('Extrusion colour','depthColor'),
    range('Depth','depth',0,45),range('Direction','direction',0,360,'°'));
  const textures=doc.layers.filter(l=>['image','paint'].includes(l.type));
  const items=[['','Use text colour'],...textures.map(l=>[l.asset,l.name])];
  if(layer.textureAsset&&!items.some(([id])=>id===layer.textureAsset)) items.push([layer.textureAsset,'Saved image']);
  group('Image fill',dropdown('Source',items,layer.textureAsset||'',id=>apply({textureAsset:id||null})),
    h('p',{class:'hint'},'Add a photo layer to use its original image inside the letters.'));
  root.append(h('button',{class:'subtle',type:'button',onclick:()=>apply({effects:null,textureAsset:null,shadow:false,colorGradient:null})},'Clear effects'));
  return root;
}
