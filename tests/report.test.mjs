import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
const store=new Map();
class Elem {
  constructor(tag) { this.tag=tag; this.listeners={};this.style={setProperty(){}};this.dataset={}; this.nodes=[]; this.maxLength=300; }
  set id(id){store.set(id,this)}
  setAttribute(){}
  append(...nodes){this.nodes.push(...nodes)}
  add(el){this.nodes.push(el)}
  replaceChildren(...nodes){this.nodes=nodes}
  addEventListener(type, cb){this.listeners[type]=cb}
  before(){}
  after(){}
  replaceWith(){}
  insertRow(){const n=new Elem('tr');this.append(n);return n}
  insertCell(){const n=new Elem('td');this.append(n);return n}
  scrollIntoView(){}
  click(){this.listeners.click?.()}
}
for (const [,id] of readFileSync('public/index.html','utf-8').matchAll(/id="([^"]+)"/g)) new Elem('div').id=id;
const get=id=>store.get(id);
global.document={createElement:t=>new Elem(t),getElementById:get,querySelectorAll:()=>[]}
global.localStorage={getItem(){},setItem(k,v){this[k]=v}};
global.Option=Elem;
global.location=new URL('https://localhost/?repo=a/b');
global.history={replaceState(){}}
global.fetch=async (url,options)=>{
 if (url==="/api/ai")return Response.json({enabled:false});
 const name=url.split("/").slice(4,6).join("/");
 let body={full_name:name,stargazers_count:90,forks_count:32,default_branch:"main",has_issues:true,license:null};
 if(name==="slow/test") await new Promise(r=>setTimeout(r,700));
 if(url.includes("commits?"))body=[{sha:'abcd012345',commit:{author:{date:new Date().toISOString()}}}];
 if(url.includes("/search"))body={incomplete_results:false,total_count:20};
 if(url.includes("/git/"))body={tree:[{type:"blob",path:"tests/test_hello.py"}]};
 if(url.includes("/actions"))body={workflow_runs:[{id:12,status:"completed",conclusion:"failure"}]};
 if(url.includes("/readme"))body={encoding:"base64",content:"QUJD"};
 if(url.includes("/languages"))body={Python:20};
 if(url.includes("/contributors?"))body=[];
 if(url.includes("/releases?"))body=[];
 return Response.json(body);
};
await import('../public/app.mjs');
await wait(100);
assert.equal(get('repo-title').textContent,'a/b');
assert.match(get('score-caption').textContent, /100%/);
assert.match(get('checks').nodes[0].textContent,/ошибки/);
function submit(repo){get('repository').value=repo;get('lookup').listeners.submit({preventDefault(){}})}
submit('slow/test'); submit('vitejs/vite');
await wait(1000);
assert.equal(get('repo-title').textContent,'vitejs/vite');
assert.equal(get('history').nodes[4].nodes[0].nodes.length,3);
assert.equal(JSON.parse(localStorage['reposcope.history.web2']).length,2);
submit('slow/test');get('cancel-analysis').click();await wait(900);
assert.equal(get('status').textContent,'Анализ отменён.');
console.log("report tests pass")
