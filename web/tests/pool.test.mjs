import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import {
  POOL_STORAGE_KEY,
  POOL_TIERS,
  POOL_BONUS_PP,
  createEmptyPool,
  setPoolTier,
  poolTier,
  poolBadge,
  serializePool,
  deserializePool,
  rankPickRows,
} from "../js/pool.js";

function namedBundle() {
  const bundle = makeBundle({ heroCount: 8 });
  const names = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"];
  bundle.heroes.forEach((hero, index) => {
    hero.name = names[index];
  });
  return bundle;
}

function row(heroId, probability, extra = {}) {
  return {
    heroId,
    lane: "roam",
    probability,
    preReplyProbability: probability,
    swingPp: (probability - 0.5) * 100,
    worstReply: { heroId: 99, lane: "gold" },
    breakdown: { meta: 0.1 },
    ...extra,
  };
}

test("pool constants and createEmptyPool", () => {
  assert.equal(POOL_STORAGE_KEY, "mlbb-draft-assistant:pool:v1");
  assert.deepEqual(POOL_TIERS, ["main", "comfort", "learning"]);
  assert.deepEqual(POOL_BONUS_PP.pro, { main: 2.0, comfort: 1.0, learning: 0.5 });
  assert.deepEqual(POOL_BONUS_PP.ranked, { main: 3.0, comfort: 1.5, learning: 0.8 });
  assert.deepEqual(createEmptyPool(), { version: 1, tiers: {} });
});

test("setPoolTier is immutable, supports updates/removal, and validates", () => {
  const empty = createEmptyPool();
  const added = setPoolTier(empty, 1, "main");
  assert.deepEqual(added, { version: 1, tiers: { "1": "main" } });
  assert.deepEqual(empty, { version: 1, tiers: {} }, "input pool must not be mutated");
  assert.equal(poolTier(added, 1), "main");
  assert.equal(poolTier(added, 2), null);

  const updated = setPoolTier(added, 1, "comfort");
  assert.deepEqual(updated, { version: 1, tiers: { "1": "comfort" } });
  assert.equal(poolTier(added, 1), "main");

  const withTwo = setPoolTier(updated, "2", "learning");
  const removed = setPoolTier(withTwo, 1, null);
  assert.deepEqual(removed, { version: 1, tiers: { "2": "learning" } });
  assert.equal(poolTier(withTwo, 1), "comfort");

  assert.throws(() => setPoolTier(empty, 1, "god"), /invalid pool tier/i);
  assert.throws(() => setPoolTier(empty, 0, "main"), /invalid hero/i);
  assert.throws(() => setPoolTier(empty, "abc", "main"), /invalid hero/i);
  assert.equal(poolBadge("main"), "MAIN");
  assert.equal(poolBadge("learning"), "LEARNING");
  assert.equal(poolBadge(null), null);
});

test("deserializePool sanitises corrupt input and unknown heroes", () => {
  const bundle = makeBundle({ heroCount: 6 });
  const pool = setPoolTier(setPoolTier(createEmptyPool(), 1, "main"), 3, "learning");
  const serialized = serializePool(pool);
  assert.deepEqual(deserializePool(serialized, bundle), pool);

  for (const bad of ["", "{", "null", "[]", "42", JSON.stringify({ version: 2, tiers: { 1: "main" } })]) {
    assert.deepEqual(deserializePool(bad, bundle), createEmptyPool(), `input ${bad}`);
  }
  assert.deepEqual(deserializePool(undefined, bundle), createEmptyPool());

  const messy = JSON.stringify({
    version: 1,
    tiers: { "1": "main", "2": "god", "999": "comfort", abc: "learning", "4": "learning" },
  });
  assert.deepEqual(deserializePool(messy, bundle), {
    version: 1,
    tiers: { "1": "main", "4": "learning" },
  });
  assert.deepEqual(deserializePool(JSON.stringify({ version: 1, tiers: [] }), bundle), createEmptyPool());
  assert.deepEqual(deserializePool(JSON.stringify({ version: 1, tiers: "x" }), bundle), createEmptyPool());
});

