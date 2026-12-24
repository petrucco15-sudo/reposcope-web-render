import { createGuard } from "../server/guard.mjs";
import { personalAI } from "../server/personal.mjs";
import { createLogin } from "../server/login.mjs";
import { createBadgeHandler } from "../server/badge.mjs";
import { createProfileSync } from "../server/profile-sync.mjs";
import { serveDownload } from "./downloads.mjs";
import { createServer } from "node:http";
import worker from "../dist/server/index.js";

const login = createLogin(process.env);
const badge = createBadgeHandler(process.env);
const profileSync = createProfileSync(process.env);
const rawPort = process.env.PORT ?? "8787";
const port = Number(rawPort);
if (!/^\d+$/.test(String(rawPort)) || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Invalid PORT:", rawPort);
  process.exit(1);
}
const host = process.argv.includes("--public") ? "0.0.0.0" : "127.0.0.1";
const site = process.env.SITE_URL || (host==="127.0.0.1" ? "http://127.0.0.1:"+port : "https://reposcope-5z6p.onrender.com");
const siteOrigin = new URL(site).origin;
const logoutOrigins = new Set([siteOrigin]);
if (!process.env.SITE_URL && host==="127.0.0.1") logoutOrigins.add("http://localhost:"+port);
const personal = personalAI(site, worker, process.env);
const guard=createGuard(process.env.RENDER==="true");
const server=createServer({headersTimeout:10000,requestTimeout:20000,keepAliveTimeout:5000,
  connectionsCheckingInterval:5000,maxHeaderSize:16384},async (req, res) => {
  let slot;
  let handled=false;
  res.once("close",()=>{ if (handled) slot?.release?.(); });
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy","same-origin");
  res.setHeader("Permissions-Policy","camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Resource-Policy","same-origin");
  res.setHeader("X-Frame-Options","DENY");
  res.setHeader("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Cache-Control","no-store");
  if (host==="0.0.0.0") res.setHeader("Strict-Transport-Security","max-age=31536000");
  try {
    const method = req.method;
    const base="http://127.0.0.1:"+port;
    if (!req.url || !req.url.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) return res.writeHead(400).end();
    let url;
    try { url = new URL(req.url, base); } catch { return res.writeHead(400).end(); }
    if (url.origin !== base) return res.writeHead(400).end();
    slot=guard(req,url.pathname);
    if (slot.status) {
      if (slot.retry) res.setHeader("Retry-After",String(slot.retry));
      return res.writeHead(slot.status,{"Content-Type":"application/json; charset=utf-8",Connection:"close"}).end(JSON.stringify({error:slot.error}));
    }
    if (url.pathname==="/auth/logout" && req.method==="POST" && req.headers["x-reposcope"]==="1" && logoutOrigins.has(req.headers.origin)) {
      personal.forget(new Headers(req.headers));
    }
    if (url.pathname==="/auth/user-data") {
      if (req.method === "OPTIONS") return await profileSync.handle(req, res, url, null);
      const hasBearer = typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ");
      if (req.method === "POST" && !hasBearer && (!logoutOrigins.has(req.headers.origin) || req.headers["x-reposcope"] !== "1")) {
        return res.writeHead(403, {"Content-Type":"application/json; charset=utf-8"}).end(JSON.stringify({error:"Недопустимый запрос."}));
      }
      const authUser = await login.verifyRequestSession?.(req);
      return await profileSync.handle(req, res, url, authUser);
    }
    if (url.pathname.startsWith("/auth/")) return await login(req, res, url);
    if (url.pathname.startsWith("/badge/")) return await badge.handle(req, res, url);
    if (url.pathname.startsWith("/downloads/")) {
      await serveDownload(req, res, url.pathname);
      return;
    }
    const request = new Request(url, {
      method,
      headers: req.headers,
      ...(method === "GET" || method === "HEAD" ? {} : { body: req, duplex: "half" }),
    });
    const response = url.pathname==="/api/ai" || url.pathname.startsWith("/api/personal")
      ? await personal.route(request, process.env.RENDER==="true" ? req.headers["cf-connecting-ip"] : req.socket.remoteAddress)
      : await worker.fetch(request, {});
    const outHeaders = Object.fromEntries(response.headers);
    const setCookies = response.headers.getSetCookie?.();
    if (setCookies?.length) outHeaders["set-cookie"] = setCookies;
    res.writeHead(response.status, outHeaders);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("Request failed", error?.name || "Error");
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
    } else if (!res.destroyed) {
      res.statusCode = 500;
      res.end();
    }
  } finally {
    handled=true;
    if (res.closed || res.destroyed || res.writableFinished) slot?.release?.();
  }
});
server.maxConnections=320;
server.maxRequestsPerSocket=200;
server.setTimeout(60000);
server.on("error", error => {
  console.error("Server error", error.code || error.name);
  personal.close();
  login.close?.();
  badge.close?.();
  profileSync.close?.();
  process.exitCode = 1;
});
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  personal.close();
  login.close?.();
  badge.close?.();
  profileSync.close?.();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
server.listen(port, host, () => console.log("http://" + host + ":" + port));
