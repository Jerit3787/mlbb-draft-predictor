import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle, emptyPicks, findHeroForLane, LANES } from "./helpers.mjs";
import {
  staticLaneScore,
  valueForUs,
  topEnemyReplies,
  recommendPicks,
  recommendBans,
  threatPoolScore,
  resolveEnemyFlex,
  BAN_THREAT_MAX_M,
} from "../js/engine.js";

const close = (actual, expected, eps = 1e-12, msg = "") =>
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`
  );

function makeState(bundle, overrides = {}) {
  return {
    ourPicks: emptyPicks(bundle.lanes),
    enemyPicks: emptyPicks(bundle.lanes),
    ourBans: [],
    enemyBans: [],
    ...overrides,
  };
}

function allPicked(state) {
  return [...bundleValues(state.ourPicks), ...bundleValues(state.enemyPicks)];
}

function bundleValues(map) {
  return Object.values(map ?? {}).filter((v) => v !== null && v !== undefined).map(Number);
}

function bannedIds(state) {
  return [...(state.ourBans ?? []), ...(state.enemyBans ?? [])].map(Number);
}

function blockedIds(state) {
  return new Set([...allPicked(state), ...bannedIds(state)]);
}

function fillLane(bundle, picks, lane, extraExclude = new Set()) {
  const used = new Set([...bundleValues(picks), ...extraExclude]);
  const heroId = findHeroForLane(bundle, lane, used);
  picks[lane] = heroId;
  return heroId;
}

function fillTeam(bundle, picks, extraExclude = new Set()) {
  const used = new Set([...extraExclude, ...bundleValues(picks)]);
  for (const lane of bundle.lanes) {
    if (picks[lane] !== null && picks[lane] !== undefined) continue;
    const heroId = findHeroForLane(bundle, lane, used);
    picks[lane] = heroId;
    used.add(heroId);
  }
  return picks;
}

function pickSomeBans(bundle, count, exclude = new Set()) {
  const bans = [];
  for (const hero of bundle.heroes) {
    if (bans.length === count) break;
    if (!exclude.has(hero.id)) {
      bans.push(hero.id);
      exclude.add(hero.id);
    }
  }
  return bans;
}

function legalActions(bundle, moverPicks, blocked) {
  const actions = [];
  for (const lane of bundle.lanes) {
    if (moverPicks[lane] !== null && moverPicks[lane] !== undefined) continue;
    for (const hero of bundle.heroes) {
      if (blocked.has(hero.id)) continue;
      if (!hero.lanes.includes(lane)) continue;
      actions.push({ heroId: hero.id, lane });
    }
  }
  return actions;
}

function allEnemyReplies(bundle, state) {
  const blocked = new Set([...blockedIds(state), ...bundleValues(state.ourPicks)]);
  const actions = legalActions(bundle, state.enemyPicks, blocked);
  return actions
    .map((action) => {
      const enemyAfter = { ...state.enemyPicks, [action.lane]: action.heroId };
      return {
        ...action,
        quickScore: 1 - valueForUs(bundle, state.ourPicks, enemyAfter, bannedIds(state)),
      };
    })
    .sort(
      (a, b) =>
        b.quickScore - a.quickScore ||
        a.heroId - b.heroId ||
        LANES.indexOf(a.lane) - LANES.indexOf(b.lane)
    );
}

function manualEnemyBest(bundle, state, k) {
  const replies = topEnemyReplies(bundle, state, k);
  if (replies.length === 0) return null;
  const top = replies[0];
  const ourProbability = 1 - top.quickScore;
  return {
    ourProbability,
    enemyProbability: 1 - ourProbability,
    reply: { heroId: top.heroId, lane: top.lane },
  };
}

test("topEnemyReplies returns legal actions ranked by quick score", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const replies = topEnemyReplies(bundle, state, 6);
  assert.equal(replies.length, 6);
  for (let i = 1; i < replies.length; i += 1) {
    assert.ok(replies[i - 1].quickScore >= replies[i].quickScore);
  }
  for (const reply of replies) {
    const hero = bundle.heroes.find((h) => h.id === reply.heroId);
    assert.ok(hero.lanes.includes(reply.lane));
    const enemyAfter = { ...state.enemyPicks, [reply.lane]: reply.heroId };
    close(reply.quickScore, 1 - valueForUs(bundle, state.ourPicks, enemyAfter, []), 1e-12);
  }
  // Ties break by hero ID then lane order.
  for (let i = 1; i < replies.length; i += 1) {
    if (replies[i - 1].quickScore === replies[i].quickScore) {
      assert.ok(
        replies[i - 1].heroId < replies[i].heroId ||
          (replies[i - 1].heroId === replies[i].heroId &&
            LANES.indexOf(replies[i - 1].lane) <= LANES.indexOf(replies[i].lane))
      );
    }
  }
  // Full enemy team has no replies.
  const full = makeState(bundle, { enemyPicks: fillTeam(bundle, emptyPicks(bundle.lanes)) });
  assert.deepEqual(topEnemyReplies(bundle, full, 5), []);
});

test("pick rows exclude unavailable heroes and filled lanes", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const ourPicks = emptyPicks(bundle.lanes);
  const enemyPicks = emptyPicks(bundle.lanes);
  const used = new Set();
  for (const lane of ["roam", "jungle"]) {
    ourPicks[lane] = findHeroForLane(bundle, lane, used);
    used.add(ourPicks[lane]);
  }
  for (const lane of ["roam", "gold"]) {
    enemyPicks[lane] = findHeroForLane(bundle, lane, used);
    used.add(enemyPicks[lane]);
  }
  const bans = pickSomeBans(bundle, 5, used);
  const state = makeState(bundle, {
    ourPicks,
    enemyPicks,
    ourBans: bans.slice(0, 2),
    enemyBans: bans.slice(2),
  });
  const blocked = blockedIds(state);
  const { rows, baseline } = recommendPicks(bundle, state, { k: 4 });
  assert.ok(rows.length > 0);
  assert.ok(Number.isFinite(baseline));
  for (const row of rows) {
    assert.ok(!blocked.has(row.heroId), `row hero ${row.heroId} should be unavailable`);
    assert.equal(state.ourPicks[row.lane], null, `lane ${row.lane} should be open`);
    const hero = bundle.heroes.find((h) => h.id === row.heroId);
    assert.ok(hero.lanes.includes(row.lane));
    assert.ok(Number.isFinite(row.probability));
    assert.ok(row.probability >= 0 && row.probability <= 1);
  }
  assert.deepEqual(
    Object.keys(rows[0]).sort(),
    [
      "breakdown",
      "counterAware",
      "counterDropPp",
      "heroId",
      "lane",
      "preReplyProbability",
      "probability",
      "swingPp",
      "worstReply",
    ]
  );
});

test("pick rows have one entry per hero assigned to its best lane", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const flex = bundle.heroes.find((h) => h.lanes.length >= 2);
  const state = makeState(bundle);
  const k = 4;
  const { rows } = recommendPicks(bundle, state, { k });
  const matching = rows.filter((row) => row.heroId === flex.id);
  assert.equal(matching.length, 1);
  const row = matching[0];

  // Independently compute the robust value for each open eligible lane of the flex hero.
  const values = [];
  for (const lane of bundle.lanes) {
    if (!flex.lanes.includes(lane)) continue;
    const ourAfter = { ...state.ourPicks, [lane]: flex.id };
    const replies = topEnemyReplies(
      bundle,
      { ...state, ourPicks: ourAfter },
      k
    );
    const pre = valueForUs(bundle, ourAfter, state.enemyPicks, []);
    let robust = pre;
    for (const reply of replies) {
      const enemyAfter = { ...state.enemyPicks, [reply.lane]: reply.heroId };
      robust = Math.min(robust, valueForUs(bundle, ourAfter, enemyAfter, []));
    }
    values.push({ lane, pre, robust });
  }
  values.sort(
    (a, b) =>
      b.robust - a.robust ||
      b.pre - a.pre ||
      LANES.indexOf(a.lane) - LANES.indexOf(b.lane)
  );
  assert.equal(row.lane, values[0].lane);
  close(row.probability, values[0].robust, 1e-12);
  close(row.preReplyProbability, values[0].pre, 1e-12);
});

test("pick robust value is the minimum over enemy replies", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const enemyPicks = emptyPicks(bundle.lanes);
  enemyPicks.roam = fillLane(bundle, enemyPicks, "roam");
  const state = makeState(bundle, { enemyPicks });
  const k = 1000; // covers every legal enemy action
  const { rows } = recommendPicks(bundle, state, { k });
  assert.ok(rows.length > 0);
  const boolean = bannedIds(state);
  for (const row of rows.slice(0, 3)) {
    const ourAfter = { ...state.ourPicks, [row.lane]: row.heroId };
    const pre = valueForUs(bundle, ourAfter, state.enemyPicks, boolean);
    close(row.preReplyProbability, pre, 1e-12, "pre-reply");
    const blocked = new Set([...boolean, ...bundleValues(state.ourPicks), ...bundleValues(state.enemyPicks), row.heroId]);
    const replies = legalActions(bundle, state.enemyPicks, blocked);
    let minValue = Infinity;
    for (const reply of replies) {
      const enemyAfter = { ...state.enemyPicks, [reply.lane]: reply.heroId };
      minValue = Math.min(minValue, valueForUs(bundle, ourAfter, enemyAfter, boolean));
    }
    close(row.probability, minValue, 1e-12, "robust");
    assert.ok(row.worstReply);
    const worstEnemy = { ...state.enemyPicks, [row.worstReply.lane]: row.worstReply.heroId };
    close(valueForUs(bundle, ourAfter, worstEnemy, boolean), minValue, 1e-12, "worst reply value");
  }
});

test("pick lookahead is skipped when the enemy team is full", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const enemyPicks = fillTeam(bundle, emptyPicks(bundle.lanes));
  const state = makeState(bundle, { enemyPicks, ourBans: [pickSomeBans(bundle, 1, new Set(bundleValues(enemyPicks)))[0]] });
  const { rows } = recommendPicks(bundle, state, { k: 4 });
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.worstReply, null);
    const ourAfter = { ...state.ourPicks, [row.lane]: row.heroId };
    const expected = valueForUs(bundle, ourAfter, enemyPicks, bannedIds(state));
    close(row.probability, expected, 1e-12);
    close(row.preReplyProbability, expected, 1e-12);
  }
});

test("lane focus filters candidates and handles a filled lane", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const focused = recommendPicks(bundle, state, { k: 4, laneFocus: "gold" });
  assert.ok(focused.rows.length > 0);
  for (const row of focused.rows) {
    assert.equal(row.lane, "gold");
    const hero = bundle.heroes.find((h) => h.id === row.heroId);
    assert.ok(hero.lanes.includes("gold"));
  }
  const filledPicks = emptyPicks(bundle.lanes);
  filledPicks.gold = fillLane(bundle, filledPicks, "gold");
  const filled = recommendPicks(bundle, makeState(bundle, { ourPicks: filledPicks }), {
    k: 4,
    laneFocus: "gold",
  });
  assert.deepEqual(filled.rows, []);
  assert.ok(Number.isFinite(filled.baseline));
});

test("pick swing uses current baseline and rows are sorted", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const { rows, baseline } = recommendPicks(bundle, state, { k: 4 });
  close(baseline, valueForUs(bundle, state.ourPicks, state.enemyPicks, []), 1e-12);
  for (let i = 0; i < rows.length; i += 1) {
    close(rows[i].swingPp, (rows[i].probability - baseline) * 100, 1e-9);
    if (i > 0) assert.ok(rows[i - 1].probability >= rows[i].probability);
  }
});

test("pick recommendations are pure and deterministic", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const snapshot = JSON.stringify(state);
  const first = recommendPicks(bundle, state, { k: 4 });
  const second = recommendPicks(bundle, state, { k: 4 });
  assert.equal(JSON.stringify(state), snapshot);
  assert.deepEqual(first, second);
});

test("ban rows rank threat-pool reductions and collapse to exact max_1 at 1 open slot", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const k = 1000;
  const result = recommendBans(bundle, state, { k });
  assert.equal(result.available, true);
  assert.ok(result.rows.length > 0);
  const noBan = manualEnemyBest(bundle, state, k);
  close(result.baseline.enemyProbability, noBan.enemyProbability, 1e-12);
  close(result.baseline.ourProbability, noBan.ourProbability, 1e-12);
  assert.deepEqual(result.baseline.enemyBestReply, noBan.reply);

  const openEnemyLanes = bundle.lanes.filter((l) => state.enemyPicks[l] === null).length;
  const mCap = openEnemyLanes === 1 ? 1 : Math.min(BAN_THREAT_MAX_M, openEnemyLanes * 2);
  const seen = new Set();
  const basePool = [];
  for (const r of topEnemyReplies(bundle, state, k)) {
    if (seen.has(r.heroId)) continue;
    seen.add(r.heroId);
    basePool.push(r);
  }
  const mSlots = Math.min(mCap, basePool.length);
  close(result.baseline.enemyThreat, threatPoolScore(basePool, mSlots), 1e-12);

  const blockedBefore = blockedIds(state);
  for (let i = 0; i < result.rows.length; i += 1) {
    const row = result.rows[i];
    assert.ok(!blockedBefore.has(row.heroId));
    assert.equal(row.enemyProbabilityAfter, 1 - row.ourProbabilityAfter);
    // k covers every row, so each row must be re-scored with the ban actually in place.
    assert.equal(row.exact, true, `row ${row.heroId} should be exact`);
    const afterPool = [];
    const afterSeen = new Set();
    for (const r of topEnemyReplies(
      bundle,
      { ...state, ourBans: [...(state.ourBans ?? []), row.heroId] },
      k
    )) {
      if (afterSeen.has(r.heroId)) continue;
      afterSeen.add(r.heroId);
      afterPool.push(r);
    }
    const expectedThreatAfter = threatPoolScore(afterPool, mSlots);
    close(row.enemyThreatAfter, expectedThreatAfter, 1e-12);
    close(
      row.banValuePp,
      Math.max(0, (result.baseline.enemyThreat - expectedThreatAfter) * 100),
      1e-9,
      `row ${row.heroId} ban value`
    );
    if (i > 0) {
      const prev = result.rows[i - 1];
      assert.ok(
        prev.banValuePp > row.banValuePp ||
          (prev.banValuePp === row.banValuePp && prev.ourProbabilityAfter >= row.ourProbabilityAfter)
      );
    }
  }
  assert.deepEqual(
    Object.keys(result.rows[0]).sort(),
    [
      "banValuePp",
      "breakdown",
      "enemyBestReply",
      "enemyProbabilityAfter",
      "enemyThreatAfter",
      "exact",
      "heroId",
      "ourProbabilityAfter",
    ]
  );

  // When only 1 enemy slot remains, threat-pool denial equals exact max_1 drop.
  const fourFilled = emptyPicks(bundle.lanes);
  const used = new Set();
  for (const lane of ["roam", "jungle", "mid", "gold"]) {
    const id = findHeroForLane(bundle, lane, used);
    fourFilled[lane] = id;
    used.add(id);
  }
  const oneSlotState = makeState(bundle, { enemyPicks: fourFilled });
  const oneSlotBans = recommendBans(bundle, oneSlotState, { k: 100 });
  close(oneSlotBans.baseline.enemyThreat, oneSlotBans.baseline.enemyProbability, 1e-12);
  const topRow = oneSlotBans.rows[0];
  close(
    topRow.banValuePp,
    (oneSlotBans.baseline.enemyProbability - topRow.enemyThreatAfter) * 100,
    1e-9
  );
});

test("ban rows are exact for the top k and marked as estimates below it", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const k = 3;
  const result = recommendBans(bundle, state, { k });
  assert.ok(result.rows.length > k);
  for (const row of result.rows.slice(0, k)) assert.equal(row.exact, true);

  const poolLimit = 30;
  const dedupe = (replies) => {
    const seen = new Set();
    return replies.filter((r) => (seen.has(r.heroId) ? false : (seen.add(r.heroId), true)));
  };
  const basePool = dedupe(topEnemyReplies(bundle, state, poolLimit));
  const openEnemyLanes = bundle.lanes.filter((l) => state.enemyPicks[l] === null).length;
  const mSlots = Math.min(Math.min(BAN_THREAT_MAX_M, openEnemyLanes * 2), basePool.length);
  for (const row of result.rows) {
    if (row.exact || row.enemyBestReply === null) continue;
    const estimate = threatPoolScore(
      basePool.filter((r) => r.heroId !== row.heroId),
      mSlots
    );
    close(row.enemyThreatAfter, estimate, 1e-12, `estimate row ${row.heroId}`);
  }
});

test("ban suggestions are unavailable with a reason when bans or enemy picks are full", () => {
  const bundle = makeBundle({ heroCount: 22 });
  const fullBans = pickSomeBans(bundle, 5);
  const bansState = makeState(bundle, { ourBans: fullBans });
  const fullResult = recommendBans(bundle, bansState, { k: 4 });
  assert.equal(fullResult.available, false);
  assert.deepEqual(fullResult.rows, []);
  assert.equal(typeof fullResult.reason, "string");
  assert.ok(fullResult.reason.length > 0);

  const enemyFull = makeState(bundle, { enemyPicks: fillTeam(bundle, emptyPicks(bundle.lanes)) });
  const enemyResult = recommendBans(bundle, enemyFull, { k: 4 });
  assert.equal(enemyResult.available, false);
  assert.deepEqual(enemyResult.rows, []);
  assert.equal(typeof enemyResult.reason, "string");
  assert.ok(enemyResult.reason.length > 0);
});

test("ban rows identify an available enemy best reply and matching leaf value", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = makeState(bundle);
  const result = recommendBans(bundle, state, { k: 5 });
  assert.equal(result.available, true);
  for (const row of result.rows.slice(0, 5)) {
    assert.ok(row.enemyBestReply);
    const blockedAfterBan = new Set([...blockedIds(state), row.heroId]);
    assert.ok(!blockedAfterBan.has(row.enemyBestReply.heroId));
    const hero = bundle.heroes.find((h) => h.id === row.enemyBestReply.heroId);
    assert.ok(hero.lanes.includes(row.enemyBestReply.lane));
    assert.equal(state.enemyPicks[row.enemyBestReply.lane], null);
    const enemyAfter = { ...state.enemyPicks, [row.enemyBestReply.lane]: row.enemyBestReply.heroId };
    const bannedAfter = [...bannedIds(state), row.heroId];
    const leafOur = valueForUs(bundle, state.ourPicks, enemyAfter, bannedAfter);
    close(row.ourProbabilityAfter, leafOur, 1e-9);
    assert.equal(row.enemyProbabilityAfter, 1 - row.ourProbabilityAfter);
  }
});

test("ban leaving the enemy unable to fill a lane reports full denial instead of throwing", () => {
  const base = makeBundle({ heroCount: 14 });
  const heroes = base.heroes.map((hero, i) => {
    const id = i + 1;
    if (id <= 2) {
      return {
        ...hero,
        lanes: ["exp"],
        laneWinRates: { exp: 0.5 },
        roles: ["tank"],
        winRate: 0.5,
        pickRate: 0.05,
      };
    }
    return {
      ...hero,
      lanes: ["roam", "jungle", "mid", "gold"],
      laneWinRates: { roam: 0.5, jungle: 0.5, mid: 0.5, gold: 0.5 },
      roles: ["fighter"],
      winRate: 0.5,
      pickRate: 0.05,
    };
  });
  const bundle = { ...base, heroes };
  const ourPicks = emptyPicks(bundle.lanes);
  ourPicks.exp = 1; // hero 2 is now the only available exp-eligible hero for the enemy
  const state = makeState(bundle, { ourPicks });

  const result = recommendBans(bundle, state, { k: 12 });
  assert.equal(result.available, true);
  const row = result.rows.find((candidate) => candidate.heroId === 2);
  assert.ok(row, "expected a ban row for the last enemy-eligible exp hero");
  assert.equal(row.ourProbabilityAfter, 1);
  assert.equal(row.enemyProbabilityAfter, 0);
  assert.equal(row.enemyBestReply, null);
  close(row.banValuePp, result.baseline.enemyThreat * 100, 1e-9);
  assert.deepEqual(
    Object.keys(row.breakdown).sort(),
    ["ally", "composition", "counter", "hero", "meta"]
  );
  for (const candidate of result.rows) {
    assert.ok(Number.isFinite(candidate.banValuePp));
    assert.equal(candidate.enemyProbabilityAfter, 1 - candidate.ourProbabilityAfter);
  }
});

test("optimizer handles all lanes on an empty 24-hero draft", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const state = makeState(bundle);
  const { rows, baseline } = recommendPicks(bundle, state, { k: 4 });
  assert.ok(rows.length > 0);
  assert.ok(Number.isFinite(baseline));
  const seen = new Set();
  for (const row of rows) {
    assert.ok(!seen.has(row.heroId), "hero must appear at most once");
    seen.add(row.heroId);
    assert.ok(Number.isFinite(row.probability) && row.probability >= 0 && row.probability <= 1);
    const hero = bundle.heroes.find((h) => h.id === row.heroId);
    assert.ok(row.lane && hero.lanes.includes(row.lane));
    assert.ok(bundle.lanes.includes(row.lane));
  }
  // One row per hero means a lane can be absent from the all-lanes list when every
  // hero eligible there is assigned elsewhere; each open lane still has focused rows.
  assert.ok(new Set(rows.map((r) => r.lane)).size >= 2);
  for (const lane of bundle.lanes) {
    const focused = recommendPicks(bundle, state, { k: 2, laneFocus: lane });
    assert.ok(focused.rows.length > 0, `expected candidates for focused lane ${lane}`);
    for (const row of focused.rows) assert.equal(row.lane, lane);
  }
});

test("duplicate-banned hero is unavailable once and matches a single ban", () => {
  const bundle = makeBundle({ heroCount: 18 });
  const banned = bundle.heroes.find((h) => h.lanes.includes("roam")).id;
  const single = makeState(bundle, { ourBans: [banned], enemyBans: [] });
  const shared = makeState(bundle, { ourBans: [banned], enemyBans: [banned] });

  const singlePicks = recommendPicks(bundle, single, { k: 6 });
  const sharedPicks = recommendPicks(bundle, shared, { k: 6 });
  assert.equal(sharedPicks.rows.some((row) => row.heroId === banned), false);
  assert.deepEqual(
    sharedPicks.rows.map((row) => [row.heroId, row.probability]),
    singlePicks.rows.map((row) => [row.heroId, row.probability])
  );

  const singleBans = recommendBans(bundle, single, { k: 6 });
  const sharedBans = recommendBans(bundle, shared, { k: 6 });
  assert.equal(sharedBans.rows.some((row) => row.heroId === banned), false);
  assert.deepEqual(
    sharedBans.rows.map((row) => [row.heroId, row.banValuePp]),
    singleBans.rows.map((row) => [row.heroId, row.banValuePp])
  );
});

test("recommendPicks and recommendBans forward model lens option", () => {
  const base = makeBundle({ heroCount: 16 });
  const n = base.heroes.length;
  const model = {
    ...base.model,
    defaultLens: "ranked",
    lenses: {
      ranked: {
        heroWeights: Array(n).fill(0),
        otherWeights: [1.0, 2.0, 3.0, 0, 0, 0, 0, 0, 0],
        otherScales: Array(9).fill(1),
        temperature: 1.0,
      },
      pro: {
        heroWeights: base.model.heroWeights.map((w, i) => (i % 2 === 0 ? 0.2 : -0.2)),
        otherWeights: Array(9).fill(0),
        otherScales: Array(9).fill(1),
        temperature: 1.0,
      },
    },
  };
  const bundle = { ...base, model };
  const state = makeState(bundle);
  const picksRanked = recommendPicks(bundle, state, { k: 4, lens: "ranked" });
  const picksPro = recommendPicks(bundle, state, { k: 4, lens: "pro" });
  assert.notEqual(picksRanked.rows[0].probability, picksPro.rows[0].probability);

  const bansRanked = recommendBans(bundle, state, { k: 4, lens: "ranked" });
  const bansPro = recommendBans(bundle, state, { k: 4, lens: "pro" });
  assert.notEqual(
    bansRanked.baseline.enemyProbability,
    bansPro.baseline.enemyProbability
  );

  // topEnemyReplies also honors state.modelLens when explicit lens option is omitted.
  const repliesRanked = topEnemyReplies(bundle, { ...state, modelLens: "ranked" }, 4);
  const repliesPro = topEnemyReplies(bundle, { ...state, modelLens: "pro" }, 4);
  assert.notEqual(repliesRanked[0].quickScore, repliesPro[0].quickScore);
});

test("real exported bundle reacts to Mythic counters under ranked lens (Diggie vs Atlas)", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundlePath = path.resolve(here, "..", "data", "draft-data.json");
  if (!fs.existsSync(bundlePath)) {
    t.skip("exported bundle not present");
    return;
  }
  const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  const diggie = bundle.heroes.find((h) => h.name === "Diggie");
  const atlas = bundle.heroes.find((h) => h.name === "Atlas");
  if (!diggie || !atlas) {
    t.skip("Diggie or Atlas missing from bundle");
    return;
  }

  const emptyBoard = {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    ourBans: [],
    enemyBans: [],
  };
  const vsAtlasBoard = {
    ourPicks: emptyPicks(),
    enemyPicks: { ...emptyPicks(), roam: atlas.id },
    ourBans: [],
    enemyBans: [],
  };

  const emptyRecs = recommendPicks(bundle, emptyBoard, { k: 12, laneFocus: "roam", lens: "ranked" });
  const vsAtlasRecs = recommendPicks(bundle, vsAtlasBoard, { k: 12, laneFocus: "roam", lens: "ranked" });
  const diggieEmpty = emptyRecs.rows.find((r) => r.heroId === diggie.id);
  const diggieVsAtlas = vsAtlasRecs.rows.find((r) => r.heroId === diggie.id);
  assert.ok(diggieEmpty && diggieVsAtlas, "Diggie should appear in roam recommendations");
  assert.ok(
    diggieVsAtlas.breakdown.counter > diggieEmpty.breakdown.counter,
    `Expected Diggie counter term to rise vs Atlas (${diggieVsAtlas.breakdown.counter} vs ${diggieEmpty.breakdown.counter})`
  );
  assert.ok(
    diggieVsAtlas.probability > diggieEmpty.probability,
    `Expected Diggie win probability to rise vs Atlas (${diggieVsAtlas.probability} vs ${diggieEmpty.probability})`
  );
});

test("real exported bundle: lens/counter shortlist matches exhaustive pro reply and catches Diggie vs Atlas (ranked), and empty-board bans are positive & monotonic", (t) => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundlePath = path.resolve(here, "..", "data", "draft-data.json");
  if (!fs.existsSync(bundlePath)) {
    t.skip("exported bundle not present");
    return;
  }
  const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  const byName = new Map(bundle.heroes.map((h) => [h.name, h]));
  const atlas = byName.get("Atlas");
  const diggie = byName.get("Diggie");
  if (!atlas || !diggie) {
    t.skip("expected heroes missing");
    return;
  }

  const emptyBoard = {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    ourBans: [],
    enemyBans: [],
  };
  // 1. Pro lens empty board: the k=12 lens-aware shortlist finds the same #1 enemy reply as an
  // exhaustive search over every hero (originally a regression for Claude being missed in
  // favour of a static-meta pick such as Melissa).
  const proReplies = topEnemyReplies(bundle, emptyBoard, 12, { lens: "pro" });
  const proExhaustive = topEnemyReplies(bundle, emptyBoard, bundle.heroes.length, { lens: "pro" });
  assert.equal(
    proReplies[0].heroId,
    proExhaustive[0].heroId,
    "Pro topEnemyReplies(k=12) should find the exhaustive #1 reply"
  );

  // 2. Ranked lens when we pick Atlas and enemy has Roam open: Diggie (#16 static Roam)
  // must enter topEnemyReplies(k=12) via direct counter shortlist.
  const enemyNonRoam = emptyPicks();
  const usedIds = new Set([atlas.id, diggie.id]);
  for (const lane of ["jungle", "mid", "gold", "exp"]) {
    const id = findHeroForLane(bundle, lane, usedIds);
    enemyNonRoam[lane] = id;
    usedIds.add(id);
  }
  const wePickedAtlas = {
    ourPicks: { ...emptyPicks(), roam: atlas.id },
    enemyPicks: enemyNonRoam,
    ourBans: [],
    enemyBans: [],
  };
  const vsOurAtlasReplies = topEnemyReplies(bundle, wePickedAtlas, 12, { lens: "ranked" });
  assert.ok(
    vsOurAtlasReplies.some((r) => r.heroId === diggie.id),
    "Diggie must be included in counter-aware topEnemyReplies(k=12) when we pick Atlas"
  );

  // 3. Ranked empty-board recommendBans has strictly positive, monotonic top 5 threats (no negative Valir).
  const bans = recommendBans(bundle, emptyBoard, { k: 12, lens: "ranked" });
  assert.equal(bans.available, true);
  assert.ok(bans.rows.length >= 10);
  for (let i = 0; i < 5; i += 1) {
    assert.ok(bans.rows[i].banValuePp > 0, `top ban #${i + 1} should have positive banValuePp`);
    if (i > 0) assert.ok(bans.rows[i - 1].banValuePp >= bans.rows[i].banValuePp);
  }
  for (const row of bans.rows) {
    assert.ok(row.banValuePp >= -1e-9, `banValuePp should not be negative (${row.heroId}: ${row.banValuePp})`);
  }

  // 4. counterAware is true under ranked; under pro it follows the lens's counter weight
  // (false for a hero_only pro lens).
  const pickRanked = recommendPicks(bundle, emptyBoard, { k: 12, laneFocus: "roam", lens: "ranked" });
  const pickPro = recommendPicks(bundle, emptyBoard, { k: 12, laneFocus: "roam", lens: "pro" });
  assert.equal(pickRanked.rows[0].counterAware, true);
  assert.ok(typeof pickRanked.rows[0].counterDropPp === "number" && pickRanked.rows[0].counterDropPp >= 0);
  const proLens = bundle.model.lenses.pro;
  const counterIdx = bundle.model.otherNames.indexOf("counter_edge");
  const proCounterWeight = Number(proLens.otherWeights?.[counterIdx] ?? 0);
  assert.equal(pickPro.rows[0].counterAware, Math.abs(proCounterWeight) > 1e-12);
});

