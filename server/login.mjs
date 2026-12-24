import { randomBytes, createHash, createCipheriv, createDecipheriv } from "node:crypto";
import { parseTarget, analyzeSession, listRepos } from "../public/github.mjs";
import { createSessionStore } from "./session-store.mjs";

const SESSION_MAX_AGE = 31536000;
const REFRESH_DEFAULT_AGE = 15552000;
const HANDOFF_TTL_SEC = 120;
const PAIRING_TTL_SEC = 300;
const SESSION_CACHE_TTL_MS = 60_000;
const MAX_PUBLIC_CACHE_PER_SESSION = 8;
const MAX_BLOB_CACHE_ENTRIES = 256;
const MAX_CACHED_BLOB_CHARS = 100_000;
const BLOB_SHA_RE = /^[0-9a-f]{40}$/;
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const EXTENSION_ORIGIN_RE = /^(?:chrome|moz)-extension:\/\/[A-Za-z0-9._-]+$/;
const DESKTOP_STATE_RE = /^[A-Za-z0-9_-]{16,128}$/;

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

function isExtensionOrigin(value) {
  return typeof value === "string" && EXTENSION_ORIGIN_RE.test(value);
}

function extensionCors(req) {
  const reqOrigin = req.headers.origin;
  if (!isExtensionOrigin(reqOrigin)) return {};
  return {
    "Access-Control-Allow-Origin": reqOrigin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "Content-Type, X-RepoScope, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
}

function makePairingCode() {
  const bytes = randomBytes(8);
  let out = "RS-";
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += "-";
    out += PAIRING_ALPHABET[bytes[i] & 31];
  }
  return out;
}

function readHeader(req, lowerName) {
  if (!req?.headers) return "";
  if (lowerName in req.headers) return String(req.headers[lowerName] ?? "");
  for (const [k, v] of Object.entries(req.headers)) {
    if (k.toLowerCase() === lowerName) return String(v ?? "");
  }
  return "";
}

function decodeBase64Content(body) {
  if (typeof body?.content !== "string" || body.encoding !== "base64") return "";
  try {
    return Buffer.from(body.content.replace(/\s/g, ""), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function requirePublicRepo(repository, target) {
  if (
    repository?.private !== false ||
    repository?.visibility !== "public" ||
    repository?.full_name?.toLowerCase() !== (target.owner + "/" + target.repo).toLowerCase()
  ) {
    throw Object.assign(new Error("Выберите приватный режим."), { status: 404 });
  }
}

function readBearer(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== "string") return "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(auth.trim());
  return match ? match[1] : "";
}

function parseCookies(header) {
  const cookies = new Map();
  for (const part of (header || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0) cookies.set(part.slice(0, i), part.slice(i + 1));
  }
  return cookies;
}

async function readJsonBody(req, maxBytes = 2048, allowEmpty = false) {
  const decoder = new TextDecoder();
  let bytes = 0;
  let raw = "";
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    bytes += buf.byteLength;
    if (bytes > maxBytes) throw Object.assign(new Error("Too large"), { code: "TOO_LARGE" });
    raw += decoder.decode(buf, { stream: true });
  }
  raw += decoder.decode();
  if (!raw.trim()) {
    if (allowEmpty) return {};
    throw Object.assign(new Error("Empty body"), { code: "BAD_JSON" });
  }
  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    throw Object.assign(new Error("Invalid JSON"), { code: "BAD_JSON" });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("Invalid JSON"), { code: "BAD_JSON" });
  }
  return parsed;
}

// Do not forward raw GitHub account, permission, release body or contact fields.
function publicFields(report) {
  const {full_name,private:isPrivate,visibility,default_branch,description,stargazers_count,
    forks_count,has_issues,archived,license}=report.repository;
  report.repository={full_name,private:isPrivate,visibility,default_branch,description,
    stargazers_count,forks_count,has_issues,archived,license:license && {name:license.name,spdx_id:license.spdx_id}};
  report.contributors=report.contributors?.map(({login,name,type,contributions,avatar_url,html_url,ai})=>({login,name,type,contributions,avatar_url,html_url,ai}));
  report.releases=report.releases?.map(({name,tag_name,published_at})=>({name,tag_name,published_at}));
  return report;
}

