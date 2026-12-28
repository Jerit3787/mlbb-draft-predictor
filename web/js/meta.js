/**
 * Meta & pool table helpers: Hero row extraction, rank-tier stats, momentum,
 * movers, filtering and sorting.
 */

import { matchHeroes } from "./heroSearch.js";
import { bestLaneForHero, shapeSummary } from "./strategy.js";

export const MOMENTUM_WR_BADGE_PP = 0.75;
export const MOMENTUM_BAN_BADGE_PP = 3.0;

export const META_SORT_KEYS = [
  "presence",
  "winRate",
  "pickRate",
  "banRate",
  "wrDeltaPp",
  "banDeltaPp",
  "proWinRate",
  "proPickRate",
  "proBanRate",
  "proPresence",
  "ccSkills",
  "hardCcSkills",
  "earlyShapePp",
  "lateShapePp",
];

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nullableNum(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function heroRankStats(hero, rankTier = "mythic") {
  const tier = rankTier && hero?.rankStats && typeof hero.rankStats === "object"
    ? hero.rankStats[rankTier]
    : null;
  const src = tier && typeof tier === "object" ? tier : hero ?? {};
  return {
    winRate: num(src.winRate, num(hero?.winRate, 0)),
    pickRate: num(src.pickRate, num(hero?.pickRate, 0)),
    banRate: num(src.banRate, num(hero?.banRate, 0)),
  };
}

export function heroMomentum(hero, rankTier = "mythic") {
  const tier = rankTier && hero?.momentum && typeof hero.momentum === "object"
    ? hero.momentum[rankTier]
    : null;
  if (!tier || typeof tier !== "object") {
    return { wrDeltaPp: null, banDeltaPp: null, pickDeltaPp: null };
  }
  return {
    wrDeltaPp: nullableNum(tier.wrDeltaPp),
    banDeltaPp: nullableNum(tier.banDeltaPp),
    pickDeltaPp: nullableNum(tier.pickDeltaPp),
  };
}

export function metaRowForHero(bundle, hero, { rankTier = "mythic" } = {}) {
  const pro = hero.pro && typeof hero.pro === "object" ? hero.pro : {};
  const proPicks = num(pro.picks, 0);
  const proPickRate = num(pro.pickRate, 0);
  const proBanRate = num(pro.banRate, 0);
  const proWinRate = proPicks > 0 ? nullableNum(pro.winRate) : null;
  const proPresence = nullableNum(pro.presence);
  const lane = bestLaneForHero(bundle, hero.id, { rankTier });
  const shape = lane
    ? shapeSummary(hero, lane)
    : { earlyShapePp: null, lateShapePp: null };
  const stats = heroRankStats(hero, rankTier);
  const momentum = heroMomentum(hero, rankTier);
  const traits = hero.traits && typeof hero.traits === "object" ? hero.traits : {};
  return {
    hero,
    presence: stats.pickRate + stats.banRate,
    winRate: stats.winRate,
    pickRate: stats.pickRate,
    banRate: stats.banRate,
    wrDeltaPp: momentum.wrDeltaPp,
    banDeltaPp: momentum.banDeltaPp,
    pickDeltaPp: momentum.pickDeltaPp,
    proWinRate,
    proPickRate,
    proBanRate,
    proPresence: proPresence !== null ? proPresence : proPickRate + proBanRate,
    ccSkills: num(traits.ccSkills, 0),
    hardCcSkills: num(traits.hardCcSkills, 0),
    earlyShapePp: shape.earlyShapePp,
    lateShapePp: shape.lateShapePp,
  };
}

export function metaRows(bundle, { rankTier = "mythic" } = {}) {
  return (bundle?.heroes ?? []).map((hero) => metaRowForHero(bundle, hero, { rankTier }));
}

export function filterAndSortMetaHeroes(
  bundle,
  {
    search = "",
    lane = "all",
    role = "all",
    rankTier = "mythic",
    sortKey = "presence",
    sortDir = "desc",
  } = {}
) {
  const query = String(search ?? "").trim().toLowerCase();
  const key = META_SORT_KEYS.includes(sortKey) ? sortKey : "presence";
  const direction = sortDir === "asc" ? 1 : -1;
  const rows = metaRows(bundle, { rankTier }).filter(({ hero }) => {
    if (query && matchHeroes([hero], query).length === 0) return false;
    if (lane !== "all" && !(hero.lanes ?? []).includes(lane)) return false;
    if (role !== "all" && !(hero.roles ?? []).includes(role)) return false;
    return true;
  });
  rows.sort((a, b) => {
    const aValue = a[key];
    const bValue = b[key];
    const aMissing = aValue === null || aValue === undefined || !Number.isFinite(Number(aValue));
    const bMissing = bValue === null || bValue === undefined || !Number.isFinite(Number(bValue));
    if (aMissing && bMissing) {
      return String(a.hero.name ?? "").localeCompare(String(b.hero.name ?? ""));
    }
    if (aMissing) return 1;
    if (bMissing) return -1;
    const diff = (Number(aValue) - Number(bValue)) * direction;
    if (diff !== 0) return diff;
    return String(a.hero.name ?? "").localeCompare(String(b.hero.name ?? ""));
  });
  return rows.map((row) => row.hero);
}

export function metaMovers(bundle, rankTier = "mythic", limit = 3) {
  const cap = Math.max(1, Math.floor(Number(limit) || 3));
  const items = (bundle?.heroes ?? []).map((hero) => {
    const m = heroMomentum(hero, rankTier);
    return { hero, wrDeltaPp: m.wrDeltaPp, banDeltaPp: m.banDeltaPp };
  });
  const byName = (a, b) => String(a.hero.name ?? "").localeCompare(String(b.hero.name ?? ""));
  const risingWr = items
    .filter((item) => item.wrDeltaPp !== null && item.wrDeltaPp > 0)
    .sort((a, b) => b.wrDeltaPp - a.wrDeltaPp || byName(a, b))
    .slice(0, cap);
  const fallingWr = items
    .filter((item) => item.wrDeltaPp !== null && item.wrDeltaPp < 0)
    .sort((a, b) => a.wrDeltaPp - b.wrDeltaPp || byName(a, b))
    .slice(0, cap);
  const risingBan = items
    .filter((item) => item.banDeltaPp !== null && item.banDeltaPp > 0)
    .sort((a, b) => b.banDeltaPp - a.banDeltaPp || byName(a, b))
    .slice(0, cap);
  return { risingWr, fallingWr, risingBan };
}

/**
 * The table's columns. Wide screens show every group, narrow ones the chosen group.
 * `change` is the sort key of the weekly change shown under the rate.
 */
export const META_GROUPS = [
  {
    key: "ranked",
    label: "Ranked",
    columns: [
      { key: "winRate", label: "Win", change: "wrDeltaPp" },
      { key: "pickRate", label: "Picked" },
      { key: "banRate", label: "Banned", change: "banDeltaPp" },
    ],
  },
  {
    key: "pro",
    label: "Pro games",
    columns: [
      { key: "proWinRate", label: "Win" },
      { key: "proPickRate", label: "Picked" },
      { key: "proBanRate", label: "Banned" },
    ],
  },
  {
    key: "style",
    label: "Style",
    columns: [
      { key: "ccSkills", label: "CC skills" },
      { key: "hardCcSkills", label: "Hard CC" },
      { key: "earlyShapePp", label: "Early" },
      { key: "lateShapePp", label: "Late" },
    ],
  },
];

/** The column group that shows what the table is sorted by. */
export function groupForSort(sortKey) {
  const group = META_GROUPS.find(({ columns }) =>
    columns.some((column) => column.key === sortKey || column.change === sortKey)
  );
  return group?.key ?? (sortKey === "proPresence" ? "pro" : "ranked");
}
