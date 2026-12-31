/**
 * Draft engine: static lane scores, symmetric neutral completion and (added in Task 8)
 * bounded lookahead pick/ban recommendations.
 */

import { evaluateBoard, evaluateIndicesFast, getCompiledModel } from "./model.js";

export const LANES = ["roam", "jungle", "mid", "gold", "exp"];
export const META_PICK_SHRINK = 0.002;
export const LANE_FIT_CLAMP = 0.03;
export const BAN_THREAT_DECAY = 0.65;
export const BAN_THREAT_MAX_M = 10;
// Bans for each team. Ranks not named here, and pro games, have five.
const BANS_BY_RANK = { epic: 3, legend: 4 };
const COUNTER_BONUS_CAP = 6;
const SYNERGY_BONUS_CAP = 4;

const contextCache = new WeakMap();

function toHeroId(value) {
  if (value === null || value === undefined || value === "") return null;
  const id = Number(value);
  return Number.isFinite(id) ? id : null;
}

function compileBundle(bundle) {
  const cached = contextCache.get(bundle);
  if (cached) return cached;

  const lanes = [...(bundle.lanes ?? LANES)];
  const laneIndex = new Map(lanes.map((lane, i) => [lane, i]));
  const model = bundle.model ?? {};
  const heroIds = (model.heroIds ?? []).map(Number);
  const modelIndex = new Map(heroIds.map((id, i) => [id, i]));
  const heroPrior = model.heroPrior ?? [];

  const compiledHeroes = [];
  const heroById = new Map();
  for (const hero of bundle.heroes ?? []) {
    const id = Number(hero.id);
    const eligibleLanes = [...new Set((hero.lanes ?? []).filter((lane) => laneIndex.has(lane)))];
    const laneSet = new Set(eligibleLanes);
    const idx = modelIndex.get(id);
    const prior = idx === undefined ? 0 : Number(heroPrior[idx] ?? 0);
    const winRate = Number(hero.winRate ?? 0);
    const pickRate = Number(hero.pickRate ?? 0);
    const reliability = pickRate > 0 ? pickRate / (pickRate + META_PICK_SHRINK) : 0;
    const staticScores = new Map();
    for (const lane of eligibleLanes) {
      const laneWin = Number(hero.laneWinRates?.[lane]);
      let laneFit = 0;
      if (Number.isFinite(laneWin)) {
        const delta = Math.max(-LANE_FIT_CLAMP, Math.min(LANE_FIT_CLAMP, laneWin - winRate));
        laneFit = delta * reliability;
      }
      staticScores.set(lane, prior + laneFit);
    }
    const compiled = { id, modelIdx: idx ?? -1, hero, eligibleLanes, laneSet, staticScores };
    compiledHeroes.push(compiled);
    heroById.set(id, compiled);
  }
  compiledHeroes.sort((a, b) => a.id - b.id);

  const heroesByLane = new Map(lanes.map((lane) => [lane, []]));
  for (const hero of compiledHeroes) {
    for (const lane of hero.eligibleLanes) heroesByLane.get(lane).push(hero);
  }
  // Best static hero for a lane first (score desc, hero ID asc), so nomination only
  // has to scan past unavailable heroes instead of re-sorting every completion step.
  const laneHeroLists = [];
  const laneScoreLists = [];
  for (let l = 0; l < lanes.length; l += 1) {
    const lane = lanes[l];
    const list = heroesByLane.get(lane);
    list.sort(
      (a, b) => b.staticScores.get(lane) - a.staticScores.get(lane) || a.id - b.id
    );
    laneHeroLists.push(list);
    laneScoreLists.push(Float64Array.from(list.map((h) => h.staticScores.get(lane))));
  }

  const lensHeroesByLane = new Map();
  if (model.lenses && typeof model.lenses === "object") {
    for (const [lensKey, rawLens] of Object.entries(model.lenses)) {
      if (lensKey === "ranked") {
        lensHeroesByLane.set(lensKey, heroesByLane);
        continue;
      }
      const hw = rawLens?.heroWeights;
      if (!Array.isArray(hw)) {
        lensHeroesByLane.set(lensKey, heroesByLane);
        continue;
      }
      const byLane = new Map();
      for (const lane of lanes) {
        const sorted = [...heroesByLane.get(lane)].sort((a, b) => {
          const wa = a.modelIdx >= 0 ? Number(hw[a.modelIdx] ?? 0) : 0;
          const wb = b.modelIdx >= 0 ? Number(hw[b.modelIdx] ?? 0) : 0;
          return wb - wa || b.staticScores.get(lane) - a.staticScores.get(lane) || a.id - b.id;
        });
        byLane.set(lane, sorted);
      }
      lensHeroesByLane.set(lensKey, byLane);
    }
  }

  const defaultTierView = {
    staticScoresByHeroId: new Map(compiledHeroes.map((h) => [h.id, h.staticScores])),
    heroesByLane,
    laneHeroLists,
    laneScoreLists,
  };
  const tierViews = new Map([["mythic", defaultTierView]]);
  const getTierView = (rankTier = null) => {
    if (!rankTier || rankTier === "mythic") return defaultTierView;
    const cachedView = tierViews.get(rankTier);
    if (cachedView) return cachedView;
    const rankPriorVec = model.rankPriors?.[rankTier];
    const hasTierStats = compiledHeroes.some((h) => h.hero.rankStats?.[rankTier]);
    if (!Array.isArray(rankPriorVec) && !hasTierStats) {
      tierViews.set(rankTier, defaultTierView);
      return defaultTierView;
    }
    const staticScoresByHeroId = new Map();
    for (const h of compiledHeroes) {
      const idx = h.modelIdx;
      const prior =
        idx >= 0 && Array.isArray(rankPriorVec)
          ? Number(rankPriorVec[idx] ?? heroPrior[idx] ?? 0)
          : idx >= 0
            ? Number(heroPrior[idx] ?? 0)
            : 0;
      const mythicWin = Number(h.hero.winRate ?? 0);
      const tierPickRate = Number(h.hero.rankStats?.[rankTier]?.pickRate ?? h.hero.pickRate ?? 0);
      const reliability =
        tierPickRate > 0 ? tierPickRate / (tierPickRate + META_PICK_SHRINK) : 0;
      const scores = new Map();
      for (const lane of h.eligibleLanes) {
        const laneWin = Number(h.hero.laneWinRates?.[lane]);
        let laneFit = 0;
        if (Number.isFinite(laneWin)) {
          const delta = Math.max(-LANE_FIT_CLAMP, Math.min(LANE_FIT_CLAMP, laneWin - mythicWin));
          laneFit = delta * reliability;
        }
        scores.set(lane, prior + laneFit);
      }
      staticScoresByHeroId.set(h.id, scores);
    }
    const tierHeroesByLane = new Map(lanes.map((lane) => [lane, []]));
    for (const h of compiledHeroes) {
      for (const lane of h.eligibleLanes) tierHeroesByLane.get(lane).push(h);
    }
    const tierLaneHeroLists = [];
    const tierLaneScoreLists = [];
    for (let l = 0; l < lanes.length; l += 1) {
      const lane = lanes[l];
      const list = tierHeroesByLane.get(lane);
      list.sort(
        (a, b) =>
          staticScoresByHeroId.get(b.id).get(lane) - staticScoresByHeroId.get(a.id).get(lane) ||
          a.id - b.id
      );
      tierLaneHeroLists.push(list);
      tierLaneScoreLists.push(
        Float64Array.from(list.map((h) => staticScoresByHeroId.get(h.id).get(lane)))
      );
    }
    const view = {
      staticScoresByHeroId,
      heroesByLane: tierHeroesByLane,
      laneHeroLists: tierLaneHeroLists,
      laneScoreLists: tierLaneScoreLists,
    };
    tierViews.set(rankTier, view);
    return view;
  };

  const heroCount = heroIds.length;
  const ctx = {
    bundle,
    lanes,
    laneIndex,
    heroCount,
    modelIndex,
    heroes: compiledHeroes,
    heroById,
    heroesByLane,
    lensHeroesByLane,
    laneHeroLists,
    laneScoreLists,
    getTierView,
    // Reusable scratch buffers for zero-allocation neutralCompleteIndices (single-threaded JS).
    scratchOurs: new Int32Array(lanes.length),
    scratchTheirs: new Int32Array(lanes.length),
    scratchUsed: new Uint8Array(heroCount),
  };
  contextCache.set(bundle, ctx);
  return ctx;
}

