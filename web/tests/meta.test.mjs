import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import {
  META_SORT_KEYS,
  MOMENTUM_WR_BADGE_PP,
  MOMENTUM_BAN_BADGE_PP,
  heroRankStats,
  heroMomentum,
  metaRows,
  filterAndSortMetaHeroes,
  metaMovers,
  META_GROUPS,
  groupForSort,
} from "../js/meta.js";

const close = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

function curveFrom(early, late) {
  return [
    { min: 10, max: 12, winRate: early },
    { min: 12, max: 14, winRate: early },
    { min: 18, max: 20, winRate: late },
    { min: 20, max: null, winRate: late },
  ];
}

function metaFixture() {
  const bundle = makeBundle({ heroCount: 8 });
  const definitions = [
    {
      id: 1,
      name: "Alpha",
      lane: "gold",
      role: "marksman",
      pickRate: 0.1,
      banRate: 0.2,
      winRate: 0.55,
      traits: { ccSkills: 3, hardCcSkills: 2 },
      curve: curveFrom(0.52, 0.48),
      pro: { picks: 10, wins: 6, winRate: 0.6, pickRate: 0.5, bans: 4, banRate: 0.2, presence: 0.7 },
    },
    {
      id: 2,
      name: "Bravo",
      lane: "gold",
      role: "marksman",
      pickRate: 0.05,
      banRate: 0.15,
      winRate: 0.48,
      traits: { ccSkills: 1, hardCcSkills: 0 },
      curve: null,
      pro: { picks: 0, wins: 0, winRate: null, pickRate: 0, bans: 0, banRate: 0, presence: 0 },
    },
    {
      id: 3,
      name: "Charlie",
      lane: "mid",
      role: "mage",
      pickRate: 0.25,
      banRate: 0.15,
      winRate: 0.5,
      traits: { ccSkills: 2, hardCcSkills: 2 },
      curve: curveFrom(0.55, 0.49),
      pro: { picks: 4, wins: 2, winRate: 0.5, pickRate: 0.4, bans: 6, banRate: 0.6, presence: 1.0 },
    },
    {
      id: 4,
      name: "Delta",
      lane: "exp",
      role: "fighter",
      pickRate: 0.07,
      banRate: 0.08,
      winRate: 0.49,
      traits: { ccSkills: 0, hardCcSkills: 0 },
      curve: null,
      pro: { picks: 0, wins: 0, winRate: null, pickRate: 0, bans: 0, banRate: 0, presence: 0 },
    },
    {
      id: 5,
      name: "Echo",
      lane: "roam",
      role: "tank",
      pickRate: 0.1,
      banRate: 0.15,
      winRate: 0.51,
      traits: { ccSkills: 4, hardCcSkills: 3 },
      curve: curveFrom(0.47, 0.54),
      pro: { picks: 0, wins: 0, winRate: null, pickRate: 0, bans: 0, banRate: 0, presence: 0 },
    },
    {
      id: 6,
      name: "Foxtrot",
      lane: "roam",
      role: "support",
      pickRate: 0.12,
      banRate: 0.13,
      winRate: 0.5,
      traits: { ccSkills: 2, hardCcSkills: 1 },
      curve: null,
      pro: { picks: 0, wins: 0, winRate: null, pickRate: 0, bans: 0, banRate: 0, presence: 0 },
    },
    {
      id: 7,
      name: "Golf",
      lane: "jungle",
      role: "assassin",
      pickRate: 0.03,
      banRate: 0.02,
      winRate: 0.47,
      traits: { ccSkills: 0, hardCcSkills: 0 },
      curve: curveFrom(0.51, 0.5),
      pro: { picks: 2, wins: 1.5, winRate: 0.75, pickRate: 0.2, bans: 0.5, banRate: 0.05, presence: 0.25 },
    },
    {
      id: 8,
      name: "Hotel",
      lane: "gold",
      role: "marksman",
      pickRate: 0.2,
      banRate: 0.15,
      winRate: 0.52,
      traits: { ccSkills: 1, hardCcSkills: 1 },
      curve: curveFrom(0.51, 0.52),
      pro: { picks: 0, wins: 0, winRate: null, pickRate: 0, bans: 0, banRate: 0, presence: 0 },
    },
  ];
  for (const def of definitions) {
    const hero = bundle.heroes.find((h) => h.id === def.id);
    hero.name = def.name;
    hero.lanes = [def.lane];
    hero.roles = [def.role];
    hero.laneWinRates = { [def.lane]: 0.5 };
    hero.winRate = def.winRate;
    hero.pickRate = def.pickRate;
    hero.banRate = def.banRate;
    hero.traits = {
      ccSkills: def.traits.ccSkills,
      hardCcSkills: def.traits.hardCcSkills,
      softCcSkills: def.traits.ccSkills - def.traits.hardCcSkills,
      hardCcTypes: [],
      ccSkillDetails: [],
      speciality: [],
    };
    hero.laneCurves = def.curve ? { [def.lane]: def.curve } : {};
    hero.pro = def.pro;
  }
  return bundle;
}

