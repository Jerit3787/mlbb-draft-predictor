/** One file with the hero pool and logged games, to move them to another browser or address. */
import { deserializePool, serializePool } from "./pool.js";
import { MAX_RESULTS, deserializeResults, serializeResults } from "./results.js";

const APP = "draft-room";

export function createBackup(pool, results) {
  return JSON.stringify({
    app: APP,
    version: 1,
    pool: JSON.parse(serializePool(pool)),
    results: JSON.parse(serializeResults(results)),
  });
}

/** Merges a backup into what this browser has. The backup wins for heroes in both pools. */
export function loadBackup(text, { pool, results, bundle }) {
  let raw = null;
  try {
    raw = JSON.parse(text);
  } catch {
    // Reported below.
  }
  if (raw?.app !== APP || raw.version !== 1) throw new Error("This is not a Draft Room backup file.");
  const saved = deserializeResults(JSON.stringify(raw.results ?? null)).entries;
  const known = new Set(results.entries.map((entry) => entry.id));
  // A game in both keeps this browser's copy, plus the played hero if only the backup has it.
  const savedLane = new Map(saved.map((entry) => [entry.id, entry.myLane ?? null]));
  const current = results.entries.map((entry) =>
    entry.myLane || !savedLane.get(entry.id) ? entry : { ...entry, myLane: savedLane.get(entry.id) }
  );
  const added = saved.filter((entry) => !known.has(entry.id));
  const entries = [...current, ...added].sort((a, b) =>
    String(a.at ?? "").localeCompare(String(b.at ?? ""))
  );
  const savedPool = deserializePool(JSON.stringify(raw.pool ?? null), bundle);
  return {
    pool: { version: 1, tiers: { ...pool.tiers, ...savedPool.tiers } },
    results: { version: 1, entries: entries.slice(-MAX_RESULTS) },
    addedGames: added.length,
  };
}
