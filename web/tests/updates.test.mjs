import assert from "node:assert/strict";
import test from "node:test";

import { changesSince, describeUpdate, releaseName, reloadAction } from "../js/updates.js";

const change = (commit, subject) => ({ commit, subject, date: "2026-12-28T00:00:00Z" });
const release = (commit, changes = []) => ({ commit, committedAt: "2026-12-28T10:00:00Z", changes });
const status = (extra) => ({
  current: release("aaaaaaaaaa"),
  latest: null,
  previous: null,
  available: false,
  needsPull: false,
  auto: false,
  error: null,
  checkedAt: null,
  tokenSet: true,
  passwordSet: true,
  ...extra,
});

test("changesSince lists user-facing changes newer than the running version", () => {
  const changes = [
    change("c3", "feat(ui): compact layout"),
    change("c2", "docs: fix a typo"),
    change("c2d", "data: daily app refresh"),
    change("c2b", "data: weekly app refresh"),
    change("c2c", "fix: keep skill tags"),
    change("c1", "feat: older"),
  ];
  assert.deepEqual(changesSince(changes, "c1"), [
    "Compact layout",
    "New hero data",
    "Fixed: keep skill tags",
  ]);
});

test("changesSince falls back to the whole list for an unknown version, and drops repeats", () => {
  const changes = [change("c2", "data: weekly app refresh"), change("c1", "data: weekly app refresh")];
  assert.deepEqual(changesSince(changes, "zz"), ["New hero data"]);
  assert.deepEqual(changesSince(undefined, "zz"), []);
});

test("releaseName is a date and short commit", () => {
  assert.match(releaseName(release("abcdef0123")), /2026.*abcdef0/);
  assert.equal(releaseName(null), "unknown version");
});

test("describeUpdate covers each state in plain words", () => {
  assert.match(describeUpdate(status({ tokenSet: false })), /GHCR_TOKEN/);
  assert.match(describeUpdate(status({ available: true, latest: release("b") })), /new version is ready/i);
  assert.match(describeUpdate(status({ available: true, needsPull: true })), /docker compose pull/);
  assert.match(describeUpdate(status({ error: "ghcr.io answered 500." })), /answered 500/);
  assert.match(describeUpdate(status({ checkedAt: "2026-12-28T00:00:00Z" })), /up to date/i);
  assert.match(describeUpdate(status({})), /not checked/i);
});

test("the page reloads by itself only when nothing would be interrupted", () => {
  const base = { loaded: "a", current: "b", boardEmpty: true, dialogOpen: false };
  assert.equal(reloadAction(base), "reload");
  assert.equal(reloadAction({ ...base, boardEmpty: false }), "offer");
  assert.equal(reloadAction({ ...base, dialogOpen: true }), "offer");
  assert.equal(reloadAction({ ...base, current: "a" }), null);
  assert.equal(reloadAction({ ...base, current: undefined }), null);
});
