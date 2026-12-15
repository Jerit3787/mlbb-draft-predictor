import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recommendPicks, recommendBans } from "../web/js/engine.js";
import { createEmptyPool, rankPickRows } from "../web/js/pool.js";
import { buildStrategyRead } from "../web/js/strategy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.resolve(__dirname, "../web/data/draft-data.json");
const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
const lanes = bundle.lanes;
const BUDGET_MS = 300;
const RUNS = 7;

function emptyPicks() {
  return Object.fromEntries(lanes.map((lane) => [lane, null]));
}

function fillLane(picks, blocked, lane) {
  for (const hero of bundle.heroes) {
    const id = Number(hero.id);
    if (blocked.has(id) || !hero.lanes.includes(lane)) continue;
    picks[lane] = id;
    blocked.add(id);
    return id;
  }
  throw new Error(`No benchmark hero available for ${lane}`);
}

function fillBan(state, blocked, side) {
  for (const hero of bundle.heroes) {
    const id = Number(hero.id);
    if (blocked.has(id)) continue;
    blocked.add(id);
    if (side === "our") state.ourBans.push(id);
    else state.enemyBans.push(id);
    return id;
  }
  throw new Error("No benchmark hero available to ban");
}

function buildStates() {
  const emptyState = {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    ourBans: [],
    enemyBans: [],
  };

  const midState = {
    ourPicks: emptyPicks(),
    enemyPicks: emptyPicks(),
    ourBans: [],
    enemyBans: [],
  };
  const blocked = new Set();
  fillLane(midState.ourPicks, blocked, "roam");
  fillLane(midState.ourPicks, blocked, "gold");
  fillLane(midState.enemyPicks, blocked, "jungle");
  fillLane(midState.enemyPicks, blocked, "mid");
  for (let i = 0; i < 3; i += 1) fillBan(midState, blocked, "our");
  for (let i = 0; i < 3; i += 1) fillBan(midState, blocked, "enemy");

  return { emptyState, midState };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function measure(fn) {
  fn(); // warm indexes and JIT before timing
  const times = [];
  let last;
  for (let i = 0; i < RUNS; i += 1) {
    const t0 = performance.now();
    last = fn();
    times.push(performance.now() - t0);
  }
  return {
    median: median(times),
    max: Math.max(...times),
    min: Math.min(...times),
    times,
    last,
  };
}

const { emptyState, midState } = buildStates();

const cases = [
  {
    name: "pick · empty board (all lanes)",
    fn: () => recommendPicks(bundle, emptyState, { k: 12 }),
  },
  {
    name: "pick · mid-draft (2v2 picks, 3v3 bans)",
    fn: () => recommendPicks(bundle, midState, { k: 12 }),
  },
  {
    name: "pick · mid-draft, Mid lane focus",
    fn: () => recommendPicks(bundle, midState, { k: 12, laneFocus: "mid" }),
  },
  {
    name: "ban · mid-draft (3 of 5 ban slots used)",
    fn: () => recommendBans(bundle, midState, { k: 12 }),
  },
  {
    name: "strategy · empty board (picks + bans + read)",
    fn: () => {
      const picks = recommendPicks(bundle, emptyState, { k: 12, laneFocus: "all" });
      const rankedPickRows = rankPickRows(bundle, picks.rows, createEmptyPool(), {
        preferPool: true,
        poolOnly: false,
      });
      const banRecs = recommendBans(bundle, emptyState, { k: 12 });
      return buildStrategyRead(bundle, emptyState, {
        pool: createEmptyPool(),
        rankedPickRows,
        banRecs,
      });
    },
  },
];

console.log(
  `Draft Room optimizer benchmark · ${bundle.meta?.heroCount ?? bundle.heroes.length} heroes · budget ${BUDGET_MS} ms (median of ${RUNS} runs)`
);
let failed = false;
for (const benchmark of cases) {
  const result = measure(benchmark.fn);
  const rows = benchmark.name.startsWith("ban")
    ? result.last.rows?.length ?? 0
    : result.last.rows?.length ?? 0;
  const pass = result.median <= BUDGET_MS;
  if (!pass) failed = true;
  console.log(
    `${pass ? "PASS" : "WARN"}  ${benchmark.name.padEnd(42)} median ${result.median
      .toFixed(1)
      .padStart(6)} ms · min ${result.min.toFixed(1).padStart(6)} ms · max ${result.max
      .toFixed(1)
      .padStart(6)} ms · ${rows} rows`
  );
}

if (failed) {
  console.error(`\nWARN: at least one median exceeded the ${BUDGET_MS} ms budget.`);
  process.exitCode = 1;
} else {
  console.log(`\nPASS: all medians are within the ${BUDGET_MS} ms budget.`);
}
