import {randomBytes, createHash} from "node:crypto";

const random = () => randomBytes(32).toString("base64url");
const valid = key => typeof key === "string" && /^[!-~]{8,512}$/.test(key);
const fields = new Map([
  ["Cloudflare", "CF_AI_TOKEN"], ["CLODEX", "CLODEX_FREE_API_KEY"], ["OpenRouter", "OPENROUTER_API_KEY"]
]);

// Shared across browser sessions. Never expose the credentials in config responses.
function freePool(env) {
  if (!valid(env.FREE_CF_TOKEN) || !/^[a-f0-9]{32}$/i.test(env.FREE_CF_ACCOUNT_ID ?? "")) return null;
  let day, spent, incomplete, resetAt=0, calls=0;
  const started = Date.now();
  function update() {
    const now = Date.now();
    const today = Math.floor(now/86400000);
    if (day!==today) { day=today; spent=0; incomplete=false; }
    if (now>=resetAt) { resetAt=now+60000; calls=0; }
  }
  return {
    CF_AI_TOKEN:env.FREE_CF_TOKEN, CF_ACCOUNT_ID:env.FREE_CF_ACCOUNT_ID,
    reserve() {
      update();
      if (calls>=30) return Math.ceil((resetAt-Date.now())/1000) || 1;
      calls++;
      return 0;
    },
    record(id,usage) {
      update();
      const {prompt_tokens:input,completion_tokens:output}=usage ?? {};
      if (!Number.isFinite(input) || !Number.isFinite(output)) { incomplete=true; return; }
      // Cloudflare Workers AI pricing in neurons per million tokens.
      const [a,b]=id==="gemma" ? [9091,27273] : [5500,36400];
      spent+=(input*a+output*b)/1e6;
    },
    status() {
      update();
      return {requests:30-calls,resetAt,limit:10000,estimate:incomplete ? null : Math.max(0,Math.floor(10000-spent)),
        since:Math.max(started,day*86400000)};
    }
  };
}

