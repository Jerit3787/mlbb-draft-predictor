import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import { standouts, weeklyTrend } from "../js/standouts.js";
import { setPoolTier, createEmptyPool } from "../js/pool.js";

const TIERS = ["epic", "legend", "mythic", "honor", "glory"];
const DATES = ["2026-12-15", "2026-12-21", "2026-12-30"];

/** Every hero is flat and ordinary in every rank until a test changes it. */
function fixture(changes = {}, { heroCount = 10, dates = DATES } = {}) {
  const bundle = makeBundle({ heroCount });
  bundle.meta.snapshotDate = "2026-12-30";
  bundle.meta.rankMeta = { tiers: TIERS, trendDates: dates, momentumBasis: { mode: "weekly", previousDate: "2026-12-21" } };
  for (const hero of bundle.heroes) {
    hero.name = `Hero ${String(hero.id).padStart(2, "0")}`;
    hero.rankStats = {};
    hero.trend = {};
    hero.momentum = {};
    for (const tier of TIERS) {
      hero.rankStats[tier] = { winRate: 0.5, pickRate: 0.01, banRate: 0.1 };
      hero.trend[tier] = dates.map(() => 50);
      hero.momentum[tier] = { wrDeltaPp: 0, banDeltaPp: 0, pickDeltaPp: 0 };
    }
  }
  for (const [id, change] of Object.entries(changes)) change(bundle.heroes[Number(id) - 1]);
  return bundle;
}
const stats = (hero, values, tier = "mythic") => Object.assign(hero.rankStats[tier], values);
const names = (group) => group.items.map(({ hero }) => hero.id);

test("nothing stands out when every hero is ordinary", () => {
  const all = standouts(fixture());
  for (const key of ["skipBans", "open", "rising", "falling", "rank"]) assert.deepEqual(all[key], { items: [], total: 0 });
});

test("bans you may not need are often banned and losing, most banned first", () => {
  const all = standouts(
    fixture({
      1: (hero) => stats(hero, { banRate: 0.31, winRate: 0.468 }),
      2: (hero) => stats(hero, { banRate: 0.515, winRate: 0.485 }),
      3: (hero) => stats(hero, { banRate: 0.6, winRate: 0.496 }), // banned, but close to even
      4: (hero) => stats(hero, { banRate: 0.05, winRate: 0.45 }), // losing, but rarely banned
    })
  );
  assert.deepEqual(names(all.skipBans), [2, 1]);
  assert.equal(all.skipBans.items[0].text, "Banned in 52% of games, wins 48.5%");
});

test("strong and open heroes win, are rarely banned and are picked often enough", () => {
  const all = standouts(
    fixture({
      1: (hero) => stats(hero, { winRate: 0.544, banRate: 0.006, pickRate: 0.005 }),
      2: (hero) => stats(hero, { winRate: 0.55, banRate: 0.002, pickRate: 0.0008 }), // too rare to trust
      3: (hero) => stats(hero, { winRate: 0.56, banRate: 0.4 }),
      4: (hero) => stats(hero, { winRate: 0.554, banRate: 0.004, pickRate: 0.004 }),
    })
  );
  assert.deepEqual(names(all.open), [4, 1]);
  assert.equal(all.open.items[0].text, "Wins 55.4%, banned in 0.4% of games");
});

test("rising and falling need every week to move the same way", () => {
  const all = standouts(
    fixture({
      1: (hero) => (hero.trend.mythic = [45.1, 49, 50.1]),
      2: (hero) => (hero.trend.mythic = [48, 55, 51]), // up, then down
      3: (hero) => (hero.trend.mythic = [55.5, 54.7, 48.5]),
      4: (hero) => (hero.trend.mythic = [48, 49.7, 49.8]), // stalled
      5: (hero) => (hero.trend.mythic = [45, null, 52]), // a week is missing
      6: (hero) => {
        hero.trend.mythic = [40, 45, 52];
        stats(hero, { pickRate: 0.001 });
      },
    })
  );
  assert.deepEqual(names(all.rising), [1]);
  assert.equal(all.rising.items[0].text, "45.1% to 50.1% since 15 Dec");
  assert.deepEqual(names(all.falling), [3]);
});