/** How many heroes each team bans at a rank. The lens does not matter: it is the rank you play at. */
export function banLimit(rankTier) {
  return BANS_BY_RANK[rankTier] ?? 5;
}

/**
 * Static lane score for neutral completion:
 *   heroPrior + clamp(laneWinRate - winRate, ±0.03) * reliability
 * Ineligible lane -> -Infinity.
 */
export function staticLaneScore(bundle, heroId, lane, { rankTier = null } = {}) {
  const ctx = compileBundle(bundle);
  const hero = ctx.heroById.get(Number(heroId));
  if (!hero || !hero.laneSet.has(lane)) return -Infinity;
  const view = ctx.getTierView(rankTier);
  return view.staticScoresByHeroId.get(hero.id).get(lane);
}

function normalizePicks(picks, lanes) {
  const result = {};
  for (const lane of lanes) {
    const id = toHeroId(picks?.[lane]);
    result[lane] = id;
  }
  return result;
}

function hasOpenSlot(slots, lanes) {
  return lanes.some((lane) => slots[lane] === null);
}

function bestNomination(ctx, slots, used, tierView) {
  let best = null;
  const { lanes, laneIndex } = ctx;
  const { heroesByLane, staticScoresByHeroId } = tierView;
  for (const lane of lanes) {
    if (slots[lane] !== null) continue;
    for (const hero of heroesByLane.get(lane) ?? []) {
      if (used.has(hero.id)) continue;
      const nomination = {
        heroId: hero.id,
        lane,
        score: staticScoresByHeroId.get(hero.id).get(lane),
      };
      if (best === null || nominationBeats(nomination, best, laneIndex)) {
        best = nomination;
      }
      break;
    }
  }
  return best;
}

function nominationBeats(a, b, laneIndex) {
  if (b === null) return true;
  if (a.score !== b.score) return a.score > b.score;
  if (a.heroId !== b.heroId) return a.heroId < b.heroId;
  return laneIndex.get(a.lane) < laneIndex.get(b.lane);
}

function countPicks(slots, lanes) {
  let count = 0;
  for (const lane of lanes) {
    if (slots[lane] !== null) count += 1;
  }
  return count;
}

