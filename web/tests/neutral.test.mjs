import test from "node:test";
import assert from "node:assert/strict";
import {
  makeBundle,
  emptyPicks,
  findHeroForLane,
  LANES,
  ROLES,
} from "./helpers.mjs";

const close = (actual, expected, eps = 1e-12) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

function zeros(n) {
  return Array.from({ length: n }, () => Array(n).fill(0));
}

function controlledBundle() {
  const base = makeBundle({ heroCount: 10 });
  const laneByIndex = ["roam", "roam", "jungle", "jungle", "mid", "mid", "gold", "gold", "exp", "exp"];
  const heroes = base.heroes.map((hero, i) => ({
    ...hero,
    lanes: [laneByIndex[i]],
    laneWinRates: { [laneByIndex[i]]: 0.5 },
    winRate: 0.5,
    pickRate: 0.05,
    roles: [ROLES[i % ROLES.length]],
  }));
  const model = {
    ...base.model,
    heroPrior: Array.from({ length: 10 }, (_, i) => (10 - i) / 10),
    heroWeights: Array(10).fill(0),
    allyMatrix: zeros(10),
    counterMatrix: zeros(10),
    otherWeights: Array(9).fill(0),
  };
  return { ...base, heroes, model };
}

test("staticLaneScore follows the prior + reliability-weighted lane fit formula", async () => {
  const { staticLaneScore } = await import("../js/engine.js");
  const bundle = makeBundle();
  const hero = bundle.heroes[0];
  const lane = hero.lanes[0];
  const prior = bundle.model.heroPrior[0];
  const rawDelta = hero.laneWinRates[lane] - hero.winRate;
  const delta = Math.max(-0.03, Math.min(0.03, rawDelta));
  const reliability = hero.pickRate / (hero.pickRate + 0.02);
  close(staticLaneScore(bundle, hero.id, lane), prior + delta * reliability, 1e-12);

  // Missing lane win rate means no lane fit bonus.
  const noWin = structuredClone(bundle);
  delete noWin.heroes[0].laneWinRates[lane];
  close(staticLaneScore(noWin, hero.id, lane), prior, 1e-12);

  // Ineligible lane is -Infinity.
  const ineligible = LANES.find((l) => !hero.lanes.includes(l));
  assert.equal(staticLaneScore(bundle, hero.id, ineligible), -Infinity);

  // Large lane delta is clamped to +/-0.03 before reliability shrinkage.
  const clamped = structuredClone(bundle);
  clamped.heroes[0].winRate = 0.4;
  clamped.heroes[0].laneWinRates[lane] = 0.6;
  clamped.heroes[0].pickRate = 0.06;
  close(staticLaneScore(clamped, hero.id, lane), prior + 0.03 * 0.75, 1e-12);
});

test("empty board completion agrees with the hand-derived assignment", async () => {
  const { neutralComplete, staticLaneScore } = await import("../js/engine.js");
  const controlled = controlledBundle();
  const result = neutralComplete(controlled, emptyPicks(), emptyPicks(), []);
  assert.deepEqual(result.ours, { roam: 1, jungle: 3, mid: 5, gold: 7, exp: 9 });
  assert.deepEqual(result.theirs, { roam: 2, jungle: 4, mid: 6, gold: 8, exp: 10 });

  // Default bundle: completed sides are legal, unique, and the first pick is the best nomination.
  const bundle = makeBundle();
  const picks = { ours: emptyPicks(), theirs: emptyPicks() };
  const before = JSON.stringify(picks);
  const comp = neutralComplete(bundle, picks.ours, picks.theirs, []);
  assert.equal(JSON.stringify(picks), before, "inputs must not be mutated");
  for (const side of ["ours", "theirs"]) {
    assert.deepEqual(Object.keys(comp[side]).sort(), [...LANES].sort());
  }
  const ids = [...LANES.map((l) => comp.ours[l]), ...LANES.map((l) => comp.theirs[l])];
  assert.equal(new Set(ids).size, 10);
  for (const lane of LANES) {
    const oursHero = bundle.heroes.find((h) => h.id === comp.ours[lane]);
    const theirsHero = bundle.heroes.find((h) => h.id === comp.theirs[lane]);
    assert.ok(oursHero.lanes.includes(lane));
    assert.ok(theirsHero.lanes.includes(lane));
  }
  let best = null;
  for (const lane of LANES) {
    for (const hero of bundle.heroes) {
      if (!hero.lanes.includes(lane)) continue;
      const score = staticLaneScore(bundle, hero.id, lane);
      if (
        best === null ||
        score > best.score ||
        (score === best.score && (hero.id < best.heroId || (hero.id === best.heroId && LANES.indexOf(lane) < LANES.indexOf(best.lane))))
      ) {
        best = { heroId: hero.id, lane, score };
      }
    }
  }
  assert.equal(comp.ours[best.lane], best.heroId);
});

