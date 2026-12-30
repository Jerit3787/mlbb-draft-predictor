import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { startApp } from "../main.mjs";
import { MAX_GAMES } from "../profiles.mjs";

const PIN = "123456";
const RESET = fileURLToPath(new URL("../resetPin.mjs", import.meta.url));

async function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "profiles-"));
  mkdirSync(path.join(dir, "web"));
  writeFileSync(path.join(dir, "web/index.html"), "app");
  writeFileSync(path.join(dir, "web/version.json"), JSON.stringify({ commit: "a".repeat(40), server: 1, changes: [] }));
  const dataDir = path.join(dir, "data");
  const start = () => startApp({ port: 0, host: "127.0.0.1", builtinRoot: path.join(dir, "web"), dataDir, updateHosts: "home.ts.net", publicAddress: "https://draft.example.com/" });
  let app = await start();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  /** Sends a request as a browser at `host` would. */
  const call = (pathname, { body, key, host = "home.ts.net", type = "application/json" } = {}) =>
    new Promise((resolve, reject) => {
      const headers = { Host: host, ...(body === undefined ? {} : { "Content-Type": type }), ...(key ? { "X-Profile-Key": key } : {}) };
      const req = http.request(`${app.url}/api/${pathname}`, { method: body === undefined ? "GET" : "POST", headers }, (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, ...JSON.parse(text) }));
      });
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  const restart = async () => {
    await app.close();
    app = await start();
  };
  return { call, dataDir, restart };
}

const game = (id, extra = {}) => ({
  id,
  at: "2026-12-30T10:00:00.000Z",
  signature: "s",
  ourSide: "blue",
  lens: "ranked",
  rankTier: "mythic",
  ourPicks: { exp: 1, jungle: 2, mid: 3, gold: 4, roam: 5 },
  enemyPicks: { exp: 6, jungle: 7, mid: 8, gold: 9, roam: 10 },
  ourBans: [11],
  enemyBans: [12],
  myLane: "mid",
  probability: 0.55,
  result: "won",
  ...extra,
});

test("a profile keeps its games, pool and settings on any device", async (t) => {
  const { call, restart } = await setup(t);
  const made = await call("profiles", { body: { name: " Ali  B ", pin: PIN } });
  assert.equal(made.status, 200);
  assert.equal(made.name, "Ali B");
  assert.deepEqual(made.data, { entries: [], tiers: {}, prefs: {} });
  const changes = { put: [game("g1")], tiers: { 3: "main" }, prefs: { laneFocus: "mid" } };
  assert.equal((await call("profile/changes", { key: made.token, body: changes })).status, 200);
  await restart();

  const phone = await call("profiles/sign-in", { body: { name: "ali b", pin: PIN } });
  assert.deepEqual(phone.data, { entries: [game("g1")], tiers: { 3: "main" }, prefs: { laneFocus: "mid" } });
  assert.notEqual(phone.token, made.token);
  // Each device sends only what it changed, so neither loses the other's game.
  await call("profile/changes", { key: phone.token, body: { put: [game("g3", { at: "2026-12-30T12:00:00.000Z" })] } });
  await call("profile/changes", { key: made.token, body: { put: [game("g2", { at: "2026-12-30T11:00:00.000Z" })], remove: ["g1"], tiers: { 3: null } } });
  const now = await call("profile", { key: phone.token });
  assert.deepEqual(now.data.entries.map(({ id }) => id), ["g2", "g3"]);
  assert.deepEqual(now.data.tiers, {});
});