test("resolveEnemyFlex picks enemy-optimal lane and topEnemyReplies jointly shifts flex heroes", () => {
  const base = makeBundle({ heroCount: 16 });
  const heroes = base.heroes.map((h, i) => {
    if (i === 0) return { ...h, lanes: ["roam", "exp"] };
    if (i === 1) return { ...h, lanes: ["exp"] };
    return h;
  });
  const bundle = { ...base, heroes };
  const resolved = resolveEnemyFlex(bundle, emptyPicks(), emptyPicks(), [1], []);
  assert.ok(resolved.enemyPicks.roam === 1 || resolved.enemyPicks.exp === 1);
  const pRoam = valueForUs(bundle, emptyPicks(), { ...emptyPicks(), roam: 1 }, []);
  const pExp = valueForUs(bundle, emptyPicks(), { ...emptyPicks(), exp: 1 }, []);
  close(resolved.probability, Math.min(pRoam, pExp), 1e-12);

  // Even if hero 1 prefers exp on its own, topEnemyReplies must still test hero 2 (exp-only)
  // by shifting flex hero 1 to roam!
  const replies = topEnemyReplies(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), enemyFlex: [1], ourBans: [], enemyBans: [] },
    50
  );
  assert.ok(
    replies.some((r) => r.heroId === 2 && r.lane === "exp"),
    "topEnemyReplies should allow flex hero 1 to shift to roam so exp-only hero 2 is evaluated"
  );
  assert.equal(
    replies.some((r) => r.heroId === 1),
    false,
    "already-logged enemyFlex hero must not be offered as a new reply"
  );
});