test("banned and pre-picked heroes never appear in completion", async () => {
  const { neutralComplete } = await import("../js/engine.js");
  const bundle = makeBundle({ heroCount: 20 });
  const ourPicks = emptyPicks();
  const enemyPicks = emptyPicks();
  ourPicks.roam = findHeroForLane(bundle, "roam");
  enemyPicks.roam = findHeroForLane(bundle, "roam", new Set([ourPicks.roam]));
  const blocked = new Set([ourPicks.roam, enemyPicks.roam]);
  const banned = [];
  for (const hero of bundle.heroes) {
    if (banned.length === 2) break;
    if (!blocked.has(hero.id)) {
      banned.push(hero.id);
      blocked.add(hero.id);
    }
  }
  const comp = neutralComplete(bundle, ourPicks, enemyPicks, banned);
  assert.equal(comp.ours.roam, ourPicks.roam);
  assert.equal(comp.theirs.roam, enemyPicks.roam);
  const ids = [...LANES.map((l) => comp.ours[l]), ...LANES.map((l) => comp.theirs[l])];
  assert.equal(new Set(ids).size, 10);
  for (const id of ids) assert.ok(!banned.includes(id));
  assert.equal(ids.filter((id) => id === ourPicks.roam).length, 1);
  assert.equal(ids.filter((id) => id === enemyPicks.roam).length, 1);
});

test("conflict rule gives a contested hero to the lexicographically smaller hero-id list", async () => {
  const { neutralComplete } = await import("../js/engine.js");
  const controlled = controlledBundle();

  // Equal sets: first side (ours) gets the contested hero.
  const first = neutralComplete(controlled, emptyPicks(), emptyPicks(), []);
  assert.equal(first.ours.roam, 1);
  assert.equal(first.theirs.roam, 2);

  // Ours has [2], theirs has [1]: theirs is lexicographically smaller and wins contested hero 3.
  const ours = emptyPicks();
  const theirs = emptyPicks();
  ours.roam = 2;
  theirs.roam = 1;
  const comp = neutralComplete(controlled, ours, theirs, []);
  assert.equal(comp.ours.roam, 2);
  assert.equal(comp.theirs.roam, 1);
  assert.equal(comp.theirs.jungle, 3);
  assert.notEqual(comp.ours.jungle, 3);
});

test("equal scores prefer lower hero id then lane order", async () => {
  const { neutralComplete } = await import("../js/engine.js");
  const base = makeBundle({ heroCount: 12 });
  const heroes = base.heroes.map((hero) => ({
    ...hero,
    lanes: [...LANES],
    laneWinRates: Object.fromEntries(LANES.map((lane) => [lane, 0.5])),
    winRate: 0.5,
    pickRate: 0.05,
  }));
  const model = {
    ...base.model,
    heroPrior: Array(12).fill(0.1),
    heroWeights: Array(12).fill(0),
    allyMatrix: zeros(12),
    counterMatrix: zeros(12),
    otherWeights: Array(9).fill(0),
  };
  const bundle = { ...base, heroes, model };
  const comp = neutralComplete(bundle, emptyPicks(), emptyPicks(), []);
  assert.equal(comp.ours.roam, 1);
  assert.equal(comp.theirs.roam, 2);
  assert.equal(comp.ours.jungle, 3);
});

