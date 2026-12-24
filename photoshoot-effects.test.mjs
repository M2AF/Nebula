import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from './native/margin-photoshoot/js/model.js';
import {stylePatch,styles} from './native/margin-photoshoot/js/text-effects/panel.js';
import {layout} from './native/margin-photoshoot/js/text-effects/layout.js';
import {packProject,unpackProject} from './native/margin-photoshoot/js/project.js';
const ctx={measureText:text=>({width:Math.max(1,text.length*40)})};
test('text styles remain editable and round trip with texture assets',()=>{
  for (const name of Object.keys(styles)) {
    const layer={...M.textLayer({text:'Margin',size:62}),...stylePatch(name),textureAsset:'image1'};
    const doc=M.addLayer(M.createDocument({width:720,height:480}),layer);
    const saved=unpackProject(packProject({doc,assets:[{id:'image1',type:'image/png',bytes:new Uint8Array([42])}]}));
    assert.deepEqual(saved.doc.layers[0].effects,layer.effects);
    assert.ok(M.usedAssets(saved.doc).has('image1'));
    assert.equal(saved.assets.get('image1').bytes[0],42);
    const next=M.updateLayer(saved.doc,layer.id,{color:'#ff3300'});
    assert.equal(next.layers[0].textureAsset,undefined);
    assert.equal(next.layers[0].colorGradient,undefined);
  }
});
test('curves keep grapheme clusters and effect bounds around the centre',()=>{
  for(const path of ['Arc','Circle','Wave']) {
    const layer={...M.textLayer({text:'e\u0301🌈abc',size:48}),effects:{path,warp:20,tracking:6,depth:10}};
    const {runs,width,height}=layout(ctx,layer);
    assert.equal(runs.length,5);
    assert.equal(runs[0].text,'e\u0301');
    assert.ok(runs.every(r=>Math.abs(r.x)<width/2 && Math.abs(r.y)<height/2));
    assert.ok(runs.some(r=>r.angle!==0));
    assert.equal(ctx.letterSpacing,'2.88px');
  }
});
test('retro style and global colour changes retain editable type',()=>{
  const layer={...M.textLayer({text:'Margin'}),...stylePatch('Retro')};
  const doc=M.addLayer(M.createDocument({width:512,height:512}),layer);
  const next=M.replaceDesignColor(doc,layer.effects.edge,'#ff0044');
  assert.equal(next.layers[0].effects.edge,'#ff0044');
  assert.equal(next.layers[0].text,'Margin');
  assert.equal(layer.effects.edge,'#ffc42e');
});

import {traceAlpha} from './native/margin-photoshoot/js/text-effects/trace.js';
test('tracing a letter keeps its interior counter and refuses empty input',()=>{
  const data=new Uint8ClampedArray(20*20*4);
  assert.throws(()=>traceAlpha(data,20,20),/No visible/);
  for(let y=0;y<20;y++) for(let x=0;x<20;x++) {
    if(x<5||x>=15||y<5||y>=15) data[(y*20+x)*4+3]=255;
  }
  const path=traceAlpha(data,20,20);
  assert.equal(path.match(/M/g).length,2);
  assert.equal(path.match(/Z/g).length,2);
});
