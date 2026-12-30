/**
 * What the player's own logged games show: by hero, lane, side and enemy hero.
 * Few games mean a lot of luck, so a comment is given only for a gap luck rarely makes.
 */

import { heroRankStats } from "./meta.js";
import { MIN_GAMES_TO_JUDGE, myHeroId } from "./results.js";

const MIN_COMPARED = 10;
// How often a list may comment on a gap that is only luck.
const LUCK = 0.05;
const MIN_MEETINGS = 5;
// An enemy hero counts as if the player had also met it this often with an average result.
const AVERAGE_MEETINGS = 8;
const ENEMY_GAP = 0.05;
const ENEMY_LIMIT = 4;

/** The chance that luck alone gives a gap this many standard errors wide, either way. */
function luckOf(z) {
  // Abramowitz and Stegun 26.2.17, good to seven decimals.
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const series = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return 2 * series * Math.exp((-z * z) / 2) * 0.3989422804;
}

/**
 * "better", "worse" or null, against all the player's other games.
 * The more rows are compared, the more look special by luck, so each has to clear a higher bar.
 */
export function verdict(wins, games, allWins, allGames, compared = 1) {
  const otherGames = allGames - games;
  if (games < MIN_COMPARED || otherGames < MIN_COMPARED) return null;
  const pooled = allWins / allGames;
  const spread = Math.sqrt(pooled * (1 - pooled) * (1 / games + 1 / otherGames));
  if (spread === 0) return null;
  const z = (wins / games - (allWins - wins) / otherGames) / spread;
  if (luckOf(z) * Math.max(1, compared) >= LUCK) return null;
  return z > 0 ? "better" : "worse";
}

function tally(entries, keysOf) {
  const rows = new Map();
  for (const entry of entries) {
    for (const key of new Set(keysOf(entry))) {
      const row = rows.get(key) ?? { key, games: 0, wins: 0 };
      row.games += 1;
      if (entry.result === "won") row.wins += 1;
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}

export function analyseGames(results, bundle, { rankTier = "mythic" } = {}) {
  const entries = results?.entries ?? [];
  const heroById = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const total = (list) => ({ games: list.length, wins: list.filter(({ result }) => result === "won").length });
  const all = total(entries);
  const mine = entries.filter((entry) => myHeroId(entry) !== null);
  const known = total(mine);
  const judged = (rows, base) => {
    const compared = rows.filter(({ games }) => games >= MIN_COMPARED).length;
    return rows.map((row) => ({ ...row, verdict: verdict(row.wins, row.games, base.wins, base.games, compared) }));
  };
  const mostPlayed = (a, b) => b.games - a.games || b.wins - a.wins || String(a.key).localeCompare(String(b.key));

  const heroes = judged(tally(mine, (entry) => [myHeroId(entry)]), known)
    .filter(({ key }) => heroById.has(key))
    .sort(mostPlayed)
    .map((row) => {
      const hero = heroById.get(row.key);
      return { ...row, hero, everyone: heroRankStats(hero, rankTier).winRate };
    });
  const lanes = judged(tally(mine, (entry) => [entry.myLane]), known).sort(mostPlayed);
  const sides = judged(tally(entries, (entry) => [entry.ourSide === "red" ? "red" : "blue"]), all).sort(mostPlayed);

  const average = all.games > 0 ? all.wins / all.games : 0;
  const enough = all.games >= MIN_GAMES_TO_JUDGE;
  const enemyRows = enough ? tally(entries, ({ enemyPicks }) => Object.values(enemyPicks ?? {}).filter((id) => id != null).map(Number)) : [];
  const enemies = judged(enemyRows, all)
    .filter(({ key, games }) => games >= MIN_MEETINGS && heroById.has(key))
    .map((row) => ({
      ...row,
      hero: heroById.get(row.key),
      gap: (row.wins + AVERAGE_MEETINGS * average) / (row.games + AVERAGE_MEETINGS) - average,
    }));
  const enemyList = (sign) =>
    enemies
      .filter(({ gap }) => gap * sign >= ENEMY_GAP)
      .sort((a, b) => (b.gap - a.gap) * sign || mostPlayed(a, b))
      .slice(0, ENEMY_LIMIT);

  return {
    ...all,
    enough,
    missingHero: all.games - known.games,
    heroes,
    lanes,
    sides,
    hard: enemyList(-1),
    good: enemyList(1),
  };
}
