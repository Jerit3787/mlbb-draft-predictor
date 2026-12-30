/**
 * "What stands out": who to ban, pick and practise, read from the rates of the chosen rank.
 * It explains the numbers only. The win chance and the suggestions do not use it.
 */

import { heroMomentum, heroRankStats } from "./meta.js";
import { openChange, shortDay } from "./patches.js";
import { poolTier } from "./pool.js";

const LIMIT = 4;
const LEARN_LIMIT = 3;
// Rone gives no game counts, so a small pick share stands for too few games to trust.
const MIN_PICK_RATE = 0.003;
const SKIP_BAN = { banRate: 0.15, winRate: 0.49 };
const OPEN = { banRate: 0.05, winRate: 0.52 };
const TREND = { points: 3, step: 0.3, total: 2 };
const RANK_GAP_PP = 3;
const POOL_WEEK_PP = 1.5;

const percent = (rate, digits = 1) => `${(rate * 100).toFixed(digits)}%`;
const smallPercent = (rate) => percent(rate, rate < 0.1 ? 1 : 0);

/** A hero's win rate by week in one rank, oldest first, or null with fewer than two weeks. */
export function weeklyTrend(bundle, hero, rankTier) {
  const dates = bundle?.meta?.rankMeta?.trendDates ?? [];
  const values = hero?.trend?.[rankTier] ?? [];
  const points = dates.map((date, idx) => ({ date, win: values[idx] })).filter(({ win }) => Number.isFinite(win));
  return points.length >= 2 ? points : null;
}

/** The last three weekly points, or null when one is missing, since a gap could hide a turn. */
function recentWeeks(bundle, hero, rankTier) {
  const dates = (bundle?.meta?.rankMeta?.trendDates ?? []).slice(-TREND.points);
  const points = (weeklyTrend(bundle, hero, rankTier) ?? []).filter(({ date }) => dates.includes(date));
  return points.length === TREND.points ? points : null;
}

/** 1 for a steady rise, -1 for a steady fall, 0 for anything else. */
function direction(bundle, hero, rankTier) {
  const recent = recentWeeks(bundle, hero, rankTier);
  if (!recent) return 0;
  const total = recent[recent.length - 1].win - recent[0].win;
  const sign = Math.sign(total);
  const steady = recent.slice(1).every(({ win }, idx) => (win - recent[idx].win) * sign >= TREND.step - 1e-9);
  return steady && Math.abs(total) >= TREND.total - 1e-9 ? sign : 0;
}

function trendText(bundle, hero, rankTier) {
  const recent = recentWeeks(bundle, hero, rankTier);
  const last = recent[recent.length - 1];
  return `${recent[0].win.toFixed(1)}% to ${last.win.toFixed(1)}% since ${shortDay(recent[0].date)}`;
}

function trendSize(bundle, hero, rankTier) {
  const recent = recentWeeks(bundle, hero, rankTier);
  return Math.abs(recent[recent.length - 1].win - recent[0].win);
}

export function standouts(bundle, { rankTier = "mythic", lane = "all", role = "all", pool = null } = {}) {
  const tiers = bundle?.meta?.rankMeta?.tiers ?? [];
  const all = (bundle?.heroes ?? []).map((hero) => {
    const stats = heroRankStats(hero, rankTier);
    const others = tiers.filter((tier) => tier !== rankTier).map((tier) => heroRankStats(hero, tier).winRate);
    const elsewhere = others.length > 0 ? others.reduce((sum, rate) => sum + rate, 0) / others.length : stats.winRate;
    const trusted = stats.pickRate >= MIN_PICK_RATE;
    return {
      hero,
      ...stats,
      elsewhere,
      gapPp: (stats.winRate - elsewhere) * 100,
      trusted,
      trend: trusted ? direction(bundle, hero, rankTier) : 0,
    };
  });
  const isOpen = (row) => row.trusted && row.winRate >= OPEN.winRate && row.banRate <= OPEN.banRate;

  /** Adds a change the rates do not fully include, as it can explain or undo what they say. */
  const line = (row, text) => {
    const change = openChange(bundle, row.hero.id, "ranked");
    return { hero: row.hero, text: change ? `${text}. ${change.text}` : text };
  };
  const shown = all.filter(
    ({ hero }) =>
      (lane === "all" || (hero.lanes ?? []).includes(lane)) && (role === "all" || (hero.roles ?? []).includes(role))
  );
  const group = (test, size, text) => {
    const rows = shown
      .filter(test)
      .sort((a, b) => size(b) - size(a) || String(a.hero.name).localeCompare(String(b.hero.name)));
    return { items: rows.slice(0, LIMIT).map((row) => line(row, text(row))), total: rows.length };
  };
  const moved = (row) => trendSize(bundle, row.hero, rankTier);
  const movedText = (row) => trendText(bundle, row.hero, rankTier);

  const mine = all.filter(({ hero }) => poolTier(pool, hero.id) !== null);
  const changed = mine
    .map((row) => {
      if (row.trend !== 0) return line(row, `${row.trend > 0 ? "Rising" : "Falling"}, ${movedText(row)}`);
      const week = heroMomentum(row.hero, rankTier).wrDeltaPp;
      if (row.trusted && week !== null && Math.abs(week) >= POOL_WEEK_PP) {
        const before = bundle?.meta?.rankMeta?.momentumBasis?.previousDate;
        const by = `${week > 0 ? "Up" : "Down"} ${Math.abs(week).toFixed(1)} points ${before ? `since ${shortDay(before)}` : "against the last 30 days"}`;
        return line(row, `${by}, wins ${percent(row.winRate)}`);
      }
      return openChange(bundle, row.hero.id, "ranked") ? line(row, `Wins ${percent(row.winRate)}`) : null;
    })
    .filter(Boolean);
  const mains = mine.filter(({ hero }) => poolTier(pool, hero.id) === "main");
  const myLanes = new Set((mains.length > 0 ? mains : mine).flatMap(({ hero }) => hero.lanes ?? []));
  const learn = all
    .filter((row) => poolTier(pool, row.hero.id) === null && isOpen(row) && row.trend >= 0)
    .filter(({ hero }) => (hero.lanes ?? []).some((name) => myLanes.has(name)))
    .sort((a, b) => b.winRate - a.winRate)
    .slice(0, LEARN_LIMIT)
    .map((row) => line(row, `Wins ${percent(row.winRate)}, banned in ${smallPercent(row.banRate)} of games`));

  return {
    hasTrends: (bundle?.meta?.rankMeta?.trendDates?.length ?? 0) >= TREND.points,
    skipBans: group(
      (row) => row.banRate >= SKIP_BAN.banRate && row.winRate <= SKIP_BAN.winRate,
      (row) => row.banRate,
      (row) => `Banned in ${smallPercent(row.banRate)} of games, wins ${percent(row.winRate)}`
    ),
    open: group(
      isOpen,
      (row) => row.winRate,
      (row) => `Wins ${percent(row.winRate)}, banned in ${smallPercent(row.banRate)} of games`
    ),
    rising: group((row) => row.trend > 0, moved, movedText),
    falling: group((row) => row.trend < 0, moved, movedText),
    rank: group(
      (row) => row.trusted && Math.abs(row.gapPp) >= RANK_GAP_PP,
      (row) => Math.abs(row.gapPp),
      (row) => `${percent(row.winRate)} here, ${percent(row.elsewhere)} in other ranks`
    ),
    pool: { size: mine.length, changed, learn },
  };
}
