import { isIP } from "node:net";
import { createHmac, randomBytes } from "node:crypto";

// Per-minute request budgets (client, process), then simultaneous work per process.
// Proxy identity is a supplementary signal only. Process limits always apply.
const rules = {
  model:[8,100,8], credentials:[15,180,12], login:[20,180,12],
  github:[24,240,6], download:[36,360,20], api:[100,2400,48], assets:[300,9000,100]
};
const CORS_AUTH_PATHS = new Set([
  "/auth/sync/extension",
  "/auth/desktop/exchange",
  "/auth/client/refresh",
  "/auth/client/logout",
  "/auth/user-data",
]);
const SYNC_BODY_PATHS = new Set([
  "/api/personal",
  "/auth/desktop/exchange",
  "/auth/sync/code",
  "/auth/sync/extension",
  "/auth/client/refresh",
  "/auth/client/logout",
]);
const TOKEN_SYNC_PATHS = new Set([
  "/auth/desktop/exchange",
  "/auth/client/refresh",
  "/auth/client/logout",
  "/auth/user-data",
]);
const EXTENSION_ORIGIN_RE = /^(?:chrome|moz)-extension:\/\/[A-Za-z0-9._-]+$/;

function group(path,method) {
  if (path==="/api/ai" && method==="POST") return "model";
  if (path==="/api/personal" || path==="/api/personal/callback") return "credentials";
  if (path==="/auth/github" || path==="/auth/github/callback" || path==="/auth/desktop/connect") return "login";
  if (path==="/auth/desktop/exchange" || path==="/auth/user-data" || path.startsWith("/auth/sync/") || path.startsWith("/auth/client/")) {
    return method==="OPTIONS" ? "api" : "credentials";
  }
  if (path.startsWith("/auth/") && !["/auth/session","/auth/logout"].includes(path)) return "github";
  if (path.startsWith("/badge/")) return "api";
  if (path.startsWith("/downloads/")) return "download";
  if (path.startsWith("/api/") || path.startsWith("/auth/")) return "api";
  return "assets";
}
function normalizeAddress(ip) {
  if (typeof ip !== "string") return "";
  const family = isIP(ip);
  if (family === 4) return ip;
  if (family !== 6) return "";
  const canonical = new URL("http://[" + ip + "]").hostname.slice(1, -1);
  const p = canonical.split(":");
  if (p.length === 5 && p[0] === "" && p[1] === "" && p[2] === "ffff") {
    const n = parseInt(p[3], 16) * 65536 + parseInt(p[4], 16);
    return [24, 16, 8, 0].map(bits => (n >>> bits) & 255).join(".");
  }
  if (p.length === 4 && p[0] === "" && p[1] === "" && p[2] === "ffff" && isIP(p[3]) === 4) return p[3];
  const [a, b] = canonical.split("::");
  const head = a ? a.split(":") : [], tail = b ? b.split(":") : [];
  return [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail].slice(0, 4).join(":");
}

const MAX_CLIENTS = 10000;

export function createGuard(render=false) {
  const salt=randomBytes(32);
  const clients=new Map(), totals={}, active={};
  let until=0;
  return (req,path)=>{
    const method=req.method;
    const reject=(status,error,retry=0)=>({status,error,retry});
    if (req.url.length>4096) return reject(414,"Слишком длинный адрес.");
    const allowedMethod=["GET","HEAD","POST"].includes(method) || (method==="OPTIONS" && CORS_AUTH_PATHS.has(path));
    if (!allowedMethod) return reject(405,"Метод не поддерживается.");
    const rawLength=req.headers["content-length"];
    let size=0;
    if (rawLength!==undefined && rawLength!=="") {
      if (typeof rawLength!=="string" || !/^\d+$/.test(rawLength.trim())) return reject(400,"Некорректная длина запроса.");
      size=Number(rawLength.trim());
      if (!Number.isSafeInteger(size)) return reject(413,"Слишком большой запрос.");
    }
    const max=method!=="POST" ? 0 : path==="/api/ai" ? 28000 : path==="/auth/user-data" ? 8192 : SYNC_BODY_PATHS.has(path) ? 2048 : 512;
    if (size>max || (!max && req.headers["transfer-encoding"])) return reject(413,"Слишком большой запрос.");
    if (req.headers["content-encoding"] && req.headers["content-encoding"]!=="identity") return reject(415,"Сжатые запросы не поддерживаются.");
    const secFetchSite=req.headers["sec-fetch-site"];
    const reqOrigin=typeof req.headers.origin==="string" ? req.headers.origin : "";
    const allowCrossSitePost=secFetchSite==="cross-site" && CORS_AUTH_PATHS.has(path) && (EXTENSION_ORIGIN_RE.test(reqOrigin) || TOKEN_SYNC_PATHS.has(path));
    if (method==="POST" && ["cross-site","same-site"].includes(secFetchSite) && !allowCrossSitePost) {
      return reject(403,"Недопустимый источник запроса.");
    }
    if (path==="/api/health" && method!=="POST") return {release(){}};
    const now=Date.now();
    if (now>=until) {
      clients.clear();
      for (const key of Object.keys(rules)) totals[key]=0;
      until=now+60000;
    }
    const kind=group(path,method);
    const [perClient,globalMax,concurrency]=rules[kind];
    const retry=Math.max(1,Math.ceil((until-now)/1000));
    const busy=seconds=>reject(429,`Слишком много запросов. Повторите через ${seconds} с.`,seconds);
    if ((active[kind] || 0)>=concurrency) return busy(3);
    if (totals[kind]>=globalMax) return busy(retry);
    const address=normalizeAddress(render ? req.headers["cf-connecting-ip"] : req.socket?.remoteAddress);
    if (address) {
      const id=createHmac("sha256",salt).update(address).digest("base64url");
      let counts=clients.get(id);
      if (!counts) {
        while (clients.size>=MAX_CLIENTS-1) clients.delete(clients.keys().next().value);
        counts={};
      } else {
        clients.delete(id);
      }
      if ((counts[kind] || 0)>=perClient) {
        clients.set(id,counts);
        return busy(retry);
      }
      counts[kind]=(counts[kind] || 0)+1;
      clients.set(id,counts);
    }
    totals[kind]++;
    active[kind]=(active[kind] || 0)+1;
    let done=false;
    return {release(){ if (!done) { active[kind]--; done=true; } }};
  };
}
