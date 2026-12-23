import {parentPort} from 'node:worker_threads';
import nspell from 'nspell';
import dictionary from 'dictionary-en';
const checker=nspell(dictionary),cache=new Map();
for(const word of ['Nebula','Gemma','Qwen','Margin','Ollama','ComfyUI','ChatGPT','GitHub','Markdown','PowerShell']){checker.add(word);checker.add(word.toLowerCase());}
const valid=word=>typeof word==='string'&&word.length>=2&&word.length<=80&&/^\p{L}+(?:['’]\p{L}+)*$/u.test(word);
function check(word){
 if(!valid(word))return {misspelled:false,suggestions:[]};
 if(cache.has(word))return cache.get(word);
 const lookup=word.replaceAll('’',"'"),misspelled=!checker.correct(lookup);
 let suggestions=[];
 if(misspelled){
  const lower=lookup.toLowerCase(),transposed=new Set();for(let i=0;i<lower.length-1;i++)transposed.add(lower.slice(0,i)+lower[i+1]+lower[i]+lower.slice(i+2));
  suggestions=checker.suggest(lookup).map((text,index)=>({text,index,score:transposed.has(text.toLowerCase())?0:1})).sort((a,b)=>a.score-b.score||a.index-b.index).map(x=>/^\p{Lu}\p{Ll}/u.test(word)?x.text[0].toUpperCase()+x.text.slice(1):x.text);
  suggestions=[...new Set(suggestions)].filter(x=>x!==word&&x.length<=120).slice(0,5);
 }
 const result={misspelled,suggestions};cache.set(word,result);if(cache.size>2000)cache.delete(cache.keys().next().value);return result;
}
parentPort.on('message',({id,words,suggest})=>{try{parentPort.postMessage({id,value:suggest?check(words[0]):words.filter(w=>valid(w)&&!checker.correct(w.replaceAll('’',"'")))});}catch(error){parentPort.postMessage({id,error:error.message});}});
