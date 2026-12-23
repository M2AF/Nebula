// Semantic block anchors keep source and preview near the same passage in either direction.
(()=>{
 const control=document.createElement('label');control.className='margin-scroll-control';const check=document.createElement('input');check.type='checkbox';check.checked=true;control.append(check,document.createTextNode('Sync scroll'));document.querySelector('.toolbar .hint').before(control);
 const mirror=document.createElement('div');mirror.setAttribute('aria-hidden','true');Object.assign(mirror.style,{position:'fixed',left:'-100000px',top:'0',visibility:'hidden',pointerEvents:'none',margin:'0',border:'0',height:'auto',maxHeight:'none',whiteSpace:'pre-wrap',overflowWrap:'break-word',boxSizing:'border-box'});document.body.append(mirror);
 let points=[],scheduled=false;const expected=new WeakMap();
 const schedule=()=>{if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;rebuild();});};
 function rebuild(){
  const style=getComputedStyle(editor);for(const key of ['font','fontSize','fontFamily','fontWeight','fontStyle','lineHeight','letterSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','tabSize','textIndent'])mirror.style[key]=style[key];mirror.style.width=editor.clientWidth+'px';mirror.replaceChildren();
  const tokens=marked.lexer(editor.value,{gfm:true}),blocks=[];let offset=0;
  for(const token of tokens){if(token.type!=='space'&&token.type!=='def')blocks.push({offset,token});offset+=(token.raw||'').length;}
  const children=[...preview.children],markers=[];let cursor=0,index=0;
  for(const block of blocks){const element=children[index++];if(!element)break;mirror.append(document.createTextNode(editor.value.slice(cursor,block.offset)));const marker=document.createElement('span');mirror.append(marker);markers.push({marker,element});cursor=block.offset;}
  mirror.append(document.createTextNode(editor.value.slice(cursor)));
  const a=Math.max(0,editor.scrollHeight-editor.clientHeight),b=Math.max(0,preview.scrollHeight-preview.clientHeight),top=preview.getBoundingClientRect().top;
  points=[{a:0,b:0}];for(const {marker,element}of markers){const point={a:Math.min(a,marker.offsetTop),b:Math.min(b,element.getBoundingClientRect().top-top+preview.scrollTop)};const last=points.at(-1);if(point.a>last.a&&point.b>last.b)points.push(point);}
  const last=points.at(-1);if(a>last.a&&b>last.b)points.push({a,b});
 }
 function synchronize(source,target,key,other){
  const value=source.scrollTop,ignored=expected.get(source);expected.delete(source);if(ignored!==undefined&&Math.abs(value-ignored)<2)return;if(!check.checked||points.length<2)return;
  let lower=points[0],upper=points.at(-1);for(let i=1;i<points.length;i++)if(points[i][key]>=value){lower=points[i-1];upper=points[i];break;}
  const fraction=Math.max(0,Math.min(1,(value-lower[key])/Math.max(1,upper[key]-lower[key])));target.scrollTop=lower[other]+fraction*(upper[other]-lower[other]);expected.set(target,target.scrollTop);
 }
 editor.addEventListener('scroll',()=>synchronize(editor,preview,'a','b'),{passive:true});preview.addEventListener('scroll',()=>synchronize(preview,editor,'b','a'),{passive:true});
 const original=render;render=function(){original();schedule();};editor.addEventListener('input',schedule);new ResizeObserver(schedule).observe(editor);new ResizeObserver(schedule).observe(preview);preview.addEventListener('load',schedule,true);check.addEventListener('change',()=>{schedule();if(check.checked)requestAnimationFrame(()=>synchronize(editor,preview,'a','b'));});schedule();
})();
