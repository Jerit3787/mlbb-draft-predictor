import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle, LANES } from "./helpers.mjs";
import { staticLaneScore } from "../js/engine.js";

test("formatPercent clamps and formats to one decimal", async () => {
  const { formatPercent } = await import("../js/explain.js");
  assert.equal(formatPercent(0.548), "54.8%");
  assert.equal(formatPercent(0.5), "50.0%");
  assert.equal(formatPercent(0), "0.0%");
  assert.equal(formatPercent(1), "100.0%");
  assert.equal(formatPercent(-0.4), "0.0%");
  assert.equal(formatPercent(2.5), "100.0%");
  assert.equal(formatPercent(0.53318584), "53.3%");
});

test("formatPp uses signed one-decimal percentage points and zero threshold", async () => {
  const { formatPp } = await import("../js/explain.js");
  assert.equal(formatPp(1.74), "+1.7 pp");
  assert.equal(formatPp(-0.44), "-0.4 pp");
  assert.equal(formatPp(0.04), "0.0 pp");
  assert.equal(formatPp(-0.04), "0.0 pp");
  assert.equal(formatPp(0), "0.0 pp");
  assert.equal(formatPp(10), "+10.0 pp");
  assert.equal(formatPp(-12.26), "-12.3 pp");
});

test("describeBreakdown sorts, filters, caps and labels components", async () => {
  const { describeBreakdown } = await import("../js/explain.js");
  const bundle = makeBundle();
  const breakdown = {
    hero: 0.34,
    meta: -0.02,
    ally: 0.21,
    counter: -0.12,
    composition: 0.08,
  };
  const all = describeBreakdown(bundle, breakdown, { maxPerSide: 10 });
  assert.deepEqual(all.positives, [
    { label: "Hero strength", contribution: 0.34, text: "Hero strength (+0.34)" },
    { label: "Ally synergy", contribution: 0.21, text: "Ally synergy (+0.21)" },
    { label: "Team composition", contribution: 0.08, text: "Team composition (+0.08)" },
  ]);
  assert.deepEqual(all.negatives, [
    { label: "Counter matchups", contribution: -0.12, text: "Counter matchups (-0.12)" },
    { label: "Mythic meta prior", contribution: -0.02, text: "Mythic meta prior (-0.02)" },
  ]);

  const capped = describeBreakdown(bundle, breakdown, { maxPerSide: 2 });
  assert.deepEqual(capped.positives.map((p) => p.label), ["Hero strength", "Ally synergy"]);
  assert.deepEqual(capped.negatives.map((p) => p.label), ["Counter matchups", "Mythic meta prior"]);

  const none = describeBreakdown(bundle, breakdown, { maxPerSide: 0 });
  assert.deepEqual(none, { positives: [], negatives: [] });

  const tiny = describeBreakdown(bundle, {
    hero: 0.004,
    meta: -0.004,
    ally: 0,
    counter: -0.006,
    composition: 0.006,
  });
  assert.deepEqual(tiny.positives.map((p) => p.label), ["Team composition"]);
  assert.deepEqual(tiny.negatives.map((p) => p.label), ["Counter matchups"]);

  const empty = describeBreakdown(bundle, { hero: 0, meta: 0, ally: 0, counter: 0, composition: 0 });
  assert.deepEqual(empty, { positives: [], negatives: [] });
  const missing = describeBreakdown(bundle, {});
  assert.deepEqual(missing, { positives: [], negatives: [] });
});

