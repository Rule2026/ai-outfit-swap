#!/usr/bin/env node
/*
 * 零依赖本地服务器：
 *   1) 提供静态页面
 *   2) /proxy 转发请求到任意模型接口，解决浏览器 CORS 限制
 *      （真实地址放在请求头 X-Target-URL 里）
 *
 * 用法：node server.js   然后打开 http://localhost:5173
 * 在「模型设置」里把 CORS 代理填成 /proxy 即可。
 */
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 5173;
const ROOT = __dirname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".json": "application/json" };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};

function proxy(req, res) {
  const target = req.headers["x-target-url"];
  let url;
  try { url = new URL(target); } catch { res.writeHead(400, CORS); return res.end('{"message":"缺少或非法的 X-Target-URL"}'); }
  if (!/^https?:$/.test(url.protocol)) { res.writeHead(400, CORS); return res.end('{"message":"只支持 http/https"}'); }

  const headers = { ...req.headers };
  for (const h of ["host", "origin", "referer", "x-target-url", "connection", "content-length"]) delete headers[h];

  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    if (body.length) headers["content-length"] = body.length;
    const lib = url.protocol === "https:" ? https : http;
    const up = lib.request(url, { method: req.method, headers }, (r) => {
      const h = { ...r.headers, ...CORS };
      delete h["access-control-allow-origin"]; Object.assign(h, CORS);
      res.writeHead(r.statusCode, h);
      r.pipe(res);
    });
    up.on("error", (e) => { res.writeHead(502, CORS); res.end(JSON.stringify({ message: "代理请求失败：" + e.message })); });
    up.setTimeout(300000, () => up.destroy(new Error("上游超时")));
    up.end(body);
  });
}

http.createServer((req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
  if (req.url.startsWith("/proxy")) return proxy(req, res);

  const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(ROOT, p === "/" ? "index.html" : p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file).toLowerCase()] || "application/octet-stream" });
    res.end(data);
  });
}).listen(PORT, () => console.log(`一键换装已启动：http://localhost:${PORT}`));
