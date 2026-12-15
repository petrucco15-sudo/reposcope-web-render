import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { activeRepository } from '../extension/target.mjs';
import { parseTarget } from '../public/github.mjs';

test('GitHub subpages resolve to roots without query, fragment or private path', () => {
  for (const suffix of ['', '/tree/main', '/issues/100', '/blob/main/code.js?foo=1#L8']) {
    assert.deepEqual(activeRepository('https://github.com/x/a-b'+suffix, parseTarget), {owner:'x',repo:'a-b'});
  }
  for(const raw of [undefined, 'https://github.com/', 'https://github.com/x','https://github.com/settings/profile','https://github.com.evil.example/a/b', 'chrome://extensions']) {
    assert.equal(activeRepository(raw, parseTarget),null);
  }
});
test('popup requests GitHub only on a repository, handles missing data and retries', async t=>{
  const dir=process.env.UNPACKED_EXTENSION || await mkdtemp(join(tmpdir(),'rs-extension-'));
  if(!process.env.UNPACKED_EXTENSION) {
    t.after(()=>rm(dir,{recursive:true,force:true}));
    for(const path of ['public/github.mjs','extension/popup.mjs','extension/target.mjs','extension/manifest.json']) {
      await copyFile(path,join(dir,path.split('/')[1]));
    }
  }
  const manifest=JSON.parse(await readFile(join(dir,'manifest.json')));
  assert.deepEqual(manifest.permissions,['activeTab']);
  assert.deepEqual(manifest.host_permissions,['https://api.github.com/*']);
  const els={};
  class Element {
    style={setProperty:()=>{}}
    replaceChildren(...items){this.items=items}
    append(...items){this.items=items}
    addEventListener(_,fn){this.retry=fn}
  }
  const keys=['fetch','document','chrome'];
  const saved=keys.map(k=>globalThis[k]);
  t.after(()=>keys.forEach((k,i)=>globalThis[k]=saved[i]));
  globalThis.document={getElementById:id=>els[id]??=new Element(),createElement:()=>new Element()};
  let url='https://example.com/',calls=0,offline=true;
  globalThis.chrome={tabs:{query:async()=>[{url}]}};
  globalThis.fetch=async input=>{
    calls++;
    const path=new URL(input);
    assert.equal(path.origin,'https://api.github.com');
    if(offline)return Response.json({}, {status:404});
    const data={
      '/repos/org/demo':{full_name:'org/demo',has_issues:false,license:null},
      '/repos/org/demo/commits':[], '/repos/org/demo/contributors':[],
      '/repos/org/demo/releases':[], '/repos/org/demo/git/trees/HEAD':{tree:[]}
    }[path.pathname];
    return data?Response.json(data):Response.json({}, {status:404});
  };
  await import(pathToFileURL(join(dir,'popup.mjs')));
  assert.equal(calls,0);
  url='https://github.com/org/demo/blob/main/index.md';
  await els.retry.retry();
  assert.equal(els.retry.hidden,false);
  assert.equal(calls,1);
  offline=false;
  await els.retry.retry();
  assert.equal(els.report.hidden,false);
  assert.equal(els.details.items.length,7);
  assert.equal(els.score.textContent,'0/100');
  assert.equal(new URL(els.open.href).pathname,"/analyzer");
  assert.equal(new URL(els.open.href).searchParams.get('repo'),'org/demo');
});
