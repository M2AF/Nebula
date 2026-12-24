import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from './native/margin-photoshoot/js/model.js';
import {axis,gradient,moveHandle,presets,kinds,validGradient,paint} from './native/margin-photoshoot/js/paint/gradient.js';
import {channels,hsv} from './native/margin-photoshoot/js/paint/panel.js';
import {packProject,unpackProject} from './native/margin-photoshoot/js/project.js';

test('paint geometry and untrusted gradient fallback',()=>{
  for (const kind of kinds) {
    const g=gradient(presets.Chrome,kind);
    assert.ok(validGradient(g));
    const moved=moveHandle(moveHandle(g,'center',20,30,100,80),'end',60,55,100,80);
    const a=axis(moved,100,80);
    assert.ok(Math.abs(a.dx-40)<1e-6 && Math.abs(a.dy-25)<1e-6);
    for (const bad of [{...g,stops:[null,null]},{...g,radius:Infinity},{...g,stops:[...g.stops,{at:2,color:'red'}]}])
      assert.equal(paint(null,'#abcdef',bad,100,100),'#abcdef');
  }
});
test('colour square preserves HSV round trips',()=>{
  for (const hex of ['#000000','#ffffff','#4887f3','#fcdc00','#ef33bb','#443344']) {
    const {h,s,v}=channels(hex);
    assert.equal(hsv(h,s,v),hex);
  }
});
test('paint survives .mphoto, global recolour, lock, solid replacement and undo',()=>{
  const g=gradient(['#ffeeaa80','#001122']);
  const layer={...M.shapeLayer({width:90,height:90,x:0,y:0}),fill:g.stops[0].color,fillGradient:g};
  const doc={...M.createDocument({width:100,height:100}),layers:[layer,{...layer,id:'locked',locked:true}],background:'#ffeeaa80',backgroundGradient:g};
  const saved=unpackProject(packProject({doc})).doc;
  assert.equal(M.designColors(saved).find(c=>c.color==='#ffeeaa80').uses,3);
  const history=new M.History(saved);
  const next=history.push(M.replaceDesignColor(saved,'#ffeeaa80','#aa00ff'));
  assert.equal(next.layers[0].fillGradient.stops[0].color,'#aa00ff');
  assert.deepEqual(next.layers[1].fillGradient,g);
  assert.equal(next.backgroundGradient.stops[0].color,'#aa00ff');
  history.push(M.updateLayer(next,layer.id,{fill:'#ffffff'}));
  assert.equal(history.present.layers[0].fillGradient,undefined);
  history.undo(); history.undo();
  assert.deepEqual(history.present.layers[0].fillGradient,g);
});

import {extensions} from './native/margin-photoshoot/js/paint/extensions.js';
import {elementLayer,drawGraphic} from './native/margin-photoshoot/js/paint/vector.js';
import {PhotoshootHost} from './photoshoot-host.mjs';

test('vector adapter passes opaque geometry and resolves edited alpha separately',()=>{
  const original=extensions.elements;
  try {
    extensions.elements={
      validateVector:spec=>spec.paths[0].fill==='#abcdef',
      drawVector:(ctx,spec,resolve)=>{ctx.result=resolve(spec.paths[0].fill,0,'fill');},
    };
    const doc=M.createDocument({width:500,height:500});
    const spec={kind:'vector',name:'Sample',viewBox:[10,20,100,50],paths:[{fill:'#abcdef',stroke:'none',d:'M10 20L90 50Z'}]};
    const layer=elementLayer(doc,spec);
    assert.equal(layer.width,200);
    assert.equal(layer.height,100);
    const next=M.replaceDesignColor(M.addLayer(doc,layer),'#abcdef','#abcdef88');
    const ctx={save(){},restore(){},translate(){},scale(x,y){assert.equal(x,2);assert.equal(y,2);}};
    drawGraphic(ctx,next.layers[0]);
    assert.equal(ctx.result,'#abcdef88');
    assert.equal(spec.paths[0].fill,'#abcdef');
  } finally {extensions.elements=original;}
});
test('font relay passes family id separately and rejects other operations',async()=>{
  const host=new PhotoshootHost({});
  host.fontService=Promise.resolve({handle:(action,payload)=>[action,payload.id]});
  assert.deepEqual(await host.font({action:'font-family',payload:{id:'lobster'}}),['font-family','lobster']);
  await assert.rejects(host.font({action:'read-file'}),/Unknown font action/);
});