test("explanationSummary joins the top positive and negative or says Balanced draft", async () => {
  const { explanationSummary } = await import("../js/explain.js");
  const bundle = makeBundle();
  assert.equal(
    explanationSummary(bundle, { hero: 0.34, meta: -0.02, ally: 0.21, counter: -0.12, composition: 0.08 }),
    "Hero strength +0.34; Counter matchups -0.12"
  );
  assert.equal(explanationSummary(bundle, { hero: 0.2, ally: 0.05, counter: 0, meta: 0, composition: 0 }), "Hero strength +0.20");
  assert.equal(
    explanationSummary(bundle, { hero: 0, meta: 0.001, ally: -0.002, counter: 0, composition: 0 }),
    "Balanced draft"
  );
  assert.equal(explanationSummary(bundle, {}), "Balanced draft");

  const glorySummary = explanationSummary(
    bundle,
    { hero: 0, meta: 0.25, ally: 0, counter: -0.1, composition: 0 },
    { rankTier: "glory" }
  );
  assert.equal(glorySummary, "Glory meta prior +0.25; Counter matchups -0.10");
  const { describeBreakdown } = await import("../js/explain.js");
  const epicDesc = describeBreakdown(bundle, { meta: 0.2 }, { rankTier: "epic" });
  assert.equal(epicDesc.positives[0].label, "Epic meta prior");
  const defaultDesc = describeBreakdown(bundle, { meta: 0.2 });
  assert.equal(defaultDesc.positives[0].label, "Mythic meta prior");
});

test("buildCardFor resolves lane builds and falls back to the best eligible lane", async () => {
  const { buildCardFor } = await import("../js/explain.js");
  const bundle = makeBundle({ heroCount: 20 });
  const hero = bundle.heroes.find((h) => h.lanes.length >= 2);
  const lane = hero.lanes[0];
  const build = buildCardFor(bundle, hero.id, lane);
  assert.deepEqual(build, bundle.builds[String(hero.id)][lane]);
  assert.equal(buildCardFor(bundle, 99999, lane), null);
  assert.equal(buildCardFor(bundle, hero.id, "not-a-lane"), null);

  // A hero/lane with no published build returns null.
  const withoutBuild = structuredClone(bundle);
  withoutBuild.builds[String(hero.id)] = {};
  assert.equal(buildCardFor(withoutBuild, hero.id, lane), null);

  // No lane given (e.g. ban target) uses the hero's best static eligible lane.
  let bestLane = null;
  let bestScore = -Infinity;
  for (const candidateLane of LANES) {
    if (!hero.lanes.includes(candidateLane)) continue;
    const score = staticLaneScore(bundle, hero.id, candidateLane);
    if (score > bestScore) {
      bestScore = score;
      bestLane = candidateLane;
    }
  }
  withoutBuild.builds[String(hero.id)] = { [bestLane]: { items: [], emblem: { name: "Test", attrs: "", icon: "" }, spell: { id: "1", name: "Inspire", icon: "" }, runes: [], pickRate: 0.1, winRate: 0.52 } };
  assert.deepEqual(buildCardFor(withoutBuild, hero.id, null), withoutBuild.builds[String(hero.id)][bestLane]);
});

test("blindSafetyInfo classifies counterDropPp and returns null when not counterAware or no worstReply", async () => {
  const { blindSafetyInfo, BLIND_SAFE_MAX_PP, BLIND_RISKY_MIN_PP } = await import("../js/explain.js");
  assert.equal(BLIND_SAFE_MAX_PP, 1.5);
  assert.equal(BLIND_RISKY_MIN_PP, 3.75);

  assert.equal(blindSafetyInfo(null), null);
  assert.equal(blindSafetyInfo({ worstReply: null, counterAware: true, counterDropPp: 0.2 }), null);
  assert.equal(
    blindSafetyInfo({ worstReply: { heroId: 2, lane: "roam" }, counterAware: false, counterDropPp: 6.0 }),
    null
  );
  assert.deepEqual(
    blindSafetyInfo({ worstReply: { heroId: 2, lane: "roam" }, counterAware: true, counterDropPp: 1.2 }),
    { level: "safe", label: "Safe blind" }
  );
  assert.deepEqual(
    blindSafetyInfo({ worstReply: { heroId: 2, lane: "roam" }, counterAware: true, counterDropPp: 2.5 }),
    { level: "moderate", label: "Moderate risk" }
  );
  assert.deepEqual(
    blindSafetyInfo({ worstReply: { heroId: 2, lane: "roam" }, counterAware: true, counterDropPp: 3.75 }),
    { level: "risky", label: "Counterable" }
  );
});
