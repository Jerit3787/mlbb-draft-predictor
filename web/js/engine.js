/**
 * Draft engine: static lane scores, symmetric neutral completion and (added in Task 8)
 * bounded lookahead pick/ban recommendations.
 */

import { evaluateBoard, evaluateIndicesFast, getCompiledModel } from "./model.js";

export const LANES = ["roam", "jungle", "mid", "gold", "exp"];
export const META_PICK_SHRINK = 0.002;
export const LANE_FIT_CLAMP = 0.03;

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
    laneHeroLists,
    laneScoreLists,
    // Reusable scratch buffers for zero-allocation neutralCompleteIndices (single-threaded JS).
    scratchOurs: new Int32Array(lanes.length),
    scratchTheirs: new Int32Array(lanes.length),
    scratchUsed: new Uint8Array(heroCount),
  };
  contextCache.set(bundle, ctx);
  return ctx;
}

/**
 * Static lane score for neutral completion:
 *   heroPrior + clamp(laneWinRate - winRate, ±0.03) * reliability
 * Ineligible lane -> -Infinity.
 */
export function staticLaneScore(bundle, heroId, lane) {
  const ctx = compileBundle(bundle);
  const hero = ctx.heroById.get(Number(heroId));
  if (!hero || !hero.laneSet.has(lane)) return -Infinity;
  return hero.staticScores.get(lane);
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

function bestNomination(ctx, slots, used) {
  let best = null;
  const { lanes, laneIndex, heroesByLane } = ctx;
  for (const lane of lanes) {
    if (slots[lane] !== null) continue;
    for (const hero of heroesByLane.get(lane) ?? []) {
      if (used.has(hero.id)) continue;
      const nomination = { heroId: hero.id, lane, score: hero.staticScores.get(lane) };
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
export function neutralComplete(bundle, ourPicks, enemyPicks, bannedIds = []) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;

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
    const nomination = bestNomination(ctx, slots, used);
    if (nomination === null) throw new Error("Cannot complete draft");
    slots[nomination.lane] = nomination.heroId;
    used.add(nomination.heroId);
  }

  return { ours, theirs };
}

function completedProbability(bundle, ctx, completed, lens = null) {
  const teamA = ctx.lanes.map((lane) => completed.ours[lane]);
  const teamB = ctx.lanes.map((lane) => completed.theirs[lane]);
  return evaluateBoard(bundle, teamA, teamB, { detailed: false, lens }).probability;
}

function neutralCompleteIndices(ctx, firstPicks, secondPicks, bannedIds) {
  const { lanes, modelIndex, laneHeroLists, laneScoreLists, scratchOurs, scratchTheirs, scratchUsed } = ctx;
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
export function valueForUs(bundle, ourPicks, enemyPicks, bannedIds = [], { lens = null } = {}) {
  const ctx = compileBundle(bundle);
  if (ctx.lanes.length === 5 && ctx.heroCount > 0) {
    const first = neutralCompleteIndices(ctx, ourPicks, enemyPicks, bannedIds);
    if (first !== null) {
      const pFirst = evaluateIndicesFast(bundle, first.first, first.second, lens);
      const mirrored = neutralCompleteIndices(ctx, enemyPicks, ourPicks, bannedIds);
      const pMirroredFirstSide = evaluateIndicesFast(bundle, mirrored.first, mirrored.second, lens);
      return 0.5 * (pFirst + (1 - pMirroredFirstSide));
    }
  }
  const first = neutralComplete(bundle, ourPicks, enemyPicks, bannedIds);
  const pFirst = completedProbability(bundle, ctx, first, lens);

  const mirrored = neutralComplete(bundle, enemyPicks, ourPicks, bannedIds);
  const pMirroredFirstSide = completedProbability(bundle, ctx, mirrored, lens);

  return 0.5 * (pFirst + (1 - pMirroredFirstSide));
}

function banListOf(state) {
  return [...(state.ourBans ?? []), ...(state.enemyBans ?? [])]
    .map(Number)
    .filter(Number.isFinite);
}

function blockedSetOf(our, enemy, lanes, bans) {
  const blocked = new Set(bans);
  for (const lane of lanes) {
    if (our[lane] !== null) blocked.add(our[lane]);
    if (enemy[lane] !== null) blocked.add(enemy[lane]);
  }
  return blocked;
}

function heroName(ctx, heroId) {
  return ctx.heroById.get(heroId)?.hero?.name ?? "";
}

function isCompletionError(error) {
  return error instanceof Error && error.message === "Cannot complete draft";
}

function leafTerms(bundle, ourPicks, enemyPicks, bans, lens = null) {
  const ctx = compileBundle(bundle);
  const termsFor = (completed) => {
    const teamA = ctx.lanes.map((lane) => completed.ours[lane]);
    const teamB = ctx.lanes.map((lane) => completed.theirs[lane]);
    return evaluateBoard(bundle, teamA, teamB, { detailed: true, lens }).terms;
  };
  // Average component terms across both starting orders, from our perspective.
  const first = termsFor(neutralComplete(bundle, ourPicks, enemyPicks, bans));
  const mirrored = termsFor(neutralComplete(bundle, enemyPicks, ourPicks, bans));
  const averaged = {};
  for (const key of Object.keys(first)) {
    averaged[key] = 0.5 * (first[key] - mirrored[key]);
  }
  return averaged;
}

/**
 * Legal opponent pick actions ranked by their quick win probability after neutral
 * completion (1 - valueForUs(after the pick)). Ties: hero ID ascending, then lane order.
 */
export function topEnemyReplies(bundle, state, k = 12, { lens = null } = {}) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const bans = banListOf(state);
  const blocked = blockedSetOf(our, enemy, lanes, bans);
  const activeLens = lens ?? state?.modelLens ?? null;
  const limit = Math.max(0, Math.floor(Number(k)));
  if (limit === 0) return [];

  // Only the top static heroes per open lane are scored for the shortlist. The cap is
  // at least `limit` so a sufficiently large k still sees every legal action; with the
  // default k=12 this keeps the opponent lookahead bounded (<= 12 heroes per open lane,
  // then the best k replies kept).
  const perLaneCap = Math.max(limit, 12);
  const actions = [];
  for (const lane of lanes) {
    if (enemy[lane] !== null) continue;
    let taken = 0;
    for (const hero of ctx.heroesByLane.get(lane) ?? []) {
      if (blocked.has(hero.id)) continue;
      if (taken >= perLaneCap) break;
      taken += 1;
      const enemyAfter = { ...enemy, [lane]: hero.id };
      let quickScore;
      try {
        quickScore = 1 - valueForUs(bundle, our, enemyAfter, bans, { lens: activeLens });
      } catch (error) {
        // In a degenerate hero pool an action can make the remaining draft
        // unfillable; such an action is not a legal reply (e.g. banning the last
        // hero eligible for an open enemy lane).
        if (isCompletionError(error)) continue;
        throw error;
      }
      actions.push({ heroId: hero.id, lane, quickScore });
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
export function recommendPicks(bundle, state, { k = 12, laneFocus = "all", lens = null } = {}) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const bans = banListOf(state);
  const blocked = blockedSetOf(our, enemy, lanes, bans);
  const activeLens = lens ?? state?.modelLens ?? null;
  const baseline = valueForUs(bundle, our, enemy, bans, { lens: activeLens });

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
        ourBans: state.ourBans ?? [],
        enemyBans: state.enemyBans ?? [],
      };
      try {
        const replies = topEnemyReplies(bundle, stateAfter, k, { lens: activeLens });
        const preReplyProbability = valueForUs(bundle, ourAfter, enemy, bans, { lens: activeLens });

        let probability = preReplyProbability;
        let worstReply = null;
        let leafEnemy = enemy;
        if (replies.length > 0) {
          // quickScore is exactly 1 - valueForUs(after the reply), and replies are
          // sorted by quickScore descending, so the first reply is the worst for us.
          const top = replies[0];
          probability = 1 - top.quickScore;
          worstReply = { heroId: top.heroId, lane: top.lane };
          leafEnemy = { ...enemy, [top.lane]: top.heroId };
        }

        const row = {
          heroId: hero.id,
          lane,
          probability,
          preReplyProbability,
          swingPp: (probability - baseline) * 100,
          worstReply,
          breakdown: leafTerms(bundle, ourAfter, leafEnemy, bans, activeLens),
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

function enemyBestFor(ctx, bundle, our, enemy, ourBans, enemyBans, bans, k, lens = null) {
  const replies = topEnemyReplies(
    bundle,
    { ourPicks: our, enemyPicks: enemy, ourBans, enemyBans },
    k,
    { lens }
  );
  if (replies.length === 0) return null;
  const top = replies[0];
  const ourProbability = 1 - top.quickScore;
  const enemyProbability = 1 - ourProbability;
  const enemyAfter = { ...enemy, [top.lane]: top.heroId };
  return {
    ourProbability,
    enemyProbability,
    enemyReply: { heroId: top.heroId, lane: top.lane },
    breakdown: leafTerms(bundle, our, enemyAfter, bans, lens),
  };
}

/**
 * Ban recommendations for our side while we still have an open ban slot.
 * Each candidate ban is valued by how much it reduces the opponent's best achievable
 * pick value (their best reply over the top-k shortlist, then neutral completion).
 */
export function recommendBans(bundle, state, { k = 12, lens = null } = {}) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const ourBans = (state.ourBans ?? []).map(Number).filter(Number.isFinite);
  const enemyBans = (state.enemyBans ?? []).map(Number).filter(Number.isFinite);
  const activeLens = lens ?? state?.modelLens ?? null;

  if (ourBans.length >= 5) {
    return { available: false, reason: "Your five ban slots are full.", rows: [] };
  }
  if (lanes.every((lane) => enemy[lane] !== null)) {
    return { available: false, reason: "Enemy team is full — nothing left to deny.", rows: [] };
  }

  const baseBans = [...ourBans, ...enemyBans];
  const blocked = blockedSetOf(our, enemy, lanes, baseBans);
  const noBan = enemyBestFor(ctx, bundle, our, enemy, ourBans, enemyBans, baseBans, k, activeLens);
  if (noBan === null) {
    return { available: false, reason: "No legal enemy pick is available to deny.", rows: [] };
  }

  const baseline = {
    ourProbability: noBan.ourProbability,
    enemyBestReply: noBan.enemyReply,
    enemyProbability: noBan.enemyProbability,
  };

  const rows = [];
  for (const hero of ctx.heroes) {
    if (blocked.has(hero.id)) continue;
    const nextOurBans = [...ourBans, hero.id];
    const nextBans = [...baseBans, hero.id];
    const after = enemyBestFor(
      ctx,
      bundle,
      our,
      enemy,
      nextOurBans,
      enemyBans,
      nextBans,
      k,
      activeLens
    );

    if (after === null) {
      rows.push({
        heroId: hero.id,
        banValuePp: noBan.enemyProbability * 100,
        ourProbabilityAfter: 1,
        enemyProbabilityAfter: 0,
        enemyBestReply: null,
        // The post-ban board cannot be completed (no legal reply exists), so reuse the
        // pre-ban leaf breakdown rather than attempting an impossible completion.
        breakdown: noBan.breakdown,
      });
      continue;
    }

    rows.push({
      heroId: hero.id,
      banValuePp: (noBan.enemyProbability - after.enemyProbability) * 100,
      ourProbabilityAfter: after.ourProbability,
      // Recompute from ourProbabilityAfter so the pair sums to exactly 1 in floating point.
      enemyProbabilityAfter: 1 - after.ourProbability,
      enemyBestReply: after.enemyReply,
      breakdown: after.breakdown,
    });
  }

  rows.sort(
    (a, b) =>
      b.banValuePp - a.banValuePp ||
      b.ourProbabilityAfter - a.ourProbabilityAfter ||
      heroName(ctx, a.heroId).localeCompare(heroName(ctx, b.heroId))
  );
  return { available: true, baseline, rows };
}
