import { isIP } from "node:net";
import { createHmac, randomBytes } from "node:crypto";

// Per-minute request budgets (client, process), then simultaneous work per process.
// Proxy identity is a supplementary signal only. Process limits always apply.
const rules = {
  model:[8,100,8], credentials:[15,180,12], login:[20,180,12],
  github:[24,240,6], download:[36,360,20], api:[100,2400,48], assets:[300,9000,100]
};
function group(path,method) {
  if (path==="/api/ai" && method==="POST") return "model";
  if (path==="/api/personal" || path==="/api/personal/callback") return "credentials";
  if (path==="/auth/github" || path==="/auth/github/callback") return "login";
  if (path.startsWith("/auth/") && !["/auth/session","/auth/logout"].includes(path)) return "github";
  if (path.startsWith("/downloads/")) return "download";
  if (path.startsWith("/api/") || path.startsWith("/auth/")) return "api";
  return "assets";
}
export function createGuard(render=false) {
  const salt=randomBytes(32);
  const clients=new Map(), totals={}, active={};
  let until=0;
  return (req,path)=>{
    const method=req.method;
    const reject=(status,error,retry=0)=>({status,error,retry});
    if (req.url.length>4096) return reject(414,"Слишком длинный адрес.");
    if (!["GET","HEAD","POST"].includes(method)) return reject(405,"Метод не поддерживается.");
    const size=Number(req.headers["content-length"] || 0);
    const max=method!=="POST" ? 0 : path==="/api/ai" ? 28000 : path==="/api/personal" ? 2048 : 512;
    if (size>max || (!max && req.headers["transfer-encoding"])) return reject(413,"Слишком большой запрос.");
    if (req.headers["content-encoding"] && req.headers["content-encoding"]!=="identity") return reject(415,"Сжатые запросы не поддерживаются.");
    if (method==="POST" && ["cross-site","same-site"].includes(req.headers["sec-fetch-site"])) return reject(403,"Недопустимый источник запроса.");
    if (path==="/api/health" && method!=="POST") return {release(){}};
    const now=Date.now();
    if (now>=until) {
      clients.clear();
      for (const key of Object.keys(rules)) totals[key]=0;
      until=now+60000;
    }
    const kind=group(path,method);
    const [perClient,globalMax,concurrency]=rules[kind];
    const retry=Math.ceil((until-now)/1000);
    const busy=seconds=>reject(429,"Слишком много запросов. Повторите позже.",seconds);
    if ((active[kind] || 0)>=concurrency) return busy(3);
    if (totals[kind]>=globalMax) return busy(retry);
    const address=render ? req.headers["cf-connecting-ip"] : req.socket.remoteAddress;
    if (typeof address==="string" && isIP(address)) {
      const id=createHmac("sha256",salt).update(address).digest("base64url");
      const counts=clients.get(id) ?? {};
      if ((counts[kind] || 0)>=perClient) return busy(retry);
      counts[kind]=(counts[kind] || 0)+1;
      clients.set(id,counts);
    }
    totals[kind]++;
    active[kind]=(active[kind] || 0)+1;
    let done=false;
    return {release(){ if (!done) { active[kind]--; done=true; } }};
  };
}