test("rankPickRows preferPool adds bonuses for ranking only and breaks ties correctly", () => {
  const bundle = namedBundle();
  let pool = createEmptyPool();
  pool = setPoolTier(pool, 1, "main");
  pool = setPoolTier(pool, 2, "comfort");
  pool = setPoolTier(pool, 4, "learning");
  const rows = [
    row(1, 0.46, { breakdown: { meta: 0.11 }, weight: "a" }),
    row(2, 0.47),
    row(3, 0.475),
    row(4, 0.472),
    row(5, 0.44),
  ];
  const snapshot = JSON.stringify(rows);

  assert.equal(rankPickRows(bundle, rows, pool).find((r) => r.heroId === 1).poolBonusPp, 3.0, "Ranked chances lie further apart");
  const ranked = rankPickRows(bundle, rows, pool, { preferPool: true, lens: "pro" });
  assert.equal(JSON.stringify(rows), snapshot, "input rows must not be mutated");
  assert.deepEqual(
    ranked.map((r) => r.heroId),
    [2, 1, 4, 3, 5],
    "B (48.0, raw .47) before A (48.0, raw .46), then D 47.7, C 47.5, E 44"
  );
  const byId = Object.fromEntries(ranked.map((r) => [r.heroId, r]));
  assert.equal(byId[1].poolTier, "main");
  assert.equal(byId[1].poolBonusPp, 2.0);
  assert.ok(Math.abs(byId[1].rankingScore - 48.0) < 1e-9);
  assert.equal(byId[1].probability, 0.46, "raw probability unchanged");
  assert.equal(byId[1].preReplyProbability, 0.46);
  assert.ok(Math.abs(byId[1].swingPp - -4) < 1e-9);
  assert.deepEqual(byId[1].breakdown, { meta: 0.11 });
  assert.deepEqual(byId[1].worstReply, { heroId: 99, lane: "gold" });
  assert.equal(byId[1].weight, "a");
  assert.ok(Math.abs(byId[2].rankingScore - 48.0) < 1e-9);
  assert.equal(byId[3].poolTier, null);
  assert.equal(byId[3].poolBonusPp, 0);
  assert.ok(Math.abs(byId[3].rankingScore - 47.5) < 1e-9);
  assert.equal(byId[4].poolBonusPp, 0.5);
  assert.ok(Math.abs(byId[4].rankingScore - 47.7) < 1e-9);
});

test("rankPickRows with preferPool off or empty pool matches raw ordering", () => {
  const bundle = namedBundle();
  let pool = createEmptyPool();
  pool = setPoolTier(pool, 1, "main");
  pool = setPoolTier(pool, 2, "comfort");
  const rows = [row(1, 0.46), row(2, 0.47), row(3, 0.475), row(4, 0.472)];

  const raw = rankPickRows(bundle, rows, pool, { preferPool: false });
  assert.deepEqual(raw.map((r) => r.heroId), [3, 4, 2, 1]);
  assert.ok(raw.every((r) => r.poolBonusPp === 0));
  assert.ok(Math.abs(raw.find((r) => r.heroId === 1).rankingScore - 46.0) < 1e-9);
  assert.equal(raw.find((r) => r.heroId === 1).poolTier, "main");
  assert.equal(raw.find((r) => r.heroId === 3).poolTier, null);

  const emptyRanked = rankPickRows(bundle, rows, createEmptyPool(), { preferPool: true });
  assert.deepEqual(emptyRanked.map((r) => r.heroId), [3, 4, 2, 1]);
  assert.ok(emptyRanked.every((r) => r.poolTier === null && r.poolBonusPp === 0));
});

test("rankPickRows ties: raw probability, then hero name, then lane order", () => {
  const bundle = namedBundle();
  let pool = createEmptyPool();
  pool = setPoolTier(pool, 1, "main"); // Alpha .46 -> 48.0
  pool = setPoolTier(pool, 2, "comfort"); // Beta .47 -> 48.0
  const tied = rankPickRows(bundle, [row(1, 0.46), row(2, 0.47)], pool, { lens: "pro" });
  assert.deepEqual(tied.map((r) => r.heroId), [2, 1]);

  let samePool = createEmptyPool();
  samePool = setPoolTier(samePool, 1, "main");
  samePool = setPoolTier(samePool, 2, "main");
  const sameScore = rankPickRows(bundle, [row(2, 0.45), row(1, 0.45)], samePool);
  assert.deepEqual(sameScore.map((r) => r.heroId), [1, 2], "Alpha before Beta");

  const laneRows = [
    row(1, 0.45, { lane: "gold" }),
    row(1, 0.45, { lane: "roam" }),
  ];
  const laneRanked = rankPickRows(bundle, laneRows, samePool);
  assert.deepEqual(laneRanked.map((r) => r.lane), ["roam", "gold"]);
});

test("rankPickRows poolOnly filters to tiered heroes and handles empty pool", () => {
  const bundle = namedBundle();
  let pool = createEmptyPool();
  pool = setPoolTier(pool, 1, "main");
  pool = setPoolTier(pool, 4, "learning");
  const rows = [row(1, 0.46), row(2, 0.47, { lane: "gold" }), row(3, 0.475), row(4, 0.472)];

  const only = rankPickRows(bundle, rows, pool, { preferPool: true, poolOnly: true });
  assert.deepEqual(only.map((r) => r.heroId), [1, 4]);
  assert.ok(only.every((r) => r.poolTier !== null && r.lane === "roam"));

  const onlyNoPrefer = rankPickRows(bundle, rows, pool, { preferPool: false, poolOnly: true });
  assert.deepEqual(onlyNoPrefer.map((r) => r.heroId), [4, 1]);
  assert.ok(onlyNoPrefer.every((r) => r.poolBonusPp === 0));

  assert.deepEqual(rankPickRows(bundle, rows, createEmptyPool(), { poolOnly: true }), []);
  assert.deepEqual(rankPickRows(bundle, [], pool), []);
});
