import {createHmac} from "node:crypto";
import {isIP} from "node:net";
import {createClient} from "@redis/client";

const DAY=86400000;
const MICRO=1000000;
const LIMIT=10000;
function cost(id,input,output) {
  const [a,b]=id==="gemma" ? [9091,27273] : [5500,36400];
  return input*a+output*b;
}

// No raw addresses, prompts, session identifiers or credentials in the store.
function network(ip) {
  if (typeof ip !== "string") return "unknown";
  if (isIP(ip)===4) return ip;
  if (isIP(ip)!==6) return "unknown";
  const canonical=new URL("http://["+ip+"]").hostname.slice(1,-1);
  const p=canonical.split(":");
  if (p.length===5 && p[0]==="" && p[1]==="" && p[2]==="ffff") {
    const n=parseInt(p[3],16)*65536+parseInt(p[4],16);
    return [24,16,8,0].map(bits=>(n>>>bits)&255).join(".");
  }
  if (p.length===4 && p[0]==="" && p[1]==="" && p[2]==="ffff" && isIP(p[3])===4) return p[3];
  const [a,b]=canonical.split("::");
  const head=a ? a.split(":") : [],tail=b ? b.split(":") : [];
  return [...head,...Array(8-head.length-tail.length).fill("0"),...tail].slice(0,4).join(":");
}

// A single atomic admission across deployments. Reserve before inference, then
// settle using actual usage. Keep the reservation if the outcome is unknown.
const script=`
local now,expiry,amount,limit,seed=tonumber(ARGV[1]),tonumber(ARGV[2]),tonumber(ARGV[3]),tonumber(ARGV[4]),tonumber(ARGV[5])
local key=KEYS[1]
local function count(i) return tonumber(redis.call("GET",KEYS[i]) or 0) end
if redis.call("EXISTS",key)==0 then
  if ARGV[6]=="settle" then return 0 end
  if ARGV[6]=="status" then
    return {math.max(0,seed),now,count(2),redis.call("PTTL",KEYS[2])}
  end
  redis.call("HSET",key,"since",now,"spent",math.max(0,seed))
  redis.call("PEXPIREAT",key,expiry+60000)
end
local spent=math.max(0,tonumber(redis.call("HGET",key,"spent") or 0))
if ARGV[6]=="settle" then
  redis.call("HSET",key,"spent",math.max(0,spent+amount))
  if redis.call("EXISTS",KEYS[7])==1 then
    redis.call("SET",KEYS[7],math.max(0,count(7)+amount),"KEEPTTL")
  end
  return 0
end
if ARGV[6]=="status" then
  return {spent,redis.call("HGET",key,"since"),count(2),redis.call("PTTL",KEYS[2])}
end
if spent+amount>limit then return {math.max(1,expiry-now),"daily"} end
if count(7)+amount>2000000000 then
  local pttl=redis.call("PTTL",KEYS[7])
  if pttl<0 then pttl=math.max(1000,tonumber(ARGV[7])-now-60000) end
  return {math.max(1,pttl),"hour"}
end
local caps={30,4,8,18,40}
local reasons={"minute","burst","short","user","global"}
local periods={60000,60000,600000,expiry-now,600000}
for i,cap in ipairs(caps) do
  if count(i+1)>=cap then
    local pttl=redis.call("PTTL",KEYS[i+1])
    if pttl<0 then pttl=math.max(1000,periods[i]) end
    return {math.max(1,pttl),reasons[i]}
  end
end
for i,ttl in ipairs(periods) do
  if redis.call("INCR",KEYS[i+1])==1 then redis.call("PEXPIRE",KEYS[i+1],ttl) end
end
redis.call("HSET",key,"spent",math.max(0,spent+amount))
redis.call("INCRBY",KEYS[7],amount)
redis.call("PEXPIREAT",KEYS[7],tonumber(ARGV[7]))
return 0`;

