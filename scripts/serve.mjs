import { createLogin } from "../server/login.mjs";
import { serveDownload } from "./downloads.mjs";
import { createServer } from "node:http";
import worker from "../dist/server/index.js";

const login = createLogin(process.env);
const port = Number(process.env.PORT ?? 8787);
const host = process.argv.includes("--public") ? "0.0.0.0" : "127.0.0.1";
createServer(async (req, res) => {
  try {
    const method = req.method;
    const url = new URL(req.url, "http://127.0.0.1:" + port);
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
    const response = await worker.fetch(request, process.env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("Request failed", error.name);
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  }
}).listen(port, host, () => console.log("http://" + host + ":" + port));