test("engine staticLaneScore, valueForUs, recommendPicks and recommendBans follow rankTier under ranked and ignore it under pro", () => {
  const base = makeBundle({ heroCount: 20 });
  const n = base.heroes.length;
  const mythicPrior = base.model.heroPrior;
  const gloryPrior = mythicPrior.map((v, i) => (i === 0 ? v + 0.9 : v));
  const epicPrior = mythicPrior.map((v, i) => (i === 0 ? v - 0.9 : v));
  const heroes = base.heroes.map((h, i) => ({
    ...h,
    rankStats: {
      epic: { winRate: i === 0 ? 0.42 : h.winRate, pickRate: h.pickRate, banRate: h.banRate },
      mythic: { winRate: h.winRate, pickRate: h.pickRate, banRate: h.banRate },
      glory: { winRate: i === 0 ? 0.62 : h.winRate, pickRate: h.pickRate, banRate: h.banRate },
    },
  }));
  const bundle = {
    ...base,
    heroes,
    model: {
      ...base.model,
      defaultLens: "ranked",
      rankPriors: { epic: epicPrior, mythic: mythicPrior, glory: gloryPrior },
      lenses: {
        ranked: {
          heroWeights: Array(n).fill(0),
          otherWeights: [0.6, 1.8, 2.2, 0, 0, 0, 0, 0, 0],
          otherScales: Array(9).fill(1),
          temperature: 1.0,
        },
        pro: {
          heroWeights: base.model.heroWeights,
          otherWeights: [0.2, 0, 0, 0, 0, 0, 0, 0, 0],
          otherScales: Array(9).fill(1),
          temperature: 1.0,
        },
      },
    },
  };
  const h1Lane = heroes[0].lanes[0];
  assert.ok(
    staticLaneScore(bundle, 1, h1Lane, { rankTier: "glory" }) >
      staticLaneScore(bundle, 1, h1Lane, { rankTier: "epic" })
  );
  const ourH1 = { ...emptyPicks(), [h1Lane]: 1 };
  assert.ok(
    valueForUs(bundle, ourH1, emptyPicks(), [], { lens: "ranked", rankTier: "glory" }) >
      valueForUs(bundle, ourH1, emptyPicks(), [], { lens: "ranked", rankTier: "epic" })
  );
  assert.equal(
    valueForUs(bundle, ourH1, emptyPicks(), [], { lens: "pro", rankTier: "glory" }),
    valueForUs(bundle, ourH1, emptyPicks(), [], { lens: "pro", rankTier: "epic" })
  );

  const picksGlory = recommendPicks(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "ranked", rankTier: "glory" },
    { k: 6, laneFocus: h1Lane }
  );
  const picksEpic = recommendPicks(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "ranked", rankTier: "epic" },
    { k: 6, laneFocus: h1Lane }
  );
  const h1Glory = picksGlory.rows.find((r) => r.heroId === 1);
  const h1Epic = picksEpic.rows.find((r) => r.heroId === 1);
  assert.ok(h1Glory.probability > h1Epic.probability + 0.05);

  const ourOtherInH1Lane = findHeroForLane(bundle, h1Lane, new Set([1]));
  const banStateBase = {
    ourPicks: { ...emptyPicks(), [h1Lane]: ourOtherInH1Lane },
    enemyPicks: emptyPicks(),
    ourBans: [],
    enemyBans: [],
  };
  const bansGlory = recommendBans(
    bundle,
    { ...banStateBase, modelLens: "ranked", rankTier: "glory" },
    { k: 6 }
  );
  const bansEpic = recommendBans(
    bundle,
    { ...banStateBase, modelLens: "ranked", rankTier: "epic" },
    { k: 6 }
  );
  assert.equal(bansGlory.baseline.enemyBestReply.heroId, 1);
  assert.notEqual(bansEpic.baseline.enemyBestReply.heroId, 1);
  const banH1Glory = bansGlory.rows.find((r) => r.heroId === 1);
  const banH1Epic = bansEpic.rows.find((r) => r.heroId === 1);
  assert.ok(banH1Glory.banValuePp > banH1Epic.banValuePp);

  const proGlory = recommendPicks(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "pro", rankTier: "glory" },
    { k: 6, laneFocus: h1Lane }
  );
  const proEpic = recommendPicks(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "pro", rankTier: "epic" },
    { k: 6, laneFocus: h1Lane }
  );
  assert.deepEqual(
    proGlory.rows.map((r) => [r.heroId, r.probability]),
    proEpic.rows.map((r) => [r.heroId, r.probability])
  );

  const proBansGlory = recommendBans(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "pro", rankTier: "glory" },
    { k: 6 }
  );
  const proBansEpic = recommendBans(
    bundle,
    { ourPicks: emptyPicks(), enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "pro", rankTier: "epic" },
    { k: 6 }
  );
  assert.deepEqual(
    proBansGlory.rows.map((r) => [r.heroId, r.banValuePp]),
    proBansEpic.rows.map((r) => [r.heroId, r.banValuePp])
  );
});
