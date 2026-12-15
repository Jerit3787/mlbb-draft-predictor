import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle, ROLES } from "./helpers.mjs";
import { sigmoid } from "../js/model.js";

const close = (actual, expected, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected}, got ${actual}`);

test("sigmoid is stable and symmetric around 0.5", () => {
  assert.equal(sigmoid(0), 0.5);
  close(sigmoid(2) + sigmoid(-2), 1, 1e-15);
  assert.equal(sigmoid(1000), 1);
  assert.equal(sigmoid(-1000), 0);
  assert.ok(Number.isFinite(sigmoid(50)));
});

test("evaluateBoard returns finite probability and terms summing to logit", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const bundle = makeBundle();
  const result = evaluateBoard(bundle, [1, 2, 3, 4, 5], [6, 7, 8, 9, 10]);
  assert.ok(Number.isFinite(result.probability));
  assert.ok(result.probability > 0 && result.probability < 1);
  assert.deepEqual(Object.keys(result.terms).sort(), ["ally", "composition", "counter", "hero", "meta"]);
  const sum = Object.values(result.terms).reduce((a, b) => a + b, 0);
  close(sum, result.logit, 1e-9);
  close(result.probability, sigmoid(result.logit / bundle.model.temperature), 1e-15);
});

test("swapping teams gives complementary probabilities", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const bundle = makeBundle({ heroCount: 20 });
  const pairs = [
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    [11, 2, 13, 4, 15, 16, 7, 18, 9, 20],
    [20, 19, 18, 17, 16, 15, 14, 13, 12, 11],
  ];
  for (const p of pairs) {
    const a = p.slice(0, 5);
    const b = p.slice(5);
    const ab = evaluateBoard(bundle, a, b, { detailed: false });
    const ba = evaluateBoard(bundle, b, a, { detailed: false });
    close(ab.probability + ba.probability, 1, 1e-12);
    close(ab.logit, -ba.logit, 1e-12);
  }
});

test("hand-computed 10-hero board has exact terms and logit", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const base = makeBundle({ heroCount: 10 });
  const roles = [
    ["tank"],
    ["fighter"],
    ["assassin"],
    ["mage"],
    ["marksman"],
    ["tank"],
    ["tank"],
    ["assassin"],
    ["mage"],
    ["marksman"],
  ];
  const heroes = base.heroes.map((hero, i) => ({ ...hero, roles: roles[i] }));
  const zeros = () => Array.from({ length: 10 }, () => Array(10).fill(0));
  const allyMatrix = zeros();
  const counterMatrix = zeros();
  allyMatrix[0][1] = allyMatrix[1][0] = 0.03; // hero 1 with hero 2
  allyMatrix[2][3] = allyMatrix[3][2] = -0.02; // hero 3 with hero 4
  allyMatrix[5][6] = allyMatrix[6][5] = 0.04; // hero 6 with hero 7
  counterMatrix[0][5] = 0.05;
  counterMatrix[5][0] = -0.05; // hero 1 vs hero 6
  counterMatrix[2][7] = -0.04;
  counterMatrix[7][2] = 0.04; // hero 3 vs hero 8
  const model = {
    ...base.model,
    heroPrior: [0.01, 0.02, 0.03, 0.04, 0.05, -0.01, -0.02, -0.03, -0.04, -0.05],
    heroWeights: [0.1, 0.2, 0.3, 0.4, 0.5, -0.1, 0.05, 0.0, 0.15, -0.2],
    allyMatrix,
    counterMatrix,
    otherScales: [0.1, 0.05, 0.05, 1, 1, 1, 1, 1, 1],
    otherWeights: [0.8, 0.5, 0.6, 0.3, 0.2, -0.1, 0.25, 0.1, 0.4],
    temperature: 2,
  };
  const bundle = { ...base, heroes, model };
  const teamA = [1, 2, 3, 4, 5];
  const teamB = [6, 7, 8, 9, 10];
  const result = evaluateBoard(bundle, teamA, teamB);

  close(result.terms.hero, 1.6, 1e-12);
  close(result.terms.meta, 2.4, 1e-12);
  close(result.terms.ally, -0.3, 1e-12);
  close(result.terms.counter, 0.12, 1e-12);
  close(result.terms.composition, -0.1, 1e-12);
  close(result.logit, 3.72, 1e-12);
  close(result.probability, sigmoid(3.72 / 2), 1e-12);

  // Detailed entries expose the same contributions.
  assert.equal(result.details.heroes.length, 10);
  assert.equal(result.details.allyPairs.length, 20);
  assert.equal(result.details.counterPairs.length, 25);
  assert.equal(result.details.composition.length, ROLES.length);
  const sumOf = (items) => items.reduce((acc, item) => acc + item.contribution, 0);
  close(sumOf(result.details.heroes), result.terms.hero, 1e-12);
  close(sumOf(result.details.allyPairs), result.terms.ally, 1e-12);
  close(sumOf(result.details.counterPairs), result.terms.counter, 1e-12);
  close(sumOf(result.details.composition), result.terms.composition, 1e-12);
});

test("detailed option controls details and contributions sum to terms", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const bundle = makeBundle();
  const a = [1, 2, 3, 4, 5];
  const b = [6, 7, 8, 9, 10];
  const brief = evaluateBoard(bundle, a, b, { detailed: false });
  assert.deepEqual(Object.keys(brief).sort(), ["logit", "probability", "terms"]);
  assert.equal(brief.details, undefined);

  const full = evaluateBoard(bundle, a, b);
  assert.ok(full.details);
  const sumOf = (items) => items.reduce((acc, item) => acc + item.contribution, 0);
  close(sumOf(full.details.heroes), full.terms.hero, 1e-9);
  close(sumOf(full.details.allyPairs), full.terms.ally, 1e-9);
  close(sumOf(full.details.counterPairs), full.terms.counter, 1e-9);
  close(sumOf(full.details.composition), full.terms.composition, 1e-9);
  assert.deepEqual(full.terms, brief.terms);
  close(full.probability, brief.probability, 1e-15);
});

test("evaluateBoard rejects invalid lineups", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const bundle = makeBundle();
  assert.throws(() => evaluateBoard(bundle, [1, 2, 3, 4], [6, 7, 8, 9, 10]), /5 heroes/);
  assert.throws(() => evaluateBoard(bundle, [1, 2, 3, 4, 5], [6, 7, 8, 9]), /5 heroes/);
  assert.throws(() => evaluateBoard(bundle, [1, 2, 3, 4, 99], [6, 7, 8, 9, 10]), /Unknown hero/i);
  assert.throws(() => evaluateBoard(bundle, [1, 1, 2, 3, 4], [6, 7, 8, 9, 10]), /duplicate/i);
  assert.throws(() => evaluateBoard(bundle, [1, 2, 3, 4, 6], [6, 7, 8, 9, 10]), /duplicate/i);
});

test("dead features contribute exactly zero", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const base = makeBundle();
  const model = {
    ...base.model,
    otherWeights: [1, 0, 0, 0, 0, 0, 0, 0, 0],
  };
  const bundle = { ...base, model };
  // Hero 11 replaces hero 10 on team B so the hero-weight sums do not cancel.
  const result = evaluateBoard(bundle, [1, 2, 3, 4, 5], [6, 7, 8, 9, 11]);
  assert.equal(result.terms.ally, 0);
  assert.equal(result.terms.counter, 0);
  assert.equal(result.terms.composition, 0);
  assert.notEqual(result.terms.meta, 0);
  assert.notEqual(result.terms.hero, 0);
  close(result.logit, result.terms.hero + result.terms.meta, 1e-12);
});

test("evaluateBoard supports dual lenses and v3 nonlinear composition features", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const base = makeBundle({ heroCount: 10 });
  const zeros = () => Array.from({ length: 10 }, () => Array(10).fill(0));
  const allyMatrix = zeros();
  const counterMatrix = zeros();
  allyMatrix[0][1] = allyMatrix[1][0] = 0.02;
  counterMatrix[0][5] = 0.04;
  counterMatrix[5][0] = -0.04;

  const model = {
    ...base.model,
    heroPrior: [0.05, 0.04, 0.03, 0.02, 0.01, -0.01, -0.02, -0.03, -0.04, -0.05],
    heroFrontline: [1, 1, 1, 0, 0, 1, 0, 0, 0, 0], // A has 3 -> capped at 2; B has 1 -> diff = +1
    heroHardCc: [2, 1, 0, 0, 0, 1, 0, 0, 0, 0], // A sum 3 -> log(4); B sum 1 -> log(2)
    heroEarlyWr: [0.52, 0.51, 0.5, 0.5, 0.5, 0.49, 0.5, 0.5, 0.5, 0.5],
    heroLateWr: [0.48, 0.49, 0.5, 0.5, 0.5, 0.51, 0.5, 0.5, 0.5, 0.5],
    heroWeights: [0.05, 0.04, 0.03, 0.02, 0.01, -0.01, -0.02, -0.03, -0.04, -0.05],
    allyMatrix,
    counterMatrix,
    otherNames: ["meta", "ally_synergy", "counter_edge", "frontline", "hard_cc", "early_wr", "late_wr"],
    otherScales: [1, 1, 1, 1, 1, 1, 1],
    otherWeights: [0, 0, 0, 0, 0, 0, 0],
    temperature: 0.5,
    defaultLens: "ranked",
    lenses: {
      ranked: {
        label: "Ranked (Mythic)",
        heroWeights: Array(10).fill(0),
        otherWeights: [0.6, 1.8, 2.2, 0.06, 0.04, 0.0, 0.0],
        otherScales: [1, 1, 1, 1, 1, 1, 1],
        temperature: 1.0,
      },
      pro: {
        label: "Pro (MPL)",
        heroWeights: [0.05, 0.04, 0.03, 0.02, 0.01, -0.01, -0.02, -0.03, -0.04, -0.05],
        otherWeights: [0, 0, 0, 0, 0, 0, 0],
        otherScales: [1, 1, 1, 1, 1, 1, 1],
        temperature: 0.5,
      },
    },
  };
  const bundle = { ...base, model };
  const a = [1, 2, 3, 4, 5];
  const b = [6, 7, 8, 9, 10];

  const ranked = evaluateBoard(bundle, a, b, { lens: "ranked" });
  const rankedSwap = evaluateBoard(bundle, b, a, { lens: "ranked" });
  const pro = evaluateBoard(bundle, a, b, { lens: "pro" });
  const proSwap = evaluateBoard(bundle, b, a, { lens: "pro" });

  close(ranked.terms.hero, 0, 1e-12);
  close(ranked.terms.meta, 0.6 * 0.3, 1e-12);
  close(ranked.terms.ally, 1.8 * 0.02, 1e-12);
  close(ranked.terms.counter, 2.2 * 0.04, 1e-12);
  const expectedComp = 0.06 * 1.0 + 0.04 * (Math.log(4) - Math.log(2));
  close(ranked.terms.composition, expectedComp, 1e-12);
  close(ranked.probability + rankedSwap.probability, 1, 1e-12);

  close(pro.terms.hero, 0.3, 1e-12);
  close(pro.terms.counter, 0, 1e-12);
  close(pro.probability, sigmoid(0.3 / 0.5), 1e-12);
  close(pro.probability + proSwap.probability, 1, 1e-12);
  assert.notEqual(ranked.probability, pro.probability);

  // Omitting lens defaults to bundle.model.defaultLens ("ranked").
  const defaulted = evaluateBoard(bundle, a, b);
  close(defaulted.probability, ranked.probability, 1e-12);
});

test("evaluateBoard deriveHeroVectors ignores non-number/null laneCurves and handles legacy lens fallback", async () => {
  const { evaluateBoard } = await import("../js/model.js");
  const base = makeBundle({ heroCount: 10 });
  const heroes = base.heroes.map((hero, i) => ({
    ...hero,
    roles: i === 0 ? ["tank"] : ["mage"],
    traits: { hardCcSkills: i === 0 ? 2 : 0 },
    laneCurves:
      i === 0
        ? {
            roam: [
              { min: 10, max: 12, winRate: null },
              { min: 12, max: 14, winRate: "" },
              { min: 12, max: 14, winRate: false },
              { min: 12, max: 14, winRate: 0.6 },
              { min: 18, max: 20, winRate: 0.5 },
            ],
          }
        : {},
  }));
  const model = {
    ...base.model,
    heroWeights: Array(10).fill(0),
    otherNames: ["meta", "ally_synergy", "counter_edge", "frontline", "hard_cc", "early_wr", "late_wr"],
    otherScales: [1, 1, 1, 1, 1, 1, 1],
    otherWeights: [0, 0, 0, 0, 0, 1, 0],
    temperature: 1.0,
  };
  const bundle = { ...base, heroes, model };
  // Hero 1 earlyWr should be 0.6 (ignoring null/""/false), all others fallback 0.5 -> earlyDiff = +0.1
  const res = evaluateBoard(bundle, [1, 2, 3, 4, 5], [6, 7, 8, 9, 10], { lens: "ranked" });
  close(res.terms.composition, 0.1, 1e-12);
});

test("evaluateIndicesFast matches evaluateBoard on legacy and v3 dual-lens bundles", async () => {
  const { evaluateBoard, evaluateIndicesFast, getCompiledModel } = await import("../js/model.js");

  // 1. Legacy 6-role bundle without lenses
  const legacy = makeBundle({ heroCount: 16 });
  const compiledLegacy = getCompiledModel(legacy);
  const pairs = [
    [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]],
    [[11, 2, 13, 4, 15], [16, 7, 14, 9, 12]],
    [[10, 9, 8, 7, 6], [5, 4, 3, 2, 1]],
  ];
  for (const [a, b] of pairs) {
    const aIdx = a.map((id) => compiledLegacy.indexById.get(id));
    const bIdx = b.map((id) => compiledLegacy.indexById.get(id));
    const exact = evaluateBoard(legacy, a, b, { detailed: false }).probability;
    const fast = evaluateIndicesFast(legacy, aIdx, bIdx);
    close(fast, exact, 1e-12);
  }

  // 2. v3 dual-lens bundle with nonlinear composition features
  const n = 14;
  const base = makeBundle({ heroCount: n });
  const v3Bundle = {
    ...base,
    model: {
      ...base.model,
      heroFrontline: Array.from({ length: n }, (_, i) => (i % 3 === 0 ? 1 : 0)),
      heroHardCc: Array.from({ length: n }, (_, i) => i % 4),
      heroEarlyWr: Array.from({ length: n }, (_, i) => 0.47 + (i % 7) * 0.01),
      heroLateWr: Array.from({ length: n }, (_, i) => 0.53 - (i % 7) * 0.01),
      otherNames: ["meta", "ally_synergy", "counter_edge", "frontline", "hard_cc", "early_wr", "late_wr"],
      otherScales: [1, 1, 1, 1, 1, 1, 1],
      otherWeights: [0.1, 0.2, 0.3, 0.05, 0.04, 0.02, -0.02],
      temperature: 0.7,
      defaultLens: "ranked",
      lenses: {
        ranked: {
          heroWeights: Array(n).fill(0),
          otherWeights: [0.6, 1.8, 2.2, 0.06, 0.04, 0.0, 0.0],
          otherScales: [1, 1, 1, 1, 1, 1, 1],
          temperature: 1.0,
        },
        pro: {
          heroWeights: base.model.heroWeights,
          otherWeights: [0.1, 0.2, 0.3, 0.05, 0.04, 0.02, -0.02],
          otherScales: [0.2, 0.1, 0.1, 1, 1, 0.05, 0.05],
          temperature: 0.45,
        },
      },
    },
  };
  const compiledV3 = getCompiledModel(v3Bundle);
  for (const lens of ["ranked", "pro", null]) {
    for (const [a, b] of [
      [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]],
      [[14, 12, 10, 8, 6], [13, 11, 9, 7, 5]],
    ]) {
      const aIdx = a.map((id) => compiledV3.indexById.get(id));
      const bIdx = b.map((id) => compiledV3.indexById.get(id));
      const exact = evaluateBoard(v3Bundle, a, b, { detailed: false, lens }).probability;
      const fast = evaluateIndicesFast(v3Bundle, aIdx, bIdx, lens);
      close(fast, exact, 1e-12);
    }
  }
});

test("evaluateBoard and evaluateIndicesFast honor rankTier under ranked lens and ignore it under pro lens", async () => {
  const { evaluateBoard, evaluateIndicesFast, getCompiledModel } = await import("../js/model.js");
  const base = makeBundle({ heroCount: 14 });
  const n = base.heroes.length;
  const mythicPrior = base.model.heroPrior;
  const gloryPrior = mythicPrior.map((v, i) => (i === 0 ? v + 0.6 : i === 5 ? v - 0.5 : v));
  const epicPrior = mythicPrior.map((v, i) => (i === 0 ? v - 0.5 : i === 5 ? v + 0.6 : v));
  const v3Bundle = {
    ...base,
    model: {
      ...base.model,
      otherNames: ["meta", "ally_synergy", "counter_edge", "frontline", "hard_cc", "early_wr", "late_wr"],
      otherScales: [1, 1, 1, 1, 1, 1, 1],
      otherWeights: [0.2, 0, 0, 0, 0, 0, 0],
      temperature: 1.0,
      defaultLens: "ranked",
      rankPriors: {
        epic: epicPrior,
        legend: mythicPrior,
        mythic: mythicPrior,
        honor: mythicPrior,
        glory: gloryPrior,
      },
      lenses: {
        ranked: {
          heroWeights: Array(n).fill(0),
          otherWeights: [0.6, 1.8, 2.2, 0.06, 0.04, 0, 0],
          otherScales: [1, 1, 1, 1, 1, 1, 1],
          temperature: 1.0,
        },
        pro: {
          heroWeights: base.model.heroWeights,
          otherWeights: [0.2, 0, 0, 0, 0, 0, 0],
          otherScales: [1, 1, 1, 1, 1, 1, 1],
          temperature: 0.5,
        },
      },
    },
  };
  const a = [1, 2, 3, 4, 5];
  const b = [6, 7, 8, 9, 10];
  const compiled = getCompiledModel(v3Bundle);
  const aIdx = a.map((id) => compiled.indexById.get(id));
  const bIdx = b.map((id) => compiled.indexById.get(id));

  const rDefault = evaluateBoard(v3Bundle, a, b, { detailed: false, lens: "ranked" });
  const rMythic = evaluateBoard(v3Bundle, a, b, { detailed: false, lens: "ranked", rankTier: "mythic" });
  const rGlory = evaluateBoard(v3Bundle, a, b, { detailed: false, lens: "ranked", rankTier: "glory" });
  const rGlorySwap = evaluateBoard(v3Bundle, b, a, { detailed: false, lens: "ranked", rankTier: "glory" });
  const rEpic = evaluateBoard(v3Bundle, a, b, { detailed: false, lens: "ranked", rankTier: "epic" });

  assert.equal(rMythic.logit, rDefault.logit);
  assert.ok(rGlory.probability > rMythic.probability);
  assert.ok(rEpic.probability < rMythic.probability);
  // Exact meta delta: 0.6 * ((+0.6) - (-0.5)) = 0.66
  close(rGlory.logit - rMythic.logit, 0.6 * (0.6 - -0.5), 1e-12);
  // Antisymmetry holds per tier
  close(rGlory.probability + rGlorySwap.probability, 1.0, 1e-12);
  // Fast path parity
  close(evaluateIndicesFast(v3Bundle, aIdx, bIdx, "ranked", "glory"), rGlory.probability, 1e-12);
  close(evaluateIndicesFast(v3Bundle, aIdx, bIdx, "ranked", "epic"), rEpic.probability, 1e-12);

  // Pro lens MUST ignore rankTier completely (even though meta weight is 0.2)
  const pGlory = evaluateBoard(v3Bundle, a, b, { detailed: false, lens: "pro", rankTier: "glory" });
  const pEpic = evaluateBoard(v3Bundle, a, b, { detailed: false, lens: "pro", rankTier: "epic" });
  assert.equal(pGlory.logit, pEpic.logit);
  assert.equal(
    evaluateIndicesFast(v3Bundle, aIdx, bIdx, "pro", "glory"),
    evaluateIndicesFast(v3Bundle, aIdx, bIdx, "pro", "epic")
  );

  // Legacy bundle without rankPriors falls back to heroPrior cleanly
  const legacyDefault = evaluateBoard(base, a, b, { detailed: false });
  const legacyGlory = evaluateBoard(base, a, b, { detailed: false, rankTier: "glory" });
  assert.equal(legacyGlory.logit, legacyDefault.logit);
});
