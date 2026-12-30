/** The container's server: the app files, update controls under /api/update, and profiles. */
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createStaticHandler } from "../scripts/serve.mjs";
import { HttpError, readBody } from "./http.mjs";
import { createProfiles } from "./profiles.mjs";
import { createRegistry } from "./registry.mjs";
import { createUpdater } from "./updater.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_WRONG_PASSWORDS = 10;
const LOCK_MS = 60_000;
const FIRST_CHECK_MS = 10_000;

const digest = (text) => createHash("sha256").update(text).digest();

function passwordCheck(password) {
  let wrong = [];
  return (header) => {
    if (!password) throw new HttpError(403, "Set UPDATE_PASSWORD on the server to use this.");
    const now = Date.now();
    wrong = wrong.filter((at) => now - at < LOCK_MS);
    if (wrong.length >= MAX_WRONG_PASSWORDS) {
      throw new HttpError(429, "Too many wrong passwords. Wait a minute.");
    }
    let given = "";
    try {
      // Browsers send it URI-encoded, because headers cannot carry every character.
      given = decodeURIComponent(header ?? "");
    } catch {
      // Not valid, so it stays empty and is refused.
    }
    if (!timingSafeEqual(digest(given), digest(password))) {
      wrong.push(now);
      throw new HttpError(401, "Wrong password.");
    }
  };
}

/** "https://Draft.example.com:8443/" and "draft.example.com." both give "draft.example.com". */
function hostName(address) {
  const url = `http://${address.replace(/^https?:\/\//i, "")}`;
  return URL.canParse(url) ? new URL(url).hostname.replace(/\.$/, "") : "";
}

/**
 * Says whether a request came to a private address: one that may show the update controls and make profiles.
 * Tailscale Serve and Cloudflare Tunnel both pass on the address the browser asked for.
 */
function updateGate(setting) {
  const entries = setting.split(/[\s,]+/).filter(Boolean);
  const allowed = new Set(entries.map(hostName).filter(Boolean));
  return ({ headers }) => {
    // Nothing chosen: open everywhere except through Cloudflare, which is the public internet.
    if (entries.length === 0) return !headers["cf-ray"];
    return allowed.has(hostName(headers.host ?? ""));
  };
}

export async function startApp({
  port = 8080,
  host = "0.0.0.0",
  builtinRoot,
  dataDir,
  image,
  token = "",
  password = "",
  updateHosts = "",
  publicAddress = "",
  checkHours = 0,
}) {
  const updater = await createUpdater({
    builtinRoot,
    dataDir,
    registry: token && image ? createRegistry({ image, token }) : null,
  });
  const serveFile = createStaticHandler(() => updater.root());
  const checkPassword = passwordCheck(password);
  const mayUpdate = updateGate(updateHosts);
  const profiles = createProfiles({ dataDir, publicHost: hostName(publicAddress) });
  const recoverPage = await readFile(path.join(HERE, "recover.html"));

  const status = () => ({
    ...updater.status(),
    tokenSet: Boolean(token),
    passwordSet: Boolean(password),
  });
  const actions = {
    check: () => updater.check(),
    install: () => updater.install(),
    rollback: () => updater.rollback(),
    auto: ({ enabled }) => {
      if (typeof enabled !== "boolean") throw new Error("enabled must be true or false.");
      return updater.setAuto(enabled);
    },
  };

  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    const json = (code, body) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (!URL.canParse(req.url, "http://localhost")) throw new HttpError(400, "Not a valid address.");
      const { pathname } = new URL(req.url, "http://localhost");
      if (pathname === "/recover") {
        if (!mayUpdate(req)) throw new HttpError(404, "Not found.");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(recoverPage);
      }
      if (!pathname.startsWith("/api/")) return await serveFile(req, res);
      if (pathname === "/api/health") return json(200, { ok: true });
      if (/^\/api\/profiles?(\/|$)/.test(pathname)) {
        const body = await profiles.handle(req, pathname, mayUpdate(req)).catch((error) => {
          if (error instanceof HttpError) throw error;
          // File errors name folders on the server, so they go to its log only.
          console.error(`Profiles: ${error.message}`);
          throw new HttpError(500, "The server could not do this. Its log says why.");
        });
        return json(200, body);
      }
      if (pathname.startsWith("/api/update/") && !mayUpdate(req)) {
        // An open page still learns that there is a new version, and reloads itself.
        const commit = updater.status().current?.commit ?? null;
        return json(403, { error: "Updates are not available at this address.", commit });
      }
      if (pathname === "/api/update/status") return json(200, status());

      const name = pathname.replace("/api/update/", "");
      if (!Object.hasOwn(actions, name)) throw new HttpError(404, "Not found.");
      if (req.method !== "POST") throw new HttpError(405, "Use POST.");
      const body = await readBody(req);
      checkPassword(req.headers["x-update-password"]);
      await actions[name](body);
      return json(200, status());
    } catch (error) {
      return json(error.status ?? 400, { error: error.message });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const timers = [];
  if (token && checkHours > 0) {
    const tick = () => updater.tick().catch((error) => console.error(`Update check: ${error.message}`));
    timers.push(setTimeout(tick, FIRST_CHECK_MS), setInterval(tick, checkHours * 3_600_000));
  }

  return {
    url: `http://${host}:${server.address().port}`,
    close: () => {
      timers.forEach(clearTimeout);
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { env } = process;
  const app = await startApp({
    port: Number(env.PORT || 8080),
    builtinRoot: path.resolve(HERE, "../web"),
    dataDir: env.DATA_DIR || "/data",
    image: env.UPDATE_IMAGE,
    token: env.GHCR_TOKEN,
    password: env.UPDATE_PASSWORD,
    updateHosts: env.UPDATE_HOSTS,
    publicAddress: env.PUBLIC_ADDRESS,
    checkHours: Number(env.UPDATE_CHECK_HOURS || 6),
  });
  console.log(`Draft Room running at ${app.url}`);
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => app.close().then(() => process.exit(0)));
  }
}
