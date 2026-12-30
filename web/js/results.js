/**
 * Logged game results: one entry per finished board, kept in this browser, used to
 * check how often the app's WIN/LOSE call matched what actually happened.
 */

export const RESULTS_STORAGE_KEY = "mlbb-draft-assistant:results:v1";
export const MAX_RESULTS = 500;
export const MIN_GAMES_TO_JUDGE = 20;
export const ESTIMATE_BANDS = [
  { key: "lt45", label: "< 45%", min: -Infinity, max: 0.45 },
  { key: "45to50", label: "45–50%", min: 0.45, max: 0.5 },
  { key: "50to55", label: "50–55%", min: 0.5, max: 0.55 },
  { key: "gte55", label: "≥ 55%", min: 0.55, max: Infinity },
];

const RESULT_VALUES = new Set(["won", "lost"]);

export function createEmptyResults() {
  return { version: 1, entries: [] };
}

function pickValues(picks) {
  return Object.keys(picks ?? {}).map((lane) => {
    const value = picks[lane];
    return value === null || value === undefined ? null : Number(value);
  });
}

function sortedIds(ids) {
  return (ids ?? []).map(Number).sort((a, b) => a - b);
}

export function boardSignature(draft) {
  return JSON.stringify([
    draft?.ourSide ?? "blue",
    pickValues(draft?.ourPicks),
    pickValues(draft?.enemyPicks),
    sortedIds(draft?.ourBans),
    sortedIds(draft?.enemyBans),
  ]);
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function validProbability(value) {
  const p = Number(value);
  return value === null || value === undefined || !Number.isFinite(p) ? null : p;
}

function laneOf(game, lane) {
  const heroId = game?.ourPicks?.[lane];
  return heroId === null || heroId === undefined ? null : lane;
}

/** The hero the player had in a logged game, or null when they have not said. */
export function myHeroId(entry) {
  return laneOf(entry, entry?.myLane) === null ? null : Number(entry.ourPicks[entry.myLane]);
}

export function setMyLane(results, id, lane) {
  const entries = (results?.entries ?? []).map((entry) =>
    entry.id === id ? { ...entry, myLane: laneOf(entry, lane) } : entry
  );
  return { version: 1, entries };
}

export function logResult(results, draft, { result, probability, lens, rankTier, myLane, now, id } = {}) {
  if (!RESULT_VALUES.has(result)) throw new Error(`Unknown result: ${result}`);
  const entries = [...(results?.entries ?? [])];
  const signature = boardSignature(draft);
  const at = now ?? new Date().toISOString();
  // Any earlier game with this exact board is this game, perhaps logged on another device.
  const index = entries.findLastIndex((entry) => entry.signature === signature);
  if (index >= 0) {
    const [last] = entries.splice(index, 1);
    // A corrected game keeps its date and stays without an estimate, which was for another draft.
    if (last.edited) return { version: 1, entries: byDate([...entries, { ...last, result }]) };
    const effectiveLens = lens ?? last.lens ?? null;
    const storedRankTier = effectiveLens === "pro" ? null : rankTier ?? last.rankTier ?? null;
    entries.push({
      ...last,
      at,
      result,
      lens: effectiveLens,
      rankTier: storedRankTier,
      myLane: last.myLane ?? laneOf(last, myLane),
      probability: validProbability(probability),
    });
    return { version: 1, entries };
  }
  const storedRankTier = lens === "pro" ? null : rankTier ?? null;
  entries.push({
    id: id ?? newId(),
    at,
    signature,
    ourSide: draft?.ourSide ?? "blue",
    lens: lens ?? null,
    rankTier: storedRankTier,
    ourPicks: { ...(draft?.ourPicks ?? {}) },
    enemyPicks: { ...(draft?.enemyPicks ?? {}) },
    ourBans: [...(draft?.ourBans ?? [])],
    enemyBans: [...(draft?.enemyBans ?? [])],
    // Which of our five picks the player had, or null when they have not said.
    myLane: laneOf(draft, myLane),
    probability: validProbability(probability),
    result,
  });
  return { version: 1, entries: entries.slice(-MAX_RESULTS) };
}

export function latestEntryFor(results, draft) {
  const signature = boardSignature(draft);
  return (results?.entries ?? []).findLast((entry) => entry.signature === signature) ?? null;
}

const byDate = (entries) => entries.sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));

/**
 * Corrects a logged game. `fields` has result, at, ourSide, ourPicks, enemyPicks, ourBans, enemyBans
 * and myLane. Throws an error to show the user when the game would not be possible.
 */
