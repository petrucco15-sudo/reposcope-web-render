import { createGuard } from "../server/guard.mjs";
import { personalAI } from "../server/personal.mjs";
import { createLogin } from "../server/login.mjs";
import { serveDownload } from "./downloads.mjs";
import { createServer } from "node:http";
import worker from "../dist/server/index.js";

const login = createLogin(process.env);
const port = Number(process.env.PORT ?? 8787);
const host = process.argv.includes("--public") ? "0.0.0.0" : "127.0.0.1";
const personal = personalAI(process.env.SITE_URL || (host==="127.0.0.1" ? "http://127.0.0.1:"+port : "https://reposcope-5z6p.onrender.com"),worker,process.env);
const guard=createGuard(process.env.RENDER==="true");
const server=createServer({headersTimeout:10000,requestTimeout:20000,keepAliveTimeout:5000,
  connectionsCheckingInterval:5000,maxHeaderSize:16384},async (req, res) => {
  let slot;
  let handled=false;
  res.once("close",()=>{ if (handled) slot?.release?.(); });
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy","same-origin");
  res.setHeader("X-Frame-Options","DENY");
  res.setHeader("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Cache-Control","no-store");
  if (host==="0.0.0.0") res.setHeader("Strict-Transport-Security","max-age=31536000");
  try {
    const method = req.method;
    const base="http://127.0.0.1:"+port;
    if (!req.url.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) return res.writeHead(400).end();
    const url = new URL(req.url,base);
    slot=guard(req,url.pathname);
    if (slot.status) {
      if (slot.retry) res.setHeader("Retry-After",String(slot.retry));
      return res.writeHead(slot.status,{"Content-Type":"application/json; charset=utf-8",Connection:"close"}).end(JSON.stringify({error:slot.error}));
    }
    if (url.pathname==="/auth/logout" && req.method==="POST" && req.headers["x-reposcope"]==="1" && req.headers.origin===new URL(process.env.SITE_URL || "https://reposcope-5z6p.onrender.com").origin) personal.forget(new Headers(req.headers));
    if (url.pathname.startsWith("/auth/")) return await login(req, res, url);
    if (url.pathname.startsWith("/downloads/")) {
      await serveDownload(req, res, url.pathname);
      return;
    }
    const request = new Request(url, {
      method,
      headers: req.headers,
      ...(method === "GET" || method === "HEAD" ? {} : { body: req, duplex: "half" }),
    });
    const response = url.pathname==="/api/ai" || url.pathname.startsWith("/api/personal") ? await personal.route(request,process.env.RENDER==="true" ? req.headers["cf-connecting-ip"] : req.socket.remoteAddress) : await worker.fetch(request, {});
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("Request failed", error.name);
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  } finally {
    handled=true;
    if (res.destroyed || res.writableFinished) slot?.release?.();
  }
});
server.maxConnections=320;
server.maxRequestsPerSocket=200;
server.setTimeout(60000);
server.listen(port, host, () => console.log("http://" + host + ":" + port));