export function createLogin(env) {
  const { GITHUB_CLIENT_ID: id, GITHUB_CLIENT_SECRET: secret, GITHUB_APP_SLUG: slug } = env;
  const origin = new URL(env.SITE_URL || "https://reposcope-5z6p.onrender.com").origin;
  const callback = origin + "/auth/github/callback";
  const enabled = Boolean(id && secret && slug && /^[a-z0-9-]+$/.test(slug));
  const sessionKeyBytes = createHash("sha256")
    .update("reposcope-session-v1:" + (env.SESSION_SECRET || secret || ""))
    .digest();

  const store = createSessionStore(env);
  const pending = new Map();
  const sessions = new Map();
  const publicBlobCache = new Map();

  function blobLruGet(sha) {
    if (typeof sha !== "string" || !BLOB_SHA_RE.test(sha) || !publicBlobCache.has(sha)) return null;
    const value = publicBlobCache.get(sha);
    publicBlobCache.delete(sha);
    publicBlobCache.set(sha, value);
    return value;
  }

  function blobLruSet(sha, text) {
    if (typeof sha !== "string" || !BLOB_SHA_RE.test(sha)) return;
    if (typeof text !== "string" || text.length > MAX_CACHED_BLOB_CHARS) return;
    if (publicBlobCache.has(sha)) publicBlobCache.delete(sha);
    publicBlobCache.set(sha, text);
    while (publicBlobCache.size > MAX_BLOB_CACHE_ENTRIES) {
      const oldest = publicBlobCache.keys().next().value;
      publicBlobCache.delete(oldest);
    }
  }

  const sweep = () => {
    const now = Date.now();
    for (const map of [pending, sessions]) {
      for (const [k, v] of map) if (v.until <= now) map.delete(k);
    }
    store.sweep();
  };
  const sweepTimer = setInterval(sweep, 60000);
  sweepTimer.unref();

  function seal(payload) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", sessionKeyBytes, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return iv.toString("base64url") + "." + tag.toString("base64url") + "." + ciphertext.toString("base64url");
  }

  function unseal(token) {
    if (typeof token !== "string" || token.length < 20 || token.length > 8192) return null;
    const parts = token.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
    try {
      const iv = Buffer.from(parts[0], "base64url");
      const tag = Buffer.from(parts[1], "base64url");
      const ciphertext = Buffer.from(parts[2], "base64url");
      if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) return null;
      const decipher = createDecipheriv("aes-256-gcm", sessionKeyBytes, iv);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
      const data = JSON.parse(plain);
      if (!data || typeof data !== "object" || data.v !== 1) return null;
      return data;
    } catch {
      return null;
    }
  }

  function sealSession(session, kind) {
    return seal({
      v: 1,
      k: kind,
      sid: session.sid,
      login: session.login,
      ...(session.avatarUrl ? { avatarUrl: session.avatarUrl } : {}),
      token: session.token,
      tokenUntil: session.tokenUntil,
      ...(session.refreshToken ? { refreshToken: session.refreshToken, refreshUntil: session.refreshUntil } : {}),
    });
  }
  const sealWeb = session => sealSession(session, "web");
  const sealClient = session => sealSession(session, "client");

  function clientPayload(session) {
    return {
      login: session.login,
      avatarUrl: session.avatarUrl || undefined,
      syncToken: sealClient(session),
      githubToken: session.token,
      expiresAt: session.tokenUntil,
    };
  }

  function cloneSessionData(session) {
    return {
      sid: session.sid,
      login: session.login,
      avatarUrl: session.avatarUrl || undefined,
      token: session.token,
      tokenUntil: session.tokenUntil,
      refreshToken: session.refreshToken || "",
      refreshUntil: session.refreshUntil || 0,
      until: session.until,
    };
  }

  async function revokeSession(sid) {
    if (!sid) return;
    sessions.delete(sid);
    await store.revoke(sid, SESSION_MAX_AGE);
  }

  async function sessionFromPayload(data, expectedKind) {
    if (!data || data.k !== expectedKind) return null;
    if (typeof data.sid !== "string" || !data.sid || typeof data.login !== "string" || !data.login) return null;
    if (typeof data.token !== "string" || !data.token || !Number.isFinite(data.tokenUntil)) return null;
    if (await store.isRevoked(data.sid)) return null;
    const refreshToken = typeof data.refreshToken === "string" ? data.refreshToken : "";
    const refreshUntil = refreshToken && Number.isFinite(data.refreshUntil) ? data.refreshUntil : 0;
    const until = Math.max(data.tokenUntil, refreshUntil);
    if (until <= Date.now()) return null;
    return {
      sid: data.sid,
      login: data.login,
      avatarUrl: typeof data.avatarUrl === "string" && data.avatarUrl ? data.avatarUrl : undefined,
      token: data.token,
      tokenUntil: data.tokenUntil,
      refreshToken,
      refreshUntil,
      until,
      busy: false,
      publicReport: null,
      publicCache: null,
      projectsCache: null,
    };
  }

  async function hydrateWebSession(rawCookie) {
    if (!enabled || !rawCookie) return null;
    const data = unseal(rawCookie);
    const parsed = await sessionFromPayload(data, "web");
    if (!parsed) return null;
    const existing = sessions.get(parsed.sid);
    if (existing) {
      if (existing.until <= Date.now()) {
        sessions.delete(parsed.sid);
      } else {
        if (parsed.tokenUntil > existing.tokenUntil) {
          existing.token = parsed.token;
          existing.tokenUntil = parsed.tokenUntil;
          existing.refreshToken = parsed.refreshToken;
          existing.refreshUntil = parsed.refreshUntil;
          existing.until = Math.max(existing.until, parsed.until);
        }
        return existing;
      }
    }
    if (sessions.size >= 2000) {
      sweep();
      if (sessions.size >= 2000) {
        for (const [k, v] of sessions) {
          if (!v.busy) { sessions.delete(k); break; }
        }
      }
    }
    sessions.set(parsed.sid, parsed);
    return parsed;
  }

  async function ensureFreshSession(session, force = false) {
    if (!session || await store.isRevoked(session.sid)) return { session: null, rotated: false };
    const now = Date.now();
    if (!force && session.tokenUntil > now + 60_000) {
      return { session, rotated: false };
    }
    if (!session.refreshToken || session.refreshUntil <= now) {
      if (force || session.tokenUntil <= now) return { session: null, rotated: false };
      return { session, rotated: false };
    }
    try {
      const response = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { Accept: "application/json" },
        body: new URLSearchParams({
          client_id: id,
          client_secret: secret,
          grant_type: "refresh_token",
          refresh_token: session.refreshToken,
        }),
      });
      if (!response.ok) return { session: null, rotated: false };
      const data = await response.json();
      if (!data.access_token || (data.token_type && data.token_type.toLowerCase() !== "bearer")) {
        return { session: null, rotated: false };
      }
      const refreshedAt = Date.now();
      const expiresIn = data.expires_in !== undefined && data.expires_in !== null && data.expires_in !== ""
        ? Number(data.expires_in)
        : SESSION_MAX_AGE;
      if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
        return { session: null, rotated: false };
      }
      session.token = data.access_token;
      session.tokenUntil = refreshedAt + expiresIn * 1000;
      if (data.refresh_token) {
        session.refreshToken = String(data.refresh_token);
        const rExp = Number(data.refresh_token_expires_in || REFRESH_DEFAULT_AGE);
        session.refreshUntil = refreshedAt + (Number.isFinite(rExp) && rExp > 0 ? rExp : REFRESH_DEFAULT_AGE) * 1000;
      }
      session.until = Math.max(session.tokenUntil, session.refreshUntil || 0);
      const cached = sessions.get(session.sid);
      if (cached && cached !== session) {
        cached.token = session.token;
        cached.tokenUntil = session.tokenUntil;
        cached.refreshToken = session.refreshToken;
        cached.refreshUntil = session.refreshUntil;
        cached.until = session.until;
      }
      return { session, rotated: true };
    } catch {
      return { session: null, rotated: false };
    }
  }

  async function storeHandoff(session, desktopState) {
    sweep();
    const code = nonce();
    const sealed = seal({
      v: 1,
      k: "handoff",
      session: cloneSessionData(session),
      state: desktopState,
      until: Date.now() + HANDOFF_TTL_SEC * 1000,
    });
    await store.putTemp("handoff", code, sealed, HANDOFF_TTL_SEC);
    return code;
  }

  async function resolveClientToken(authHeader) {
    if (!enabled || typeof authHeader !== "string") return null;
    const trimmed = authHeader.trim();
    if (!trimmed) return null;
    let rawSync = "";
    if (/^Bearer\s+/i.test(trimmed)) {
      const match = /^Bearer\s+([^\s]+)$/i.exec(trimmed);
      rawSync = match ? match[1] : "";
    } else if (!/\s/.test(trimmed)) {
      rawSync = trimmed;
    }
    if (!rawSync) return null;
    const clientSession = await sessionFromPayload(unseal(rawSync), "client");
    if (!clientSession) return null;
    return {
      login: clientSession.login,
      sid: clientSession.sid,
      avatarUrl: clientSession.avatarUrl,
      kind: "client",
    };
  }

  async function verifyRequestSession(req) {
    if (!enabled || !req?.headers) return null;
    if (typeof req.headers.authorization === "string" && req.headers.authorization.trim()) {
      const clientAuth = await resolveClientToken(req.headers.authorization);
      if (clientAuth) return clientAuth;
    }
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies.get("__Host-reposcope");
    if (rawCookie) {
      const webSession = await sessionFromPayload(unseal(rawCookie), "web");
      if (webSession) {
        return {
          login: webSession.login,
          sid: webSession.sid,
          avatarUrl: webSession.avatarUrl,
          kind: "web",
        };
      }
    }
    return null;
  }

  async function api(path, token, signal) {
    const timeoutSignal = AbortSignal.timeout(8000);
    const reqSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    const response = await fetch("https://api.github.com" + path, {
      method:"GET", redirect:"error", cache:"no-store", signal:reqSignal,
      headers:{Accept:"application/vnd.github+json","User-Agent":"RepoScope",Authorization:"Bearer " + token},
    });
    if (!response.ok) throw Object.assign(new Error("GitHub"),{
      status:response.status,
      rateLimited:response.status===429 || (response.status===403 && (response.headers.get("x-ratelimit-remaining")==="0" || response.headers.has("retry-after"))),
    });
    return response.json();
  }

  async function cachedPublicCodeSession(target, files, signal, token) {
    if (!token || !target.repo || !files?.length) {
      throw Object.assign(new Error("Нет файлов."), { status: 404 });
    }
    const repository = await api("/repos/" + target.owner + "/" + target.repo, token, signal);
    requirePublicRepo(repository, target);
    const selected = files.slice(0, 12);
    const totalBudget = 18500;
    const encoder = new TextEncoder();
    const rawEntries = await Promise.all(selected.map(async ({ path: filePath, sha }) => {
      try {
        let raw = blobLruGet(sha);
        if (raw === null) {
          const blobSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
          const body = await api("/repos/" + repository.full_name + "/git/blobs/" + sha, token, blobSignal);
          raw = decodeBase64Content(body);
          blobLruSet(sha, raw);
        }
        if (!raw.trim() || raw.includes("\0")) return null;
        return { path: filePath, raw, size: encoder.encode(raw).length };
      } catch { /* Missing or slow blobs do not invalidate the batch. */ return null; }
    }));
    signal?.throwIfAborted?.();
    const valid = rawEntries.filter(Boolean);
    const budgets = new Map();
    let remainingBudget = totalBudget;
    const bySize = [...valid].sort((a, b) => a.size - b.size);
    bySize.forEach((entry, idx) => {
      const share = Math.max(400, Math.floor(remainingBudget / (bySize.length - idx)));
      const alloc = Math.min(entry.size + 64, share);
      budgets.set(entry.path, share);
      remainingBudget = Math.max(0, remainingBudget - alloc);
    });
    const samples = [];
    for (const { path: filePath, raw } of valid) {
      const budget = budgets.get(filePath) ?? 1400;
      const lines = raw.split(/\r?\n/);
      const definition = lines.findIndex(line => /^\s*(?:(?:export|default|public|private|static|async|pub)\s+)*(?:def|function|class|fn|func|impl|struct|interface|enum|trait|const|let|var)\s+\w/.test(line));
      const start = definition > 8 && encoder.encode(lines.slice(0, definition).join("\n")).length > budget / 3 ? definition : 0;
      const excerpt = [];
      let bytes = 0;
      for (const line of lines.slice(start, start + 180)) {
        bytes += encoder.encode(JSON.stringify(line)).length;
        if (bytes > budget) break;
        excerpt.push(line);
      }
      const text = excerpt.join("\n");
      if (text.trim()) samples.push({ path: filePath, startLine: start + 1, endLine: start + excerpt.length, partial: excerpt.length < lines.length, text });
    }
    return { files: files.map(f => f.path), snippets: samples };
  }

  const getRoutes = new Set(["/auth/session", "/auth/github", "/auth/github/callback", "/auth/desktop/connect"]);
  const postRoutes = new Set(["/auth/logout", "/auth/projects", "/auth/analyze", "/auth/public", "/auth/profile", "/auth/code", "/auth/sync/code"]);
  const corsPostRoutes = new Set(["/auth/desktop/exchange", "/auth/sync/extension", "/auth/client/refresh", "/auth/client/logout"]);

  async function login(req,res,url) {
    const cookies = parseCookies(req.headers.cookie);
    const rawCookie = cookies.get("__Host-reposcope");
    const session = await hydrateWebSession(rawCookie);
    const path = url.pathname;
    const send = (status,data,extra) => reply(res,status,data,extra);
    const go = (Location, set) => send(303,{}, set ? {Location, "Set-Cookie":set} : {Location});

    if (corsPostRoutes.has(path)) {
      const cors = extensionCors(req);
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...headers, ...cors, "Access-Control-Max-Age": "600" });
        res.end();
        return;
      }
      if (req.method !== "POST") {
        return send(405, { error: "Метод не поддерживается." }, { Allow: "POST, OPTIONS", ...cors });
      }
    }
    if (getRoutes.has(path) && req.method !== "GET") {
      return send(405, { error: "Метод не поддерживается." }, { Allow: "GET" });
    }
    if (postRoutes.has(path) && req.method !== "POST") {
      return send(405, { error: "Метод не поддерживается." }, { Allow: "POST" });
    }

    if (path === "/auth/session") {
      const cors = extensionCors(req);
      let activeSession = null;
      let setCookie;
      if (enabled && session) {
        const fresh = await ensureFreshSession(session);
        if (fresh.session) {
          activeSession = fresh.session;
          if (fresh.rotated) setCookie = cookie("reposcope", sealWeb(activeSession), SESSION_MAX_AGE);
        } else {
          sessions.delete(session.sid);
          setCookie = cookie("reposcope", "", 0);
        }
      }
      const extra = setCookie ? { ...cors, "Set-Cookie": setCookie } : cors;
      return send(200, {
        enabled,
        login: activeSession?.login,
        avatarUrl: activeSession?.avatarUrl,
        install: enabled ? "https://github.com/apps/" + slug + "/installations/new" : undefined,
        persistent: true,
        syncSupported: true,
      }, extra);
    }

    if (!enabled) return send(503,{error:"Вход пока не настроен."}, extensionCors(req));

    if (path === "/auth/github") {
      sweep();
      const previousKey = cookies.get("__Host-rs-login");
      if (previousKey) pending.delete(previousKey);
      if (pending.size >= 1000) return send(429,{error:"Повторите вход позже."});
      const state = nonce(), verifier = nonce(), key = nonce();
      const client = url.searchParams.get("client") === "extension" ? "extension" : "";
      pending.set(key,{state,verifier,publicLogin:url.searchParams.get("mode")==="public",client,until:Date.now()+600000});
      const params = new URLSearchParams({client_id:id,redirect_uri:callback,state,
        code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
      return go("https://github.com/login/oauth/authorize?"+params,cookie("rs-login",key,600));
    }

    if (path === "/auth/desktop/connect") {
      const rawPort = url.searchParams.get("port") || "";
      const portNum = Number(rawPort);
      const desktopState = url.searchParams.get("state") || "";
      if (!/^\d+$/.test(rawPort) || !Number.isInteger(portNum) || portNum < 1024 || portNum > 65535 || !DESKTOP_STATE_RE.test(desktopState)) {
        return send(400, { error: "Некорректные параметры подключения." });
      }
      if (session) {
        const fresh = await ensureFreshSession(session);
        if (fresh.session) {
          const handoffCode = await storeHandoff(fresh.session, desktopState);
          const target = `http://127.0.0.1:${portNum}/callback?code=${encodeURIComponent(handoffCode)}&state=${encodeURIComponent(desktopState)}`;
          return go(target, fresh.rotated ? cookie("reposcope", sealWeb(fresh.session), SESSION_MAX_AGE) : undefined);
        }
        sessions.delete(session.sid);
      }
      sweep();
      const previousKey = cookies.get("__Host-rs-login");
      if (previousKey) pending.delete(previousKey);
      if (pending.size >= 1000) return send(429,{error:"Повторите вход позже."});
      const state = nonce(), verifier = nonce(), key = nonce();
      pending.set(key,{state,verifier,publicLogin:false,client:"",desktopPort:portNum,desktopState,until:Date.now()+600000});
      const params = new URLSearchParams({client_id:id,redirect_uri:callback,state,
        code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
      return go("https://github.com/login/oauth/authorize?"+params,cookie("rs-login",key,600));
    }

    if (path === "/auth/github/callback") {
      sweep();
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
        const now = Date.now();
        let tokenUntil;
        if (data.expires_in === undefined || data.expires_in === null || data.expires_in === "") {
          tokenUntil = now + SESSION_MAX_AGE * 1000;
        } else {
          const expiresIn = Number(data.expires_in);
          if (!Number.isFinite(expiresIn) || expiresIn < 1) return fail();
          tokenUntil = now + expiresIn * 1000;
        }
        let refreshToken = "";
        let refreshUntil = 0;
        if (data.refresh_token) {
          refreshToken = String(data.refresh_token);
          const rExp = Number(data.refresh_token_expires_in || REFRESH_DEFAULT_AGE);
          refreshUntil = now + (Number.isFinite(rExp) && rExp > 0 ? rExp : REFRESH_DEFAULT_AGE) * 1000;
        }
        sweep();
        const prevSid = session?.sid;
        const replacing = Boolean(prevSid && sessions.has(prevSid));
        if (!replacing && sessions.size >= 2000) return fail();
        if (prevSid) sessions.delete(prevSid);
        const newSession = {
          sid: nonce(),
          login: user.login,
          avatarUrl: typeof user.avatar_url === "string" && user.avatar_url ? user.avatar_url : undefined,
          token: data.access_token,
          tokenUntil,
          refreshToken,
          refreshUntil,
          until: Math.max(tokenUntil, refreshUntil),
          busy: false,
          publicReport: null,
          publicCache: null,
          projectsCache: null,
        };
        sessions.set(newSession.sid, newSession);
        const cookiesOut = [clear, cookie("reposcope", sealWeb(newSession), SESSION_MAX_AGE)];
        if (entry.desktopPort && entry.desktopState) {
          const handoffCode = await storeHandoff(newSession, entry.desktopState);
          const target = `http://127.0.0.1:${entry.desktopPort}/callback?code=${encodeURIComponent(handoffCode)}&state=${encodeURIComponent(entry.desktopState)}`;
          return go(target, cookiesOut);
        }
        const redirectTarget = entry.client === "extension"
          ? "/analyzer?login=extension"
          : entry.publicLogin
            ? "/analyzer?login=public"
            : "/analyzer?login=ok";
        return go(redirectTarget, cookiesOut);
      } catch { return fail(); }
    }

    if (path === "/auth/desktop/exchange") {
      const cors = extensionCors(req);
      let body;
      try {
        body = await readJsonBody(req, 2048, false);
      } catch (e) {
        if (e.code === "TOO_LARGE") return send(413, { error: "Слишком большой запрос." }, cors);
        return send(400, { error: "Некорректный формат запроса." }, cors);
      }
      sweep();
      let targetSession = null;
      if (typeof body.code === "string" && typeof body.state === "string") {
        const sealed = await store.takeTemp("handoff", body.code);
        const entry = typeof sealed === "string" ? unseal(sealed) : null;
        if (!entry || entry.k !== "handoff" || !entry.session || entry.until <= Date.now() || entry.state !== body.state) {
          return send(401, { error: "Код обмена недействителен или истёк." }, cors);
        }
        targetSession = entry.session;
      } else if (typeof body.pairingCode === "string") {
        const normalized = body.pairingCode.trim().toUpperCase();
        const sealed = await store.takeTemp("pairing", normalized);
        const entry = typeof sealed === "string" ? unseal(sealed) : null;
        if (!entry || entry.k !== "pairing" || !entry.session || entry.until <= Date.now()) {
          return send(401, { error: "Код сопряжения недействителен или истёк." }, cors);
        }
        targetSession = entry.session;
      } else {
        return send(401, { error: "Код обмена недействителен." }, cors);
      }
      if (await store.isRevoked(targetSession.sid)) {
        return send(401, { error: "Сессия была завершена." }, cors);
      }
      const fresh = await ensureFreshSession(targetSession);
      if (!fresh.session) {
        return send(401, { error: "Сессия истекла." }, cors);
      }
      return send(200, clientPayload(fresh.session), cors);
    }

    if (path === "/auth/sync/extension") {
      const cors = extensionCors(req);
      const reqOrigin = req.headers.origin;
      if (req.headers["x-reposcope"] !== "1" || (!isExtensionOrigin(reqOrigin) && reqOrigin !== origin)) {
        return send(403, { error: "Недопустимый запрос." }, cors);
      }
      if (!session) {
        return send(401, { error: "Нет активной сессии на сайте." }, cors);
      }
      const fresh = await ensureFreshSession(session);
      if (!fresh.session) {
        sessions.delete(session.sid);
        return send(401, { error: "Нет активной сессии на сайте." }, { ...cors, "Set-Cookie": cookie("reposcope", "", 0) });
      }
      const extra = fresh.rotated
        ? { ...cors, "Set-Cookie": cookie("reposcope", sealWeb(fresh.session), SESSION_MAX_AGE) }
        : cors;
      return send(200, clientPayload(fresh.session), extra);
    }

    if (path === "/auth/client/refresh") {
      const cors = extensionCors(req);
      const rawSync = readBearer(req);
      const data = unseal(rawSync);
      const clientSession = await sessionFromPayload(data, "client");
      if (!clientSession) {
        return send(401, { error: "Сессия клиента недействительна." }, cors);
      }
      let body;
      try {
        body = await readJsonBody(req, 2048, true);
      } catch (e) {
        if (e.code === "TOO_LARGE") return send(413, { error: "Слишком большой запрос." }, cors);
        return send(400, { error: "Некорректный формат запроса." }, cors);
      }
      const cached = sessions.get(clientSession.sid);
      if (cached && cached.tokenUntil > clientSession.tokenUntil) {
        clientSession.token = cached.token;
        clientSession.tokenUntil = cached.tokenUntil;
        clientSession.refreshToken = cached.refreshToken;
        clientSession.refreshUntil = cached.refreshUntil;
        clientSession.until = Math.max(clientSession.until, cached.until);
      }
      const fresh = await ensureFreshSession(clientSession, Boolean(body?.force));
      if (!fresh.session) {
        return send(401, { error: "Не удалось обновить сессию." }, cors);
      }
      return send(200, clientPayload(fresh.session), cors);
    }

    if (path === "/auth/client/logout") {
      const cors = extensionCors(req);
      const rawSync = readBearer(req);
      const data = unseal(rawSync);
      if (data && data.k === "client" && typeof data.sid === "string" && data.sid) {
        await revokeSession(data.sid);
      }
      return send(200, { ok: true }, cors);
    }

    if (!postRoutes.has(path)) return send(404,{});
    if (req.headers.origin !== origin || req.headers["x-reposcope"] !== "1") {
      return send(403,{error:"Недопустимый запрос."});
    }
    if (path === "/auth/logout") {
      const logoutSid = session?.sid || unseal(rawCookie)?.sid;
      if (logoutSid) await revokeSession(logoutSid);
      pending.delete(cookies.get("__Host-rs-login"));
      return send(200,{},{"Set-Cookie":[cookie("reposcope","",0),cookie("rs-login","",0)]});
    }

    const expired = () => send(401,{error:"Войдите через GitHub ещё раз."},{"Set-Cookie":cookie("reposcope","",0)});
    if (!session) return expired();

    if (path === "/auth/sync/code") {
      const fresh = await ensureFreshSession(session);
      if (!fresh.session) {
        sessions.delete(session.sid);
        return expired();
      }
      sweep();
      const pairingCode = makePairingCode();
      const sealed = seal({
        v: 1,
        k: "pairing",
        session: cloneSessionData(fresh.session),
        until: Date.now() + PAIRING_TTL_SEC * 1000,
      });
      await store.putTemp("pairing", pairingCode, sealed, PAIRING_TTL_SEC);
      const extra = fresh.rotated ? { "Set-Cookie": cookie("reposcope", sealWeb(fresh.session), SESSION_MAX_AGE) } : {};
      return send(200, { pairingCode, expiresIn: PAIRING_TTL_SEC }, extra);
    }

    if (session.busy) return send(429,{error:"Дождитесь окончания предыдущего запроса."});
    session.busy = true;
    const isPublicRoute = ["/auth/public","/auth/profile","/auth/code"].includes(path);
    let rotated = false;
    const withCookie = (extra = {}) => rotated
      ? { ...extra, "Set-Cookie": cookie("reposcope", sealWeb(session), SESSION_MAX_AGE) }
      : extra;

    try {
      const fresh = await ensureFreshSession(session);
      if (!fresh.session) {
        sessions.delete(session.sid);
        return expired();
      }
      if (fresh.rotated) rotated = true;

      let result;
      const forceRefresh = readHeader(req, "x-reposcope-refresh").trim() === "1";
      if (path === "/auth/projects") {
        if (!forceRefresh && session.projectsCache && session.projectsCache.until > Date.now()) {
          result = { projects: session.projectsCache.projects.slice() };
        } else {
          const runProjects = async () => {
            const {installations} = await api("/user/installations?per_page=100",session.token);
            const projects = [];
            for (const app of installations.slice(0,10)) {
              if (app.suspended_at) continue;
              const page = await api("/user/installations/"+app.id+"/repositories?per_page=100",session.token);
              for (const repo of page.repositories) if (repo.private) projects.push(repo.full_name);
            }
            const sorted = projects.sort();
            session.projectsCache = { projects: sorted, until: Date.now() + SESSION_CACHE_TTL_MS };
            return { projects: sorted.slice() };
          };
          try {
            result = await runProjects();
          } catch (e) {
            if (e?.status === 401 && session.refreshToken && session.refreshUntil > Date.now()) {
              const retried = await ensureFreshSession(session, true);
              if (!retried.session) { sessions.delete(session.sid); return expired(); }
              rotated = true;
              result = await runProjects();
            } else throw e;
          }
        }
      } else if (["/auth/analyze","/auth/public","/auth/profile","/auth/code"].includes(path)) {
        const controller = new AbortController();
        const onClose = () => controller.abort();
        res.once?.("close", onClose);
        const timeoutSignal = AbortSignal.timeout(16000);
        const signal = AbortSignal.any([controller.signal, timeoutSignal]);
        const onAbort = () => req.destroy?.(signal.reason || new Error("Aborted"));
        signal.addEventListener("abort", onAbort, { once: true });
        let raw = "";
        try {
          const decoder = new TextDecoder();
          let bytes = 0;
          for await (const chunk of req) {
            if (signal.aborted) throw signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" });
            const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
            bytes += buf.byteLength;
            if (bytes > 512) return send(413,{error:"Слишком длинная ссылка."}, withCookie());
            raw += decoder.decode(buf, { stream: true });
          }
          raw += decoder.decode();
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
        try {
          let runAction;
          if (path === "/auth/profile") {
            const match = /^([a-zA-Z0-9][a-zA-Z0-9-]{0,38}):([1-9]\d{0,3})$/.exec(raw);
            if (!match) return send(400,{error:"Проверьте имя профиля."}, withCookie());
            runAction = () => listRepos(match[1],Number(match[2]),signal,session.token);
          } else {
            let target;
            try { target = parseTarget(raw); } catch {}
            if (!target?.repo) return send(400,{error:"Укажите владельца и проект."}, withCookie());
            const name = target.owner+"/"+target.repo;
            if (path === "/auth/code") {
              if (session.publicReport?.name?.toLowerCase() !== name.toLowerCase()) {
                return send(409,{error:"Сначала обновите публичный отчёт."}, withCookie());
              }
              runAction = () => cachedPublicCodeSession(target, session.publicReport.files, signal, session.token);
            } else {
              const privateMode = path === "/auth/analyze";
              const key = name.toLowerCase();
              runAction = async () => {
                if (!privateMode && !forceRefresh && session.publicCache) {
                  const cached = session.publicCache.get(key);
                  if (cached && cached.until > Date.now()) {
                    let repository;
                    try {
                      repository = await api("/repos/" + target.owner + "/" + target.repo, session.token, signal);
                      requirePublicRepo(repository, target);
                    } catch (err) {
                      if (err?.status === 404 || err?.status === 403) {
                        session.publicCache.delete(key);
                        if (session.publicReport?.name?.toLowerCase() === key) session.publicReport = null;
                      }
                      throw err;
                    }
                    if (!repository.pushed_at || !cached.pushedAt || repository.pushed_at === cached.pushedAt) {
                      session.publicReport = { name: cached.report.repository.full_name, files: cached.files };
                      return cached.report;
                    }
                  } else if (cached) {
                    session.publicCache.delete(key);
                  }
                }
                const report = await analyzeSession(target,signal,session.token,privateMode);
                const pushedAt = report.repository?.pushed_at ?? null;
                const files = report.sourceFiles || [];
                session.publicReport = privateMode ? null : {name:report.repository.full_name,files};
                publicFields(report);
                delete report.sourceFiles;
                if (!privateMode) {
                  report.sourceFiles=files.map(({path})=>({path}));
                  if (!session.publicCache) session.publicCache = new Map();
                  const entry = { report, files, pushedAt, until: Date.now() + SESSION_CACHE_TTL_MS };
                  const canonicalKey = report.repository.full_name.toLowerCase();
                  session.publicCache.delete(canonicalKey);
                  session.publicCache.set(canonicalKey, entry);
                  while (session.publicCache.size > MAX_PUBLIC_CACHE_PER_SESSION) {
                    const oldest = session.publicCache.keys().next().value;
                    session.publicCache.delete(oldest);
                  }
                }
                return report;
              };
            }
          }
          try {
            result = await runAction();
          } catch (e) {
            if (e?.status === 401 && session.refreshToken && session.refreshUntil > Date.now()) {
              const retried = await ensureFreshSession(session, true);
              if (!retried.session) { sessions.delete(session.sid); return expired(); }
              rotated = true;
              result = await runAction();
            } else throw e;
          }
        } finally {
          res.off?.("close", onClose);
        }
      } else return send(404,{}, withCookie());
      if (await store.isRevoked(session.sid) || sessions.get(session.sid) !== session || session.until <= Date.now()) return expired();
      return send(200,result, withCookie());
    } catch (e) {
      if (e.status === 401) { sessions.delete(session.sid); return expired(); }
      if (e.rateLimited || e.status===429) return send(429,{error:"Лимит вашего аккаунта GitHub исчерпан. Попробуйте позже."}, withCookie());
      if (e.status === 404 || e.status === 403) {
        if (isPublicRoute) {
          const error = path === "/auth/profile"
            ? "Профиль не найден или недоступен на GitHub."
            : e.status === 404
              ? "Публичный репозиторий не найден. Если он приватный, откройте его в приватном режиме."
              : "Нет доступа к этому публичному репозиторию на GitHub.";
          return send(e.status, { error }, withCookie());
        }
        return send(e.status,{error:"Проверьте ссылку и разрешите RepoScope доступ к проекту на GitHub."}, withCookie());
      }
      if (e.name === "TimeoutError") return send(504,{error:"GitHub не ответил вовремя. Повторите попытку."}, withCookie());
      return send(502,{error:"GitHub не ответил. Повторите попытку."}, withCookie());
    } finally { session.busy = false; }
  }

  login.close = () => {
    clearInterval(sweepTimer);
    publicBlobCache.clear();
    store.close();
  };
  login.verifyRequestSession = verifyRequestSession;
  login.resolveClientToken = resolveClientToken;

  return login;
}
