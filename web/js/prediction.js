/**
 * Win/lose draft prediction derived from the calibrated model estimate for our side.
 * Partial boards are completed neutrally (symmetric average) before evaluation.
 */

import { valueForUs, resolveEnemyFlex } from "./engine.js";

export const WIN_THRESHOLD = 0.5;
export const STRENGTH_BANDS = {
  nearCoinFlipPp: 1.5,
  slightPp: 5,
  clearPp: 10,
};

export function classifyDraftPrediction(probability) {
  const raw = Number(probability);
  if (!Number.isFinite(raw)) return null;
  const p = Math.max(0, Math.min(1, raw));
  const marginPp = (p - WIN_THRESHOLD) * 100;
  const gapPp = Math.abs(marginPp);
  let verdict;
  if (gapPp < 1e-9) verdict = "even";
  else verdict = marginPp > 0 ? "win" : "lose";

  let strength;
  if (verdict === "even" || gapPp < STRENGTH_BANDS.nearCoinFlipPp) {
    strength = "Near coin flip";
  } else if (gapPp < STRENGTH_BANDS.slightPp) {
    strength = verdict === "win" ? "Slight edge" : "Slight deficit";
  } else if (gapPp < STRENGTH_BANDS.clearPp) {
    strength = verdict === "win" ? "Clear edge" : "Clear deficit";
  } else {
    strength = verdict === "win" ? "Strong edge" : "Steep deficit";
  }

  return {
    probability: p,
    verdict,
    verdictLabel: verdict === "win" ? "WIN" : verdict === "lose" ? "LOSE" : "EVEN",
    strength,
    marginPp,
  };
}

function countPicks(picksMap) {
  return Object.values(picksMap ?? {}).filter(
    (value) => value !== null && value !== undefined
  ).length;
}

export function draftPrediction(bundle, draft, { lens = null, rankTier = null } = {}) {
  const ourPicks = draft?.ourPicks ?? {};
  const enemyPicks = draft?.enemyPicks ?? {};
  const enemyFlex = (draft?.enemyFlex ?? []).map(Number).filter(Number.isFinite);
  const ourPickCount = countPicks(ourPicks);
  const enemyPickCount = countPicks(enemyPicks) + enemyFlex.length;
  const banned = [...(draft?.ourBans ?? []), ...(draft?.enemyBans ?? [])]
    .map(Number)
    .filter(Number.isFinite);
  const activeLens = lens ?? draft?.modelLens ?? bundle?.model?.defaultLens ?? null;
  const activeRankTier = rankTier ?? draft?.rankTier ?? "mythic";
  const base = {
    ourPicks: ourPickCount,
    enemyPicks: enemyPickCount,
    complete: ourPickCount === 5 && enemyPickCount === 5,
    empty: ourPickCount === 0 && enemyPickCount === 0 && banned.length === 0,
    lens: activeLens,
    rankTier: activeRankTier,
    error: null,
  };

  if (base.empty) {
    return {
      ok: true,
      probability: 0.5,
      verdict: "none",
      verdictLabel: "\u2014",
      strength: "Waiting for picks",
      marginPp: 0,
      ...base,
    };
  }

  try {
    const probability =
      enemyFlex.length > 0
        ? resolveEnemyFlex(bundle, ourPicks, enemyPicks, enemyFlex, banned, {
            lens: activeLens,
            rankTier: activeRankTier,
          }).probability
        : valueForUs(bundle, ourPicks, enemyPicks, banned, {
            lens: activeLens,
            rankTier: activeRankTier,
          });
    const classified = classifyDraftPrediction(probability);
    if (!classified) {
      return {
        ok: false,
        probability: null,
        verdict: null,
        verdictLabel: "\u2014",
        strength: null,
        marginPp: null,
        ...base,
        error: "Model returned a non-finite probability.",
      };
    }
    return { ok: true, ...classified, ...base };
  } catch (error) {
    return {
      ok: false,
      probability: null,
      verdict: null,
      verdictLabel: "\u2014",
      strength: null,
      marginPp: null,
      ...base,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
