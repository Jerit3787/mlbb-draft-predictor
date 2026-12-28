import http from "node:http";
import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, "../web");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function send(res, status, body = "", headers = {}) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
  res.end(body);
}

/** Serves files from the folder that getRoot() names, asked again on every request. */
export function createStaticHandler(getRoot) {
  return async (req, res) => {
    const rootDir = path.resolve(getRoot());
    if (req.method !== "GET" && req.method !== "HEAD") {
      send(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
      send(res, 400, "Bad Request");
      return;
    }

    if (pathname.includes("\0")) {
      send(res, 403, "Forbidden");
      return;
    }

    let relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(rootDir, relativePath);
    const rel = path.relative(rootDir, filePath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      send(res, 403, "Forbidden");
      return;
    }

    let info;
    try {
      info = await stat(filePath);
      if (info.isDirectory()) {
        filePath = path.join(filePath, "index.html");
        info = await stat(filePath);
      }
    } catch {
      send(res, 404, "Not Found");
      return;
    }

    try {
      const data = await readFile(filePath);
      const type = MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": info.size,
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else res.end(data);
    } catch {
      send(res, 500, "Internal Server Error");
    }
  };
}

export async function startServer({ root = DEFAULT_ROOT, port = 5173, host = "127.0.0.1" } = {}) {
  const server = http.createServer(createStaticHandler(() => root));

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  return { server, port: actualPort, url: `http://${host}:${actualPort}` };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 5173);
  const { url } = await startServer({ port });
  console.log(`Draft Room running at ${url}`);
}
