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
  if (isIP(ip)===4) return ip;
  if (isIP(ip)!==6) return "unknown";
  const canonical=new URL("http://["+ip+"]").hostname.slice(1,-1);
  if (canonical.startsWith("::ffff:")) {
    const n=parseInt(canonical.split(":")[2],16)*65536+parseInt(canonical.split(":")[3],16);
    return [24,16,8,0].map(bits=>(n>>>bits)&255).join(".");
  }
  const [a,b]=canonical.split("::");
  const head=a ? a.split(":") : [],tail=b ? b.split(":") : [];
  return [...head,...Array(8-head.length-tail.length).fill("0"),...tail].slice(0,4).join(":");
}

// A single atomic admission across deployments. Reserve before inference, then
// settle using actual usage. Keep the reservation if the outcome is unknown.
const script=`
local now,expiry,amount,limit,seed=tonumber(ARGV[1]),tonumber(ARGV[2]),tonumber(ARGV[3]),tonumber(ARGV[4]),tonumber(ARGV[5])
local key=KEYS[1]
if redis.call("EXISTS",key)==0 then
  if ARGV[6]=="settle" then return 0 end
  redis.call("HSET",key,"since",now,"spent",seed)
  redis.call("PEXPIREAT",key,expiry+60000)
end
local spent=tonumber(redis.call("HGET",key,"spent"))
local function count(i) return tonumber(redis.call("GET",KEYS[i]) or 0) end
if ARGV[6]=="settle" then
  redis.call("HINCRBY",key,"spent",amount)
  if redis.call("EXISTS",KEYS[7])==1 then redis.call("INCRBY",KEYS[7],amount) end
  return 0
end
if ARGV[6]=="status" then
  return {spent,redis.call("HGET",key,"since"),count(2),redis.call("PTTL",KEYS[2])}
end
if spent+amount>limit then return expiry-now end
if count(7)+amount>2000000000 then return math.max(1,redis.call("PTTL",KEYS[7])) end
local caps={30,4,8,18,40}
local periods={60000,60000,600000,expiry-now,600000}
for i,cap in ipairs(caps) do
  if count(i+1)>=cap then return math.max(1,redis.call("PTTL",KEYS[i+1])) end
end
for i,ttl in ipairs(periods) do
  if redis.call("INCR",KEYS[i+1])==1 then redis.call("PEXPIRE",KEYS[i+1],ttl) end
end
redis.call("HINCRBY",key,"spent",amount)
redis.call("INCRBY",KEYS[7],amount)
redis.call("PEXPIREAT",KEYS[7],tonumber(ARGV[7]))
return 0`;

export function quota(env) {
  const client=env.QUOTA_URL ? createClient({...(env.QUOTA_URL.startsWith("unix:")?{}:{url:env.QUOTA_URL}),disableOfflineQueue:true,
    commandsQueueMaxLength:100,socket:{...(env.QUOTA_URL.startsWith("unix:")?{path:env.QUOTA_URL.slice(5)}:{}),connectTimeout:2000,reconnectStrategy:()=>1000}}) : null;
  if (client) {
    client.on("error",()=>{});
    client.connect().catch(()=>{});
  }
  // Development without a store. Render must never silently use process memory.
  let local;
  async function run(mode,now,hash="",amount=0) {
    const day=Math.floor(now/DAY),hour=Math.floor(now/3600000),expiry=(day+1)*DAY;
    const prefix="rs:q:"+day+":";
    if (!client) {
      if (env.RENDER==="true") throw Error("Quota store missing");
      if (mode==="settle" && local?.day!==day) return;
      if (local?.day!==day) local={day,since:now,spent:0,calls:0,reset:now+60000};
      if (now>=local.reset) { local.reset=now+60000; local.calls=0; }
      if (mode==="status") return [local.spent,local.since,local.calls,local.reset-now];
      if (mode==="reserve") {
        if (local.spent+amount>LIMIT*MICRO) return expiry-now;
        if (local.calls>=30) return local.reset-now;
        local.calls++;
      }
      local.spent+=amount;
      return 0;
    }
    const seed=env.QUOTA_INITIAL_DAY===String(day) ? Math.min(LIMIT,Math.max(0,Number(env.QUOTA_INITIAL_SPENT)||0))*MICRO : 0;
    if (!client.isReady) throw Error("Quota store unavailable");
    const keys=["daily","minute","burst:"+hash,"short:"+hash,"user:"+hash,"global","hour:"+hour].map(k=>prefix+k);
    return client.withCommandOptions({timeout:2000}).eval(script,{keys,arguments:[now,expiry,amount,LIMIT*MICRO,seed,mode,(hour+1)*3600000+60000].map(String)});
  }
  return {
    close(){ if (client?.isOpen) client.destroy(); },
    async reserve(ip,id,bytes) {
      const now=Date.now(),day=Math.floor(now/DAY);
      const hash=createHmac("sha256",env.FREE_CF_TOKEN).update("rs:quota:"+day+":"+network(ip)).digest("hex").slice(0,32);
      const held=cost(id,bytes+512,2100);
      const wait=await run("reserve",now,hash,held);
      if (wait) return {retry:Math.ceil(wait/1000)};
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
        return {requests:30-calls,resetAt:now+(ttl>0?ttl:60000),limit:LIMIT,estimate:Math.max(0,Math.floor(LIMIT-spent/MICRO)),since:Number(since)};
      } catch { return {requests:0,limit:LIMIT,estimate:null,unavailable:true}; }
    }
  };
}