/**
 * Deterministically fill all empty pick slots with an alternating greedy draft.
 *
 * Inputs are lane -> heroId maps (or null); bannedIds is any iterable of hero IDs.
 * At every step the side with fewer picks moves next (the first side moves when the
 * counts are level). That side takes its highest static-score available hero for one
 * of its open lanes; per-side ties go to the lower hero ID, then lane order.
 * Always starting the first side on ties would give it a small first-mover edge, so
 * valueForUs averages this completion with the same rule started from the other side.
 */
export function neutralComplete(
  bundle,
  ourPicks,
  enemyPicks,
  bannedIds = [],
  { rankTier = null } = {}
) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const tierView = ctx.getTierView(rankTier);

  const ours = normalizePicks(ourPicks, lanes);
  const theirs = normalizePicks(enemyPicks, lanes);
  const used = new Set();
  for (const lane of lanes) {
    if (ours[lane] !== null) used.add(ours[lane]);
    if (theirs[lane] !== null) used.add(theirs[lane]);
  }
  for (const raw of bannedIds ?? []) {
    const id = toHeroId(raw);
    if (id !== null) used.add(id);
  }

  while (true) {
    const oursOpen = hasOpenSlot(ours, lanes);
    const theirsOpen = hasOpenSlot(theirs, lanes);
    if (!oursOpen && !theirsOpen) break;

    let side;
    if (oursOpen && theirsOpen) {
      side = countPicks(ours, lanes) <= countPicks(theirs, lanes) ? "ours" : "theirs";
    } else {
      side = oursOpen ? "ours" : "theirs";
    }
    const slots = side === "ours" ? ours : theirs;
    const nomination = bestNomination(ctx, slots, used, tierView);
    if (nomination === null) throw new Error("Cannot complete draft");
    slots[nomination.lane] = nomination.heroId;
    used.add(nomination.heroId);
  }

  return { ours, theirs };
}

function completedProbability(bundle, ctx, completed, lens = null, rankTier = null) {
  const teamA = ctx.lanes.map((lane) => completed.ours[lane]);
  const teamB = ctx.lanes.map((lane) => completed.theirs[lane]);
  return evaluateBoard(bundle, teamA, teamB, { detailed: false, lens, rankTier }).probability;
}

function neutralCompleteIndices(ctx, firstPicks, secondPicks, bannedIds, rankTier = null) {
  const { lanes, modelIndex, scratchOurs, scratchTheirs, scratchUsed } = ctx;
  const { laneHeroLists, laneScoreLists } = ctx.getTierView(rankTier);
  const numLanes = lanes.length;
  scratchUsed.fill(0);

  let firstCount = 0;
  let secondCount = 0;
  for (let l = 0; l < numLanes; l += 1) {
    const lane = lanes[l];
    const idA = toHeroId(firstPicks?.[lane]);
    if (idA !== null) {
      const idxA = modelIndex.get(idA);
      if (idxA === undefined) return null;
      scratchOurs[l] = idxA;
      scratchUsed[idxA] = 1;
      firstCount += 1;
    } else {
      scratchOurs[l] = -1;
    }
    const idB = toHeroId(secondPicks?.[lane]);
    if (idB !== null) {
      const idxB = modelIndex.get(idB);
      if (idxB === undefined) return null;
      scratchTheirs[l] = idxB;
      scratchUsed[idxB] = 1;
      secondCount += 1;
    } else {
      scratchTheirs[l] = -1;
    }
  }
  if (bannedIds) {
    for (const raw of bannedIds) {
      const id = toHeroId(raw);
      if (id !== null) {
        const idx = modelIndex.get(id);
        if (idx !== undefined) scratchUsed[idx] = 1;
      }
    }
  }

  while (firstCount < numLanes || secondCount < numLanes) {
    const pickFirst =
      firstCount < numLanes && (secondCount >= numLanes || firstCount <= secondCount);
    const slots = pickFirst ? scratchOurs : scratchTheirs;
    let bestLane = -1;
    let bestScore = -Infinity;
    let bestHeroId = Infinity;
    let bestModelIdx = -1;

    for (let l = 0; l < numLanes; l += 1) {
      if (slots[l] !== -1) continue;
      const list = laneHeroLists[l];
      const scores = laneScoreLists[l];
      for (let i = 0; i < list.length; i += 1) {
        const hero = list[i];
        const mIdx = hero.modelIdx;
        if (mIdx < 0 || scratchUsed[mIdx]) continue;
        const score = scores[i];
        if (
          bestLane === -1 ||
          score > bestScore ||
          (score === bestScore && (hero.id < bestHeroId || (hero.id === bestHeroId && l < bestLane)))
        ) {
          bestLane = l;
          bestScore = score;
          bestHeroId = hero.id;
          bestModelIdx = mIdx;
        }
        break;
      }
    }
    if (bestLane === -1) throw new Error("Cannot complete draft");
    slots[bestLane] = bestModelIdx;
    scratchUsed[bestModelIdx] = 1;
    if (pickFirst) firstCount += 1;
    else secondCount += 1;
  }

  return { first: scratchOurs, second: scratchTheirs };
}

/**
 * Our model win probability after neutrally completing the current partial draft.
 *
 * The alternating completion lets the first side move whenever pick counts are level,
 * which is a small first-mover edge in the heuristic fill. To keep the *value* of a
 * draft side-neutral, we complete once with us as the first side and once with the
 * enemy as the first side, then average our probability across the two completions:
 *   0.5 * (p(us wins | us-first) + 1 - p(enemy wins | enemy-first)).
 * This makes value(A, B) = 1 - value(B, A) for every state and an empty board 50%.
 */
