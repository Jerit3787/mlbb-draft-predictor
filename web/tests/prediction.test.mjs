import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle, emptyPicks, findHeroForLane, pickOnePerLane, LANES } from "./helpers.mjs";
import { valueForUs } from "../js/engine.js";
import { evaluateBoard } from "../js/model.js";
import {
  WIN_THRESHOLD,
  classifyDraftPrediction,
  draftPrediction,
} from "../js/prediction.js";

const close = (actual, expected, eps = 1e-9, msg = "") =>
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg} expected ${expected}, got ${actual}`
  );

test("classifyDraftPrediction maps probability to WIN / LOSE / EVEN with strength", () => {
  assert.equal(WIN_THRESHOLD, 0.5);
  const even = classifyDraftPrediction(0.5);
  assert.equal(even.verdict, "even");
  assert.equal(even.verdictLabel, "EVEN");
  assert.equal(even.strength, "Near coin flip");
  assert.equal(even.marginPp, 0);

  const closeWin = classifyDraftPrediction(0.51);
  assert.equal(closeWin.verdict, "win");
  assert.equal(closeWin.verdictLabel, "WIN");
  assert.equal(closeWin.strength, "Near coin flip");
  close(closeWin.marginPp, 1);

  const slightWin = classifyDraftPrediction(0.53);
  assert.equal(slightWin.verdict, "win");
  assert.equal(slightWin.strength, "Slight edge");
  close(slightWin.marginPp, 3);

  const clearWin = classifyDraftPrediction(0.56);
  assert.equal(clearWin.verdict, "win");
  assert.equal(clearWin.strength, "Clear edge");

  const strongWin = classifyDraftPrediction(0.65);
  assert.equal(strongWin.verdict, "win");
  assert.equal(strongWin.verdictLabel, "WIN");
  assert.equal(strongWin.strength, "Strong edge");
  close(strongWin.marginPp, 15);

  const slightLose = classifyDraftPrediction(0.47);
  assert.equal(slightLose.verdict, "lose");
  assert.equal(slightLose.verdictLabel, "LOSE");
  assert.equal(slightLose.strength, "Slight deficit");
  close(slightLose.marginPp, -3);

  const clearLose = classifyDraftPrediction(0.44);
  assert.equal(clearLose.verdict, "lose");
  assert.equal(clearLose.strength, "Clear deficit");

  const steepLose = classifyDraftPrediction(0.35);
  assert.equal(steepLose.verdict, "lose");
  assert.equal(steepLose.strength, "Steep deficit");

  assert.equal(classifyDraftPrediction(1.5).probability, 1);
  assert.equal(classifyDraftPrediction(1.5).verdictLabel, "WIN");
  assert.equal(classifyDraftPrediction(-0.5).probability, 0);
  assert.equal(classifyDraftPrediction(-0.5).verdictLabel, "LOSE");

  assert.equal(classifyDraftPrediction(NaN), null);
  assert.equal(classifyDraftPrediction(undefined), null);
  assert.equal(classifyDraftPrediction("abc"), null);
});

test("draftPrediction waits on an empty board and predicts partial boards", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const empty = draftPrediction(bundle, {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    ourBans: [],
    enemyBans: [],
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.verdict, "none");
  assert.equal(empty.probability, 0.5);
  assert.equal(empty.empty, true);
  assert.equal(empty.complete, false);
  assert.equal(empty.ourPicks, 0);
  assert.equal(empty.enemyPicks, 0);

  const hero = findHeroForLane(bundle, "roam");
  const ourPicks = emptyPicks();
  ourPicks.roam = hero;
  const enemyPicks = emptyPicks();
  const draft = { ourPicks, enemyPicks, ourBans: [], enemyBans: [] };
  const prediction = draftPrediction(bundle, draft);
  assert.equal(prediction.ok, true);
  assert.equal(prediction.empty, false);
  assert.equal(prediction.complete, false);
  assert.equal(prediction.ourPicks, 1);
  assert.equal(prediction.enemyPicks, 0);
  close(prediction.probability, valueForUs(bundle, ourPicks, enemyPicks, []));
  const expected = classifyDraftPrediction(prediction.probability);
  assert.equal(prediction.verdict, expected.verdict);
  assert.equal(prediction.verdictLabel, expected.verdictLabel);
});

test("draftPrediction on a completed board equals the calibrated 10-hero model estimate", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const ourPicks = pickOnePerLane(bundle);
  const used = new Set(Object.values(ourPicks));
  const enemyPicks = emptyPicks();
  for (const lane of LANES) {
    const heroId = findHeroForLane(bundle, lane, used);
    enemyPicks[lane] = heroId;
    used.add(heroId);
  }
  const draft = { ourPicks, enemyPicks, ourBans: [], enemyBans: [] };
  const prediction = draftPrediction(bundle, draft);
  assert.equal(prediction.ok, true);
  assert.equal(prediction.complete, true);
  assert.equal(prediction.ourPicks, 5);
  assert.equal(prediction.enemyPicks, 5);
  const teamA = LANES.map((lane) => ourPicks[lane]);
  const teamB = LANES.map((lane) => enemyPicks[lane]);
  const model = evaluateBoard(bundle, teamA, teamB, { detailed: false });
  close(prediction.probability, model.probability, 1e-12);
  close(prediction.probability, valueForUs(bundle, ourPicks, enemyPicks, []), 1e-12);
  const expected = classifyDraftPrediction(model.probability);
  assert.equal(prediction.verdict, expected.verdict);
  assert.equal(prediction.verdictLabel, expected.verdictLabel);
});

test("draftPrediction handles shared bans and unfillable boards", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const banned = findHeroForLane(bundle, "roam");
  const ourPicks = emptyPicks();
  const enemyPicks = emptyPicks();
  const shared = draftPrediction(bundle, {
    ourPicks,
    enemyPicks,
    ourBans: [banned],
    enemyBans: [banned],
  });
  assert.equal(shared.ok, true);
  close(shared.probability, valueForUs(bundle, ourPicks, enemyPicks, [banned]));
  assert.equal(shared.empty, false);

  const small = makeBundle({ heroCount: 5 });
  const roamHeroes = small.heroes
    .filter((hero) => hero.lanes.includes("roam"))
    .map((hero) => hero.id);
  assert.ok(roamHeroes.length > 0);
  const unfillable = draftPrediction(small, {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    ourBans: roamHeroes,
    enemyBans: [],
  });
  assert.equal(unfillable.ok, false);
  assert.equal(unfillable.verdict, null);
  assert.equal(unfillable.probability, null);
  assert.match(unfillable.error, /cannot complete draft/i);
});

test("draftPrediction forwards draft.modelLens to valueForUs", () => {
  const base = makeBundle({ heroCount: 20 });
  const n = base.heroes.length;
  const model = {
    ...base.model,
    defaultLens: "ranked",
    lenses: {
      ranked: {
        heroWeights: Array(n).fill(0),
        otherWeights: [1.0, 1.5, 2.0, 0, 0, 0, 0, 0, 0],
        otherScales: Array(9).fill(1),
        temperature: 1.0,
      },
      pro: {
        heroWeights: Array.from({ length: n }, (_, i) => (i < 5 ? 0.4 : -0.4)),
        otherWeights: Array(9).fill(0),
        otherScales: Array(9).fill(1),
        temperature: 1.0,
      },
    },
  };
  const bundle = { ...base, model };
  const ourPicks = emptyPicks();
  ourPicks.roam = findHeroForLane(bundle, "roam");
  const enemyPicks = emptyPicks();
  const rankedPred = draftPrediction(bundle, {
    ourPicks,
    enemyPicks,
    ourBans: [],
    enemyBans: [],
    modelLens: "ranked",
  });
  const proPred = draftPrediction(bundle, {
    ourPicks,
    enemyPicks,
    ourBans: [],
    enemyBans: [],
    modelLens: "pro",
  });
  assert.equal(rankedPred.lens, "ranked");
  assert.equal(proPred.lens, "pro");
  assert.notEqual(rankedPred.probability, proPred.probability);
});

test("draftPrediction counts enemyFlex picks and resolves optimal enemy flex lane", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const flexHero = bundle.heroes.find((h) => h.lanes.length >= 2);
  const pred = draftPrediction(bundle, {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    enemyFlex: [flexHero.id],
    ourBans: [],
    enemyBans: [],
  });
  assert.equal(pred.ok, true);
  assert.equal(pred.empty, false);
  assert.equal(pred.enemyPicks, 1);
  const probs = flexHero.lanes.map((lane) =>
    valueForUs(bundle, emptyPicks(), { ...emptyPicks(), [lane]: flexHero.id }, [])
  );
  close(pred.probability, Math.min(...probs), 1e-12);
});

test("draftPrediction forwards draft.rankTier under ranked lens and ignores it under pro lens", () => {
  const base = makeBundle({ heroCount: 20 });
  const n = base.heroes.length;
  const mythicPrior = base.model.heroPrior;
  const gloryPrior = mythicPrior.map((v, i) => (i === 0 ? v + 0.9 : v));
  const epicPrior = mythicPrior.map((v, i) => (i === 0 ? v - 0.9 : v));
  const bundle = {
    ...base,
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
  const ourPicks = { ...emptyPicks(), [bundle.heroes[0].lanes[0]]: 1 };
  const g = draftPrediction(bundle, { ourPicks, enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "ranked", rankTier: "glory" });
  const e = draftPrediction(bundle, { ourPicks, enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "ranked", rankTier: "epic" });
  assert.equal(g.rankTier, "glory");
  assert.equal(e.rankTier, "epic");
  assert.ok(g.probability > e.probability);

  const pg = draftPrediction(bundle, { ourPicks, enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "pro", rankTier: "glory" });
  const pe = draftPrediction(bundle, { ourPicks, enemyPicks: emptyPicks(), ourBans: [], enemyBans: [], modelLens: "pro", rankTier: "epic" });
  assert.equal(pg.probability, pe.probability);
});
