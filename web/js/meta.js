/**
 * Meta & pool table helpers: Hero row extraction, filtering and sorting.
 */

import { matchHeroes } from "./heroSearch.js";
import { bestLaneForHero, shapeSummary } from "./strategy.js";

export const META_SORT_KEYS = [
  "presence",
  "winRate",
  "pickRate",
  "banRate",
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
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function metaRowForHero(bundle, hero) {
  const pro = hero.pro && typeof hero.pro === "object" ? hero.pro : {};
  const proPicks = num(pro.picks, 0);
  const proPickRate = num(pro.pickRate, 0);
  const proBanRate = num(pro.banRate, 0);
  const proWinRate = proPicks > 0 ? nullableNum(pro.winRate) : null;
  const proPresence = nullableNum(pro.presence);
  const lane = bestLaneForHero(bundle, hero.id);
  const shape = lane ? shapeSummary(hero, lane) : {
    earlyShapePp: null,
    lateShapePp: null,
  };
  const pickRate = num(hero.pickRate, 0);
  const banRate = num(hero.banRate, 0);
  const traits = hero.traits && typeof hero.traits === "object" ? hero.traits : {};
  return {
    hero,
    presence: pickRate + banRate,
    winRate: num(hero.winRate, 0),
    pickRate,
    banRate,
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

export function metaRows(bundle) {
  return (bundle?.heroes ?? []).map((hero) => metaRowForHero(bundle, hero));
}

export function filterAndSortMetaHeroes(
  bundle,
  { search = "", lane = "all", role = "all", sortKey = "presence", sortDir = "desc" } = {}
) {
  const query = String(search ?? "").trim().toLowerCase();
  const key = META_SORT_KEYS.includes(sortKey) ? sortKey : "presence";
  const direction = sortDir === "asc" ? 1 : -1;
  const rows = metaRows(bundle).filter(({ hero }) => {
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
    if (aMissing && bMissing) return String(a.hero.name ?? "").localeCompare(String(b.hero.name ?? ""));
    if (aMissing) return 1;
    if (bMissing) return -1;
    const diff = (Number(aValue) - Number(bValue)) * direction;
    if (diff !== 0) return diff;
    return String(a.hero.name ?? "").localeCompare(String(b.hero.name ?? ""));
  });
  return rows.map((row) => row.hero);
}