function effectiveRankTierFor(bundle, lens, rankTier) {
  const resolvedLens = lens ?? bundle?.model?.defaultLens ?? null;
  if (resolvedLens === "pro") return null;
  return rankTier ?? null;
}

export function valueForUs(
  bundle,
  ourPicks,
  enemyPicks,
  bannedIds = [],
  { lens = null, rankTier = null } = {}
) {
  const ctx = compileBundle(bundle);
  const tier = effectiveRankTierFor(bundle, lens, rankTier);
  if (ctx.lanes.length === 5 && ctx.heroCount > 0) {
    const first = neutralCompleteIndices(ctx, ourPicks, enemyPicks, bannedIds, tier);
    if (first !== null) {
      const pFirst = evaluateIndicesFast(bundle, first.first, first.second, lens, tier);
      const mirrored = neutralCompleteIndices(ctx, enemyPicks, ourPicks, bannedIds, tier);
      const pMirroredFirstSide = evaluateIndicesFast(
        bundle,
        mirrored.first,
        mirrored.second,
        lens,
        tier
      );
      return 0.5 * (pFirst + (1 - pMirroredFirstSide));
    }
  }
  const first = neutralComplete(bundle, ourPicks, enemyPicks, bannedIds, { rankTier: tier });
  const pFirst = completedProbability(bundle, ctx, first, lens, tier);

  const mirrored = neutralComplete(bundle, enemyPicks, ourPicks, bannedIds, { rankTier: tier });
  const pMirroredFirstSide = completedProbability(bundle, ctx, mirrored, lens, tier);

  return 0.5 * (pFirst + (1 - pMirroredFirstSide));
}

function banListOf(state) {
  return [...(state.ourBans ?? []), ...(state.enemyBans ?? [])]
    .map(Number)
    .filter(Number.isFinite);
}

function flexListOf(state) {
  return [...(state?.enemyFlex ?? [])].map(Number).filter(Number.isFinite);
}

function blockedSetOf(our, enemy, lanes, bans, enemyFlex = []) {
  const blocked = new Set(bans);
  for (const lane of lanes) {
    if (our[lane] !== null) blocked.add(our[lane]);
    if (enemy[lane] !== null) blocked.add(enemy[lane]);
  }
  for (const id of enemyFlex) blocked.add(id);
  return blocked;
}

function enumerateFlexAssignments(ctx, enemyPicks, flexIds, maxAssignments = 16) {
  const flex = (flexIds ?? []).map(Number).filter(Number.isFinite);
  if (flex.length === 0) return [{ ...enemyPicks }];
  const { lanes, heroById } = ctx;
  const openLanes = lanes.filter((l) => enemyPicks[l] === null);
  if (flex.length > openLanes.length) return [];
  const entries = [];
  for (const id of flex) {
    const hero = heroById.get(id);
    if (!hero) return [];
    const eligible = openLanes.filter((l) => hero.laneSet.has(l));
    if (eligible.length === 0) return [];
    entries.push({ id, eligible });
  }
  entries.sort((a, b) => a.eligible.length - b.eligible.length || a.id - b.id);
  const results = [];
  const used = new Set();
  const current = { ...enemyPicks };
  function dfs(pos) {
    if (results.length >= maxAssignments) return;
    if (pos === entries.length) {
      results.push({ ...current });
      return;
    }
    const { id, eligible } = entries[pos];
    for (const lane of eligible) {
      if (used.has(lane)) continue;
      used.add(lane);
      current[lane] = id;
      dfs(pos + 1);
      current[lane] = null;
      used.delete(lane);
      if (results.length >= maxAssignments) return;
    }
  }
  dfs(0);
  return results;
}

/**
 * Resolve unassigned enemy flex picks into the legal open-lane assignment that is
 * strongest for the enemy (minimizes our win probability).
 */
export function resolveEnemyFlex(
  bundle,
  ourPicks,
  enemyPicks,
  enemyFlex = [],
  bannedIds = [],
  { lens = null, rankTier = null } = {}
) {
  const ctx = compileBundle(bundle);
  const our = normalizePicks(ourPicks, ctx.lanes);
  const enemy = normalizePicks(enemyPicks, ctx.lanes);
  const flex = (enemyFlex ?? []).map(Number).filter(Number.isFinite);
  if (flex.length === 0) {
    return {
      enemyPicks: enemy,
      probability: valueForUs(bundle, our, enemy, bannedIds, { lens, rankTier }),
    };
  }
  const assignments = enumerateFlexAssignments(ctx, enemy, flex);
  if (assignments.length === 0) {
    throw new Error("Cannot complete draft");
  }
  let best = null;
  for (const assigned of assignments) {
    let prob;
    try {
      prob = valueForUs(bundle, our, assigned, bannedIds, { lens, rankTier });
    } catch (error) {
      if (isCompletionError(error)) continue;
      throw error;
    }
    if (best === null || prob < best.probability) {
      best = { enemyPicks: assigned, probability: prob };
    }
  }
  if (best === null) throw new Error("Cannot complete draft");
  return best;
}

function heroName(ctx, heroId) {
  return ctx.heroById.get(heroId)?.hero?.name ?? "";
}

export function isCompletionError(error) {
  return error instanceof Error && error.message === "Cannot complete draft";
}

