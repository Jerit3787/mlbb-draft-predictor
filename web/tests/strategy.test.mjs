import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import { setPoolTier, createEmptyPool } from "../js/pool.js";
import {
  TIMING_EDGE_PP,
  timingSummary,
  shapeSummary,
  curveForHeroLane,
  bestLaneForHero,
  teamProfile,
  banPriorityTier,
  timingCoverageText,
  buildStrategyRead,
  damageMixText,
} from "../js/strategy.js";
import { makeItemBundle, itemDraft, ITEM_HERO } from "./helpers.mjs";

const close = (actual, expected, eps = 1e-9, msg = "") =>
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg} expected ${expected}, got ${actual}`
  );

function curveFrom(early, late) {
  return [
    { min: 10, max: 12, winRate: early },
    { min: 12, max: 14, winRate: early },
    { min: 14, max: 16, winRate: (early + late) / 2 },
    { min: 16, max: 18, winRate: (early + late) / 2 },
    { min: 18, max: 20, winRate: late },
    { min: 20, max: null, winRate: late },
  ];
}

const STANDARD_CURVE = [
  { min: 10, max: 12, winRate: 0.45 },
  { min: 12, max: 14, winRate: 0.47 },
  { min: 14, max: 16, winRate: 0.5 },
  { min: 16, max: 18, winRate: 0.51 },
  { min: 18, max: 20, winRate: 0.53 },
  { min: 20, max: null, winRate: 0.54 },
];

function v2Bundle(heroCount = 12) {
  const bundle = makeBundle({ heroCount });
  for (const hero of bundle.heroes) {
    hero.traits = {
      ccSkills: 0,
      hardCcSkills: 0,
      softCcSkills: 0,
      hardCcTypes: [],
      ccSkillDetails: [],
      speciality: [],
    };
    hero.laneCurves = {};
    hero.pro = {
      picks: 0,
      wins: 0,
      winRate: null,
      pickRate: 0,
      bans: 0,
      banRate: 0,
      presence: 0,
    };
  }
  return bundle;
}

function setHero(bundle, id, patch) {
  const hero = bundle.heroes.find((h) => h.id === id);
  Object.assign(hero, patch);
  return hero;
}

function setTraits(hero, cc, hard, types = []) {
  hero.traits = {
    ccSkills: cc,
    hardCcSkills: hard,
    softCcSkills: cc - hard,
    hardCcTypes: types,
    ccSkillDetails: [],
    speciality: [],
  };
}

function draftWith(ourPicks = {}, enemyPicks = {}, extra = {}) {
  return {
    ourPicks,
    enemyPicks,
    ourBans: [],
    enemyBans: [],
    laneFocus: "all",
    poolOnly: false,
    preferPool: true,
    ...extra,
  };
}

test("timingSummary averages early <=14 and late >=18 buckets", () => {
  const summary = timingSummary(STANDARD_CURVE);
  close(summary.earlyWinRate, 0.46);
  close(summary.lateWinRate, 0.535);

  const lateOnly = timingSummary([
    { min: 18, max: 20, winRate: 0.53 },
    { min: 20, max: null, winRate: 0.54 },
  ]);
  assert.equal(lateOnly.earlyWinRate, null);
  close(lateOnly.lateWinRate, 0.535);

  const earlyOnly = timingSummary([{ min: 10, max: 12, winRate: 0.45 }]);
  close(earlyOnly.earlyWinRate, 0.45);
  assert.equal(earlyOnly.lateWinRate, null);

  assert.deepEqual(timingSummary([]), { earlyWinRate: null, lateWinRate: null });
  assert.deepEqual(timingSummary(undefined), { earlyWinRate: null, lateWinRate: null });
});

test("shapeSummary computes shape versus lane total win rate", () => {
  const hero = { laneWinRates: { gold: 0.5 }, laneCurves: { gold: STANDARD_CURVE } };
  const shape = shapeSummary(hero, "gold");
  close(shape.earlyWinRate, 0.46);
  close(shape.lateWinRate, 0.535);
  close(shape.earlyShapePp, -4.0);
  close(shape.lateShapePp, 3.5);
  assert.equal(shape.totalWinRate, 0.5);

  const missing = shapeSummary({}, "gold");
  assert.deepEqual(missing, {
    earlyWinRate: null,
    lateWinRate: null,
    earlyShapePp: null,
    lateShapePp: null,
    totalWinRate: null,
  });
  assert.deepEqual(curveForHeroLane(hero, "mid"), []);
  assert.equal(curveForHeroLane(hero, "gold").length, 6);
});

test("bestLaneForHero picks the highest static lane score eligible lane", () => {
  const bundle = v2Bundle(4);
  setHero(bundle, 1, {
    lanes: ["roam", "gold"],
    winRate: 0.52,
    laneWinRates: { roam: 0.5, gold: 0.56 },
  });
  assert.equal(bestLaneForHero(bundle, 1), "gold");
  assert.equal(bestLaneForHero(bundle, 9999), null);
});

test("teamProfile counts roles, frontline, CC and timing over filled lanes only", () => {
  const bundle = v2Bundle(8);
  const h1 = setHero(bundle, 1, {
    roles: ["tank", "support"],
    lanes: ["roam"],
    laneWinRates: { roam: 0.5 },
    laneCurves: { roam: STANDARD_CURVE },
  });
  setTraits(h1, 2, 1, ["stun"]);
  const h2 = setHero(bundle, 2, {
    roles: ["marksman"],
    lanes: ["gold"],
    laneWinRates: { gold: 0.52 },
    laneCurves: {
      gold: [
        { min: 10, max: 12, winRate: 0.48 },
        { min: 12, max: 14, winRate: 0.5 },
        { min: 18, max: 20, winRate: 0.54 },
        { min: 20, max: null, winRate: 0.56 },
      ],
    },
  });
  setTraits(h2, 1, 1, ["airborne"]);
  const h3 = setHero(bundle, 3, {
    roles: ["fighter"],
    lanes: ["exp"],
    laneWinRates: {},
    laneCurves: {},
  });
  setTraits(h3, 0, 0);

  const profile = teamProfile(bundle, { roam: 1, gold: 2, exp: 3, mid: null, jungle: null });
  assert.equal(profile.pickedCount, 3);
  assert.deepEqual(profile.roleCounts, {
    tank: 1,
    fighter: 1,
    assassin: 0,
    mage: 0,
    marksman: 1,
    support: 1,
  });
  assert.equal(profile.frontline, 2);
  assert.equal(profile.ccSkills, 3);
  assert.equal(profile.hardCcSkills, 2);
  assert.deepEqual(profile.hardCcTypes, ["airborne", "stun"]);
  close(profile.earlyWinRate, (0.46 + 0.49) / 2);
  close(profile.lateWinRate, (0.535 + 0.55) / 2);
  assert.equal(profile.timingHeroes, 2);

  const empty = teamProfile(bundle, {});
  assert.equal(empty.pickedCount, 0);
  assert.equal(empty.frontline, 0);
  assert.equal(empty.ccSkills, 0);
  assert.equal(empty.hardCcSkills, 0);
  assert.deepEqual(empty.hardCcTypes, []);
  assert.equal(empty.earlyWinRate, null);
  assert.equal(empty.lateWinRate, null);
  assert.equal(empty.timingHeroes, 0);
});

test("timingCoverageText reports timing contributors versus picks", () => {
  assert.equal(
    timingCoverageText({ timingHeroes: 2, pickedCount: 3 }, { timingHeroes: 0, pickedCount: 1 }),
    "Timing coverage: your team 2/3 picks \u00b7 enemy 0/1 picks."
  );
  assert.equal(
    timingCoverageText({ timingHeroes: 0, pickedCount: 0 }, { timingHeroes: 0, pickedCount: 0 }),
    "Timing coverage: your team 0/0 picks \u00b7 enemy 0/0 picks."
  );
  assert.equal(
    timingCoverageText({ timingHeroes: 5, pickedCount: 5 }, { timingHeroes: 4, pickedCount: 5 }),
    "Timing coverage: your team 5/5 picks \u00b7 enemy 4/5 picks."
  );
});

test("banPriorityTier boundaries", () => {
  assert.equal(TIMING_EDGE_PP, 0.75);
  assert.equal(banPriorityTier(1), "Top priority");
  assert.equal(banPriorityTier(2), "Top priority");
  assert.equal(banPriorityTier(3), "Top priority");
  assert.equal(banPriorityTier(4), "High priority");
  assert.equal(banPriorityTier(6), "High priority");
  assert.equal(banPriorityTier(7), "Situational");
  assert.equal(banPriorityTier(10), "Situational");
});

test("buildStrategyRead timing bullets cover mixed, good, warn, close and threshold cases", () => {
  function timingRead(ourEarly, ourLate, theirEarly, theirLate) {
    const bundle = v2Bundle(4);
    const ours = setHero(bundle, 1, {
      lanes: ["roam"],
      laneWinRates: { roam: 0.5 },
      laneCurves: { roam: curveFrom(ourEarly, ourLate) },
    });
    const theirs = setHero(bundle, 2, {
      lanes: ["roam"],
      laneWinRates: { roam: 0.5 },
      laneCurves: { roam: curveFrom(theirEarly, theirLate) },
    });
    assert.ok(ours && theirs);
    return buildStrategyRead(bundle, draftWith({ roam: 1 }, { roam: 2 }), {
      pool: createEmptyPool(),
      rankedPickRows: [],
      banRecs: { available: false, reason: "No bans." },
    });
  }

  const mixed = timingRead(0.52, 0.49, 0.49, 0.52);
  const mixedBullet = mixed.bullets.find((b) => b.topic === "Timing");
  assert.equal(mixedBullet.tone, "info");
  assert.match(mixedBullet.text, /You hold the early window/);
  assert.match(mixedBullet.text, /enemy scales late/);

  const good = timingRead(0.54, 0.54, 0.48, 0.48);
  const goodBullet = good.bullets.find((b) => b.topic === "Timing");
  assert.equal(goodBullet.tone, "good");
  assert.match(goodBullet.text, /both timing windows/);
  assert.match(goodBullet.text, /\+6\.0 pp/);

  const warn = timingRead(0.46, 0.46, 0.54, 0.54);
  const warnBullet = warn.bullets.find((b) => b.topic === "Timing");
  assert.equal(warnBullet.tone, "warn");
  assert.match(warnBullet.text, /Enemy holds both timing windows/);

  const closeRead = timingRead(0.505, 0.5, 0.5, 0.5);
  const closeBullet = closeRead.bullets.find((b) => b.topic === "Timing");
  assert.equal(closeBullet.tone, "info");
  assert.match(closeBullet.text, /Timing profiles are close/);

  const earlyOnly = timingRead(0.52, 0.505, 0.5, 0.5);
  const earlyBullet = earlyOnly.bullets.find((b) => b.topic === "Timing");
  assert.equal(earlyBullet.tone, "good");
  assert.match(earlyBullet.text, /early window/);
  assert.match(earlyBullet.text, /late is close/);

  const lateWarn = timingRead(0.5, 0.49, 0.5, 0.52);
  const lateBullet = lateWarn.bullets.find((b) => b.topic === "Timing");
  assert.equal(lateBullet.tone, "warn");
  assert.match(lateBullet.text, /Enemy holds the late scaling/);
});

test("buildStrategyRead hard CC bullets warn, praise and caution", () => {
  const warnBundle = v2Bundle(4);
  setTraits(setHero(warnBundle, 1, { lanes: ["roam"] }), 0, 0);
  setTraits(setHero(warnBundle, 2, { lanes: ["roam"] }), 2, 2, ["stun", "airborne"]);
  const warn = buildStrategyRead(warnBundle, draftWith({ roam: 1 }, { roam: 2 }), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "No bans." },
  }).bullets.find((b) => b.topic === "Hard CC");
  assert.equal(warn.tone, "warn");
  assert.match(warn.text, /2 hard CC skills/);
  assert.match(warn.text, /airborne, stun/);
  assert.match(warn.text, /Purify/);

  const goodBundle = v2Bundle(4);
  setTraits(setHero(goodBundle, 1, { lanes: ["roam"] }), 2, 2, ["stun", "pull"]);
  setTraits(setHero(goodBundle, 2, { lanes: ["roam"] }), 0, 0);
  const good = buildStrategyRead(goodBundle, draftWith({ roam: 1 }, { roam: 2 }), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "No bans." },
  }).bullets.find((b) => b.topic === "Hard CC");
  assert.equal(good.tone, "good");
  assert.match(good.text, /You have 2 hard CC skills/);

  const cautionBundle = v2Bundle(8);
  setTraits(setHero(cautionBundle, 1, { lanes: ["roam"] }), 1, 1, ["stun"]);
  setTraits(setHero(cautionBundle, 2, { lanes: ["jungle"] }), 0, 0);
  setTraits(setHero(cautionBundle, 3, { lanes: ["mid"] }), 0, 0);
  setTraits(setHero(cautionBundle, 4, { lanes: ["roam"] }), 1, 1, ["stun"]);
  const caution = buildStrategyRead(
    cautionBundle,
    draftWith({ roam: 1, jungle: 2, mid: 3 }, { roam: 4 }),
    { pool: createEmptyPool(), rankedPickRows: [], banRecs: { available: false, reason: "No bans." } }
  ).bullets.find((b) => b.topic === "Hard CC");
  assert.equal(caution.tone, "warn");
  assert.match(caution.text, /only 1 hard CC skill across 3 picks/);
});

test("buildStrategyRead frontline warnings for no frontline and trailing", () => {
  const bundle = v2Bundle(8);
  setHero(bundle, 1, { roles: ["marksman"], lanes: ["roam"] });
  setHero(bundle, 2, { roles: ["mage"], lanes: ["gold"] });
  setHero(bundle, 3, { roles: ["tank"], lanes: ["roam"] });
  setHero(bundle, 4, { roles: ["fighter"], lanes: ["gold"] });
  const noFront = buildStrategyRead(bundle, draftWith({ roam: 1, gold: 2 }, { roam: 3 }), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "No bans." },
  }).bullets.find((b) => b.topic === "Frontline");
  assert.equal(noFront.tone, "warn");
  assert.match(noFront.text, /no frontline yet/);

  setHero(bundle, 1, { roles: ["fighter"] });
  const trail = buildStrategyRead(bundle, draftWith({ roam: 1, gold: 2 }, { roam: 3, gold: 4 }), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "No bans." },
  }).bullets.find((b) => b.topic === "Frontline");
  assert.equal(trail.tone, "warn");
  assert.match(trail.text, /You trail on frontline \(1 vs 2 tanks\/fighters\)/);
});

test("buildStrategyRead lists wasted bans and pool availability across open lanes", () => {
  const bundle = v2Bundle(10);
  const names = {
    1: "Main A",
    2: "Main B",
    3: "Comfort A",
    4: "Learn A",
    5: "Gold B",
    6: "Mid Main",
    7: "Gold None",
    8: "Main C",
  };
  for (const [id, name] of Object.entries(names)) {
    setHero(bundle, Number(id), { name, lanes: ["roam"], roles: ["fighter"] });
  }
  setHero(bundle, 4, { lanes: ["gold"] });
  setHero(bundle, 5, { lanes: ["gold"] });
  setHero(bundle, 6, { lanes: ["mid"] });
  setHero(bundle, 7, { lanes: ["gold"] });
  setHero(bundle, 8, { lanes: ["roam"] });

  let pool = createEmptyPool();
  pool = setPoolTier(pool, 1, "main");
  pool = setPoolTier(pool, 2, "main");
  pool = setPoolTier(pool, 3, "comfort");
  pool = setPoolTier(pool, 4, "learning");
  pool = setPoolTier(pool, 5, "comfort");
  pool = setPoolTier(pool, 6, "main");
  pool = setPoolTier(pool, 8, "main");

  const rankedPickRows = [
    { heroId: 8, lane: "roam", probability: 0.49 },
    { heroId: 2, lane: "roam", probability: 0.45 },
    { heroId: 3, lane: "roam", probability: 0.6 },
  ];
  const draft = draftWith({}, { roam: null, gold: null, mid: null, jungle: null, exp: null }, {
    enemyBans: [1],
  });
  const read = buildStrategyRead(bundle, draft, {
    pool,
    rankedPickRows,
    banRecs: { available: false, reason: "No bans." },
  });
  const wasted = read.bullets.find((b) => b.topic === "Wasted bans");
  assert.equal(wasted, undefined, "no duplicates yet");
  const poolBullet = read.bullets.find((b) => b.topic === "Pool options");
  assert.equal(poolBullet.tone, "info");
  assert.match(poolBullet.text, /^Pool options — /);
  assert.match(poolBullet.text, /Roam: Main C \(Main\), Main B \(Main\)/);
  assert.match(poolBullet.text, /Gold: Gold B \(Comfort\), Learn A \(Learning\)/);
  assert.match(poolBullet.text, /Mid: Mid Main \(Main\)/);
  assert.match(poolBullet.text, /Jungle: none/);
  assert.match(poolBullet.text, /Exp: none/);
  assert.doesNotMatch(poolBullet.text, /Gold None/);
  assert.doesNotMatch(poolBullet.text, /Main A/);

  const duplicateRead = buildStrategyRead(
    bundle,
    draftWith({}, {}, { ourBans: [6], enemyBans: [6] }),
    { pool, rankedPickRows: [], banRecs: { available: false, reason: "No bans." } }
  );
  const dupBullet = duplicateRead.bullets.find((b) => b.topic === "Wasted bans");
  assert.equal(dupBullet.tone, "warn");
  assert.equal(dupBullet.text, "Wasted bans: Mid Main (banned by both teams)");

  const emptyPoolRead = buildStrategyRead(bundle, draftWith(), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "No bans." },
  });
  assert.equal(
    emptyPoolRead.bullets.find((b) => b.topic === "Pool options").text,
    "No hero pool saved yet — add heroes in Meta & pool."
  );
});

test("buildStrategyRead scope note, plan bullets and empty draft", () => {
  const bundle = v2Bundle(8);
  setHero(bundle, 1, { name: "Alpha", lanes: ["roam"] });
  setHero(bundle, 2, { name: "Beta", lanes: ["gold"] });
  setHero(bundle, 3, { name: "Gamma", lanes: ["mid"] });
  const rankedPickRows = [
    { heroId: 1, lane: "roam", probability: 0.52, poolTier: "main" },
    { heroId: 2, lane: "gold", probability: 0.505, poolTier: null },
    { heroId: 3, lane: "mid", probability: 0.49, poolTier: "comfort" },
  ];
  const banRecs = {
    available: true,
    rows: [
      { heroId: 3, banValuePp: 3.21 },
      { heroId: 2, banValuePp: 2.5 },
      { heroId: 1, banValuePp: 1.0 },
    ],
  };
  const read = buildStrategyRead(
    bundle,
    draftWith({}, {}, { poolOnly: true, laneFocus: "gold" }),
    { pool: createEmptyPool(), rankedPickRows, banRecs }
  );
  const scope = read.bullets.find((b) => b.topic === "Scope");
  assert.equal(
    scope.text,
    "Pool-only filter and lane focus apply to Pick for me only; this overview covers all lanes."
  );
  const pickPlan = read.bullets.find((b) => b.topic === "Pick plan");
  assert.equal(pickPlan.tone, "info");
  assert.equal(
    pickPlan.text,
    "Pick plan: 1) Alpha (Roam) estimate 52.0% [Main]; 2) Beta (Gold) estimate 50.5%."
  );
  const banPlan = read.bullets.find((b) => b.topic === "Ban plan");
  assert.equal(banPlan.text, "Ban plan: 1) Gamma — denies +3.2 pp; 2) Beta — denies +2.5 pp.");

  const noScope = buildStrategyRead(bundle, draftWith(), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "Your five ban slots are full." },
  });
  assert.equal(noScope.bullets.some((b) => b.topic === "Scope"), false);
  assert.equal(
    noScope.bullets.find((b) => b.topic === "Ban plan").text,
    "Ban plan unavailable — Your five ban slots are full."
  );
  assert.match(
    noScope.bullets.find((b) => b.topic === "Pick plan").text,
    /No pick plan available/
  );

  const empty = buildStrategyRead(bundle, draftWith(), {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: undefined,
  });
  assert.equal(empty.ours.pickedCount, 0);
  assert.equal(empty.theirs.pickedCount, 0);
  assert.equal(empty.diff.frontline, 0);
  assert.equal(empty.diff.earlyWinRatePp, null);
  assert.equal(empty.diff.lateWinRatePp, null);
  assert.deepEqual(
    empty.bullets.map((b) => b.topic),
    ["Pool options", "Pick plan", "Ban plan"]
  );
  assert.ok(empty.bullets.every((b) => typeof b.text === "string" && !/NaN/.test(b.text)));
});

test("teamProfile and buildStrategyRead include enemyFlex heroes", () => {
  const bundle = v2Bundle(6);
  setTraits(setHero(bundle, 2, { lanes: ["roam", "exp"], roles: ["tank"] }), 3, 2, ["stun"]);
  const draft = { ...draftWith({ roam: 1 }, {}), enemyFlex: [2] };
  const read = buildStrategyRead(bundle, draft, {
    pool: createEmptyPool(),
    rankedPickRows: [],
    banRecs: { available: false, reason: "No bans." },
  });
  assert.equal(read.theirs.pickedCount, 1);
  assert.equal(read.theirs.frontline, 1);
  assert.equal(read.theirs.hardCcSkills, 2);
});

const NO_EXTRAS = { pool: createEmptyPool(), rankedPickRows: [], banRecs: { available: false, reason: "No bans." } };

test("damage mix counts and text", () => {
  assert.equal(damageMixText({ physical: 2, magic: 2, mixed: 1 }), "2P 2M 1X");
  assert.equal(damageMixText({ physical: 0, magic: 3, mixed: 0 }), "3M");
  assert.equal(damageMixText({ physical: 0, magic: 0, mixed: 0 }), "\u2014");
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { ours: ["Tigreal", "Eudora", ["Esmeralda", "exp"]] });
  assert.deepEqual(teamProfile(bundle, draft.ourPicks).damageMix, { physical: 1, magic: 1, mixed: 1 });
});

test("enemy line wording", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, {
    enemy: [["Kagura", "mid"], ["Pharsa", "jungle"], ["Estes", "roam"], ["Karrie", "gold"], ["Balmond", "exp"]],
  });
  const read = buildStrategyRead(bundle, draft, NO_EXTRAS);
  assert.equal(read.enemyLine, "Enemy: 3 magic \u00b7 2 physical \u00b7 1 marksman \u00b7 sustain (Estes)");
  const two = itemDraft(bundle, { enemy: [["Karrie", "gold"], ["Claude", "exp"], ["Esmeralda", "jungle"]] });
  assert.equal(
    buildStrategyRead(bundle, two, NO_EXTRAS).enemyLine,
    "Enemy: 2 physical \u00b7 1 mixed \u00b7 2 marksmen \u00b7 sustain (Esmeralda)"
  );
  assert.equal(buildStrategyRead(bundle, itemDraft(bundle, {}), NO_EXTRAS).enemyLine, null);
});

test("Build swaps bullet lists swaps or says none", () => {
  const bundle = makeItemBundle();
  const swaps = buildStrategyRead(
    bundle,
    itemDraft(bundle, { ours: ["Tigreal", "Eudora"], enemy: [["Karrie", "gold"]] }),
    NO_EXTRAS
  );
  const bullet = swaps.bullets.find((b) => b.topic === "Build swaps");
  assert.equal(bullet.text, "Tigreal: Antique Cuirass \u2192 Chastise Pauldron");
  assert.equal(swaps.swaps.available, true);

  const healer = buildStrategyRead(
    bundle,
    itemDraft(bundle, { ours: ["Eudora", "Miya"], enemy: [["Estes", "roam"]] }),
    NO_EXTRAS
  );
  assert.equal(
    healer.bullets.find((b) => b.topic === "Build swaps").text,
    "Eudora: Genius Wand \u2192 Glowing Wand \u00b7 anti-heal: Eudora"
  );

  const none = buildStrategyRead(bundle, itemDraft(bundle, { ours: ["Ling"], enemy: [["Balmond", "exp"]] }), NO_EXTRAS);
  assert.equal(none.bullets.find((b) => b.topic === "Build swaps").text, "No build swaps needed yet.");
});

test("no Build swaps bullet without item data", () => {
  const bundle = v2Bundle(6);
  const read = buildStrategyRead(bundle, draftWith({ roam: 1 }, { roam: 2 }), NO_EXTRAS);
  assert.equal(read.bullets.find((b) => b.topic === "Build swaps"), undefined);
  assert.equal(read.enemyLine, null);
  assert.equal(read.swaps.available, false);
});

test("Build swaps bullet names heroes with no free slot instead of saying none are needed", () => {
  const bundle = makeItemBundle((b) => {
    // Dominance Ice (anti-heal) and Blade Armor (two marksmen) hold slots 2-3, so Chastise has nowhere to go.
    b.builds[String(ITEM_HERO.Tigreal)].roam.items = [3203, 3206, 2207].map((id) => ({ id, name: String(id), icon: "" }));
  });
  const draft = itemDraft(bundle, {
    ours: ["Tigreal"],
    enemy: [["Karrie", "gold"], ["Claude", "exp"], ["Estes", "roam"]],
  });
  const read = buildStrategyRead(bundle, draft, NO_EXTRAS);
  assert.equal(
    read.bullets.find((b) => b.topic === "Build swaps").text,
    "No free slot to swap: Tigreal (marksman) \u00b7 anti-heal: covered by Dominance Ice (Tigreal)"
  );
});

test("Build swaps bullet does not claim nothing is needed for heroes without item data", () => {
  const bundle = makeItemBundle((b) => delete b.heroes[ITEM_HERO.Tigreal - 1].itemAffinity);
  const draft = itemDraft(bundle, { ours: ["Tigreal"], enemy: ["Karrie"] });
  const read = buildStrategyRead(bundle, draft, NO_EXTRAS);
  assert.equal(read.bullets.find((b) => b.topic === "Build swaps").text, "No item data for your picks yet.");
});

test("Build swaps bullet reports missing anti-heal instead of saying nothing is needed", () => {
  const bundle = makeItemBundle();
  const draft = itemDraft(bundle, { ours: ["Ling"], enemy: ["Esmeralda"] });
  const read = buildStrategyRead(bundle, draft, NO_EXTRAS);
  assert.equal(
    read.bullets.find((b) => b.topic === "Build swaps").text,
    "Anti-heal: no one on your team usually builds it"
  );
});

test("Build swaps bullet keeps no-slot heroes and the anti-heal holder next to other swaps", () => {
  const bundle = makeItemBundle((b) => {
    b.builds[String(ITEM_HERO.Chou)].exp.items = [3001, 3206, 2207].map((id) => ({ id, name: String(id), icon: "" }));
    b.heroes[ITEM_HERO.Chou - 1].roles = ["tank"];
  });
  const draft = itemDraft(bundle, {
    ours: ["Tigreal", "Chou"],
    enemy: [["Karrie", "gold"], ["Claude", "jungle"], ["Estes", "roam"]],
  });
  const read = buildStrategyRead(bundle, draft, NO_EXTRAS);
  assert.equal(
    read.bullets.find((b) => b.topic === "Build swaps").text,
    "Tigreal: Antique Cuirass \u2192 Chastise Pauldron; Tigreal: Athena's Shield \u2192 Blade Armor \u00b7 No free slot to swap: Chou (marksman) \u00b7 anti-heal: covered by Dominance Ice (Tigreal)"
  );
});

test("Build swaps bullet names the anti-heal holder when nothing else is needed", () => {
  const bundle = makeItemBundle();
  const read = buildStrategyRead(bundle, itemDraft(bundle, { ours: ["Tigreal"], enemy: [["Estes", "roam"]] }), NO_EXTRAS);
  assert.equal(
    read.bullets.find((b) => b.topic === "Build swaps").text,
    "No build swaps needed yet \u00b7 anti-heal: covered by Dominance Ice (Tigreal)"
  );
});

test("bestLaneForHero forwards optional rankTier to staticLaneScore", () => {
  const base = makeBundle({ heroCount: 12 });
  const heroes = base.heroes.map((h, i) =>
    i === 0
      ? {
          ...h,
          lanes: ["roam", "exp"],
          winRate: 0.5,
          pickRate: 0.02,
          laneWinRates: { roam: 0.52, exp: 0.5 },
          rankStats: {
            glory: { winRate: 0.55, pickRate: 0.02, banRate: 0.1 },
            mythic: { winRate: 0.5, pickRate: 0.02, banRate: 0.05 },
          },
        }
      : h
  );
  const bundle = { ...base, heroes };
  assert.equal(bestLaneForHero(bundle, 1, { rankTier: "glory" }), "roam");
});