export function quota(env) {
  const client=env.QUOTA_URL ? createClient({...(env.QUOTA_URL.startsWith("unix:")?{}:{url:env.QUOTA_URL}),disableOfflineQueue:true,
    commandsQueueMaxLength:100,socket:{...(env.QUOTA_URL.startsWith("unix:")?{path:env.QUOTA_URL.slice(5)}:{}),connectTimeout:2000,reconnectStrategy:n=>Math.min(1000+n*500,15000)}}) : null;
  if (client) {
    client.on("error",()=>{});
    client.connect().catch(()=>{});
  }
  // Development without a store. Render must never silently use process memory.
  let local;
  async function run(mode,now,hash="",amount=0) {
    const day=Math.floor(now/DAY),hour=Math.floor(now/3600000),expiry=(day+1)*DAY;
    const prefix="rs:q:"+day+":";
    const seed=env.QUOTA_INITIAL_DAY===String(day) ? Math.min(LIMIT,Math.max(0,Number(env.QUOTA_INITIAL_SPENT)||0))*MICRO : 0;
    if (!client) {
      if (env.RENDER==="true") throw Error("Quota store missing");
      if (mode==="settle" && local?.day!==day) return 0;
      if (mode==="status" && local?.day!==day) return [seed,now,0,60000];
      if (local?.day!==day) local={day,since:now,spent:seed,calls:0,reset:now+60000};
      if (now>=local.reset) { local.reset=now+60000; local.calls=0; }
      if (mode==="status") return [Math.max(0,local.spent),local.since,local.calls,Math.max(1,local.reset-now)];
      if (mode==="reserve") {
        if (local.spent+amount>LIMIT*MICRO) return [Math.max(1,expiry-now),"daily"];
        if (local.calls>=30) return [Math.max(1,local.reset-now),"minute"];
        local.calls++;
      }
      local.spent=Math.max(0,local.spent+amount);
      return 0;
    }
    if (!client.isReady) throw Error("Quota store unavailable");
    const keys=["daily","minute","burst:"+hash,"short:"+hash,"user:"+hash,"global","hour:"+hour].map(k=>prefix+k);
    return client.withCommandOptions({timeout:2000}).eval(script,{keys,arguments:[now,expiry,amount,LIMIT*MICRO,seed,mode,(hour+1)*3600000+60000].map(String)});
  }
  return {
    cacheClient: client,
    close(){ if (client?.isOpen) client.destroy(); },
    async reserve(ip,id,bytes,maxOutputTokens=1350) {
      const now=Date.now(),day=Math.floor(now/DAY);
      const hash=createHmac("sha256",env.FREE_CF_TOKEN).update("rs:quota:"+day+":"+network(ip)).digest("hex").slice(0,32);
      const rawOut=maxOutputTokens==null ? 1350 : Number(maxOutputTokens);
      const outCap=Math.min(2100,Math.max(128,Number.isFinite(rawOut) ? Math.ceil(rawOut) : 1350));
      const held=cost(id,bytes+256,outCap);
      const result=await run("reserve",now,hash,held);
      const [wait,reason]=Array.isArray(result) ? [Number(result[0]),String(result[1]||"")] : [Number(result||0),""];
      if (wait>0) return {retry:Math.ceil(wait/1000),...(reason?{reason}:{})};
      let settled=false;
      return {async record(usage) {
        const {prompt_tokens:a,completion_tokens:b}=usage ?? {};
        if (settled || ![a,b].every(v=>Number.isSafeInteger(v) && v>=0 && v<1000000)) return;
        settled=true;
        await run("settle",now,hash,cost(id,a,b)-held).catch(()=>{});
      }};
    },
    async status() {
      const now=Date.now();
      try {
        const [spent,since,calls,ttl]=await run("status",now);
        const used=Math.max(0,Number(spent)||0);
        const usedCalls=Math.max(0,Number(calls)||0);
        const wait=Number(ttl);
        return {requests:Math.max(0,30-usedCalls),resetAt:now+(wait>0?wait:60000),limit:LIMIT,estimate:Math.max(0,Math.floor(LIMIT-used/MICRO)),since:Number(since)};
      } catch { return {requests:0,limit:LIMIT,estimate:null,unavailable:true}; }
    }
  };
}
