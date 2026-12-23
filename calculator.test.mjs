import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate,calculatorTool } from './calculator.mjs';
import { runAgent } from './agent.mjs';
import { isLightweightChat } from './chat-context.mjs';

test('calculator handles precedence, powers, decimals, scientific notation and common math',()=>{
  for(const [expression,expected] of [ ['17 × 23 + 19','410'],['0.1 + 0.2','0.3'],['9007199254740993 + 1','9007199254740994'],
    ['(17*23)+19','410'],['2^3^2','512'],['-2^2','-4'],['(-2)^2','4'],['2**-2','0.25'],['.5 + 1.5e2','150.5'],
    ['200*15/100','30'],['17 % 5','2'],['mean(1, 2, 6)','3'],['sum(1,2,3)','6'],['sqrt(81)+abs(-2)','11'],
    ['min(3,1,2)+max(4,8)','9'],['floor(2.9)+ceil(2.1)','5'],['round(-2.5)','-3'],['ln(1)','0'],['log10(1000)','3'],
    ['ln(e)','1'],['sqrt(2)^2','2'],['pow(9,0.5)','3'],['10 ÷ 4','2.5'],['5 − 7','-2'],['-0','0'] ]) assert.equal(calculate(expression).result,expected,expression);
  assert.equal(calculate('1/3').result,'0.'+'3'.repeat(40));
});
test('calculator rejects code, unsupported syntax, domain errors and bounded resource abuse',()=>{
  for(const expression of ['process.exit()','require("fs")','constructor(1)','1;2','1+(()=>1)()', '2[0]', '2=2','globalThis','1,000+2',
    '1/0','5%0','sqrt(-1)','ln(0)','0^0','2^1001','1e1001','1e-1001','1e1000*10','1e-1000/10','(1+2','2(3)','sum()',
    'pow(2)','min(1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33)',
    '('.repeat(40)+'1'+')'.repeat(40),'1+'.repeat(150)+'1','1'.repeat(2001)]) assert.throws(()=>calculate(expression),undefined,expression);
  assert.throws(()=>calculate(null));
});
test('both models can calculate without a folder, shell or approval, including compact CPU contexts',async()=>{
  for(const settings of [{model:'gemma4:12b'}, {model:'qwen4-quality:ud-q4_k_xl'}, {model:'qwen4:35b-a3b-q4_K_M',useCpuModel:true,numCtx:8192,cpuContext:8192}]) {
    let calls=0,approvals=0;const events=[];
    const answer=await runAgent({task:'Calculate 17 * 23 + 19.',settings,record:async event=>events.push(event),approve:async()=>{approvals++;return false;},
      infer:async(messages,tools)=>{
        if(!calls++) {assert.ok(tools.some(tool=>tool.function.name==='calculate'));return {tool_calls:[{function:{name:'calculate',arguments:{expression:'17*23+19'}}}]};}
        assert.equal(JSON.parse(messages.at(-1).content).result,'410');return {content:'410'};
      }});
    assert.equal(answer,'410');assert.equal(approvals,0);assert.equal(events.length,1);assert.equal(events[0].name,'calculate');assert.equal(events[0].result.ok,true);
  }
});
test('failed expressions return tool errors and can be corrected without shell fallback',async()=>{
  let call=0;const events=[];
  const answer=await runAgent({task:'Calculate a ratio',record:async e=>events.push(e),infer:async messages=>{
    if(call++===0)return {tool_calls:[{function:{name:'calculate',arguments:{expression:'1/0'}}}]};
    if(call===2){assert.equal(JSON.parse(messages.at(-1).content).ok,false);return {tool_calls:[{function:{name:'calculate',arguments:{expression:'1/4'}}}]};}
    return {content:'0.25'};
  }});
  assert.equal(answer,'0.25');assert.equal(events[0].result.ok,false);assert.equal(events[1].result.ok,true);
  assert.equal(calculatorTool.function.parameters.additionalProperties,false);
});
test('simple standalone math skips workspace/retrieval; code tasks and peer requests retain the normal route',()=>{
  for(const value of ['17 × 23 + 19','Calculate 0.1 + 0.2','What is (17*23)+19?'])assert.equal(isLightweightChat(value),true,value);
  for(const value of ['Calculate 17*23+19 and ask Qwen to check it','Edit app.py to calculate 17*23+19','2026-12-05','What did I calculate earlier?'])assert.equal(isLightweightChat(value),false,value);
});