test("completion mirrors when sides are swapped and values are complementary", async () => {
  const { neutralComplete, valueForUs } = await import("../js/engine.js");
  const bundle = makeBundle({ heroCount: 20 });
  const empty = emptyPicks();
  close(valueForUs(bundle, empty, empty, []), 0.5, 1e-12);

  const makeCase = (ourLaneIds, theirLaneIds) => {
    const ours = emptyPicks();
    const theirs = emptyPicks();
    const used = new Set();
    for (const [lane, heroId] of Object.entries(ourLaneIds)) {
      ours[lane] = heroId;
      used.add(heroId);
    }
    for (const [lane, heroId] of Object.entries(theirLaneIds)) {
      theirs[lane] = heroId;
      used.add(heroId);
    }
    return { ours, theirs, used };
  };

  const heroFor = (lane, used) => findHeroForLane(bundle, lane, used);

  // Case 1: two picks vs one pick.
  {
    const ours = emptyPicks();
    const theirs = emptyPicks();
    ours.roam = heroFor("roam", new Set());
    const used = new Set([ours.roam]);
    ours.jungle = heroFor("jungle", used);
    used.add(ours.jungle);
    theirs.gold = heroFor("gold", used);
    used.add(theirs.gold);
    const bans = [heroFor("mid", used)];
    const c1 = neutralComplete(bundle, ours, theirs, bans);
    const c2 = neutralComplete(bundle, theirs, ours, bans);
    for (const lane of LANES) {
      assert.equal(c2.ours[lane], c1.theirs[lane]);
      assert.equal(c2.theirs[lane], c1.ours[lane]);
    }
    const v1 = valueForUs(bundle, ours, theirs, bans);
    const v2 = valueForUs(bundle, theirs, ours, bans);
    close(v1 + v2, 1, 1e-12);
  }

  // Case 2: one side has two picks, other has none.
  {
    const ours = emptyPicks();
    const theirs = emptyPicks();
    ours.roam = heroFor("roam", new Set());
    ours.mid = heroFor("mid", new Set([ours.roam]));
    const bans = [heroFor("exp", new Set([ours.roam, ours.mid]))];
    const c1 = neutralComplete(bundle, ours, theirs, bans);
    const c2 = neutralComplete(bundle, theirs, ours, bans);
    for (const lane of LANES) {
      assert.equal(c2.ours[lane], c1.theirs[lane]);
      assert.equal(c2.theirs[lane], c1.ours[lane]);
    }
    close(valueForUs(bundle, ours, theirs, bans) + valueForUs(bundle, theirs, ours, bans), 1, 1e-12);
  }

  // Case 3: controlled conflict board, partial against partial.
  {
    const controlled = controlledBundle();
    const ours = emptyPicks();
    const theirs = emptyPicks();
    ours.roam = 2;
    theirs.roam = 1;
    const c1 = neutralComplete(controlled, ours, theirs, []);
    const c2 = neutralComplete(controlled, theirs, ours, []);
    for (const lane of LANES) {
      assert.equal(c2.ours[lane], c1.theirs[lane]);
      assert.equal(c2.theirs[lane], c1.ours[lane]);
    }
    close(valueForUs(controlled, ours, theirs, []) + valueForUs(controlled, theirs, ours, []), 1, 1e-12);
  }
});

test("throws Cannot complete draft when an open slot has no eligible hero", async () => {
  const { neutralComplete } = await import("../js/engine.js");
  const base = makeBundle({ heroCount: 10 });
  const heroes = base.heroes.map((hero) => ({
    ...hero,
    lanes: ["roam"],
    laneWinRates: { roam: 0.5 },
  }));
  const bundle = { ...base, heroes };
  assert.throws(
    () => neutralComplete(bundle, emptyPicks(), emptyPicks(), []),
    /Cannot complete draft/
  );
});
