import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {once} from "node:events";
import {quota} from "../server/quota.mjs";

const env={FREE_CF_TOKEN:"fixture-only"};
test("unknown usage keeps the reservation, UTC midnight starts a fresh budget",async t=>{
  let now=Date.UTC(2026,1,1,23,59,59);
  t.mock.method(Date,"now",()=>now);
  const pool=quota(env);
  const ticket=await pool.reserve("127.0.0.1","flash",5000);
  await ticket.record({});
  assert.ok((await pool.status()).estimate<10000);
  now+=2000;
  assert.equal((await pool.status()).estimate,10000);
  await ticket.record({prompt_tokens:800,completion_tokens:10});
  assert.equal((await pool.status()).estimate,10000);
});
test("reserve before concurrent calls and skip duplicate settlement",async()=>{
  const pool=quota(env);
  const ticket=await pool.reserve("127.0.0.1","gemma",1200);
  const usage={prompt_tokens:1000,completion_tokens:100};
  await ticket.record(usage);
  await ticket.record(usage);
  assert.equal((await pool.status()).estimate,9988);
  assert.ok((await pool.reserve("127.0.0.1","flash",2000000)).retry);
});
test("Valkey shares limits across restarts, atomically rejects bursts and rotating IPv6 addresses",
  {skip:!process.env.VALKEY_SERVER},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"rs-test-"));
    const socket=join(dir,"test.sock");
    const child=spawn(process.env.VALKEY_SERVER,["--port","0","--unixsocket",socket,"--save","","--dir",dir]);
    t.after(async()=>{ if (child.exitCode===null) {const exit=once(child,"exit");child.kill();await exit;} await rm(dir,{recursive:true,force:true}); });
    const create=async()=>{
      const pool=quota({...env,QUOTA_URL:"unix:"+socket});
      t.after(()=>pool.close());
      for(let i=0;i<60;i++){
        if (!(await pool.status()).unavailable) return pool;
        await delay(50);
      }
      assert.fail("Valkey not ready");
    };
    const a=await create(),b=await create();
    const results=await Promise.all(Array.from({length:12},(_,i)=>(i%2?a:b).reserve("2001:db8:0:1::"+i,"gemma",500)));
    const admitted=results.filter(x=>!x.retry);
    assert.equal(admitted.length,4);
    for(const ticket of admitted) await ticket.record({prompt_tokens:1000,completion_tokens:100});
    const before=await a.status();
    assert.equal(before.estimate,9952);
    a.close();b.close();
    const c=await create();
    assert.equal((await c.status()).estimate,before.estimate);
    assert.equal((await c.status()).since,before.since);
    assert.ok((await c.reserve("2001:db8:0:1::a","flash",100)).retry);
    const burst=await Promise.all(Array.from({length:35},(_,i)=>c.reserve("192.0.2."+i,"flash",100)));
    const allowed=burst.filter(x=>!x.retry);
    assert.equal(allowed.length,24);
    assert.equal((await c.status()).requests,2);
    for(const ticket of allowed) await ticket.record({prompt_tokens:100,completion_tokens:10});
    assert.ok(!(await c.reserve("192.0.2.90","flash",100)).retry);
    assert.ok(!(await c.reserve("192.0.2.91","flash",100)).retry);
    assert.ok((await c.reserve("192.0.2.92","flash",100)).retry);
    assert.equal((await c.status()).requests,0);
  });
