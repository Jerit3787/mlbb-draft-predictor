/** A small in-memory container registry with GHCR's token sign-in, for tests. */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const TOKEN = "test-token";
const sha = (buffer) => `sha256:${createHash("sha256").update(buffer).digest("hex")}`;

export function release(commit, day, extra = {}) {
  return {
    commit: commit.repeat(40).slice(0, 40),
    committedAt: `2026-12-${String(day).padStart(2, "0")}T00:00:00Z`,
    server: 1,
    changes: [],
    ...extra,
  };
}

export function writeWeb(dir, info, { heroes = 134, marker = "" } = {}) {
  mkdirSync(path.join(dir, "js"), { recursive: true });
  mkdirSync(path.join(dir, "data"), { recursive: true });
  writeFileSync(path.join(dir, "index.html"), `<html>${marker || info?.commit}</html>`);
  writeFileSync(path.join(dir, "js/app.js"), "export {};\n");
  writeFileSync(
    path.join(dir, "data/draft-data.json"),
    JSON.stringify({ heroes: Array.from({ length: heroes }, (_, id) => ({ id })), model: {} })
  );
  if (info) writeFileSync(path.join(dir, "version.json"), JSON.stringify(info));
}

export function webLayer(info, options) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "layer-"));
  try {
    writeWeb(path.join(dir, "app/web"), info, options);
    execFileSync("tar", ["-czf", path.join(dir, "layer.tgz"), "-C", dir, "app"]);
    return readFileSync(path.join(dir, "layer.tgz"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function startRegistry() {
  const blobs = new Map();
  const manifests = new Map();
  const state = { requests: [], corrupt: false };
  const put = (buffer) => {
    blobs.set(sha(buffer), buffer);
    return { digest: sha(buffer), size: buffer.length };
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    state.requests.push(url.pathname);
    if (url.pathname === "/token") {
      const expected = `Basic ${Buffer.from(`owner:${TOKEN}`).toString("base64")}`;
      if (req.headers.authorization !== expected) return res.writeHead(403).end("{}");
      return res.end(JSON.stringify({ token: "bearer-1" }));
    }
    if (req.headers.authorization !== "Bearer bearer-1") {
      const { port } = server.address();
      res.setHeader(
        "WWW-Authenticate",
        `Bearer realm="http://localhost:${port}/token",service="ghcr.io",scope="repository:owner/app:pull"`
      );
      return res.writeHead(401).end("{}");
    }
    const [, kind, key] = url.pathname.match(/^\/v2\/owner\/app\/(manifests|blobs)\/(.+)$/) ?? [];
    const body = kind === "manifests" ? manifests.get(key) : blobs.get(key);
    if (!body) return res.writeHead(404).end("{}");
    if (kind === "blobs" && state.corrupt) return res.end(Buffer.concat([body, Buffer.from("x")]));
    return res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));

  return {
    state,
    image: `localhost:${server.address().port}/owner/app:latest`,
    close: () => new Promise((resolve) => server.close(resolve)),
    publish(info, options) {
      const config = put(
        Buffer.from(JSON.stringify({ config: { Labels: { "draftroom.release": JSON.stringify(info) } } }))
      );
      const base = put(Buffer.from("base layer"));
      const web = put(options?.layer ?? webLayer(info, options));
      const manifest = Buffer.from(JSON.stringify({ config, layers: [base, web] }));
      manifests.set(sha(manifest), manifest);
      manifests.set(
        "latest",
        Buffer.from(
          JSON.stringify({
            manifests: [
              { digest: "sha256:none", platform: { os: "unknown", architecture: "unknown" } },
              { digest: sha(manifest), platform: { os: "linux", architecture: "amd64" } },
            ],
          })
        )
      );
    },
  };
}