export function personalAI(site, worker, env={}) {
  const pool=freePool(env);
  const sharedKeys=new WeakMap();
  const origin = new URL(site).origin;
  const secure = origin.startsWith("https:");
  if (!secure && !["localhost","127.0.0.1"].includes(new URL(site).hostname)) throw Error("HTTPS required");
  const name = secure ? "__Host-rs-ai" : "rs-ai";
  const sessions = new Map();
  const guests = new Map();
  function createSession(headers,guest=false) {
      const s = {id:random(),keys:{},until:Date.now()+(guest?900000:3600000),version:0};
      (guest ? guests : sessions).set(s.id,s);
      headers["Set-Cookie"] = name+"="+s.id+"; Path=/; HttpOnly; SameSite=Lax"+(secure?"; Secure":"");
      return s;
  }
  function find(headers) {
    const id = headers.get("cookie")?.split(/; */).find(v=>v.startsWith(name+"="))?.slice(name.length+1);
    const session = sessions.get(id) ?? guests.get(id);
    return session?.until > Date.now() ? session : null;
  }
  function forget(headers) {
    const session = find(headers);
    if (session) { sessions.delete(session.id); guests.delete(session.id); }
  }
  const timer = setInterval(()=>{
    for (const map of [sessions,guests]) for (const [id,s] of map) if (s.until <= Date.now()) map.delete(id);
  },60000);
  timer.unref();

  async function route(req) {
    const url = new URL(req.url);
    let s = find(req.headers);
    const headers = {"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
    const reply = (data,status=200)=>Response.json(data,{status,headers});
    const fail = (status=400)=>reply({error:"Проверьте данные подключения."},status);
    if (req.method==="POST" && req.headers.get("origin")!==origin) return fail(403);
    if (url.pathname==="/api/ai") {
      const shared=pool && !s?.keys.CF_AI_TOKEN;
      if (shared && !s && req.method==="POST") {
        if (guests.size>=500) guests.delete(guests.keys().next().value);
        s=createSession(headers,true);
      }
      let keys=s?.keys ?? {};
      if (shared) {
        if (!sharedKeys.has(keys)) sharedKeys.set(keys,{...keys,CF_AI_TOKEN:pool.CF_AI_TOKEN,CF_ACCOUNT_ID:pool.CF_ACCOUNT_ID,freePool:pool});
        keys=sharedKeys.get(keys);
      }
      const result = await worker.fetch(req,keys);
      if (req.method!=="GET" && !shared) return result;
      const out = {...await result.json(),free:shared ? pool.status() : undefined};
      if (req.method!=="GET") {
        if (result.headers.has("retry-after")) headers["Retry-After"]=result.headers.get("retry-after");
        return Response.json(out,{status:result.status,headers:{...Object.fromEntries(result.headers),...headers}});
      }
      return reply({...out,connected:[...fields].filter(([,k])=>s?.keys[k]).map(([p])=>p),credit:s?.credit});
    }
    if (url.pathname==="/api/personal/callback" && req.method==="GET") {
      const redirect = ok=>new Response(null,{status:303,headers:{...headers,Location:"/analyzer#"+(ok?"connected":"failed")}});
      const code = url.searchParams.get("code");
      const flow = s?.flow;
      if (!flow || flow.until<Date.now() || !code || code.length>2048) return redirect(false);
      delete s.flow;
      try {
        const res = await fetch("https://openrouter.ai/api/v1/auth/keys",{
          method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",signal:AbortSignal.timeout(12000),
          body:JSON.stringify({code,code_verifier:flow.verifier,code_challenge_method:"S256"})
        });
        if (!res.ok) return redirect(false);
        const {key} = await res.json();
        if (!valid(key) || flow.version!==s.version || !find(req.headers)) return redirect(false);
        s.keys = {...s.keys,OPENROUTER_API_KEY:key};
        delete s.credit; delete s.nextCheck;
        return redirect(true);
      } catch { return redirect(false); }
    }
    if (url.pathname!=="/api/personal" || req.method!=="POST" || req.headers.get("content-type")!=="application/json") return fail(405);
    const length = Number(req.headers.get("content-length"));
    if (!length || length>2048) return fail(413);
    const {action,provider,key,account} = await req.json().catch(()=>null) ?? {};
    const field = fields.get(provider);
    if (!field) return fail();
    if (action==="disconnect") {
      if (s) {
        s.keys = {...s.keys};
        delete s.keys[field];
        if (provider==="Cloudflare") delete s.keys.CF_ACCOUNT_ID;
        if (provider==="OpenRouter") { s.version++; delete s.flow; delete s.credit; delete s.nextCheck; }
        if (!Object.keys(s.keys).length && !s.flow) forget(req.headers);
      }
      return reply({});
    }
    if (action==="limits" && provider==="OpenRouter" && s?.keys[field]) {
      if (s.nextCheck>Date.now()) return reply({credit:s.credit});
      s.nextCheck = Date.now()+60000;
      const keys = s.keys;
      try {
        const res = await fetch("https://openrouter.ai/api/v1/key",{headers:{Authorization:"Bearer "+keys[field]},redirect:"error",signal:AbortSignal.timeout(7000)});
        if (!res.ok || keys!==s.keys) return fail(502);
        const {data} = await res.json();
        s.credit = Number.isFinite(data.limit_remaining) ? data.limit_remaining : null;
        return reply({credit:s.credit});
      } catch { return fail(502); }
    }
    if (action!=="connect" || (provider!=="OpenRouter" && !valid(key)) ||
        (provider==="Cloudflare" && (typeof account!=="string" || !/^[a-f0-9]{32}$/i.test(account)))) return fail();
    if (!s || guests.has(s.id)) {
      if (sessions.size>=2000) return fail(503);
      if (s) guests.delete(s.id);
      s=createSession(headers);
    }
    if (provider==="OpenRouter") {
      const verifier = random();
      s.flow = {verifier,until:Date.now()+600000,version:++s.version};
      const params = new URLSearchParams({callback_url:origin+"/api/personal/callback",code_challenge_method:"S256",
        code_challenge:createHash("sha256").update(verifier).digest("base64url")});
      return reply({url:"https://openrouter.ai/auth?"+params});
    }
    s.keys = {...s.keys,[field]:key};
    if (provider==="Cloudflare") s.keys.CF_ACCOUNT_ID=account;
    return reply({});
  }
  return {route,forget};
}