test("only the last three weeks decide a trend", () => {
  const dates = ["2026-12-02", "2026-12-09", "2026-12-16", "2026-12-23", "2026-12-30"];
  const all = standouts(
    fixture(
      {
        1: (hero) => (hero.trend.mythic = [null, 60, 45, 47, 49]), // new hero, and an old fall
        2: (hero) => (hero.trend.mythic = [40, 42, 50, 50, 50]),
      },
      { dates }
    )
  );
  assert.deepEqual(names(all.rising), [1]);
  assert.equal(all.rising.items[0].text, "45.0% to 49.0% since 16 Dec");
});

test("two weeks are not a trend, and an older bundle without trends still works", () => {
  const short = fixture({ 1: (hero) => (hero.trend.mythic = [45, 52]) }, { dates: DATES.slice(1) });
  assert.equal(standouts(short).rising.total, 0);
  assert.equal(standouts(short).hasTrends, false);
  const old = fixture();
  delete old.meta.rankMeta.trendDates;
  old.heroes.forEach((hero) => delete hero.trend);
  assert.equal(standouts(old).falling.total, 0);
  assert.equal(weeklyTrend(old, old.heroes[0], "mythic"), null);
});

test("rank differences compare with the other four ranks", () => {
  const bundle = fixture({
    1: (hero) => stats(hero, { winRate: 0.56 }, "glory"),
    2: (hero) => stats(hero, { winRate: 0.42 }, "glory"),
    3: (hero) => stats(hero, { winRate: 0.52 }, "glory"),
  });
  const glory = standouts(bundle, { rankTier: "glory" });
  assert.deepEqual(names(glory.rank), [2, 1]);
  assert.equal(glory.rank.items[0].text, "42.0% here, 50.0% in other ranks");
  assert.equal(standouts(bundle, { rankTier: "mythic" }).rank.total, 0);
});

test("groups show four heroes, say how many there are and follow the filters", () => {
  const strong = (hero) => stats(hero, { winRate: 0.53 + hero.id / 1000, banRate: 0.01 });
  const bundle = fixture(Object.fromEntries([1, 2, 3, 4, 5, 6].map((id) => [id, strong])));
  const all = standouts(bundle);
  assert.deepEqual(names(all.open), [6, 5, 4, 3]);
  assert.equal(all.open.total, 6);
  const lane = bundle.heroes[0].lanes[0];
  for (const { hero } of standouts(bundle, { lane }).open.items) assert.ok(hero.lanes.includes(lane));
});

test("a patch the rates do not fully include is named", () => {
  const bundle = fixture({ 1: (hero) => (hero.trend.mythic = [55.5, 54.7, 48.5]) });
  bundle.meta.patches = { list: [{ version: "2.2.38a", date: "2026-12-24", changes: { 1: "nerf" } }] };
  assert.equal(standouts(bundle).falling.items[0].text, "55.5% to 48.5% since 15 Dec. Nerfed 24 Dec");
});

test("the pool part names what changed and what is worth learning in your lanes", () => {
  const bundle = fixture({
    1: (hero) => (hero.trend.mythic = [45.1, 49, 50.1]),
    2: (hero) => (hero.momentum.mythic.wrDeltaPp = -2.4),
    6: (hero) => stats(hero, { winRate: 0.54, banRate: 0.01 }),
    7: (hero) => stats(hero, { winRate: 0.55, banRate: 0.01 }),
  });
  bundle.heroes.forEach((hero) => (hero.lanes = ["gold"]));
  bundle.heroes[6].lanes = ["roam"];
  let pool = setPoolTier(createEmptyPool(), 1, "main");
  pool = setPoolTier(pool, 2, "comfort");
  pool = setPoolTier(pool, 3, "learning");
  const { pool: mine } = standouts(bundle, { pool });
  assert.equal(mine.size, 3);
  assert.deepEqual(mine.changed.map(({ hero, text }) => [hero.id, text]), [
    [1, "Rising, 45.1% to 50.1% since 15 Dec"],
    [2, "Down 2.4 points since 21 Dec, wins 50.0%"],
  ]);
  assert.deepEqual(mine.learn.map(({ hero }) => hero.id), [6]);
  assert.equal(standouts(bundle).pool.size, 0);
});

test("weeklyTrend pairs dates with rates and skips missing weeks", () => {
  const bundle = fixture({ 1: (hero) => (hero.trend.mythic = [45.2, null, 48.1]) });
  assert.deepEqual(weeklyTrend(bundle, bundle.heroes[0], "mythic"), [
    { date: "2026-12-15", win: 45.2 },
    { date: "2026-12-30", win: 48.1 },
  ]);
});