function leafTerms(bundle, ourPicks, enemyPicks, bans, lens = null, rankTier = null) {
  const ctx = compileBundle(bundle);
  const tier = effectiveRankTierFor(bundle, lens, rankTier);
  const termsFor = (completed) => {
    const teamA = ctx.lanes.map((lane) => completed.ours[lane]);
    const teamB = ctx.lanes.map((lane) => completed.theirs[lane]);
    return evaluateBoard(bundle, teamA, teamB, { detailed: true, lens, rankTier: tier }).terms;
  };
  // Average component terms across both starting orders, from our perspective.
  const first = termsFor(neutralComplete(bundle, ourPicks, enemyPicks, bans, { rankTier: tier }));
  const mirrored = termsFor(neutralComplete(bundle, enemyPicks, ourPicks, bans, { rankTier: tier }));
  const averaged = {};
  for (const key of Object.keys(first)) {
    averaged[key] = 0.5 * (first[key] - mirrored[key]);
  }
  return averaged;
}

function laneCandidatesFor(
  ctx,
  lane,
  activeLens,
  rankTier,
  blocked,
  perLaneCap,
  compiled,
  lensParams,
  ourLockedIdx,
  enemyLockedIdx
) {
  const effectiveLens = activeLens ?? ctx.bundle.model?.defaultLens ?? null;
  const byLane =
    effectiveLens === "pro"
      ? ctx.lensHeroesByLane.get("pro") || ctx.heroesByLane
      : effectiveLens && effectiveLens !== "ranked" && ctx.lensHeroesByLane.has(effectiveLens)
        ? ctx.lensHeroesByLane.get(effectiveLens)
        : ctx.getTierView(rankTier).heroesByLane;
  const baseList = byLane.get(lane) ?? [];

  const chosen = [];
  const chosenIds = new Set();
  for (let i = 0; i < baseList.length && chosen.length < perLaneCap; i += 1) {
    const hero = baseList[i];
    if (blocked.has(hero.id)) continue;
    chosen.push(hero);
    chosenIds.add(hero.id);
  }

  const H = compiled.heroCount;
  if (ourLockedIdx.length > 0 && Math.abs(lensParams.counterScaleW) > 1e-12 && H > 0) {
    const cf = compiled.counterFlat;
    const extras = [];
    for (let i = 0; i < baseList.length; i += 1) {
      const hero = baseList[i];
      if (blocked.has(hero.id) || chosenIds.has(hero.id) || hero.modelIdx < 0) continue;
      const rowOff = hero.modelIdx * H;
      let score = 0;
      for (let j = 0; j < ourLockedIdx.length; j += 1) score += cf[rowOff + ourLockedIdx[j]];
      if (score > 0) extras.push({ hero, score });
    }
    if (extras.length > 0) {
      extras.sort((a, b) => b.score - a.score || a.hero.id - b.hero.id);
      const cap = Math.min(COUNTER_BONUS_CAP, extras.length);
      for (let i = 0; i < cap; i += 1) {
        chosen.push(extras[i].hero);
        chosenIds.add(extras[i].hero.id);
      }
    }
  }

  if (enemyLockedIdx.length > 0 && Math.abs(lensParams.allyScaleW) > 1e-12 && H > 0) {
    const af = compiled.allyFlat;
    const extras = [];
    for (let i = 0; i < baseList.length; i += 1) {
      const hero = baseList[i];
      if (blocked.has(hero.id) || chosenIds.has(hero.id) || hero.modelIdx < 0) continue;
      const rowOff = hero.modelIdx * H;
      let score = 0;
      for (let j = 0; j < enemyLockedIdx.length; j += 1) score += af[rowOff + enemyLockedIdx[j]];
      if (score > 0) extras.push({ hero, score });
    }
    if (extras.length > 0) {
      extras.sort((a, b) => b.score - a.score || a.hero.id - b.hero.id);
      const cap = Math.min(SYNERGY_BONUS_CAP, extras.length);
      for (let i = 0; i < cap; i += 1) {
        chosen.push(extras[i].hero);
        chosenIds.add(extras[i].hero.id);
      }
    }
  }

  return chosen;
}

/**
 * Legal opponent pick actions ranked by their quick win probability after neutral
 * completion (1 - valueForUs(after the pick)). Ties: hero ID ascending, then lane order.
 */
export function topEnemyReplies(bundle, state, k = 12, { lens = null, rankTier = null } = {}) {
  return enemyReplyActions(bundle, state, k, lens, rankTier).map(({ heroId, lane, quickScore }) => ({
    heroId,
    lane,
    quickScore,
  }));
}

/**
 * Ranked enemy replies, each with `resolvedEnemy`: the enemy board after the reply with
 * any Enemy Flex heroes already placed in their strongest lanes, so callers that need
 * the leaf board do not have to resolve the flex assignment a second time.
 */