test("new profiles are made only at the private address, and names are not listed", async (t) => {
  const { call } = await setup(t);
  assert.deepEqual(await call("profiles"), { status: 200, create: true });
  assert.deepEqual(await call("profiles", { host: "draft.example.com" }), { status: 200, create: false });
  assert.equal((await call("profiles", { host: "draft.example.com", body: { name: "Ali", pin: PIN } })).status, 403);
  assert.equal((await call("profiles", { body: { name: "Ali", pin: PIN }, type: "text/plain" })).status, 415);
  assert.equal((await call("profiles", { body: { name: "Ali", pin: "12345" } })).status, 400);
  assert.equal((await call("profiles", { body: { name: "  ", pin: PIN } })).status, 400);
  assert.equal((await call("profiles", { body: { name: "x".repeat(25), pin: PIN } })).status, 400);
  const both = await Promise.all(["Ali", "ALI"].map((name) => call("profiles", { body: { name, pin: PIN } })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
});

test("wrong PINs are refused, then locked, while signed-in devices keep working", async (t) => {
  const { call } = await setup(t);
  const { token } = await call("profiles", { body: { name: "Ali", pin: PIN } });
  const unknown = await call("profiles/sign-in", { body: { name: "Nobody", pin: PIN } });
  const wrong = await call("profiles/sign-in", { body: { name: "Ali", pin: "654321" } });
  assert.deepEqual(unknown, wrong);
  assert.equal(wrong.status, 401);
  // All at once, so the limit must hold for tries that overlap.
  const tries = [];
  for (let i = 0; i < 4; i += 1) {
    tries.push(...(await Promise.all(Array.from({ length: 4 }, () => call("profiles/sign-in", { body: { name: "Ali", pin: "000000" } })))));
  }
  assert.equal(tries.filter(({ status }) => status === 401).length, 9);
  assert.equal((await call("profiles/sign-in", { body: { name: "Ali", pin: PIN } })).status, 429);
  assert.equal((await call("profile", { key: token })).status, 200);
});

test("the public address takes a link instead of a PIN", async (t) => {
  const { call, dataDir } = await setup(t);
  const host = "draft.example.com";
  const { id, token } = await call("profiles", { body: { name: "Ali", pin: PIN } });
  assert.equal((await call("profiles/sign-in", { host, body: { name: "Ali", pin: PIN } })).status, 403);

  const link = await call("profile/link", { key: token, body: {} });
  assert.equal(link.host, host);
  assert.ok(!readFileSync(path.join(dataDir, "profiles", id, "account.json"), "utf8").includes(link.code.split(".")[1]));
  // Two taps at once: the link works for one browser only.
  const [a, b] = await Promise.all([1, 2].map(() => call("profiles/join", { host, body: { code: link.code } })));
  assert.deepEqual([a.status, b.status].sort(), [200, 404]);
  const friend = a.status === 200 ? a : b;
  assert.equal(friend.name, "Ali");
  assert.equal((await call("profile/changes", { host, key: friend.token, body: { put: [game("g")] } })).status, 200);
  assert.equal((await call("profile/rename", { host, key: friend.token, body: { name: "Ali 2" } })).status, 200);
  // A shared browser cannot try PINs or let others in.
  for (const [action, body] of [["pin", { pin: PIN, newPin: "abcdef" }], ["delete", { pin: PIN }], ["link", {}]]) {
    assert.equal((await call(`profile/${action}`, { host, key: friend.token, body })).status, 403, action);
  }
  for (const code of [undefined, "", 5, "x.y", `${id}.`, `../${id}.x`, `${id}.${"0".repeat(32)}`]) {
    assert.equal((await call("profiles/join", { host, body: { code } })).status, 404, String(code));
  }
});

test("a link stops working after a week or a new PIN", async (t) => {
  const { call } = await setup(t);
  const { token } = await call("profiles", { body: { name: "Ali", pin: PIN } });
  const old = await call("profile/link", { key: token, body: {} });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 7 * 24 * 3_600_000 + 1000 });
  assert.equal((await call("profiles/join", { body: { code: old.code } })).status, 404);
  const link = await call("profile/link", { key: token, body: {} });
  await call("profile/pin", { key: token, body: { pin: PIN, newPin: "abcdef" } });
  assert.equal((await call("profiles/join", { body: { code: link.code } })).status, 404);
});

test("only the right key opens a profile", async (t) => {
  const { call } = await setup(t);
  const a = await call("profiles", { body: { name: "A", pin: PIN } });
  const b = await call("profiles", { body: { name: "B", pin: PIN } });
  const secret = a.token.split(".")[1];
  for (const key of [undefined, "", "x", a.id, `${a.id}.`, `${b.id}.${secret}`, `../${a.id}.${secret}`, `${a.id}.${secret}0`]) {
    assert.equal((await call("profile", { key })).status, 401, String(key));
    assert.equal((await call("profile/changes", { key, body: { put: [game("g")] } })).status, 401, String(key));
  }
  assert.equal((await call("profile/constructor", { key: a.token, body: {} })).status, 404);
  assert.equal((await call("profile/changes", { key: a.token })).status, 405);
});

