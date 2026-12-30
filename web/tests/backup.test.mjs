import assert from "node:assert/strict";
import test from "node:test";

import { createBackup, loadBackup } from "../js/backup.js";

const bundle = { heroes: [{ id: 1 }, { id: 2 }, { id: 3 }] };
const game = (id, at) => ({ id, at, result: "won", ourPicks: {}, enemyPicks: {} });
const pool = (tiers) => ({ version: 1, tiers });
const results = (...entries) => ({ version: 1, entries });

test("a backup loads back into an empty browser", () => {
  const text = createBackup(pool({ 1: "main" }), results(game("x", "2026-12-01")));
  const loaded = loadBackup(text, { pool: pool({}), results: results(), bundle });
  assert.deepEqual(loaded.pool.tiers, { 1: "main" });
  assert.equal(loaded.results.entries.length, 1);
  assert.equal(loaded.addedGames, 1);
});

test("loading merges: no game is lost or doubled, and order is by date", () => {
  const text = createBackup(
    pool({ 1: "main", 2: "comfort" }),
    results(game("a", "2026-12-01"), game("b", "2026-12-03"))
  );
  const loaded = loadBackup(text, {
    pool: pool({ 1: "learning", 3: "main" }),
    results: results(game("b", "2026-12-03"), game("c", "2026-12-02")),
    bundle,
  });
  assert.deepEqual(loaded.results.entries.map((entry) => entry.id), ["a", "c", "b"]);
  assert.equal(loaded.addedGames, 1);
  assert.deepEqual(loaded.pool.tiers, { 1: "main", 2: "comfort", 3: "main" });
});

test("other files are refused", () => {
  const now = { pool: pool({}), results: results(), bundle };
  for (const text of ["", "nope", "{}", "[]", "null", '{"app":"other","pool":{},"results":{}}']) {
    assert.throws(() => loadBackup(text, now), /not a Draft Room backup/);
  }
});

test("broken entries inside a backup are left out", () => {
  const text = JSON.stringify({
    app: "draft-room",
    version: 1,
    pool: { version: 1, tiers: { 1: "best", 99: "main", 2: "main" } },
    results: { version: 1, entries: [{ id: 5 }, null, game("ok", "2026-12-01")] },
  });
  const loaded = loadBackup(text, { pool: pool({}), results: results(), bundle });
  assert.deepEqual(loaded.pool.tiers, { 2: "main" });
  assert.deepEqual(loaded.results.entries.map((entry) => entry.id), ["ok"]);
});

test("loading fills in the played hero without changing one chosen here", () => {
  const here = [{ ...game("a", "1"), myLane: null }, { ...game("b", "2"), myLane: "mid" }];
  const text = createBackup(pool({}), results({ ...game("a", "1"), myLane: "gold" }, { ...game("b", "2"), myLane: "exp" }));
  const loaded = loadBackup(text, { pool: pool({}), results: results(...here), bundle });
  assert.deepEqual(loaded.results.entries.map((entry) => entry.myLane), ["gold", "mid"]);
  assert.equal(loaded.addedGames, 0);
});
