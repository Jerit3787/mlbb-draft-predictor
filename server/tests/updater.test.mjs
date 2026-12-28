import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createRegistry, parseImage } from "../registry.mjs";
import { createUpdater } from "../updater.mjs";
import { TOKEN, release, startRegistry, writeWeb } from "./fakeRegistry.mjs";

const OLD = release("a", 1);
const NEW = release("b", 8);
const NEWER = release("c", 15);

async function setup(t, { builtin = OLD, token = TOKEN } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "updater-"));
  const registry = await startRegistry();
  t.after(async () => {
    await registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const builtinRoot = path.join(dir, "builtin");
  const dataDir = path.join(dir, "data");
  writeWeb(builtinRoot, builtin);
  const open = () =>
    createUpdater({ builtinRoot, dataDir, registry: createRegistry({ image: registry.image, token }) });
  return { registry, builtinRoot, dataDir, open, updater: await open() };
}

const served = (updater) => JSON.parse(readFileSync(path.join(updater.root(), "version.json"))).commit;

test("parseImage reads host, repository and tag", () => {
  assert.deepEqual(parseImage("ghcr.io/Owner/app"), {
    host: "ghcr.io",
    repository: "owner/app",
    owner: "owner",
    tag: "latest",
  });
  assert.equal(parseImage("localhost:5000/a/b:v2").tag, "v2");
  assert.throws(() => parseImage("nonsense"));
});

test("check finds a newer release and changes nothing", async (t) => {
  const { registry, updater } = await setup(t);
  registry.publish(NEW);
  await updater.check();
  const status = updater.status();
  assert.equal(status.current.commit, OLD.commit);
  assert.equal(status.latest.commit, NEW.commit);
  assert.equal(status.available, true);
  assert.equal(served(updater), OLD.commit);
});

test("the running release is not offered as an update", async (t) => {
  const { registry, updater } = await setup(t, { builtin: NEW });
  registry.publish(NEW);
  await updater.check();
  assert.equal(updater.status().available, false);
});

test("an older published release is not offered", async (t) => {
  const { registry, updater } = await setup(t, { builtin: NEWER });
  registry.publish(NEW);
  await updater.check();
  assert.equal(updater.status().available, false);
});

test("install switches, survives a restart, and rollback returns", async (t) => {
  const { registry, updater, open } = await setup(t);
  registry.publish(NEW);
  await updater.install();
  assert.equal(served(updater), NEW.commit);
  assert.equal(updater.status().previous.commit, OLD.commit);

  const restarted = await open();
  assert.equal(served(restarted), NEW.commit);
  await restarted.rollback();
  assert.equal(served(restarted), OLD.commit);
  assert.equal(served(await open()), OLD.commit);
});

test("automatic updates install, but skip a version the user left", async (t) => {
  const { registry, updater } = await setup(t);
  registry.publish(NEW);
  await updater.tick();
  assert.equal(served(updater), OLD.commit, "off by default");
  await updater.setAuto(true);
  await updater.tick();
  assert.equal(served(updater), NEW.commit);
  await updater.rollback();
  await updater.tick();
  assert.equal(served(updater), OLD.commit);
  registry.publish(NEWER);
  await updater.tick();
  assert.equal(served(updater), NEWER.commit);
});

test("a skipped version can still be installed by hand", async (t) => {
  const { registry, updater } = await setup(t);
  registry.publish(NEW);
  await updater.install();
  await updater.rollback();
  await updater.install();
  assert.equal(served(updater), NEW.commit);
});

test("a damaged download changes nothing", async (t) => {
  const { registry, updater, dataDir } = await setup(t);
  registry.publish(NEW);
  await updater.check();
  registry.state.corrupt = true;
  await assert.rejects(updater.install());
  assert.equal(served(updater), OLD.commit);
  assert.deepEqual(readdirSync(path.join(dataDir, "releases")), []);
  registry.state.corrupt = false;
  await updater.install();
  assert.equal(served(updater), NEW.commit);
});

test("a release with missing heroes or the wrong commit is refused", async (t) => {
  const { registry, updater } = await setup(t);
  registry.publish(NEW, { heroes: 3 });
  await assert.rejects(updater.install(), /incomplete/);
  const { webLayer } = await import("./fakeRegistry.mjs");
  registry.publish(NEW, { layer: webLayer(NEWER) });
  await assert.rejects(updater.install(), /incomplete/);
  assert.equal(served(updater), OLD.commit);
});

test("a release that needs a newer server asks for docker compose pull", async (t) => {
  const { registry, updater } = await setup(t);
  registry.publish({ ...NEW, server: 99 });
  await updater.check();
  assert.equal(updater.status().needsPull, true);
  await assert.rejects(updater.install(), /docker compose pull/);
  await updater.setAuto(true);
  await updater.tick();
  assert.equal(served(updater), OLD.commit);
});

test("a pulled image that is newer replaces the downloaded release", async (t) => {
  const { registry, updater, builtinRoot, open } = await setup(t);
  registry.publish(NEW);
  await updater.install();
  writeWeb(builtinRoot, NEWER);
  assert.equal(served(await open()), NEWER.commit);
});

test("a missing or damaged download falls back to the built-in app", async (t) => {
  const { registry, updater, dataDir, open } = await setup(t);
  registry.publish(NEW);
  await updater.install();
  rmSync(path.join(dataDir, "releases", NEW.commit, "index.html"));
  assert.equal(served(await open()), OLD.commit);
});

test("only the running and previous downloads are kept", async (t) => {
  const { registry, updater, dataDir } = await setup(t);
  for (const info of [NEW, NEWER, release("d", 22)]) {
    registry.publish(info);
    await updater.install();
  }
  assert.equal(readdirSync(path.join(dataDir, "releases")).length, 2);
  assert.ok(existsSync(path.join(dataDir, "releases", NEWER.commit)));
});

test("a refused token is explained and keeps the app running", async (t) => {
  const { registry, updater } = await setup(t, { token: "wrong" });
  registry.publish(NEW);
  await assert.rejects(updater.check(), /read:packages/);
  assert.match(updater.status().error, /read:packages/);
  assert.equal(served(updater), OLD.commit);
});

test("two updates at once: the second is turned away", async (t) => {
  const { registry, updater } = await setup(t);
  registry.publish(NEW);
  const first = updater.install();
  await assert.rejects(updater.install(), /already/);
  await first;
  assert.equal(served(updater), NEW.commit);
});

test("an image without release info can still be updated", async (t) => {
  const { registry, updater } = await setup(t, { builtin: null });
  registry.publish(NEW);
  await updater.check();
  assert.equal(updater.status().available, true);
});
