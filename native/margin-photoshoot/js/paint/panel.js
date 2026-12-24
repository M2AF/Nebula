import {gradient,validGradient,swatch,byte,rgba,clamp,kinds,presets,meshPoint} from './gradient.js';
import {parseColor,formatHexAlpha} from '../model.js';

export function channels(hex) {
  const [r,g,b]=rgba(hex).map(x=>x/255), v=Math.max(r,g,b), d=v-Math.min(r,g,b), l=v-d/2;
  const hue=!d ? 0 : (v===r ? (g-b)/d : v===g ? 2+(b-r)/d : 4+(r-g)/d);
  return {h:(360+60*hue)%360, s:v ? d/v : 0, v, l, saturation:d ? d/(1-Math.abs(2*l-1)) : 0};
}
export function hsv(h,s,v) {
  return '#'+[5,3,1].map(n=>{
    const k=(n+h/60)%6;
    return byte(255*v*(1-s*clamp(Math.min(k,4-k))));
  }).join('');
}
function palette(key,color) {
  try {
    const name='photoshoot.'+key;
    let values=JSON.parse(localStorage.getItem(name)||'[]').filter(c=>/^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(c));
    if (color) {
      const remove=key==='saved' && values.includes(color);
      values=values.filter(c=>c!==color);
      if (!remove) values.unshift(color);
      values=values.slice(0,key==='saved'?48:8);
      localStorage.setItem(name,JSON.stringify(values));
    }
    return values;
  } catch { return []; }
}
export function paintPanel({h,solidOnly,opaque,solid,fill,state,change,finish,pick,photos,defaults,design}) {
  const root=h('div',{class:'ps-paint'});
  const button=(label,fn,attrs={})=>h('button',{type:'button',onclick:fn,...attrs},label);
  const row=(...items)=>h('div',{class:'ink-row'},...items);
  const title=label=>h('h3',{},label);
  const select=(name,options,value,fn)=>h('select',{'aria-label':name,onchange:e=>fn(e.target.value)},
    options.map(opt=>h('option',{value:opt,selected:opt===value},opt)));
  let g=validGradient(fill)?structuredClone(fill):null;
  const index=g?Math.min(state.stop||0,g.stops.length-1):0;
  let {hex,alpha}=parseColor(g?g.stops[index].color:solid,'#ffffff');
  const current=()=>formatHexAlpha(hex,alpha);
  function apply(next=g,flat=current()) {
    palette('recent',flat);
    change(next?.stops[0].color||flat,next,false);
  }
  function preview() {
    if (g) g.stops[index].color=current();
    change(g?.stops[0].color||current(),g,true);
    refresh();
  }
  function done() { palette('recent',current()); finish(); }
  const choose=color=>{
    if (g) g.stops[index].color=color;
    if (solidOnly) {
      ({hex,alpha}=parseColor(color));
      if (opaque) alpha=1;
      ({h:hue,s,v}=channels(hex));
      if (!s) hue=state.hue||0;
      hueBar.value=hue;
      const opacity=root.querySelector('[aria-label="Opacity"]');
      if (opacity) {
        opacity.value=Math.round(alpha*100);
        opacity.nextElementSibling.textContent=opacity.value+'%';
      }
      refresh();
    }
    apply(g,opaque?parseColor(color).hex:color);
  };
  const slider=(name,value,min,max,fn,step=1)=>h('input',{type:'range','aria-label':name,min,max,value,step,
    oninput:e=>{fn(+e.target.value);preview();},onchange:done});
  const control=(name,value,min,max,fn,suffix='')=>{
    const out=h('output',{},Math.round(value)+suffix);
    return h('label',{class:'ink-control'},name,slider(name,value,min,max,v=>{out.textContent=v+suffix;fn(v);}),out);
  };
  if (!solidOnly) root.append(h('div',{class:'ink-tabs'},
    button('Solid colour',()=>apply(null),{'aria-pressed':String(!g)}),
    button('Gradient',()=>{if(g)return;state.stop=0;apply(gradient([alpha?current():'#5e18ea',hex==='#ffffff'?'#6633ff':'#ffffff']));},{'aria-pressed':String(!!g),})));
  let ramp,markers;
  if (g) {
    const add=at=>{
      if (g.stops.length>=16) return;
      state.stop=g.stops.push({at,color:current()})-1;
      apply();
    };
    function addBetween() {
      const points=g.stops.map(s=>s.at).sort((a,b)=>a-b);
      let gap=0,at=.5;
      points.forEach((p,i)=>{
        if(i && p-points[i-1]>gap) {gap=p-points[i-1];at=p-gap/2;}
      });
      add(at);
    }
    root.append(row(select('Gradient type',kinds,g.kind,kind=>apply({...g,kind})),
      button('+ Stop',addBetween,{disabled:g.stops.length>=16}),
      button('−',()=>{g.stops.splice(index,1);state.stop=0;apply();},{'aria-label':'Remove stop',disabled:g.stops.length<=2})));
    let dragStart=null;
    markers=g.stops.map((stop,i)=>button('',()=>{state.stop=i;state.redraw();},{
      onpointerdown:e=>{
        dragStart=e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onpointermove:e=>{
        if (!e.currentTarget.hasPointerCapture(e.pointerId) || Math.abs(dragStart-e.clientX)<2) return;
        const rect=ramp.getBoundingClientRect();
        state.stop=i;
        stop.at=clamp((e.clientX-rect.left)/rect.width);
        preview();
      },
      onlostpointercapture:()=>{dragStart=null;done();},
      title:'Stop '+(i+1),'aria-label':'Stop '+(i+1),'aria-pressed':String(i===index),
    }));
    ramp=h('div',{class:'ink-ramp',onclick:e=>{
      if (e.target===ramp) add(clamp(e.offsetX/ramp.clientWidth));
    }},markers);
    root.append(ramp,select('Selected stop',g.stops.map((_,i)=>'Stop '+(i+1)),'Stop '+(index+1),name=>{state.stop=Number(name.slice(5))-1;state.redraw();}));
    if (g.kind!=='mesh') root.append(control('Position',g.stops[index].at*100,0,100,n=>g.stops[index].at=n/100,'%'));
    if (g.kind==='mesh') {
      const point=g.stops[index],{u,v}=meshPoint(point,g.stops.length);
      root.append(control('Point X',(u+1)*50,0,100,n=>point.u=n/50-1,'%'),
        control('Point Y',(v+1)*50,0,100,n=>point.v=n/50-1,'%'));
    }
    if (g.kind!=='radial') root.append(control('Angle',g.angle,0,360,n=>g.angle=n,'°'));
    if (g.kind!=='conic') root.append(control('Spread',g.radius*100,1,300,n=>g.radius=n/100,'%'));
    root.append(h('div',{class:'ink-presets'},Object.entries(presets).map(([name,colors])=>
      button(name,()=>{state.stop=0;apply({...g,stops:gradient(colors).stops});},{style:'--sample:'+swatch(gradient(colors))}))));
  }
  let {h:hue,s,v}=channels(hex);
  if (!s) hue=state.hue||0;
  const marker=h('i');
  function update() { hex=hsv(hue,s,v); preview(); }
  const square=h('div',{class:'ink-square',tabindex:0,'aria-label':'Saturation and brightness. Use arrow keys.',
    onpointerdown:e=>{square.setPointerCapture(e.pointerId);drag(e);},
    onpointermove:e=>{if(square.hasPointerCapture(e.pointerId)) drag(e);},
    onlostpointercapture:done,
    onkeydown:e=>{
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();e.stopPropagation();
      s=clamp(s+(e.key==='ArrowRight' ? .01 : e.key==='ArrowLeft' ? -.01 : 0));
      v=clamp(v+(e.key==='ArrowUp' ? .01 : e.key==='ArrowDown' ? -.01 : 0));
      update();
    },onkeyup:e=>{if(e.key.startsWith('Arrow'))done();}},marker);
  function drag(e) {
    const r=square.getBoundingClientRect();
    s=clamp((e.clientX-r.left)/r.width);v=clamp(1-(e.clientY-r.top)/r.height);
    update();
  }
  const hueBar=slider('Hue',hue,0,360,n=>{state.hue=hue=n;hex=hsv(hue,s,v);});
  hueBar.className='ink-hue';
  const fields=row(), chip=button('',()=>pick(choose),{'aria-label':'Sample canvas colour',title:'Sample canvas colour'});
  chip.textContent='⌖';
  const saved=button('☆',()=>{palette('saved',current());state.redraw();},{title:'Toggle saved colour','aria-label':'Toggle saved colour'});
  const mode=state.mode||'HEX';
  const inputs=(mode==='HEX'?['HEX']:mode.split('')).map((name,i)=>h('input',{
    'aria-label':name,title:name,type:mode==='HEX'?'text':'number',min:0,max:mode==='RGB'?255:i===0?360:100,
    onkeydown:e=>{if(e.key==='Enter')e.target.blur();},
    onchange:e=>{
      if (mode==='HEX') {
        const value=e.target.value.trim().replace(/^#?/,'#');
        if (!/^#([a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)) {refresh();return;}
        const parsed=parseColor(value);
        choose(formatHexAlpha(parsed.hex,[5,9].includes(value.length)?parsed.alpha:alpha));
      } else {
        const [a,b,c]=inputs.map(input=>Math.max(0,Math.min(+input.max,+input.value)));
        if (mode==='HSL') {
          state.hue=hue=a;
          // White and black carry no chroma. Retain H/S while editing these
          // fields so entering hue, saturation and then lightness works.
          if ((c===0||c===100) && i!==2) {
            hueBar.value=a;
            square.style.setProperty('--tone',hsv(a,1,1));
            return;
          }
        }
        const l=c/100, bright=l+b/100*Math.min(l,1-l);
        choose(formatHexAlpha(mode==='RGB'?'#'+[a,b,c].map(byte).join(''):hsv(a,bright?2*(1-l/bright):0,bright),alpha));
      }
    }}));
  fields.append(select('Colour format',['HEX','RGB','HSL'],mode,m=>{state.mode=m;state.redraw();}),...inputs,chip,saved);
  root.append(square,hueBar,fields);
  if (!opaque) root.append(control('Opacity',alpha*100,0,100,n=>alpha=n/100,'%'));
  function refresh() {
    marker.style.left=s*100+'%';marker.style.top=(1-v)*100+'%';
    square.style.setProperty('--tone',hsv(hue,1,1));
    const c=channels(hex),values=mode==='HEX'?[hex.toUpperCase()]:mode==='RGB'?rgba(hex):[hue,c.saturation*100,c.l*100];
    inputs.forEach((input,i)=>input.value=mode==='HEX'?values[i]:Math.round(values[i]));
    chip.style.background=hex;chip.style.color=c.l>.6?'black':'white';
    saved.textContent=palette('saved').includes(current())?'★':'☆';
    if (g) {
      ramp.style.background=swatch(g);
      markers.forEach((m,i)=>{m.style.left=g.stops[i].at*100+'%';m.style.backgroundColor=g.stops[i].color;});
    }
  }
  refresh();
  for (const [label,colors] of [['Saved',palette('saved')],['Recent',palette('recent')],['Photo palette',photos],['Design',design],['Defaults',defaults]]) {
    if (colors.length) root.append(title(label),h('div',{class:'ps-swatches'},[...new Set(colors)].slice(0,48).map(c=>
      button('',()=>choose(c),{title:c,'aria-label':label+' '+c,style:'background:'+c}))));
  }
  return root;
}
