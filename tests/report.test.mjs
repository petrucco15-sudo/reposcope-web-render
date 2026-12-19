import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
const store=new Map();
class Elem {
  constructor(tag) { this.tag=tag; this.listeners={};this.style={setProperty(){}};this.dataset={}; this.nodes=[]; this.maxLength=300; }
  set id(id){store.set(id,this)}
  setAttribute(name,value){this[name]=value}
  querySelector(name){return this[name] ??= new Elem(name)}
  querySelectorAll(){return []}
  append(...nodes){this.nodes.push(...nodes)}
  add(el){this.nodes.push(el)}
  replaceChildren(...nodes){this.nodes=nodes}
  addEventListener(type, cb){this.listeners[type]=cb}
  before(){}
  after(){}
  replaceWith(){}
  insertRow(){const n=new Elem('tr');this.append(n);return n}
  insertCell(){const n=new Elem('td');this.append(n);return n}
  showModal(){this.open=true}
  close(){this.open=false;this.listeners.close?.()}
  focus(){}
  contains(){return false}
  scrollIntoView(){}
  click(){this.listeners.click?.()}
}
for (const [,id] of readFileSync('public/analyzer.html','utf-8').matchAll(/id="([^"]+)"/g)) new Elem('div').id=id;
const get=id=>store.get(id);
global.document={createElement:t=>new Elem(t),getElementById:get,querySelectorAll:()=>[]}
global.localStorage={getItem(){return JSON.stringify([null, {
  name:"broken/item", checkedAt:"2026-01-01", commitSha:{},
  score:{version:"web-2",coverage:100,total:92,warnings:[{}]}
}])},setItem(k,v){this[k]=v}};
global.Option=Elem;
global.location=new URL('https://localhost/?repo=a/b');
global.history={replaceState(){throw new DOMException("Local file", "SecurityError")}}
global.fetch=async (url,options)=>{
 if (url==="/api/ai")return Response.json({enabled:false});
 const name=url.split("/").slice(4,6).join("/");
 let body={full_name:name,stargazers_count:90,forks_count:32,default_branch:"main",has_issues:true,license:null};
 if(name==="slow/test") await new Promise(r=>setTimeout(r,700));
 if(url.includes("commits?"))body=[{sha:'abcd012345',commit:{author:{date:new Date().toISOString()}}}];
 if(url.includes("/search"))body={incomplete_results:false,total_count:20};
 if(url.includes("/git/"))body={tree:[{type:"blob",path:"tests/test_hello.py"}]};
 if(url.includes("/actions"))body={workflow_runs:[{id:12,status:"completed",conclusion:"failure"}]};
 if(url.includes("/readme"))body={encoding:"base64",content:name==="a/b"?btoa("Built with Claude Code"):"QUJD"};
 if(url.includes("/languages"))body={Python:20};
 if(url.includes("/contributors?"))body=[];
 if(url.includes("/releases?"))body=[{tag_name:"v1",published_at:"2026-01-15T12:00:00Z"}];
 return Response.json(body);
};
await import('../public/app.mjs');
await wait(100);
assert.equal(get('repo-title').textContent,'a/b');
assert.match(get('status').textContent,/Готово/);
assert.equal(get('ai-mention').hidden,false);
assert.match(get('ai-source').textContent,/Claude/);
const slider = get('live-chart').querySelector('input');
assert.match(slider['aria-valuetext'], /· 1$/);
slider.value = 0;
slider.oninput();
assert.match(slider['aria-valuetext'], /· 0$/);
assert.match(get('live-chart').querySelector('.line').d, /^M0 /);
assert.equal(get('live-chart').querySelector('h3').nodes[1].textContent, '1');
assert.match(get('score-caption').textContent, /100%/);
assert.match(get('checks').nodes[0].textContent,/ошибки/);
function submit(repo){get('repository').value=repo;get('lookup').listeners.submit({preventDefault(){}})}
get('access-code').value='session-only-test';
submit('slow/test'); submit('vitejs/vite');
assert.equal(get('access-code').value, '');
assert.equal(localStorage['reposcope.history.web2'].includes('session-only-test'),false);
await wait(1000);
assert.equal(get('repo-title').textContent,'vitejs/vite');
assert.equal(get('history').nodes[4].nodes[0].nodes.length,3);
const saved = JSON.parse(localStorage['reposcope.history.web2']);
assert.equal(saved.length,2);
assert.equal(get('ai-mention').hidden,true);
assert.equal(get('ai-source').textContent,'');
assert.match(saved[1].aiMentions[0],/Claude/);
assert.equal(saved[0].lastRelease,"2026-01-15T12:00:00Z");
const comparison = get('history').nodes[4].nodes;
for (const [label, expected] of [['Звёзды','90'], ['Успешные проверки','0 из 1'], ['Последний релиз',new Intl.DateTimeFormat("ru",{dateStyle:"medium"}).format(Date.parse(saved[0].lastRelease))]]) {
  assert.equal(comparison.find(row=>row.nodes[0].textContent===label).nodes[1].textContent,expected);
}
submit('slow/test');get('cancel-analysis').click();await wait(900);
assert.equal(get('status').textContent,'Анализ отменён.');
const fixture = global.fetch;
global.fetch = async (url, opts) => {
  if (url !== "/api/ai") return fixture(url,opts);
  if (opts.method === "POST") return Response.json({answer:"Проверено",usage:123,debug:"internal"});
  return Response.json({enabled:true,models:[{id:"flash",label:"GLM",provider:"Cloudflare",code:false}]});
};
submit('a/b');
await wait(100);
get('ai-model').value='flash';
get('ai-open').click();
assert.equal(get('ai-panel').open,true);
get('ai-close').click();
assert.equal(get('ai-panel').open,false);
const ask = () => get('ai-form').listeners.submit({preventDefault(){}});
await ask();
assert.equal(get('ai-answer').nodes[0].nodes[0],'Проверено');
assert.equal(get('ai-status').textContent,'');
get('ai-model').listeners.change();
assert.equal(get('ai-answer').textContent,'');
await ask();
get('question').listeners.input();
assert.equal(get('ai-answer').hidden,true);
assert.equal(get('ai-answer').textContent,'');
console.log("report tests pass");
const sent=[];
let reads=0;
global.fetch=async (url,opts)=>{
  if(url==="/api/ai"){
    if(opts.method==="POST"){
      sent.push(JSON.parse(opts.body));
      return Response.json({answer:"## Ответ "+sent.length});
    }
    return Response.json({enabled:true,models:[{id:"gemma",label:"Gemma",provider:"Cloudflare",code:true}]});
  }
  if(url.includes("/git/trees/")) return Response.json({tree:[{type:"blob",size:20,path:"app.js",sha:"b".repeat(40)}]});
  if(url.includes("/git/blobs/")){
    reads++;
    return Response.json({encoding:"base64",content:btoa("const rate=1;")});
  }
  if(url.endsWith("/repos/chat/demo"))return Response.json({full_name:"chat/demo",private:false,visibility:"public",default_branch:"main"});
  return fixture(url,opts);
};
submit("chat/demo");
await wait(100);
get("chat-open").click();
assert.equal(get("chat-panel").hidden,false);
get("chat-model").value="gemma";
for(let n=0;n<5;n++){
  get("chat-question").value="Вопрос "+n;
  await get("chat-form").listeners.submit({preventDefault(){}});
}
assert.equal(sent.length,5);
assert.equal(reads,1);
assert.equal(sent[0].context.snippets[0].text,"const rate=1;");
assert.equal(sent[0].context.conversation,undefined);
assert.equal(sent[4].context.conversation.length,3);
assert.equal(sent[4].context.conversation[0].question,"Вопрос 1");
assert.equal(get("chat-log").nodes.length,10);
get("chat-close").click();
assert.equal(get("chat-panel").hidden,true);
get("chat-open").click();
assert.equal(get("chat-log").nodes.length,10);
get("chat-model").listeners.change();
assert.equal(get("chat-log").nodes.length,0);
get("private-mode").checked=true;
get("private-mode").listeners.change();
assert.equal(get("chat-panel").hidden,true);
assert.equal(get("chat-dock").hidden,true);
