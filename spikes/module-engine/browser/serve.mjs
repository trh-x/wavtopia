// Serves the spike page, dist/engine.mjs and a folder of modules, and prints
// test results the page POSTs to /result.
// Usage: node serve.mjs <modulesDir> [host] [port]
// With HTTPS=1 it serves HTTPS with a self-signed certificate (made with
// openssl in build/), because browsers only allow AudioWorklet on HTTPS or
// localhost. A phone will warn about the certificate; accept it to continue.
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [modulesDir, host = "127.0.0.1", port = "8765"] = process.argv.slice(2);
const titles = existsSync(join(modulesDir, "titles.json")) ? JSON.parse(readFileSync(join(modulesDir, "titles.json"), "utf8")) : {};
const types = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".json": "application/json" };

const handler = (req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (req.method === "POST" && url === "/result") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { console.log(body); res.end(); });
    return;
  }
  let file = null;
  if (url === "/" || url === "/index.html") file = join(here, "index.html");
  else if (url === "/engine.mjs") file = join(here, "..", "dist", "engine.mjs");
  else if (url === "/modules/") {
    const list = readdirSync(modulesDir).filter((f) => /\.(xm|it|s3m|mod)$/i.test(f))
      .map((f) => ({ file: f, title: titles[f.split(".")[0]] || f }))
      .sort((a, b) => a.title.localeCompare(b.title));
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(list));
  } else if (url.startsWith("/modules/")) file = join(modulesDir, basename(url));
  else if (/^\/[a-z]+\.mjs$/.test(url)) file = join(here, url.slice(1));
  if (!file || !existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", types[extname(file)] || "application/octet-stream");
  res.end(readFileSync(file));
};

if (process.env.HTTPS === "1") {
  const dir = join(here, "..", "build", "cert");
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  if (!existsSync(cert)) {
    mkdirSync(dir, { recursive: true });
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30",
      "-subj", "/CN=wavtopia-spike", "-keyout", key, "-out", cert], { stdio: "ignore" });
  }
  createHttps({ key: readFileSync(key), cert: readFileSync(cert) }, handler)
    .listen(Number(port), host, () => console.error(`serving on https://${host}:${port}/`));
} else {
  createHttp(handler).listen(Number(port), host, () => console.error(`serving on http://${host}:${port}/`));
}
