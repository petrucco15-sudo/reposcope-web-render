import { personalAI } from "../server/personal.mjs";
import { createLogin } from "../server/login.mjs";
import { serveDownload } from "./downloads.mjs";
import { createServer } from "node:http";
import worker from "../dist/server/index.js";

const login = createLogin(process.env);
const port = Number(process.env.PORT ?? 8787);
const host = process.argv.includes("--public") ? "0.0.0.0" : "127.0.0.1";
const personal = personalAI(process.env.SITE_URL || (host==="127.0.0.1" ? "http://127.0.0.1:"+port : "https://reposcope-5z6p.onrender.com"),worker,process.env);
createServer(async (req, res) => {
  try {
    const method = req.method;
    const url = new URL(req.url, "http://127.0.0.1:" + port);
    if (url.pathname==="/auth/logout" && req.method==="POST" && req.headers["x-reposcope"]==="1") personal.forget(new Headers(req.headers));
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
    const response = url.pathname==="/api/ai" || url.pathname.startsWith("/api/personal") ? await personal.route(request) : await worker.fetch(request, {});
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("Request failed", error.name);
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  }
}).listen(port, host, () => console.log("http://" + host + ":" + port));
