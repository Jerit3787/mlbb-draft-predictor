import assert from "node:assert/strict";
import test from "node:test";

import { PROFILES_STORAGE_KEY, applyChanges, createProfiles, diffProfile } from "../js/profiles.js";

const game = (id, extra = {}) => ({ id, at: `2026-12-30T10:00:0${id.length}.000Z`, result: "won", ...extra });
const add = (entry) => (data) => ({ ...data, entries: [...data.entries, entry] });
const ids = (profiles) => profiles.data().entries.map(({ id }) => id);

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}

/** A server with one profile, "Ali", that can go offline or refuse keys. */
function fakeServer() {
  const server = { data: { entries: [], tiers: {}, prefs: {} }, name: "Ali", error: null, calls: [], hold: null };
  server.request = async (path, { key, body } = {}) => {
    server.calls.push(path);
    const sent = structuredClone(body);
    if (server.hold) await server.hold;
    if (server.error) throw server.error;
    if (path === "profiles" && !sent) return { create: true };
    if (path === "profiles" || path === "profiles/sign-in") {
      return { id: "p1", name: server.name, token: `key${server.calls.length}`, data: structuredClone(server.data) };
    }
    assert.ok(key);
    if (path === "profile/changes") server.data = applyChanges(server.data, sent);
    if (path === "profile/rename") server.name = sent.name;
    return structuredClone({ name: server.name, data: server.data });
  };
  return server;
}

test("the difference between two copies brings one to the other", () => {
  const base = { entries: [game("a"), game("bb")], tiers: { 1: "main", 2: "comfort" }, prefs: { laneFocus: "mid" } };
  assert.equal(diffProfile(base, structuredClone(base)), null);
  const data = { entries: [game("bb", { result: "lost" }), game("ccc")], tiers: { 2: "main", 3: "learning" }, prefs: { laneFocus: "exp", rankTier: "epic" } };
  const changes = diffProfile(base, data);
  assert.deepEqual(changes.remove, ["a"]);
  assert.deepEqual(changes.tiers, { 1: null, 2: "main", 3: "learning" });
  assert.deepEqual(applyChanges(base, changes), data);
});

test("two devices add games without losing the other's", async () => {
  const server = fakeServer();
  const phone = createProfiles({ storage: fakeStorage(), request: server.request });
  const pc = createProfiles({ storage: fakeStorage(), request: server.request });
  await phone.create("Ali", "123456");
  await pc.signIn("Ali", "123456");
  phone.update(add(game("a")));
  pc.update(add(game("bb")));
  assert.equal(pc.status(), "sending");
  await Promise.all([phone.sync(), pc.sync()]);
  await phone.sync();
  assert.deepEqual(ids(phone), ["a", "bb"]);
  assert.equal(phone.status(), "saved");
});

test("changes made offline, or during a request, are sent later", async () => {
  const server = fakeServer();
  const storage = fakeStorage();
  let profiles = createProfiles({ storage, request: server.request });
  await profiles.create("Ali", "123456");
  server.error = new TypeError("Failed to fetch");
  profiles.update(add(game("a")));
  await profiles.sync();
  assert.equal(profiles.status(), "offline");
  // The page is closed and opened again.
  profiles = createProfiles({ storage, request: server.request });
  assert.deepEqual(ids(profiles), ["a"]);
  assert.ok(profiles.hasUnsent());
  server.error = null;
  let release;
  server.hold = new Promise((resolve) => (release = resolve));
  const syncing = profiles.sync();
  profiles.update(add(game("bb")));
  release();
  await syncing;
  assert.deepEqual(server.data.entries.map(({ id }) => id), ["a", "bb"]);
  assert.equal(profiles.status(), "saved");
});

test("a device signed out by the server keeps unsent games until the next sign-in", async () => {
  const server = fakeServer();
  const profiles = createProfiles({ storage: fakeStorage(), request: server.request });
  await profiles.create("Ali", "123456");
  server.error = Object.assign(new Error("Sign in again."), { status: 401 });
  profiles.update(add(game("a")));
  await profiles.sync();
  assert.equal(profiles.status(), "signed-out");
  server.error = null;
  await profiles.signIn("Ali", "123456");
  await profiles.sync();
  assert.deepEqual(server.data.entries.map(({ id }) => id), ["a"]);
});

test("signing out removes the copy from this device, even offline", async () => {
  const server = fakeServer();
  const storage = fakeStorage();
  const profiles = createProfiles({ storage, request: server.request });
  await profiles.create("Ali", "123456");
  profiles.update(add(game("a")));
  await profiles.sync();
  profiles.open(null);
  assert.equal(profiles.active(), null);
  profiles.open("p1");
  server.error = new TypeError("Failed to fetch");
  await profiles.signOut();
  assert.deepEqual([...storage.map.keys()], [PROFILES_STORAGE_KEY]);
  assert.deepEqual([profiles.active(), profiles.list()], [null, []]);
});

test("without storage or a server, profiles stay out of the way", async () => {
  const server = fakeServer();
  const blocked = createProfiles({ storage: null, request: server.request });
  await blocked.create("Ali", "123456");
  blocked.update(add(game("a")));
  await blocked.sync();
  assert.deepEqual(ids(blocked), ["a"]);
  const alone = createProfiles({ storage: fakeStorage(), request: async () => { throw new Error("404"); } });
  await alone.findServer();
  assert.deepEqual([alone.server(), alone.active(), alone.list()], [null, null, []]);
});