test("rename, new PIN, sign out and delete", async (t) => {
  const { call, dataDir } = await setup(t);
  const { token } = await call("profiles", { body: { name: "Ali", pin: PIN } });
  await call("profiles", { body: { name: "Sam", pin: PIN } });
  const other = await call("profiles/sign-in", { body: { name: "Ali", pin: PIN } });
  assert.equal((await call("profile/rename", { key: token, body: { name: "sam" } })).status, 409);
  assert.equal((await call("profile/rename", { key: token, body: { name: "ALI" } })).name, "ALI");
  assert.equal((await call("profile/pin", { key: token, body: { pin: "wrong!", newPin: "abcdef" } })).status, 401);
  assert.equal((await call("profile/pin", { key: token, body: { pin: PIN, newPin: "abc" } })).status, 400);
  assert.equal((await call("profile/pin", { key: token, body: { pin: PIN, newPin: "abcdef" } })).status, 200);
  assert.equal((await call("profile", { key: other.token })).status, 401);
  assert.equal((await call("profile", { key: token })).status, 200);
  const again = await call("profiles/sign-in", { body: { name: "Ali", pin: "abcdef" } });
  assert.equal((await call("profile/sign-out", { key: again.token, body: {} })).status, 200);
  assert.equal((await call("profile", { key: again.token })).status, 401);
  assert.equal((await call("profile/delete", { key: token, body: { pin: PIN } })).status, 401);
  assert.equal((await call("profile/delete", { key: token, body: { pin: "abcdef" } })).status, 200);
  assert.equal((await call("profile", { key: token })).status, 401);
  assert.equal(readdirSync(path.join(dataDir, "profiles")).length, 1);
});

test("bad games are dropped and the number of games is limited", async (t) => {
  const { call } = await setup(t);
  const { token } = await call("profiles", { body: { name: "Ali", pin: PIN } });
  const odd = game("odd", { extra: "x".repeat(50), probability: "1", ourSide: "?", ourBans: "x", myLane: "<b>", ourPicks: { mid: "3", "<b>": 1 } });
  const { data } = await call("profile/changes", {
    key: token,
    body: { put: [null, 5, {}, game("a", { result: "draw" }), game("x".repeat(65)), odd], tiers: { x: "main", 4: "best", __proto__: "main" }, prefs: { laneFocus: 5, other: "x" } },
  });
  assert.equal(data.entries.length, 1);
  const [clean] = data.entries;
  assert.deepEqual([clean.extra, clean.probability, clean.ourSide, clean.ourBans, clean.myLane, clean.ourPicks], [undefined, null, "blue", [], null, { mid: null }]);
  assert.deepEqual([data.tiers, data.prefs], [{}, {}]);
  const many = Array.from({ length: MAX_GAMES + 5 }, (_, i) => game(`g${i}`, { at: new Date(1.8e12 + i * 1000).toISOString() }));
  const full = await call("profile/changes", { key: token, body: { put: many } });
  assert.equal(full.data.entries.length, MAX_GAMES);
  assert.equal(full.data.entries.at(-1).id, `g${MAX_GAMES + 4}`);
  // Repeated, because the answer must arrive while the browser is still sending.
  for (let i = 0; i < 20; i += 1) {
    assert.equal((await call("profile/changes", { key: token, body: { put: ["x".repeat(4000 * 1024)] } })).status, 413);
  }
  assert.equal((await call("profile/changes", { key: token, body: [] })).status, 400);
});

test("the owner can reset a forgotten PIN while the server runs", async (t) => {
  const { call, dataDir } = await setup(t);
  const { id, token } = await call("profiles", { body: { name: "Ali", pin: PIN } });
  assert.ok(!readFileSync(path.join(dataDir, "profiles", id, "account.json"), "utf8").includes(PIN));
  const text = execFileSync(process.execPath, [RESET, "ali"], { env: { ...process.env, DATA_DIR: dataDir }, encoding: "utf8" });
  const pin = text.match(/: (\d{8})/)[1];
  assert.equal((await call("profile", { key: token })).status, 401);
  assert.equal((await call("profiles/sign-in", { body: { name: "Ali", pin } })).status, 200);
});
