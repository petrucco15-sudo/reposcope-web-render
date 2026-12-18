import {quota} from "./quota.mjs";
import {randomBytes, createHash} from "node:crypto";

const random = () => randomBytes(32).toString("base64url");
const valid = key => typeof key === "string" && /^[!-~]{8,512}$/.test(key);
const fields = new Map([
  ["Cloudflare", "CF_AI_TOKEN"], ["CLODEX", "CLODEX_FREE_API_KEY"], ["OpenRouter", "OPENROUTER_API_KEY"]
]);

async function readPersonalJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") ?? "")) {
    return { status: 415, error: "Ожидается JSON (Content-Type: application/json)." };
  }
  const rawLength = req.headers.get("content-length");
  if (rawLength !== null && rawLength !== "") {
    if (!/^\d+$/.test(rawLength.trim())) return { status: 400, error: "Некорректная длина запроса." };
    if (Number(rawLength.trim()) > 2048) return { status: 413, error: "Слишком большой запрос." };
  }
  if (!req.body) return { status: 400, error: "Пустой запрос." };
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2048) {
        await reader.cancel();
        return { status: 413, error: "Слишком большой запрос." };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    if (!size) return { status: 400, error: "Пустой запрос." };
    return { data: JSON.parse(text) };
  } catch {
    return { status: 400, error: "Не удалось прочитать JSON." };
  } finally {
    reader.releaseLock();
  }
}

