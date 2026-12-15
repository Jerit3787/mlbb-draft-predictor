/**
 * Draft engine: static lane scores, symmetric neutral completion and (added in Task 8)
 * bounded lookahead pick/ban recommendations.
 */

import { evaluateBoard } from "./model.js";

export const LANES = ["roam", "jungle", "mid", "gold", "exp"];
export const META_PICK_SHRINK = 0.02;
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
    const compiled = { id, hero, eligibleLanes, laneSet, staticScores };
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
  for (const lane of lanes) {
    heroesByLane
      .get(lane)
      .sort(
        (a, b) =>
          b.staticScores.get(lane) - a.staticScores.get(lane) || a.id - b.id
      );
  }

  const ctx = {
    bundle,
    lanes,
    laneIndex,
    heroes: compiledHeroes,
    heroById,
    heroesByLane,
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

function sortedHeroIdList(slots, lanes) {
  return lanes
    .map((lane) => slots[lane])
    .filter((id) => id !== null)
    .sort((a, b) => a - b);
}

function compareIdLists(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * Deterministically fill all empty pick slots for both sides.
 * Inputs are lane -> heroId maps (or null); bannedIds is any iterable of hero IDs.
 * Sides are only distinguished by their contents, making the rule symmetric.
 */
export function neutralComplete(bundle, ourPicks, enemyPicks, bannedIds = []) {
  const ctx = compileBundle(bundle);
  const { lanes, laneIndex } = ctx;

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

  while (hasOpenSlot(ours, lanes) || hasOpenSlot(theirs, lanes)) {
    const nomA = bestNomination(ctx, ours, used);
    const nomB = bestNomination(ctx, theirs, used);
    if (nomA === null && nomB === null) break;
    if (nomA === null && hasOpenSlot(ours, lanes)) throw new Error("Cannot complete draft");
    if (nomB === null && hasOpenSlot(theirs, lanes)) throw new Error("Cannot complete draft");

    let chosenSide;
    let chosenNom;
    if (nomA !== null && nomB !== null && nomA.heroId === nomB.heroId) {
      const cmp = compareIdLists(sortedHeroIdList(ours, lanes), sortedHeroIdList(theirs, lanes));
      if (cmp <= 0) {
        chosenSide = "ours";
        chosenNom = nomA;
      } else {
        chosenSide = "theirs";
        chosenNom = nomB;
      }
    } else if (nomB === null || (nomA !== null && nominationBeats(nomA, nomB, laneIndex))) {
      chosenSide = "ours";
      chosenNom = nomA;
    } else {
      chosenSide = "theirs";
      chosenNom = nomB;
    }

    if (chosenNom === null) throw new Error("Cannot complete draft");
    if (chosenSide === "ours") ours[chosenNom.lane] = chosenNom.heroId;
    else theirs[chosenNom.lane] = chosenNom.heroId;
    used.add(chosenNom.heroId);
  }

  return { ours, theirs };
}

/**
 * Our model win probability after neutrally completing the current partial draft.
 *
 * The deterministic completion fills contested slots in favour of whichever side is
 * passed first. To keep the *value* of a state exactly side-neutral (e.g. an empty
 * board is worth 50%), we complete once with us first and once with the enemy first,
 * then average our probability across the two mirrored completions. For any
 * non-symmetric state the two completions mirror each other and the average equals
 * the single-completion value.
 */
export function valueForUs(bundle, ourPicks, enemyPicks, bannedIds = []) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;

  // With no picks for either side the state is identical to its mirror, so the
  // side-neutral value is exactly 50%.
  let ourHasPick = false;
  let enemyHasPick = false;
  for (const lane of lanes) {
    if (toHeroId(ourPicks?.[lane]) !== null) ourHasPick = true;
    if (toHeroId(enemyPicks?.[lane]) !== null) enemyHasPick = true;
  }
  if (!ourHasPick && !enemyHasPick) return 0.5;

  // Once either side owns a pick, the sides' hero-id lists differ, so every later
  // conflict is resolved by content. Completing with the sides swapped therefore
  // yields the mirrored board, whose value is exactly 1 - the first completion's
  // value; the mirrored average equals this single completion.
  const completed = neutralComplete(bundle, ourPicks, enemyPicks, bannedIds);
  const teamA = lanes.map((lane) => completed.ours[lane]);
  const teamB = lanes.map((lane) => completed.theirs[lane]);
  return evaluateBoard(bundle, teamA, teamB, { detailed: false }).probability;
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

function leafTerms(bundle, ourPicks, enemyPicks, bans) {
  const ctx = compileBundle(bundle);
  const completed = neutralComplete(bundle, ourPicks, enemyPicks, bans);
  const teamA = ctx.lanes.map((lane) => completed.ours[lane]);
  const teamB = ctx.lanes.map((lane) => completed.theirs[lane]);
  return evaluateBoard(bundle, teamA, teamB, { detailed: true }).terms;
}

/**
 * Legal opponent pick actions ranked by their quick win probability after neutral
 * completion (1 - valueForUs(after the pick)). Ties: hero ID ascending, then lane order.
 */
export function topEnemyReplies(bundle, state, k = 12) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const bans = banListOf(state);
  const blocked = blockedSetOf(our, enemy, lanes, bans);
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
      const quickScore = 1 - valueForUs(bundle, our, enemyAfter, bans);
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
export function recommendPicks(bundle, state, { k = 12, laneFocus = "all" } = {}) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const bans = banListOf(state);
  const blocked = blockedSetOf(our, enemy, lanes, bans);
  const baseline = valueForUs(bundle, our, enemy, bans);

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
      const replies = topEnemyReplies(bundle, stateAfter, k);
      const preReplyProbability = valueForUs(bundle, ourAfter, enemy, bans);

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
        breakdown: leafTerms(bundle, ourAfter, leafEnemy, bans),
      };
      const existing = bestByHero.get(hero.id);
      if (!existing || rowBeats(row, existing, ctx.laneIndex)) {
        bestByHero.set(hero.id, row);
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

function enemyBestFor(ctx, bundle, our, enemy, ourBans, enemyBans, bans, k) {
  const replies = topEnemyReplies(
    bundle,
    { ourPicks: our, enemyPicks: enemy, ourBans, enemyBans },
    k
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
    breakdown: leafTerms(bundle, our, enemyAfter, bans),
  };
}

/**
 * Ban recommendations for our side while we still have an open ban slot.
 * Each candidate ban is valued by how much it reduces the opponent's best achievable
 * pick value (their best reply over the top-k shortlist, then neutral completion).
 */
export function recommendBans(bundle, state, { k = 12 } = {}) {
  const ctx = compileBundle(bundle);
  const { lanes } = ctx;
  const our = normalizePicks(state.ourPicks, lanes);
  const enemy = normalizePicks(state.enemyPicks, lanes);
  const ourBans = (state.ourBans ?? []).map(Number).filter(Number.isFinite);
  const enemyBans = (state.enemyBans ?? []).map(Number).filter(Number.isFinite);

  if (ourBans.length >= 5) {
    return { available: false, reason: "Your five ban slots are full.", rows: [] };
  }
  if (lanes.every((lane) => enemy[lane] !== null)) {
    return { available: false, reason: "Enemy team is full — nothing left to deny.", rows: [] };
  }

  const baseBans = [...ourBans, ...enemyBans];
  const blocked = blockedSetOf(our, enemy, lanes, baseBans);
  const noBan = enemyBestFor(ctx, bundle, our, enemy, ourBans, enemyBans, baseBans, k);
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
    const after = enemyBestFor(ctx, bundle, our, enemy, nextOurBans, enemyBans, nextBans, k);

    if (after === null) {
      rows.push({
        heroId: hero.id,
        banValuePp: noBan.enemyProbability * 100,
        ourProbabilityAfter: 1,
        enemyProbabilityAfter: 0,
        enemyBestReply: null,
        breakdown: leafTerms(bundle, our, enemy, nextBans),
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