function enemyReplyActions(bundle, state, k, lens, rankTier = null) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const enemyFlex = flexListOf(state);
  const bans = banListOf(state);
  const blocked = blockedSetOf(our, enemy, lanes, bans, enemyFlex);
  const activeLens = lens ?? state?.modelLens ?? null;
  const activeRankTier = effectiveRankTierFor(bundle, activeLens, rankTier ?? state?.rankTier ?? null);
  const limit = Math.max(0, Math.floor(Number(k)));
  if (limit === 0) return [];

  const openEnemyCount = lanes.filter((l) => enemy[l] === null).length - enemyFlex.length;
  if (openEnemyCount <= 0) return [];

  const compiled = getCompiledModel(bundle);
  const lensParams = compiled.getLensParams(activeLens);
  const ourLockedIdx = [];
  const enemyLockedIdx = [];
  for (const lane of lanes) {
    if (our[lane] !== null) {
      const idx = ctx.modelIndex.get(our[lane]);
      if (idx !== undefined) ourLockedIdx.push(idx);
    }
    if (enemy[lane] !== null) {
      const idx = ctx.modelIndex.get(enemy[lane]);
      if (idx !== undefined) enemyLockedIdx.push(idx);
    }
  }
  for (const id of enemyFlex) {
    const idx = ctx.modelIndex.get(id);
    if (idx !== undefined) enemyLockedIdx.push(idx);
  }

  const perLaneCap = Math.max(limit, 12);
  const actions = [];
  for (const lane of lanes) {
    if (enemy[lane] !== null) continue;
    if (enemyFlex.length > 0) {
      // Only consider this lane if enemyFlex can still be legally assigned around it.
      const probe = { ...enemy, [lane]: -1 };
      if (enumerateFlexAssignments(ctx, probe, enemyFlex, 1).length === 0) continue;
    }
    const candidates = laneCandidatesFor(
      ctx,
      lane,
      activeLens,
      activeRankTier,
      blocked,
      perLaneCap,
      compiled,
      lensParams,
      ourLockedIdx,
      enemyLockedIdx
    );
    for (const hero of candidates) {
      const enemyAfter = { ...enemy, [lane]: hero.id };
      let quickScore;
      let resolvedEnemy = enemyAfter;
      try {
        if (enemyFlex.length > 0) {
          const resolved = resolveEnemyFlex(bundle, our, enemyAfter, enemyFlex, bans, {
            lens: activeLens,
            rankTier: activeRankTier,
          });
          quickScore = 1 - resolved.probability;
          resolvedEnemy = resolved.enemyPicks;
        } else {
          quickScore =
            1 - valueForUs(bundle, our, enemyAfter, bans, { lens: activeLens, rankTier: activeRankTier });
        }
      } catch (error) {
        if (isCompletionError(error)) continue;
        throw error;
      }
      actions.push({ heroId: hero.id, lane, quickScore, resolvedEnemy });
    }
  }
  actions.sort(
    (a, b) =>
      b.quickScore - a.quickScore ||
      a.heroId - b.heroId ||
      ctx.laneIndex.get(a.lane) - ctx.laneIndex.get(b.lane)
  );
  return actions.slice(0, limit);
}

function rowBeats(a, b, laneIndex) {
  if (b === null) return true;
  if (a.probability !== b.probability) return a.probability > b.probability;
  if (a.preReplyProbability !== b.preReplyProbability) {
    return a.preReplyProbability > b.preReplyProbability;
  }
  return laneIndex.get(a.lane) < laneIndex.get(b.lane);
}

/**
 * Pick recommendations for our side.
 *
 * For every legal (hero, open lane) candidate at the root, the candidate is added to
 * our team and the opponent's top-k replies (ranked by quick neutral-completion value)
 * are evaluated. The candidate's probability is the worst (minimum) of those replies;
 * when the enemy has no open pick slot it is the neutral-completion value.
 */
export function recommendPicks(
  bundle,
  state,
  { k = 12, laneFocus = "all", lens = null, rankTier = null } = {}
) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const enemyFlex = flexListOf(state);
  const bans = banListOf(state);
  const blocked = blockedSetOf(our, enemy, lanes, bans, enemyFlex);
  const activeLens = lens ?? state?.modelLens ?? null;
  const activeRankTier = effectiveRankTierFor(bundle, activeLens, rankTier ?? state?.rankTier ?? null);
  const compiled = getCompiledModel(bundle);
  const counterAware = Math.abs(compiled.getLensParams(activeLens).counterScaleW) > 1e-12;
  const baseline = resolveEnemyFlex(bundle, our, enemy, enemyFlex, bans, {
    lens: activeLens,
    rankTier: activeRankTier,
  }).probability;

  if (laneFocus !== "all" && !ctx.laneIndex.has(laneFocus)) {
    return { baseline, rows: [] };
  }
  const candidateLanes = lanes.filter(
    (lane) => our[lane] === null && (laneFocus === "all" || lane === laneFocus)
  );
  if (candidateLanes.length === 0) return { baseline, rows: [] };

  const bestByHero = new Map();
  for (const lane of candidateLanes) {
    for (const hero of ctx.heroesByLane.get(lane) ?? []) {
      if (blocked.has(hero.id)) continue;
      const ourAfter = { ...our, [lane]: hero.id };
      const stateAfter = {
        ourPicks: ourAfter,
        enemyPicks: enemy,
        enemyFlex,
        ourBans: state.ourBans ?? [],
        enemyBans: state.enemyBans ?? [],
      };
      try {
        const replies = enemyReplyActions(bundle, stateAfter, k, activeLens, activeRankTier);
        const preResolved = resolveEnemyFlex(bundle, ourAfter, enemy, enemyFlex, bans, {
          lens: activeLens,
          rankTier: activeRankTier,
        });
        const preReplyProbability = preResolved.probability;

        let probability = preReplyProbability;
        let worstReply = null;
        let leafEnemy = preResolved.enemyPicks;
        if (replies.length > 0) {
          const top = replies[0];
          probability = 1 - top.quickScore;
          worstReply = { heroId: top.heroId, lane: top.lane };
          leafEnemy = top.resolvedEnemy;
        }

        const row = {
          heroId: hero.id,
          lane,
          probability,
          preReplyProbability,
          swingPp: (probability - baseline) * 100,
          counterDropPp: worstReply ? Math.max(0, (preReplyProbability - probability) * 100) : 0,
          counterAware,
          worstReply,
          breakdown: leafTerms(bundle, ourAfter, leafEnemy, bans, activeLens, activeRankTier),
        };
        const existing = bestByHero.get(hero.id);
        if (!existing || rowBeats(row, existing, ctx.laneIndex)) {
          bestByHero.set(hero.id, row);
        }
      } catch (error) {
        // Skip a candidate only when taking it makes the draft unfillable; this can
        // only happen in degenerate pools where a lane has no remaining eligible hero.
        if (!isCompletionError(error)) throw error;
      }
    }
  }

  const rows = [...bestByHero.values()];
  rows.sort(
    (a, b) =>
      b.probability - a.probability ||
      b.preReplyProbability - a.preReplyProbability ||
      heroName(ctx, a.heroId).localeCompare(heroName(ctx, b.heroId)) ||
      ctx.laneIndex.get(a.lane) - ctx.laneIndex.get(b.lane)
  );
  return { baseline, rows };
}

