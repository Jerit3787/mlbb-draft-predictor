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
      const score = hero.staticScores.get(lane);
      if (best === null) {
        best = { heroId: hero.id, lane, score };
        continue;
      }
      if (score > best.score) {
        best = { heroId: hero.id, lane, score };
      } else if (score === best.score) {
        if (hero.id < best.heroId) {
          best = { heroId: hero.id, lane, score };
        } else if (hero.id === best.heroId && laneIndex.get(lane) < laneIndex.get(best.lane)) {
          best = { heroId: hero.id, lane, score };
        }
      }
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
  const teamIds = (completed) => ({
    a: ctx.lanes.map((lane) => completed.ours[lane]),
    b: ctx.lanes.map((lane) => completed.theirs[lane]),
  });

  const first = neutralComplete(bundle, ourPicks, enemyPicks, bannedIds);
  const ids1 = teamIds(first);
  const p1 = evaluateBoard(bundle, ids1.a, ids1.b, { detailed: false }).probability;

  const mirrored = neutralComplete(bundle, enemyPicks, ourPicks, bannedIds);
  const ids2 = teamIds(mirrored);
  const p2FirstSide = evaluateBoard(bundle, ids2.a, ids2.b, { detailed: false }).probability;

  return 0.5 * (p1 + (1 - p2FirstSide));
}
