import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeDockLayout,dockGeometry} from './advanced-layout.mjs';
import {panelHostAction,panelTheme,panelControlTarget} from './app-panel-controls.mjs';
test('dock preferences default off and reject unknown panels, regions and invalid sizes',()=>{
  assert.deepEqual(normalizeDockLayout(),{enabled:false,placements:{},sizes:{}});
  assert.deepEqual(normalizeDockLayout({enabled:'yes',placements:{chat:'left',browser:'bottom',terminal:'invalid',unknown:'top'},sizes:{left:24,right:90,top:NaN,bottom:30}}),{enabled:false,placements:{chat:'left',browser:'bottom'},sizes:{left:24,bottom:30}});
});
test('valid customization survives normalization',()=>{
  const state={enabled:true,placements:{chat:'right',terminal:'top',margin:'left',pdf:'bottom'},sizes:{left:20,right:30,top:15,bottom:40}};
  assert.deepEqual(normalizeDockLayout(state),state);
});
test('adjacent app regions without a center share one movable divider',()=>{
  for(const size of [20,50,75]){
    const layout=dockGeometry(['top','left','right','bottom'],{left:size});
    const vertical=layout.dividers.filter(d=>d.axis==='x');
    assert.equal(vertical.length,1);assert.equal(vertical[0].region,'left');assert.equal(vertical[0].max,85);
    assert.equal(layout.columns,`${size}% 0px minmax(0,1fr)`);
  }
});
test('stacked panels without a middle share one horizontal divider',()=>{
  const layout=dockGeometry(['top','bottom'],{bottom:65});
  assert.deepEqual(layout.dividers,[{region:'bottom',axis:'y',sign:-1,max:85}]);
  assert.equal(layout.rows,'minmax(0,1fr) 0px 65%');
  assert.equal(dockGeometry(['top']).dividers.length,0);
});
test('outer panels leave room for the middle and only occupied boundaries get dividers',()=>{
  const layout=dockGeometry(['left','center','right','top','bottom'],{left:80,right:80,top:70,bottom:70});
  assert.equal(layout.values.left+layout.values.right,85);assert.equal(layout.values.top+layout.values.bottom,85);
  assert.equal(layout.dividers.length,4);
  for(const region of ['left','right','top','bottom'])assert.equal(dockGeometry([region]).dividers.length,0);
  const extreme=dockGeometry(['left','center','right'],{left:15,right:85});
  assert.ok(extreme.values.left>=15);assert.ok(extreme.values.right>=15);
  assert.ok(extreme.dividers.every(divider=>divider.max>=15));
});
test('large two-panel splits persist across normalization',()=>{
  assert.equal(normalizeDockLayout({sizes:{left:75,bottom:65}}).sizes.left,75);
});
test('original app controls select their own app before closing or minimizing',()=>{
  for(const panel of ['margin','pdf','photoshoot','video','word','ebooks'])for(const action of ['close','minimize']){
    const calls=[],doc={querySelector:()=>({classList:{contains:()=>true}}),getElementById:id=>({click:()=>calls.push(id)})};
    panelHostAction(panel,action,name=>calls.push(name),{doc});
    assert.deepEqual(calls,[panel,action==='close'?'close-dock':'minimize-dock']);
  }
});
test('advanced mode refuses legacy expand and standard mode retains it',()=>{
  for(const advanced of [true,false]){
    const calls=[],main={classList:{contains:()=>advanced}},doc={querySelector:()=>main,getElementById:id=>({click:()=>calls.push(id)})};
    panelHostAction('photoshoot','expand',panel=>calls.push(panel),{doc});
    assert.deepEqual(calls,advanced?[]:['photoshoot','expand-panel']);
    assert.equal(panelTheme('original css',main).includes('display:none!important'),advanced);
  }
});
test('tab-bar controls can only invoke original controls in named builtin frames',()=>{
  assert.deepEqual(panelControlTarget('margin','close'),{url:'nebula-margin://app/',id:'margin-close'});
  assert.deepEqual(panelControlTarget('word','minimize'),{url:'nebula-word://app/',id:'mw-minimize'});
  for(const [panel,action]of [['__proto__','close'],['browser','close'],['margin','expand'],['margin','anything']])assert.throws(()=>panelControlTarget(panel,action),/Invalid app panel control/);
});