function ids(heroes) {
  return heroes.map((hero) => hero.name);
}

test("metaRows exposes presence, pro stats, CC and shape fields", () => {
  assert.deepEqual(META_SORT_KEYS, [
    "presence",
    "winRate",
    "pickRate",
    "banRate",
    "wrDeltaPp",
    "banDeltaPp",
    "proWinRate",
    "proPickRate",
    "proBanRate",
    "proPresence",
    "ccSkills",
    "hardCcSkills",
    "earlyShapePp",
    "lateShapePp",
  ]);
  const bundle = metaFixture();
  const rows = metaRows(bundle);
  assert.equal(rows.length, 8);
  const alpha = rows.find((row) => row.hero.name === "Alpha");
  assert.equal(alpha.hero, bundle.heroes.find((h) => h.name === "Alpha"));
  close(alpha.presence, 0.3);
  close(alpha.winRate, 0.55);
  close(alpha.proWinRate, 0.6);
  close(alpha.proPresence, 0.7);
  assert.equal(alpha.ccSkills, 3);
  assert.equal(alpha.hardCcSkills, 2);
  close(alpha.earlyShapePp, 2);
  close(alpha.lateShapePp, -2);

  const bravo = rows.find((row) => row.hero.name === "Bravo");
  assert.equal(bravo.proWinRate, null);
  assert.equal(bravo.proPickRate, 0);
  assert.equal(bravo.proBanRate, 0);
  assert.equal(bravo.proPresence, 0);
  assert.equal(bravo.earlyShapePp, null);
  assert.equal(bravo.lateShapePp, null);
});

test("filterAndSortMetaHeroes defaults to presence desc with name tie-break", () => {
  const bundle = metaFixture();
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle)), [
    "Charlie",
    "Hotel",
    "Alpha",
    "Echo",
    "Foxtrot",
    "Bravo",
    "Delta",
    "Golf",
  ]);
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { sortDir: "asc" })), [
    "Golf",
    "Delta",
    "Bravo",
    "Echo",
    "Foxtrot",
    "Alpha",
    "Hotel",
    "Charlie",
  ]);
  // Unknown sort key falls back to presence.
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "nope" })),
    ids(filterAndSortMetaHeroes(bundle))
  );
});

test("filterAndSortMetaHeroes filters by search, lane and role", () => {
  const bundle = metaFixture();
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { search: "  ALP " })), ["Alpha"]);
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { lane: "gold" })), [
    "Hotel",
    "Alpha",
    "Bravo",
  ]);
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { role: "marksman" })), [
    "Hotel",
    "Alpha",
    "Bravo",
  ]);
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { role: "tank" })), ["Echo"]);
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { lane: "mid", role: "mage" })), [
    "Charlie",
  ]);
  assert.deepEqual(ids(filterAndSortMetaHeroes(bundle, { search: "zzz" })), []);
});

test("filterAndSortMetaHeroes sorts early and late shape separately with nulls last", () => {
  const bundle = metaFixture();
  const nulls = ["Bravo", "Delta", "Foxtrot"];
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "earlyShapePp", sortDir: "desc" })),
    ["Charlie", "Alpha", "Golf", "Hotel", "Echo", ...nulls]
  );
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "earlyShapePp", sortDir: "asc" })),
    ["Echo", "Golf", "Hotel", "Alpha", "Charlie", ...nulls]
  );
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "lateShapePp", sortDir: "desc" })),
    ["Echo", "Hotel", "Golf", "Charlie", "Alpha", ...nulls]
  );
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "lateShapePp", sortDir: "asc" })),
    ["Alpha", "Charlie", "Golf", "Hotel", "Echo", ...nulls]
  );
});

test("filterAndSortMetaHeroes sorts pro win rate with unseen heroes always last", () => {
  const bundle = metaFixture();
  const nulls = ["Bravo", "Delta", "Echo", "Foxtrot", "Hotel"];
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "proWinRate", sortDir: "desc" })),
    ["Golf", "Alpha", "Charlie", ...nulls]
  );
  assert.deepEqual(
    ids(filterAndSortMetaHeroes(bundle, { sortKey: "proWinRate", sortDir: "asc" })),
    ["Charlie", "Alpha", "Golf", ...nulls]
  );

  for (const key of META_SORT_KEYS) {
    const desc = filterAndSortMetaHeroes(bundle, { sortKey: key, sortDir: "desc" });
    const asc = filterAndSortMetaHeroes(bundle, { sortKey: key, sortDir: "asc" });
    assert.equal(desc.length, 8, key);
    assert.equal(asc.length, 8, key);
  }
});