/**
 * Geometric-decay weighted threat score over up to `mSlots` distinct-hero replies.
 * Fixing `mSlots` from the baseline pool guarantees banning a top threat strictly
 * lowers the threat score even in tiny pools.
 */
export function threatPoolScore(distinctReplies, mSlots) {
  const m = Math.max(1, Math.floor(Number(mSlots) || 1));
  let num = 0;
  let denom = 0;
  let weight = 1;
  for (let r = 0; r < m; r += 1) {
    if (r < distinctReplies.length) {
      num += weight * distinctReplies[r].quickScore;
    }
    denom += weight;
    weight *= BAN_THREAT_DECAY;
  }
  return denom > 0 ? num / denom : 0;
}

function dedupeRepliesByHero(replies) {
  const seen = new Set();
  const distinct = [];
  for (const reply of replies) {
    if (seen.has(reply.heroId)) continue;
    seen.add(reply.heroId);
    distinct.push(reply);
  }
  return distinct;
}

/**
 * Ban recommendations for our side while we still have an open ban slot.
 * Scores each candidate ban by how much it lowers the enemy's top-M threat-pool
 * score (collapsing to exact max_1 when 1 enemy slot remains), while preserving
 * full denial detection when banning a hero leaves an enemy lane unfillable.
 *
 * Every hero first gets a fast estimate (the banned hero is dropped from the no-ban
 * threat pool); the top `k` rows are then re-scored exactly with the ban in place.
 * Rows carry `exact` so the UI can mark the estimates below the top `k`.
 */
