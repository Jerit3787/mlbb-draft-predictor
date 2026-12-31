/**
 * Pure formatting and explanation helpers for recommendation rows and builds.
 */

import { staticLaneScore, LANES } from "./engine.js";

const TERMS = [
  ["hero", "Hero strength"],
  ["meta", "Mythic meta prior"],
  ["ally", "Ally synergy"],
  ["counter", "Counter matchups"],
  ["composition", "Team composition"],
];

const MIN_TERM = 0.005;

export function formatPercent(probability) {
  const value = Number(probability);
  if (!Number.isFinite(value)) return "0.0%";
  const clamped = Math.max(0, Math.min(1, value));
  return `${(clamped * 100).toFixed(1)}%`;
}

export function formatPp(points) {
  const value = Number(points);
  if (!Number.isFinite(value) || Math.abs(value) < 0.05) return "0.0 pp";
  return `${value > 0 ? "+" : "-"}${Math.abs(value).toFixed(1)} pp`;
}

const RANK_TIER_LABELS = {
  epic: "Epic",
  legend: "Legend",
  mythic: "Mythic",
  honor: "Honor",
  glory: "Glory",
};

function metaPriorLabel(bundle, rankTier) {
  if (!rankTier || rankTier === "mythic") return "Mythic meta prior";
  const label =
    bundle?.meta?.rankMeta?.tierLabels?.[rankTier] ?? RANK_TIER_LABELS[rankTier] ?? "Mythic";
  return `${label} meta prior`;
}

/**
 * Split a model logit breakdown into positive and negative contributors.
 * Contributions with |value| < 0.005 are treated as noise and omitted.
 */
export function describeBreakdown(bundle, breakdown, { maxPerSide = 3, rankTier = null } = {}) {
  const metaLabel = metaPriorLabel(bundle, rankTier);
  const positives = [];
  const negatives = [];
  for (const [key, defaultLabel] of TERMS) {
    const label = key === "meta" ? metaLabel : defaultLabel;
    const contribution = Number(breakdown?.[key] ?? 0);
    if (!Number.isFinite(contribution) || Math.abs(contribution) < MIN_TERM) continue;
    const text = `${label} (${contribution > 0 ? "+" : ""}${contribution.toFixed(2)})`;
    const entry = { label, contribution, text };
    if (contribution > 0) positives.push(entry);
    else negatives.push(entry);
  }
  positives.sort((a, b) => b.contribution - a.contribution);
  negatives.sort((a, b) => a.contribution - b.contribution);
  const limit = Math.max(0, Number(maxPerSide) || 0);
  return {
    positives: positives.slice(0, limit),
    negatives: negatives.slice(0, limit),
  };
}

export function explanationSummary(bundle, breakdown, { rankTier = null } = {}) {
  const { positives, negatives } = describeBreakdown(bundle, breakdown, {
    maxPerSide: 1,
    rankTier,
  });
  const parts = [];
  if (positives[0]) parts.push(`${positives[0].label} +${positives[0].contribution.toFixed(2)}`);
  if (negatives[0]) parts.push(`${negatives[0].label} ${negatives[0].contribution.toFixed(2)}`);
  return parts.length ? parts.join("; ") : "Balanced draft";
}

/** Win chance points of the Ranked lens; the Pro lens has no counters. */
export const BLIND_SAFE_MAX_PP = 1.5;
export const BLIND_RISKY_MIN_PP = 3.75;

/**
 * Classify blind-pick vulnerability from counterDropPp when counter matchups are active.
 * Returns null if the enemy has no reply left or the active lens has zero counter weight.
 */
export function blindSafetyInfo(row) {
  if (!row || !row.worstReply || !row.counterAware) return null;
  const drop = Number(row.counterDropPp);
  if (!Number.isFinite(drop)) return null;
  if (drop <= BLIND_SAFE_MAX_PP) return { level: "safe", label: "Safe blind" };
  if (drop >= BLIND_RISKY_MIN_PP) return { level: "risky", label: "Counterable" };
  return { level: "moderate", label: "Moderate risk" };
}

/**
 * Return the published build for hero + lane. When lane is null (e.g. a ban target),
 * use the hero's highest-static-score eligible lane.
 */
export function buildCardFor(bundle, heroId, lane) {
  const id = Number(heroId);
  const hero = (bundle.heroes ?? []).find((h) => Number(h.id) === id);
  if (!hero) return null;
  let chosenLane = lane ?? null;
  if (!chosenLane) {
    let best = null;
    for (const candidate of bundle.lanes ?? LANES) {
      if (!hero.lanes.includes(candidate)) continue;
      const score = staticLaneScore(bundle, id, candidate);
      if (!Number.isFinite(score)) continue;
      if (best === null || score > best.score) best = { lane: candidate, score };
    }
    chosenLane = best?.lane ?? null;
  }
  if (!chosenLane) return null;
  return bundle.builds?.[String(id)]?.[chosenLane] ?? null;
}
