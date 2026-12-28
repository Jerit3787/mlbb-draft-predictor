import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { startApp } from "../main.mjs";
import { TOKEN, release, startRegistry, writeWeb } from "./fakeRegistry.mjs";

const PASSWORD = "correct horse";

async function setup(t, overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "app-"));
  const registry = await startRegistry();
  writeWeb(path.join(dir, "web"), release("a", 1));
  registry.publish(release("b", 8));
  const app = await startApp({
    port: 0,
    host: "127.0.0.1",
    builtinRoot: path.join(dir, "web"),
    dataDir: path.join(dir, "data"),
    image: registry.image,
    token: TOKEN,
    password: PASSWORD,
    ...overrides,
  });
  t.after(async () => {
    await app.close();
    await registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (action, password = PASSWORD, body = {}) =>
    fetch(`${app.url}/api/update/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Update-Password": password },
      body: JSON.stringify(body),
    });
  const status = async () => (await fetch(`${app.url}/api/update/status`)).json();
  return { app, post, status };
}

test("serves the app, health and status without a password", async (t) => {
  const { app, status } = await setup(t);
  assert.equal((await fetch(app.url)).status, 200);
  assert.equal((await fetch(`${app.url}/api/health`)).status, 200);
  const body = await status();
  assert.equal(body.current.commit, release("a", 1).commit);
  assert.ok(!JSON.stringify(body).includes(TOKEN) && !JSON.stringify(body).includes(PASSWORD));
});

test("install switches the served files without a restart", async (t) => {
  const { app, post } = await setup(t);
  const response = await post("install");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).current.commit, release("b", 8).commit);
  assert.match(await (await fetch(app.url)).text(), /bbbb/);
  assert.equal((await post("rollback")).status, 200);
  assert.match(await (await fetch(app.url)).text(), /aaaa/);
});

test("every change needs the right password", async (t) => {
  const { post, status } = await setup(t);
  for (const action of ["check", "install", "rollback", "auto"]) {
    assert.equal((await post(action, "wrong")).status, 401, action);
    assert.equal((await post(action, "")).status, 401, action);
  }
  assert.equal((await status()).current.commit, release("a", 1).commit);
});

test("guessing is paused after ten wrong passwords", async (t) => {
  const { post } = await setup(t);
  for (let i = 0; i < 10; i += 1) assert.equal((await post("check", `guess ${i}`)).status, 401);
  assert.equal((await post("check", PASSWORD)).status, 429);
});

test("without a password set, changes are off", async (t) => {
  const { post, status } = await setup(t, { password: "" });
  assert.equal((await post("install", "")).status, 403);
  assert.equal((await status()).passwordSet, false);
});

test("without a token, the app still runs and says what is missing", async (t) => {
  const { post, status } = await setup(t, { token: "" });
  assert.equal((await status()).tokenSet, false);
  const response = await post("check");
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /GHCR_TOKEN/);
});

test("the automatic switch is saved and checked", async (t) => {
  const { post, status } = await setup(t);
  assert.equal((await post("auto", PASSWORD, { enabled: true })).status, 200);
  assert.equal((await status()).auto, true);
  assert.equal((await post("auto", PASSWORD, { enabled: "yes" })).status, 400);
});

test("unknown actions, GET changes and oversized bodies are refused", async (t) => {
  const { app, post } = await setup(t);
  assert.equal((await post("nope")).status, 404);
  assert.equal((await fetch(`${app.url}/api/update/install`)).status, 405);
  assert.equal((await post("auto", PASSWORD, { enabled: true, pad: "x".repeat(5000) })).status, 413);
});

test("the recovery page does not depend on the app files", async (t) => {
  const { app } = await setup(t);
  const response = await fetch(`${app.url}/recover`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /previous version/i);
});

test("a malformed address is refused without stopping the server", async (t) => {
  const { app } = await setup(t);
  const { port } = new URL(app.url);
  const reply = await new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () =>
      socket.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
    );
    let text = "";
    socket.on("data", (chunk) => (text += chunk)).on("end", () => resolve(text)).on("error", reject);
  });
  assert.match(reply, /^HTTP\/1\.1 400/);
  assert.equal((await fetch(`${app.url}/api/health`)).status, 200);
});