export function recommendBans(bundle, state, { k = 12, lens = null, rankTier = null } = {}) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const enemyFlex = flexListOf(state);
  const ourBans = (state.ourBans ?? []).map(Number).filter(Number.isFinite);
  const enemyBans = (state.enemyBans ?? []).map(Number).filter(Number.isFinite);
  const activeLens = lens ?? state?.modelLens ?? null;
  const activeRankTier = effectiveRankTierFor(bundle, activeLens, rankTier ?? state?.rankTier ?? null);

  const limit = banLimit(state?.rankTier);
  if (ourBans.length >= limit) {
    return { available: false, reason: `Your ${limit} ban slots are full.`, rows: [] };
  }
  const openEnemyLanes = lanes.filter((lane) => enemy[lane] === null);
  const openEnemySlots = openEnemyLanes.length - enemyFlex.length;
  if (openEnemySlots <= 0) {
    return { available: false, reason: "Enemy team is full — nothing left to deny.", rows: [] };
  }

  const baseBans = [...ourBans, ...enemyBans];
  const blocked = blockedSetOf(our, enemy, lanes, baseBans, enemyFlex);
  const mCap = openEnemySlots === 1 ? 1 : Math.min(BAN_THREAT_MAX_M, openEnemySlots * 2);
  const poolLimit = Math.max(Number(k) || 12, mCap * 3 + 4, 30);
  const stateWithBan = (heroId) => ({
    ourPicks: our,
    enemyPicks: enemy,
    enemyFlex,
    ourBans: heroId === null ? ourBans : [...ourBans, heroId],
    enemyBans,
  });
  const baseReplies = enemyReplyActions(
    bundle,
    stateWithBan(null),
    poolLimit,
    activeLens,
    activeRankTier
  );
  const baselinePool = dedupeRepliesByHero(baseReplies);
  if (baselinePool.length === 0) {
    return { available: false, reason: "No legal enemy pick is available to deny.", rows: [] };
  }

  const mSlots = Math.min(mCap, baselinePool.length);
  const noBanThreat = threatPoolScore(baselinePool, mSlots);
  const top0 = baselinePool[0];
  const noBanOurProb = 1 - top0.quickScore;
  const noBanEnemyProb = 1 - noBanOurProb;
  const noBanBreakdown = leafTerms(
    bundle,
    our,
    top0.resolvedEnemy,
    baseBans,
    activeLens,
    activeRankTier
  );

  const baseline = {
    ourProbability: noBanOurProb,
    enemyBestReply: { heroId: top0.heroId, lane: top0.lane },
    enemyProbability: noBanEnemyProb,
    enemyThreat: noBanThreat,
  };

  const scarceLaneHeroes = new Set();
  for (const lane of openEnemyLanes) {
    const avail = (ctx.heroesByLane.get(lane) ?? []).filter((h) => !blocked.has(h.id));
    if (avail.length <= openEnemyLanes.length + 1) {
      for (const h of avail) scarceLaneHeroes.add(h.id);
    }
  }

  // Banning a hero the enemy can no longer replace denies the whole threat pool.
  const fullDenialRow = (heroId, exact) => ({
    heroId,
    banValuePp: noBanThreat * 100,
    ourProbabilityAfter: 1,
    enemyProbabilityAfter: 0,
    enemyThreatAfter: 0,
    enemyBestReply: null,
    breakdown: noBanBreakdown,
    exact,
  });

  // Exact score: re-run the enemy reply search with the ban in place, so every
  // remaining threat is valued on boards where the banned hero cannot be completed in.
  const exactRow = (heroId) => {
    const nextBans = [...baseBans, heroId];
    const pool = dedupeRepliesByHero(
      enemyReplyActions(bundle, stateWithBan(heroId), poolLimit, activeLens, activeRankTier)
    );
    if (pool.length === 0) return fullDenialRow(heroId, true);
    const afterThreat = threatPoolScore(pool, mSlots);
    const nextTop = pool[0];
    const ourProbAfter = 1 - nextTop.quickScore;
    return {
      heroId,
      banValuePp: Math.max(0, (noBanThreat - afterThreat) * 100),
      ourProbabilityAfter: ourProbAfter,
      enemyProbabilityAfter: 1 - ourProbAfter,
      enemyThreatAfter: afterThreat,
      enemyBestReply: { heroId: nextTop.heroId, lane: nextTop.lane },
      breakdown: leafTerms(
        bundle,
        our,
        nextTop.resolvedEnemy,
        nextBans,
        activeLens,
        activeRankTier
      ),
      exact: true,
    };
  };

  // Estimate pass: drop the banned hero from the no-ban threat pool without
  // re-simulating the remaining threats. Cheap enough to run for every hero.
  const rows = [];
  for (const hero of ctx.heroes) {
    if (blocked.has(hero.id)) continue;
    const nextBans = [...baseBans, hero.id];
    const filteredPool = baselinePool.filter((r) => r.heroId !== hero.id);

    if (filteredPool.length === 0) {
      rows.push(fullDenialRow(hero.id, false));
      continue;
    }
    if (scarceLaneHeroes.has(hero.id)) {
      const check = topEnemyReplies(bundle, stateWithBan(hero.id), 1, {
        lens: activeLens,
        rankTier: activeRankTier,
      });
      if (check.length === 0) {
        rows.push(fullDenialRow(hero.id, true));
        continue;
      }
    }

    const afterThreat = threatPoolScore(filteredPool, mSlots);
    const nextTop = filteredPool[0];
    const enemyAfterTop = { ...enemy, [nextTop.lane]: nextTop.heroId };
    let ourProbAfter;
    let resolvedAfterTop = enemyAfterTop;
    try {
      if (enemyFlex.length > 0) {
        const res = resolveEnemyFlex(bundle, our, enemyAfterTop, enemyFlex, nextBans, {
          lens: activeLens,
          rankTier: activeRankTier,
        });
        ourProbAfter = res.probability;
        resolvedAfterTop = res.enemyPicks;
      } else {
        ourProbAfter = valueForUs(bundle, our, enemyAfterTop, nextBans, {
          lens: activeLens,
          rankTier: activeRankTier,
        });
      }
    } catch (error) {
      if (isCompletionError(error)) {
        rows.push(fullDenialRow(hero.id, false));
        continue;
      }
      throw error;
    }

    const breakdown =
      nextTop.heroId === top0.heroId
        ? noBanBreakdown
        : leafTerms(bundle, our, resolvedAfterTop, nextBans, activeLens, activeRankTier);

    rows.push({
      heroId: hero.id,
      banValuePp: Math.max(0, (noBanThreat - afterThreat) * 100),
      ourProbabilityAfter: ourProbAfter,
      enemyProbabilityAfter: 1 - ourProbAfter,
      enemyThreatAfter: afterThreat,
      enemyBestReply: { heroId: nextTop.heroId, lane: nextTop.lane },
      breakdown,
      exact: false,
    });
  }

  const sortRows = () =>
    rows.sort(
      (a, b) =>
        b.banValuePp - a.banValuePp ||
        b.ourProbabilityAfter - a.ourProbabilityAfter ||
        heroName(ctx, a.heroId).localeCompare(heroName(ctx, b.heroId))
    );

  // Refine pass: re-score the leading rows exactly until the top `k` are all exact.
  // Each round converts at least one estimate, so this always terminates.
  const exactCount = Math.max(1, Math.floor(Number(k)) || 12);
  sortRows();
  for (;;) {
    let refined = false;
    for (let i = 0; i < Math.min(exactCount, rows.length); i += 1) {
      if (rows[i].exact) continue;
      rows[i] = exactRow(rows[i].heroId);
      refined = true;
    }
    if (!refined) break;
    sortRows();
  }
  return { available: true, baseline, rows };
}
