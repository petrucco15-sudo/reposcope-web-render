import { randomBytes, createHash } from "node:crypto";
import { parseTarget, analyzeSession, listRepos, publicCodeSession } from "../public/github.mjs";

const nonce = () => randomBytes(32).toString("base64url");
const cookie = (key, value, age) =>
  "__Host-" + key + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + age;
const headers = {
  "Cache-Control":"private, no-store", "Referrer-Policy":"no-referrer",
  "Cross-Origin-Resource-Policy":"same-origin", "X-Content-Type-Options":"nosniff",
  "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'",
};
function reply(res, status, data, extra = {}) {
  res.writeHead(status, {...headers,"Content-Type":"application/json; charset=utf-8", ...extra});
  res.end(JSON.stringify(data));
}

// Do not forward raw GitHub account, permission, release body or contact fields.
function publicFields(report) {
  const {full_name,private:isPrivate,visibility,default_branch,description,stargazers_count,
    forks_count,has_issues,archived,license}=report.repository;
  report.repository={full_name,private:isPrivate,visibility,default_branch,description,
    stargazers_count,forks_count,has_issues,archived,license:license && {name:license.name,spdx_id:license.spdx_id}};
  report.contributors=report.contributors?.map(({login,name,contributions})=>({login,name,contributions}));
  report.releases=report.releases?.map(({name,tag_name,published_at})=>({name,tag_name,published_at}));
  return report;
}