export function personalAI(site, worker, env={}) {
  const pool=valid(env.FREE_CF_TOKEN) && /^[a-f0-9]{32}$/i.test(env.FREE_CF_ACCOUNT_ID ?? "") ? quota(env) : null;
  const sharedKeys=new WeakMap();
  const origin = new URL(site).origin;
  const secure = origin.startsWith("https:");
  if (!secure && !["localhost","127.0.0.1"].includes(new URL(site).hostname)) throw Error("HTTPS required");
  const name = secure ? "__Host-rs-ai" : "rs-ai";
  const sessions = new Map();
  const guests = new Map();
  const clearCookieHeader = () => name + "=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax" + (secure ? "; Secure" : "");
  function sweep() {
    const now = Date.now();
    for (const map of [sessions, guests]) {
      for (const [id, s] of map) if (s.until <= now) map.delete(id);
    }
  }
  function createSession(headers, guest=false, initialKeys={}) {
    const s = {id:random(), keys:initialKeys, until:Date.now()+(guest?900000:3600000), version:0};
    (guest ? guests : sessions).set(s.id, s);
    headers["Set-Cookie"] = name+"="+s.id+"; Path=/; HttpOnly; SameSite=Lax"+(secure?"; Secure":"");
    return s;
  }
  function find(headers) {
    const id = headers.get("cookie")?.split(/;\s*/).find(v=>v.startsWith(name+"="))?.slice(name.length+1);
    const session = sessions.get(id) ?? guests.get(id);
    return session?.until > Date.now() ? session : null;
  }
  function forget(headers) {
    const session = find(headers);
    if (session) { session.keys={}; delete session.flow; sessions.delete(session.id); guests.delete(session.id); }
  }
  const timer = setInterval(sweep, 60000);
  timer.unref();
  function close() {
    clearInterval(timer);
    pool?.close?.();
  }

  async function route(req, address="") {
    const url = new URL(req.url);
    let s = find(req.headers);
    const headers = {"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
    const reply = (data, status=200, extra={}) => Response.json(data, {status, headers:{...headers, ...extra}});
    const fail = (status=400, error="Проверьте данные подключения.", extra={}) => reply({error}, status, extra);
    if (req.method==="POST" && req.headers.get("origin")!==origin) return fail(403, "Недопустимый источник запроса.");
    if (url.pathname==="/api/ai") {
      if (req.method !== "GET" && req.method !== "POST") return worker.fetch(req, {}, address);
      const shared=pool && !s?.keys.CF_AI_TOKEN;
      const baseKeys = s?.keys ?? {};
      let keys = baseKeys;
      if (shared) {
        if (!sharedKeys.has(baseKeys)) sharedKeys.set(baseKeys, {...baseKeys, CF_AI_TOKEN:env.FREE_CF_TOKEN, CF_ACCOUNT_ID:env.FREE_CF_ACCOUNT_ID, freePool:pool});
        keys = sharedKeys.get(baseKeys);
      }
      const result = await worker.fetch(req, keys, address);
      if (shared && !s && req.method==="POST" && result.ok) {
        sweep();
        if (guests.size>=500) guests.delete(guests.keys().next().value);
        s = createSession(headers, true, baseKeys);
      }
      if (req.method!=="GET" && !shared) return result;
      const body = await result.json().catch(()=>({}));
      const out = {...body, free:shared ? await pool.status() : undefined};
      if (req.method!=="GET") {
        if (result.headers.has("retry-after")) headers["Retry-After"]=result.headers.get("retry-after");
        return Response.json(out, {status:result.status, headers:{...Object.fromEntries(result.headers), ...headers}});
      }
      return reply({...out, connected:[...fields].filter(([,k])=>s?.keys[k]).map(([p])=>p), credit:s?.credit});
    }
    if (url.pathname==="/api/personal/callback") {
      if (req.method!=="GET") return fail(405, "Метод не поддерживается.", {Allow:"GET"});
      const redirect = (ok, clear=false) => new Response(null, {
        status:303,
        headers:{...headers, Location:"/analyzer#"+(ok?"connected":"failed"), ...(clear ? {"Set-Cookie":clearCookieHeader()} : {})}
      });
      const failCallback = () => {
        let clear = false;
        if (s && !Object.keys(s.keys).length && !s.flow) {
          forget(req.headers);
          clear = true;
        }
        return redirect(false, clear);
      };
      const code = url.searchParams.get("code");
      const flow = s?.flow;
      if (!flow || flow.until<Date.now() || !code || code.length>2048) {
        if (s && flow) delete s.flow;
        return failCallback();
      }
      delete s.flow;
      try {
        const res = await fetch("https://openrouter.ai/api/v1/auth/keys",{
          method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",signal:AbortSignal.timeout(12000),
          body:JSON.stringify({code,code_verifier:flow.verifier,code_challenge_method:"S256"})
        });
        if (!res.ok) return failCallback();
        const {key} = await res.json();
        if (!valid(key) || flow.version!==s.version || !find(req.headers)) return failCallback();
        s.keys = {...s.keys,OPENROUTER_API_KEY:key};
        delete s.credit; delete s.nextCheck; delete s.limitBackoff;
        return redirect(true);
      } catch { return failCallback(); }
    }
    if (url.pathname!=="/api/personal") return fail(404, "Маршрут не найден.");
    if (req.method!=="POST") return fail(405, "Метод не поддерживается.", {Allow:"POST"});
    const parsed = await readPersonalJson(req);
    if (parsed.error) return fail(parsed.status, parsed.error);
    const {action,provider,key,account} = parsed.data ?? {};
    const field = fields.get(provider);
    if (!field) return fail(400, "Укажите поддерживаемого провайдера.");
    if (action==="disconnect") {
      if (s) {
        s.keys = {...s.keys};
        delete s.keys[field];
        if (provider==="Cloudflare") delete s.keys.CF_ACCOUNT_ID;
        if (provider==="OpenRouter") { s.version++; delete s.flow; delete s.credit; delete s.nextCheck; delete s.limitBackoff; }
        if (!Object.keys(s.keys).length && !s.flow) {
          forget(req.headers);
          headers["Set-Cookie"]=clearCookieHeader();
        }
      }
      return reply({});
    }
    if (action==="limits" && provider==="OpenRouter" && s?.keys[field]) {
      const now = Date.now();
      if (s.nextCheck > now) return reply({credit:s.credit});
      if (s.limitBackoff > now) {
        const retry = Math.max(1, Math.ceil((s.limitBackoff - now) / 1000));
        return fail(503, `Проверка лимита OpenRouter временно недоступна. Повторите через ${retry} с.`, {"Retry-After":String(retry)});
      }
      const keys = s.keys;
      try {
        const res = await fetch("https://openrouter.ai/api/v1/key",{headers:{Authorization:"Bearer "+keys[field]},redirect:"error",signal:AbortSignal.timeout(7000)});
        if (keys !== s.keys) return fail(409, "Подключение изменилось. Повторите запрос.");
        if (!res.ok) {
          s.limitBackoff = Date.now() + 5000;
          if (res.status===401 || res.status===403) return fail(401, "Ключ OpenRouter отклонён. Подключите его заново.");
          if (res.status===429) return fail(429, "OpenRouter временно ограничил проверку лимита. Повторите позже.");
          return fail(502, "OpenRouter не ответил при проверке лимита. Повторите позже.");
        }
        const payload = await res.json().catch(()=>null);
        const remaining = payload?.data?.limit_remaining;
        s.credit = Number.isFinite(remaining) ? remaining : null;
        s.nextCheck = Date.now() + 60000;
        delete s.limitBackoff;
        return reply({credit:s.credit});
      } catch {
        if (keys === s.keys) s.limitBackoff = Date.now() + 5000;
        return fail(502, "OpenRouter не ответил при проверке лимита. Повторите позже.");
      }
    }
    if (action!=="connect") return fail(400, "Неизвестное действие.");
    if (provider!=="OpenRouter" && !valid(key)) return fail(400, "Проверьте API-ключ: от 8 до 512 печатных ASCII-символов без пробелов.");
    if (provider==="Cloudflare" && (typeof account!=="string" || !/^[a-f0-9]{32}$/i.test(account))) {
      return fail(400, "Проверьте Cloudflare Account ID (32 шестнадцатеричных символа).");
    }
    if (!s || guests.has(s.id)) {
      sweep();
      if (sessions.size>=2000) return fail(503, "Слишком много активных подключений. Повторите позже.");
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
  return {route,forget,close};
}
