import test from 'node:test';import assert from 'node:assert/strict';import {normalizePanelPreferences,updatePanelPreference,panelWidth,terminalHeight} from './panel-preferences.mjs';
test('panel sizes are independent, validated and safely normalized from old profiles',()=>{
 assert.deepEqual(normalizePanelPreferences(null),{version:1,widths:{},terminals:{}});let prefs=updatePanelPreference(null,{kind:'panel',key:'margin',size:760});prefs=updatePanelPreference(prefs,{kind:'panel',key:'office',size:680});prefs=updatePanelPreference(prefs,{kind:'terminal',key:'powershell',size:260});prefs=updatePanelPreference(prefs,{kind:'terminal',key:'cmd',size:180});assert.equal(prefs.widths.margin,760);assert.equal(prefs.widths.office,680);assert.deepEqual(prefs.terminals,{shared:180});
 for(const change of [{kind:'panel',key:'__proto__',size:500},{kind:'panel',key:'context',size:-1},{kind:'terminal',key:'cmd',size:1e9},{kind:'panel',key:'margin',size:400.5},{kind:'other',key:'margin',size:400}])assert.throws(()=>updatePanelPreference(prefs,change),/Invalid/);
 assert.equal(updatePanelPreference(prefs,{kind:'panel',key:'margin',size:null}).widths.margin,undefined);assert.equal(prefs.widths.margin,760);assert.deepEqual(normalizePanelPreferences({widths:{context:400,margin:'600',unknown:500},terminals:{cmd:200}}).widths,{details:400});
});
test('a smaller window clamps the displayed width without modifying the saved preference',()=>{
 const preferred=850;assert.equal(panelWidth(preferred,{total:930,sidebar:215}).size,395);assert.equal(panelWidth(preferred,{total:1440,sidebar:215}).size,850);assert.equal(panelWidth(10,{total:1440,sidebar:215}).size,240);assert.equal(terminalHeight(500,{height:810,reserved:400}).size,340);assert.equal(terminalHeight(10,{height:810}).size,147);
});
test('PowerShell, CMD and WSL share a height and legacy sizes migrate in order',()=>{
 let prefs=normalizePanelPreferences({terminals:{powershell:210,cmd:250,wsl:300}});
 assert.deepEqual(prefs.terminals,{shared:210});
 assert.deepEqual(normalizePanelPreferences({terminals:{wsl:300}}).terminals,{shared:300});
 prefs=updatePanelPreference(prefs,{kind:'terminal',key:'wsl',size:320});
 assert.deepEqual(prefs.terminals,{shared:320});
 assert.deepEqual(updatePanelPreference(prefs,{kind:'terminal',key:'cmd',size:null}).terminals,{});
});
test('Details tabs share one width and reset without changing other panels',()=>{
 let prefs=normalizePanelPreferences({widths:{context:400,skills:600,browser:800,memory:320},terminals:{wsl:300}});
 assert.deepEqual(prefs.widths,{details:400,browser:800});
 for(const key of ['context','preview','activity','commands','git','skills','memory']){prefs=updatePanelPreference(prefs,{kind:'panel',key,size:540});assert.equal(prefs.widths.details,540);assert.equal(prefs.widths[key],undefined);}
 const reset=updatePanelPreference(prefs,{kind:'panel',key:'skills',size:null});assert.deepEqual(reset.widths,{browser:800});assert.equal(reset.terminals.shared,300);
 assert.equal(normalizePanelPreferences({widths:{details:700,context:400}}).widths.details,700);
 assert.equal(normalizePanelPreferences({widths:{context:-1,skills:600}}).widths.details,600);
 assert.equal(normalizePanelPreferences({widths:{memory:520}}).widths.details,520);
});