export function editResult(results, id, fields, nameOf = String) {
  const old = (results?.entries ?? []).find((entry) => entry.id === id);
  if (!old) throw new Error("This game was deleted.");
  if (!RESULT_VALUES.has(fields.result)) throw new Error("Choose Won or Lost.");
  if (Number.isNaN(new Date(fields.at || NaN).getTime())) throw new Error("Choose a date and time.");
  const picks = [...Object.values(fields.ourPicks), ...Object.values(fields.enemyPicks)];
  if (picks.some((hero) => hero === null)) throw new Error("Choose a hero for every lane.");
  // Both teams may ban the same hero, but a banned hero cannot be played.
  for (const group of [[...picks, ...fields.ourBans], [...picks, ...fields.enemyBans]]) {
    const twice = group.find((hero, index) => group.indexOf(hero) !== index);
    if (twice !== undefined) throw new Error(`${nameOf(twice)} is in this game twice.`);
  }
  const next = { ...old, ...fields, at: new Date(fields.at).toISOString(), myLane: laneOf(fields, fields.myLane) };
  const draftOf = (entry) =>
    JSON.stringify([entry.ourSide, ...Object.keys(fields.ourPicks).map((lane) => [entry.ourPicks[lane], entry.enemyPicks[lane]])]);
  // The estimate was for the draft as it was logged.
  if (draftOf(next) !== draftOf(old)) Object.assign(next, { probability: null, edited: true });
  return { version: 1, entries: byDate(results.entries.map((entry) => (entry.id === id ? next : entry))) };
}

export function removeResult(results, id) {
  return { version: 1, entries: (results?.entries ?? []).filter((entry) => entry.id !== id) };
}

export function summarizeResults(results) {
  const entries = results?.entries ?? [];
  const wins = entries.filter((entry) => entry.result === "won").length;
  let called = 0;
  let callsRight = 0;
  const bands = ESTIMATE_BANDS.map((band) => ({ ...band, games: 0, sumEstimate: 0, wins: 0 }));
  for (const entry of entries) {
    const p = entry.probability;
    if (p === null || p === undefined || !Number.isFinite(p)) continue;
    const won = entry.result === "won";
    if (p !== 0.5) {
      called += 1;
      if ((p > 0.5) === won) callsRight += 1;
    }
    const band = bands.find((b) => p >= b.min && p < b.max);
    if (band) {
      band.games += 1;
      band.sumEstimate += p;
      if (won) band.wins += 1;
    }
  }
  return {
    games: entries.length,
    wins,
    losses: entries.length - wins,
    called,
    callsRight,
    callRate: called > 0 ? callsRight / called : null,
    enoughGames: entries.length >= MIN_GAMES_TO_JUDGE,
    bands: bands.map(({ key, label, games, sumEstimate, wins: bandWins }) => ({
      key,
      label,
      games,
      avgEstimate: games > 0 ? sumEstimate / games : null,
      winRate: games > 0 ? bandWins / games : null,
    })),
  };
}

function csvField(value) {
  const text = String(value ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function resultsToCsv(results, bundle) {
  const lanes = bundle?.lanes ?? [];
  const names = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero.name]));
  const heroName = (id) => {
    if (id === null || id === undefined) return "";
    return names.get(Number(id)) ?? `#${id}`;
  };
  const header = [
    "date",
    "side",
    "lens",
    "estimate",
    "result",
    ...lanes.map((lane) => `our_${lane}`),
    ...lanes.map((lane) => `enemy_${lane}`),
    "our_bans",
    "enemy_bans",
    "rank_tier",
    "my_lane",
    "my_hero",
  ];
  const rows = (results?.entries ?? []).map((entry) => [
    entry.at,
    entry.ourSide,
    entry.lens ?? "",
    Number.isFinite(entry.probability) ? entry.probability.toFixed(3) : "",
    entry.result,
    ...lanes.map((lane) => heroName(entry.ourPicks?.[lane])),
    ...lanes.map((lane) => heroName(entry.enemyPicks?.[lane])),
    (entry.ourBans ?? []).map(heroName).join("; "),
    (entry.enemyBans ?? []).map(heroName).join("; "),
    entry.rankTier ?? "",
    myHeroId(entry) === null ? "" : entry.myLane,
    heroName(myHeroId(entry)),
  ]);
  return `${[header, ...rows].map((row) => row.map(csvField).join(",")).join("\n")}\n`;
}

/**
 * Apply a change to the results currently in storage (not a stale in-memory copy), so two
 * open tabs never erase each other's games. Falls back to `fallback` when storage fails.
 */
export function updateStoredResults(storage, mutate, fallback = createEmptyResults()) {
  let current = fallback;
  try {
    current = deserializeResults(storage.getItem(RESULTS_STORAGE_KEY));
  } catch {
    current = fallback;
  }
  const next = mutate(current);
  try {
    storage.setItem(RESULTS_STORAGE_KEY, serializeResults(next));
  } catch {
    // Quota or private mode: keep the change for this session.
  }
  return next;
}

export function serializeResults(results) {
  return JSON.stringify({ version: 1, entries: results?.entries ?? [] });
}

function validEntry(entry) {
  return (
    entry &&
    typeof entry === "object" &&
    typeof entry.id === "string" &&
    RESULT_VALUES.has(entry.result) &&
    entry.ourPicks &&
    typeof entry.ourPicks === "object" &&
    entry.enemyPicks &&
    typeof entry.enemyPicks === "object"
  );
}

export function deserializeResults(json) {
  try {
    const raw = typeof json === "string" ? JSON.parse(json) : null;
    if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) return createEmptyResults();
    return { version: 1, entries: raw.entries.filter(validEntry).slice(-MAX_RESULTS) };
  } catch {
    return createEmptyResults();
  }
}