export function createLogin(env) {
  const { GITHUB_CLIENT_ID: id, GITHUB_CLIENT_SECRET: secret, GITHUB_APP_SLUG: slug } = env;
  const origin = new URL(env.SITE_URL || "https://reposcope-5z6p.onrender.com").origin;
  const callback = origin + "/auth/github/callback";
  const enabled = Boolean(id && secret && slug && /^[a-z0-9-]+$/.test(slug));
  const pending = new Map(), sessions = new Map();
  const sweep = () => {
    for (const map of [pending,sessions]) {
      for (const [k,v] of map) if (v.until <= Date.now()) map.delete(k);
    }
  };
  setInterval(sweep, 60000).unref();

  async function api(path, token) {
    const response = await fetch("https://api.github.com" + path, {
      method:"GET", redirect:"error", cache:"no-store", signal:AbortSignal.timeout(8000),
      headers:{Accept:"application/vnd.github+json","User-Agent":"RepoScope",Authorization:"Bearer " + token},
    });
    if (!response.ok) throw Object.assign(new Error("GitHub"),{status:response.status,rateLimited:response.status===403 && response.headers.get("x-ratelimit-remaining")==="0"});
    return response.json();
  }

  return async function login(req,res,url) {
    const cookies = new Map((req.headers.cookie || "").split(/;\s*/).map(s=>s.split("=")));
    const sid = cookies.get("__Host-reposcope");
    const session = sessions.get(sid)?.until>Date.now() ? sessions.get(sid) : null;
    const path = url.pathname;
    const send = (status,data,extra) => reply(res,status,data,extra);
    const go = (Location, set) => send(303,{}, {Location, "Set-Cookie":set});
    if (path === "/auth/session" && req.method === "GET") {
      return send(200,{enabled,login:session?.login,install: enabled ? "https://github.com/apps/"+slug+"/installations/new" : undefined});
    }
    if (!enabled) return send(503,{error:"Вход пока не настроен."});
    if (path === "/auth/github" && req.method === "GET") {
      if (pending.size >= 1000) return send(429,{error:"Повторите вход позже."});
      const state = nonce(), verifier = nonce(), key = nonce();
      pending.set(key,{state,verifier,publicLogin:url.searchParams.get("mode")==="public",until:Date.now()+600000});
      const params = new URLSearchParams({client_id:id,redirect_uri:callback,state,
        code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
      return go("https://github.com/login/oauth/authorize?"+params,cookie("rs-login",key,600));
    }
    if (path === "/auth/github/callback" && req.method === "GET") {
      const key = cookies.get("__Host-rs-login"), entry = pending.get(key);
      const code = url.searchParams.get("code");
      const clear = cookie("rs-login","",0);
      const fail = () => go("/analyzer?login=failed",clear);
      if (!entry || entry.until<=Date.now() || entry.state !== url.searchParams.get("state")) return fail();
      pending.delete(key);
      if (!code || code.length>1024 || sessions.size >= 2000) return fail();
      try {
        const response = await fetch("https://github.com/login/oauth/access_token", {
          method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),headers:{Accept:"application/json"},
          body:new URLSearchParams({client_id:id, client_secret:secret,code,redirect_uri:callback,code_verifier:entry.verifier}),
        });
        if (!response.ok) return fail();
        const data = await response.json();
        if (!data.access_token || data.token_type?.toLowerCase() !== "bearer") return fail();
        const user = await api("/user",data.access_token);
        if (!user.login) return fail();
        const ttl = Math.min(28800,Number(data.expires_in || 28800));
        if (!Number.isSafeInteger(ttl) || ttl < 1) return fail();
        const key = nonce();
        sessions.delete(sid);
        sessions.set(key,{login:user.login,token:data.access_token,until:Date.now()+ttl*1000});
        return go(entry.publicLogin ? "/analyzer?login=public" : "/analyzer?login=ok",[clear,cookie("reposcope",key,ttl)]);
      } catch { return fail(); }
    }
    if (req.method !== "POST" || req.headers.origin !== origin || req.headers["x-reposcope"] !== "1") {
      return send(403,{error:"Недопустимый запрос."});
    }
    if (path === "/auth/logout") {
      sessions.delete(sid);
      pending.delete(cookies.get("__Host-rs-login"));
      return send(200,{},{"Set-Cookie":[cookie("reposcope","",0),cookie("rs-login","",0)]});
    }
    const expired = () => send(401,{error:"Войдите через GitHub ещё раз."});
    if (!session) return expired();
    if (session.busy) return send(429,{error:"Дождитесь окончания предыдущего запроса."});
    session.busy = true;
    try {
      let result;
      if (path === "/auth/projects") {
        const {installations} = await api("/user/installations?per_page=100",session.token);
        const projects = [];
        for (const app of installations.slice(0,10)) {
          if (app.suspended_at) continue;
          const page = await api("/user/installations/"+app.id+"/repositories?per_page=100",session.token);
          for (const repo of page.repositories) if (repo.private) projects.push(repo.full_name);
        }
        result = {projects:projects.sort()};
      } else if (["/auth/analyze","/auth/public","/auth/profile","/auth/code"].includes(path)) {
        let raw = "";
        for await (const chunk of req) {
          if (raw.length + chunk.length > 512) return send(413,{error:"Слишком длинная ссылка."});
          raw += chunk;
        }
        const controller = new AbortController();
        res.on("close",()=>controller.abort());
        const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(16000)]);
        if (path === "/auth/profile") {
          const match = /^([a-zA-Z0-9][a-zA-Z0-9-]{0,38}):([1-9]\d{0,3})$/.exec(raw);
          if (!match) return send(400,{error:"Проверьте имя профиля."});
          result = await listRepos(match[1],Number(match[2]),signal,session.token);
        } else {
          let target;
          try { target = parseTarget(raw); } catch {}
          if (!target?.repo) return send(400,{error:"Укажите владельца и проект."});
          const name = target.owner+"/"+target.repo;
          if (path === "/auth/code") {
            if (session.publicReport?.name !== name) return send(409,{error:"Сначала обновите публичный отчёт."});
            result = await publicCodeSession(target, session.publicReport.files, signal, session.token);
          } else {
            const privateMode = path === "/auth/analyze";
            result = await analyzeSession(target,signal,session.token,privateMode);
            session.publicReport = privateMode ? null : {name:result.repository.full_name,files:result.sourceFiles || []};
            publicFields(result);
            delete result.sourceFiles;
            if (!privateMode) result.sourceFiles=session.publicReport.files.map(({path})=>({path}));
          }
        }
      } else return send(404,{});
      if (sessions.get(sid) !== session || session.until <= Date.now()) return expired();
      return send(200,result);
    } catch (e) {
      if (e.status === 401) { sessions.delete(sid); return expired(); }
      if (e.rateLimited || e.status===429) return send(429,{error:"Лимит вашего аккаунта GitHub исчерпан. Попробуйте позже."});
      if (e.status === 404 || e.status === 403) return send(e.status,{error:"Проверьте ссылку и разрешите RepoScope доступ к проекту на GitHub."});
      return send(502,{error:"GitHub не ответил. Повторите попытку."});
    } finally { session.busy = false; }
  };
}
