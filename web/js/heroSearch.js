/**
 * Fuzzy hero matching shared by quick entry, the lane picker and Meta search.
 * Pure and deterministic: a hero's best tier wins, ties sort by name.
 */

import { HERO_ALIASES } from "./aliases.js";

export const MATCH_SCORES = {
  exact: 100,
  prefix: 80,
  word: 60,
  substring: 40,
  subsequence: 20,
  typo: 10,
};

export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Optimal-string-alignment distance (adjacent transpositions count as one edit). */
export function damerauLevenshtein(a, b) {
  const s = String(a ?? "");
  const t = String(b ?? "");
  const rows = s.length + 1;
  const cols = t.length + 1;
  const d = Array.from({ length: rows }, (_, i) => {
    const row = new Array(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j += 1) d[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        best = Math.min(best, d[i - 2][j - 2] + 1);
      }
      d[i][j] = best;
    }
  }
  return d[rows - 1][cols - 1];
}

function heroKeys(hero, aliases) {
  const rawName = String(hero?.name ?? "");
  const name = normalize(rawName);
  const words = rawName
    .split(/[\s\-.]+/)
    .map(normalize)
    .filter(Boolean);
  const initials = words.length > 1 ? words.map((word) => word[0]).join("") : null;
  const heroAliases = (aliases?.[rawName] ?? []).map(normalize).filter(Boolean);
  return { name, words, initials, aliases: heroAliases };
}

function isSubsequence(query, text) {
  let i = 0;
  for (const ch of text) {
    if (ch === query[i]) i += 1;
    if (i === query.length) return true;
  }
  return i === query.length;
}

function bestTier(keys, q, allowLoose) {
  const { name, words, initials, aliases } = keys;
  if (!name) return null;
  if (q === name || aliases.includes(q)) return "exact";
  if (name.startsWith(q) || aliases.some((alias) => alias.startsWith(q))) return "prefix";
  if ((words.length > 1 && words.some((word) => word.startsWith(q))) || q === initials) {
    return "word";
  }
  if (name.includes(q)) return "substring";
  if (!allowLoose) return null;
  if (q.length >= 3 && q[0] === name[0] && isSubsequence(q, name)) return "subsequence";
  if (q.length >= 4) {
    const maxDistance = q.length <= 6 ? 1 : 2;
    const distance = Math.min(
      damerauLevenshtein(q, name),
      damerauLevenshtein(q, name.slice(0, q.length))
    );
    if (distance <= maxDistance) return "typo";
  }
  return null;
}

export function matchHeroes(
  heroes,
  query,
  { limit = Infinity, allowLoose = true, aliases = HERO_ALIASES } = {}
) {
  const q = normalize(query);
  if (!q) return [];
  const matches = [];
  for (const hero of heroes ?? []) {
    const how = bestTier(heroKeys(hero, aliases), q, allowLoose);
    if (how) matches.push({ hero, score: MATCH_SCORES[how], how });
  }
  matches.sort(
    (a, b) => b.score - a.score || String(a.hero.name).localeCompare(String(b.hero.name))
  );
  return Number.isFinite(limit) ? matches.slice(0, Math.max(0, limit)) : matches;
}

/**
 * Lane picker order. Without a query: heroes usually played in the lane first, then A-Z.
 * With a query: only matching heroes, best match first, then usual lane, then A-Z.
 */
export function orderPickerHeroes(heroes, query, isOffLane = () => false) {
  const offLane = (hero) => (isOffLane(hero) ? 1 : 0);
  const byLaneThenName = (a, b) =>
    offLane(a) - offLane(b) || String(a.name).localeCompare(String(b.name));
  if (!normalize(query)) return [...(heroes ?? [])].sort(byLaneThenName);
  return matchHeroes(heroes, query)
    .sort((a, b) => b.score - a.score || byLaneThenName(a.hero, b.hero))
    .map((match) => match.hero);
}
