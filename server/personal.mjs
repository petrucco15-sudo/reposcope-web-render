import {randomBytes, createHash} from "node:crypto";

const random = () => randomBytes(32).toString("base64url");
const valid = key => typeof key === "string" && /^[!-~]{8,512}$/.test(key);
const fields = new Map([
  ["Cloudflare", "CF_AI_TOKEN"], ["CLODEX", "CLODEX_FREE_API_KEY"], ["OpenRouter", "OPENROUTER_API_KEY"]
]);

export function personalAI(site, worker) {
  const origin = new URL(site).origin;
  const secure = origin.startsWith("https:");
  if (!secure && !["localhost","127.0.0.1"].includes(new URL(site).hostname)) throw Error("HTTPS required");
  const name = secure ? "__Host-rs-ai" : "rs-ai";
  const sessions = new Map();
  function find(headers) {
    const id = headers.get("cookie")?.split(/; */).find(v=>v.startsWith(name+"="))?.slice(name.length+1);
    const session = sessions.get(id);
    return session?.until > Date.now() ? session : null;
  }
  function forget(headers) {
    const session = find(headers);
    if (session) sessions.delete(session.id);
  }
  const timer = setInterval(()=>{
    for (const [id,s] of sessions) if (s.until <= Date.now()) sessions.delete(id);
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
      const result = await worker.fetch(req,s?.keys ?? {});
      if (req.method!=="GET") return result;
      return reply({...await result.json(),connected:[...fields].filter(([,k])=>s?.keys[k]).map(([p])=>p),credit:s?.credit});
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
    if (!s) {
      if (sessions.size>=2000) return fail(503);
      s = {id:random(),keys:{},until:Date.now()+3600000,version:0};
      sessions.set(s.id,s);
      headers["Set-Cookie"] = name+"="+s.id+"; Path=/; HttpOnly; SameSite=Lax"+(secure?"; Secure":"");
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