test("meta search understands nicknames and keeps substring matches", () => {
  const bundle = makeBundle();
  bundle.heroes[0].name = "Yi Sun-shin";
  bundle.heroes[1].name = "Hero 1x";
  const byNick = filterAndSortMetaHeroes(bundle, { search: "yss" }).map((h) => h.id);
  assert.ok(byNick.includes(bundle.heroes[0].id));
  const bySub = filterAndSortMetaHeroes(bundle, { search: "ero 1" }).map((h) => h.id);
  assert.ok(bySub.includes(bundle.heroes[1].id));
  const byTypo = filterAndSortMetaHeroes(bundle, { search: "yi sun shni" }).map((h) => h.id);
  assert.ok(byTypo.includes(bundle.heroes[0].id));
});

test("metaRows, sorting and metaMovers switch by rankTier and handle legacy bundles", () => {
  assert.equal(MOMENTUM_WR_BADGE_PP, 0.75);
  assert.equal(MOMENTUM_BAN_BADGE_PP, 3.0);

  const bundle = metaFixture();
  // Legacy hero (no rankStats / momentum) falls back cleanly
  const legacyStats = heroRankStats(bundle.heroes[0], "glory");
  close(legacyStats.winRate, 0.55);
  assert.deepEqual(heroMomentum(bundle.heroes[0], "glory"), {
    wrDeltaPp: null,
    banDeltaPp: null,
    pickDeltaPp: null,
  });

  // Add rankStats & momentum to subset of heroes
  bundle.heroes[0].rankStats = {
    glory: { winRate: 0.44, pickRate: 0.01, banRate: 0.02 },
    mythic: { winRate: 0.55, pickRate: 0.1, banRate: 0.2 },
  };
  bundle.heroes[0].momentum = {
    glory: { wrDeltaPp: -1.5, banDeltaPp: -4.0, pickDeltaPp: -0.2 },
  };
  bundle.heroes[1].rankStats = {
    glory: { winRate: 0.61, pickRate: 0.03, banRate: 0.65 },
  };
  bundle.heroes[1].momentum = {
    glory: { wrDeltaPp: 2.1, banDeltaPp: 5.5, pickDeltaPp: 0.4 },
  };
  bundle.heroes[2].momentum = {
    glory: { wrDeltaPp: 0.9, banDeltaPp: 1.2, pickDeltaPp: 0.1 },
  };

  // Glory WR sort puts Bravo (61%) at top and Alpha (44%) at bottom
  const gloryWr = ids(filterAndSortMetaHeroes(bundle, { rankTier: "glory", sortKey: "winRate", sortDir: "desc" }));
  assert.equal(gloryWr[0], "Bravo");
  assert.equal(gloryWr[gloryWr.length - 1], "Alpha");

  // wrDeltaPp sort keeps null deltas last in both directions
  const descDelta = ids(filterAndSortMetaHeroes(bundle, { rankTier: "glory", sortKey: "wrDeltaPp", sortDir: "desc" }));
  assert.deepEqual(descDelta.slice(0, 3), ["Bravo", "Charlie", "Alpha"]);
  const ascDelta = ids(filterAndSortMetaHeroes(bundle, { rankTier: "glory", sortKey: "wrDeltaPp", sortDir: "asc" }));
  assert.deepEqual(ascDelta.slice(0, 3), ["Alpha", "Charlie", "Bravo"]);

  // metaMovers returns rising WR, falling WR, rising Ban capped at limit
  const movers = metaMovers(bundle, "glory", 2);
  assert.deepEqual(movers.risingWr.map((m) => m.hero.name), ["Bravo", "Charlie"]);
  assert.deepEqual(movers.fallingWr.map((m) => m.hero.name), ["Alpha"]);
  assert.deepEqual(movers.risingBan.map((m) => m.hero.name), ["Bravo", "Charlie"]);
});

test("every sort key belongs to a column group, so the sorted numbers are on screen", () => {
  const shown = META_GROUPS.flatMap(({ columns }) => columns.flatMap(({ key, change }) => [key, change ?? key]));
  for (const key of META_SORT_KEYS) {
    // Presence is picked plus banned, which sit next to each other.
    if (!key.toLowerCase().endsWith("presence")) assert.ok(shown.includes(key), key);
    assert.ok(META_GROUPS.some((group) => group.key === groupForSort(key)), key);
  }
  assert.equal(groupForSort("banDeltaPp"), "ranked");
  assert.equal(groupForSort("proPresence"), "pro");
  assert.equal(groupForSort("lateShapePp"), "style");
});
