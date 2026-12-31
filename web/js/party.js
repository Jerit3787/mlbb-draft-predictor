/**
 * Suggestions for a party that drafts together: heroes for all of its open lanes at once.
 * Uses the same win chance as single picks; never changes it.
 */

import { isCompletionError, resolveEnemyFlex, topEnemyReplies } from "./engine.js";
import { MIN_MATCHUP_POINTS, STRONG_PRIOR } from "./matchups.js";
import { poolTier, POOL_BONUS_PP } from "./pool.js";
import { proReason } from "./wording.js";

export const PARTY_NAMES = { 1: "Solo", 2: "Duo", 3: "Trio", 5: "Squad" };

/** Combinations kept after each lane. More only costs time: the best ones stay the same. */
const KEEP = 120;
/** A strong hero would otherwise fill the whole list. */
const ROWS_PER_HERO = 3;

/**
 * What the pick list is for: "solo", "choose" (the party's lanes are not all chosen), "group"
 * (two or more of its lanes are open), "partner" (one is), or "others" (the party has picked).
 */
export function partyPlan(draft) {
  const { party = 1, partyLanes = [] } = draft;
  if (party === 1) return { kind: "solo", lanes: [] };
  if (partyLanes.length < party) return { kind: "choose", lanes: [] };
  const lanes = Object.keys(draft.ourPicks).filter((lane) => partyLanes.includes(lane) && draft.ourPicks[lane] === null);
  return { kind: lanes.length > 1 ? "group" : lanes.length === 1 ? "partner" : "others", lanes };
}

/** The first `count` rows, without using one hero more than `limits` allows in its lane. */
function varied(rows, count, limits) {
  const used = new Map();
  const kept = [];
  for (const row of rows) {
    const heroes = Object.entries(row.picks);
    if (heroes.some(([lane, id]) => (used.get(`${lane}${id}`) ?? 0) >= limits[lane])) continue;
    for (const [lane, id] of heroes) used.set(`${lane}${id}`, (used.get(`${lane}${id}`) ?? 0) + 1);
    kept.push(row);
    if (kept.length === count) break;
  }
  return kept;
}

/**
 * The best heroes for `lanes` together, as rows of { picks: { lane: heroId }, probability,
 * worstReply, poolTier }. `probability` is after the enemy's best answer, as for a single pick.
 * The hero pool counts only in your own lane, `draft.laneFocus`.
 */
export function recommendGroups(bundle, draft, lanes, { lens, rankTier, pool = null, count = 12 } = {}) {
  const { ourPicks, enemyPicks, enemyFlex = [], ourBans = [], enemyBans = [] } = draft;
  const bans = [...ourBans, ...enemyBans];
  const taken = new Set([...Object.values(ourPicks), ...Object.values(enemyPicks), ...enemyFlex, ...bans]);
  const mine = lanes.includes(draft.laneFocus) ? draft.laneFocus : null;
  const bonus = (picks) => (mine && draft.preferPool && POOL_BONUS_PP[lens === "pro" ? "pro" : "ranked"][poolTier(pool, picks[mine])]) || 0;
  const rank = (row) => row.probability * 100 + bonus(row.picks);
  const best = (rows) => rows.map((row) => [rank(row), row]).sort((a, b) => b[0] - a[0]).map(([, row]) => row);
  const candidates = Object.fromEntries(
    lanes.map((lane) => [
      lane,
      bundle.heroes.filter(
        ({ id, lanes: usual }) =>
          usual.includes(lane) && !taken.has(id) && (lane !== mine || !draft.poolOnly || poolTier(pool, id))
      ),
    ])
  );
  // A lane with few heroes to choose from, such as a small pool, has to repeat them.
  const limits = (rows, share) =>
    Object.fromEntries(lanes.map((lane) => [lane, Math.max(share, Math.ceil(rows / (candidates[lane].length || 1)))]));

  let rows = [{ picks: {} }];
  for (const lane of lanes) {
    const next = [];
    for (const { picks } of rows) {
      for (const { id } of candidates[lane]) {
        if (Object.values(picks).includes(id)) continue;
        const more = { ...picks, [lane]: id };
        try {
          const board = { ...ourPicks, ...more };
          const { probability } = resolveEnemyFlex(bundle, board, enemyPicks, enemyFlex, bans, { lens, rankTier });
          next.push({ picks: more, probability });
        } catch (error) {
          if (!isCompletionError(error)) throw error;
        }
      }
    }
    rows = varied(best(next), KEEP, limits(KEEP, KEEP / 4));
  }

  const answered = rows.map((row) => {
    const board = { ...draft, ourPicks: { ...ourPicks, ...row.picks } };
    const [reply] = topEnemyReplies(bundle, board, 1, { lens, rankTier });
    return {
      picks: row.picks,
      probability: reply ? 1 - reply.quickScore : row.probability,
      worstReply: reply ? { heroId: reply.heroId, lane: reply.lane } : null,
      poolTier: mine ? poolTier(pool, row.picks[mine]) : null,
    };
  });
  return varied(best(answered), count, limits(count, ROWS_PER_HERO));
}

/** Why these heroes fit together and against the enemy's picks so far. */
export function groupReason(bundle, draft, picks, { lens = "ranked", rankTier, tierLabel, nameOf = String } = {}) {
  const { model } = bundle;
  const index = new Map(model.heroIds.map((id, i) => [Number(id), i]));
  const members = Object.values(picks);
  const allies = Object.values(draft.ourPicks).filter((id) => id !== null);
  const enemies = [...Object.values(draft.enemyPicks), ...(draft.enemyFlex ?? [])].filter((id) => id !== null);
  const pairs = members.flatMap((a, i) => [...members.slice(i + 1), ...allies].map((b) => [a, b]));

  if (lens === "pro") {
    const heroes = new Map(bundle.heroes.map((hero) => [hero.id, hero]));
    const duos = pairs.flatMap(([a, b]) => {
      const record = heroes.get(a).proMatchups?.duos?.find((duo) => duo.heroId === b);
      return record ? [{ a, b, ...record }] : [];
    });
    const top = duos.sort((x, y) => y.liftPp - x.liftPp)[0];
    if (top) return `${nameOf(top.a)} + ${nameOf(top.b)} won ${Math.round(top.winRate * 100)}% of ${top.games} pro games together`;
    return members.slice(0, 2).map((id) => `${nameOf(id)}: ${proReason(heroes.get(id).pro).toLowerCase()}`).join(". ");
  }

  const strongest = (matrix, options, sign) => {
    const rated = options.map(([a, b]) => ({ a, b, points: sign * 100 * (matrix[index.get(a)]?.[index.get(b)] ?? 0) }));
    const top = rated.sort((x, y) => y.points - x.points)[0];
    return top?.points >= MIN_MATCHUP_POINTS ? top : null;
  };
  const facing = members.flatMap((a) => enemies.map((b) => [a, b]));
  const together = strongest(model.allyMatrix, pairs, 1);
  const goodInto = strongest(model.counterMatrix, facing, 1);
  const weakTo = strongest(model.counterMatrix, facing, -1);
  const apart = strongest(model.allyMatrix, pairs, -1);
  const priors = model.rankPriors?.[rankTier] ?? model.heroPrior;
  const strong = members.filter((id) => priors[index.get(id)] >= STRONG_PRIOR);
  const all = strong.length === members.length ? (members.length === 2 ? "both are" : "all are") : null;
  const who = all ?? (strong.length === 1 ? `${nameOf(strong[0])} is` : `${strong.length} of them are`);
  const pros = [
    together && `${nameOf(together.a)} + ${nameOf(together.b)} pair well`,
    goodInto && `${nameOf(goodInto.a)} is good into ${nameOf(goodInto.b)}`,
    strong.length > 0 && `${who} strong in ${tierLabel}`,
  ];
  const cons = [
    weakTo && `${nameOf(weakTo.a)} is weak to ${nameOf(weakTo.b)}`,
    apart && `${nameOf(apart.a)} + ${nameOf(apart.b)} pair badly`,
  ];
  const good = pros.filter(Boolean).slice(0, 2).join(", ");
  const bad = cons.filter(Boolean).slice(0, 1).join();
  const text = [good, bad].filter(Boolean).join(", but ") || "No single reason stands out";
  return text.charAt(0).toUpperCase() + text.slice(1);
}
