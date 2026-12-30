import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import {
  RESULTS_STORAGE_KEY,
  MAX_RESULTS,
  MIN_GAMES_TO_JUDGE,
  ESTIMATE_BANDS,
  createEmptyResults,
  boardSignature,
  logResult,
  latestEntryFor,
  removeResult,
  summarizeResults,
  resultsToCsv,
  serializeResults,
  deserializeResults,
  updateStoredResults,
  setMyLane,
  myHeroId,
  editResult,
} from "../js/results.js";

const LANES = ["roam", "jungle", "mid", "gold", "exp"];

function board(our, enemy = [], { side = "blue", ourBans = [], enemyBans = [] } = {}) {
  const picks = (ids) => Object.fromEntries(LANES.map((lane, i) => [lane, ids[i] ?? null]));
  return { ourSide: side, ourPicks: picks(our), enemyPicks: picks(enemy), ourBans, enemyBans };
}

const BOARD = board([1, 2, 3, 4, 5], [6, 7, 8, 9, 10], { ourBans: [11, 12], enemyBans: [13] });

let counter = 0;
const log = (results, draft, result, probability = 0.55) =>
  logResult(results, draft, {
    result,
    probability,
    lens: "ranked",
    now: `2026-12-16T10:00:${String(counter % 60).padStart(2, "0")}Z`,
    id: `id-${counter++}`,
  });

test("constants", () => {
  assert.equal(RESULTS_STORAGE_KEY, "mlbb-draft-assistant:results:v1");
  assert.equal(MAX_RESULTS, 500);
  assert.equal(MIN_GAMES_TO_JUDGE, 20);
  assert.deepEqual(
    ESTIMATE_BANDS.map((band) => [band.key, band.label, band.min, band.max]),
    [
      ["lt45", "< 45%", -Infinity, 0.45],
      ["45to50", "45–50%", 0.45, 0.5],
      ["50to55", "50–55%", 0.5, 0.55],
      ["gte55", "≥ 55%", 0.55, Infinity],
    ]
  );
  assert.deepEqual(createEmptyResults(), { version: 1, entries: [] });
});

test("signature ignores ban order but not side or picks", () => {
  const reordered = board([1, 2, 3, 4, 5], [6, 7, 8, 9, 10], { ourBans: [12, 11], enemyBans: [13] });
  assert.equal(boardSignature(reordered), boardSignature(BOARD));
  const red = { ...BOARD, ourSide: "red" };
  assert.notEqual(boardSignature(red), boardSignature(BOARD));
  const changed = board([1, 2, 3, 4, 14], [6, 7, 8, 9, 10], { ourBans: [11, 12], enemyBans: [13] });
  assert.notEqual(boardSignature(changed), boardSignature(BOARD));
});

test("logging the same board again changes its entry", () => {
  let results = log(createEmptyResults(), BOARD, "won");
  results = log(results, BOARD, "lost");
  assert.equal(results.entries.length, 1);
  assert.equal(results.entries[0].result, "lost");
  assert.equal(latestEntryFor(results, BOARD).result, "lost");
  const next = board([1, 2, 3, 4, 14], [6, 7, 8, 9, 10]);
  assert.equal(latestEntryFor(results, next), null);
  results = log(results, next, "won");
  assert.equal(results.entries.length, 2);
  assert.equal(latestEntryFor(results, next).result, "won");
  // Another device may have logged a game in between.
  assert.equal(latestEntryFor(results, BOARD).result, "lost");
  results = log(results, BOARD, "won");
  assert.deepEqual(results.entries.map(({ result }) => result), ["won", "won"]);
  results = log(results, next, "won");
  const entry = results.entries[1];
  assert.deepEqual(
    Object.keys(entry).sort(),
    [
      "at",
      "enemyBans",
      "enemyPicks",
      "id",
      "lens",
      "myLane",
      "ourBans",
      "ourPicks",
      "ourSide",
      "probability",
      "rankTier",
      "result",
      "signature",
    ]
  );
});

test("log is capped, oldest dropped", () => {
  let results = createEmptyResults();
  for (let i = 0; i < 501; i += 1) {
    results = log(results, board([i + 1], []), "won");
  }
  assert.equal(results.entries.length, 500);
  assert.equal(results.entries[0].ourPicks.roam, 2);
});

test("only won or lost", () => {
  assert.throws(() => log(createEmptyResults(), BOARD, "draw"));
});

test("remove", () => {
  const results = log(createEmptyResults(), BOARD, "won");
  assert.equal(removeResult(results, results.entries[0].id).entries.length, 0);
  assert.equal(removeResult(results, "missing").entries.length, 1);
});

test("summary: record, calls and bands", () => {
  let results = createEmptyResults();
  const plays = [
    [0.6, "won"],
    [0.4, "lost"],
    [0.55, "lost"],
    [0.5, "won"],
    [null, "won"],
  ];
  plays.forEach(([p, r], i) => {
    results = log(results, board([i + 1]), r, p);
  });
  const s = summarizeResults(results);
  assert.equal(s.games, 5);
  assert.equal(s.wins, 3);
  assert.equal(s.losses, 2);
  assert.equal(s.called, 3);
  assert.equal(s.callsRight, 2);
  assert.ok(Math.abs(s.callRate - 2 / 3) < 1e-12);
  assert.equal(s.enoughGames, false);
  const band = Object.fromEntries(s.bands.map((b) => [b.key, b]));
  assert.equal(band.gte55.games, 2);
  assert.ok(Math.abs(band.gte55.avgEstimate - 0.575) < 1e-12);
  assert.equal(band.gte55.winRate, 0.5);
  assert.equal(band["50to55"].games, 1);
  assert.equal(band.lt45.games, 1);
  assert.equal(band["45to50"].games, 0);
  assert.equal(band["45to50"].avgEstimate, null);
  assert.equal(band["45to50"].winRate, null);
  assert.equal(s.bands.reduce((sum, b) => sum + b.games, 0), 4);
});

test("summary: enough games and empty", () => {
  let results = createEmptyResults();
  for (let i = 0; i < 20; i += 1) results = log(results, board([i + 1]), "won");
  assert.equal(summarizeResults(results).enoughGames, true);
  const empty = summarizeResults(createEmptyResults());
  assert.equal(empty.games, 0);
  assert.equal(empty.callRate, null);
  assert.ok(empty.bands.every((b) => b.avgEstimate === null && b.winRate === null));
});

test("csv", () => {
  const bundle = makeBundle();
  bundle.heroes[0].name = "Lapu, Lapu";
  let results = log(createEmptyResults(), BOARD, "won", 0.5234);
  results = log(results, board([99], [], { ourBans: [] }), "lost", null);
  const lines = resultsToCsv(results, bundle).trim().split("\n");
  assert.equal(
    lines[0],
    "date,side,lens,estimate,result,our_roam,our_jungle,our_mid,our_gold,our_exp," +
      "enemy_roam,enemy_jungle,enemy_mid,enemy_gold,enemy_exp,our_bans,enemy_bans,rank_tier,my_lane,my_hero"
  );
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes('"Lapu, Lapu"'), lines[1]);
  assert.ok(lines[1].includes(",0.523,won,"), lines[1]);
  assert.ok(lines[1].includes("Hero 11; Hero 12"), lines[1]);
  assert.ok(lines[2].includes(",,lost,#99,"), lines[2]);
});

test("serialize round trip and sanitising", () => {
  const results = log(createEmptyResults(), BOARD, "won");
  assert.deepEqual(deserializeResults(serializeResults(results)), results);
  assert.deepEqual(deserializeResults("not json"), createEmptyResults());
  assert.deepEqual(deserializeResults(null), createEmptyResults());
  const bad = JSON.stringify({
    version: 1,
    entries: [
      { ...results.entries[0], id: "bad-result", result: "draw" },
      { ...results.entries[0], id: "no-picks", ourPicks: null },
      results.entries[0],
    ],
  });
  assert.deepEqual(
    deserializeResults(bad).entries.map((e) => e.id),
    [results.entries[0].id]
  );
});

test("two tabs logging games keep each other's entries", () => {
  const data = new Map();
  const storage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
  const tabA = updateStoredResults(storage, (r) => log(r, board([1]), "won"));
  const tabB = updateStoredResults(storage, (r) => log(r, board([2]), "lost"));
  assert.equal(tabA.entries.length, 1);
  assert.equal(tabB.entries.length, 2);
  const stored = deserializeResults(data.get(RESULTS_STORAGE_KEY));
  assert.deepEqual(stored.entries.map((e) => e.ourPicks.roam), [1, 2]);
  const afterDelete = updateStoredResults(storage, (r) => removeResult(r, stored.entries[0].id));
  assert.deepEqual(afterDelete.entries.map((e) => e.ourPicks.roam), [2]);
});

test("updateStoredResults survives broken storage", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
  };
  const result = updateStoredResults(broken, (r) => log(r, board([3]), "won"), createEmptyResults());
  assert.equal(result.entries.length, 1);
  const fallback = log(createEmptyResults(), board([4]), "won");
  const kept = updateStoredResults(broken, (r) => log(r, board([5]), "won"), fallback);
  assert.deepEqual(kept.entries.map((e) => e.ourPicks.roam), [4, 5]);
});

test("logResult stores rankTier for ranked games, null for pro games, and exports column 18", () => {
  const bundle = makeBundle();
  let results = logResult(createEmptyResults(), BOARD, {
    result: "won",
    probability: 0.58,
    lens: "ranked",
    rankTier: "glory",
    now: "2026-12-16T10:00:00Z",
    id: "r1",
  });
  results = logResult(results, board([1, 2, 3, 4, 14], [6, 7, 8, 9, 10]), {
    result: "lost",
    probability: 0.44,
    lens: "pro",
    rankTier: "glory",
    now: "2026-12-16T10:05:00Z",
    id: "r2",
  });
  assert.equal(results.entries[0].rankTier, "glory");
  assert.equal(results.entries[1].rankTier, null);
  // Updating the same pro board without passing lens must keep rankTier null
  const updatedPro = logResult(results, board([1, 2, 3, 4, 14], [6, 7, 8, 9, 10]), {
    result: "won",
    probability: 0.44,
    rankTier: "glory",
    now: "2026-12-16T10:06:00Z",
  });
  assert.equal(updatedPro.entries[1].lens, "pro");
  assert.equal(updatedPro.entries[1].rankTier, null);
  const lines = resultsToCsv(results, bundle).trim().split("\n");
  assert.ok(lines[0].endsWith(",enemy_bans,rank_tier,my_lane,my_hero"), lines[0]);
  assert.ok(lines[1].endsWith(",glory,,"), lines[1]);
  assert.ok(lines[2].endsWith(",,,"), lines[2]);
});

test("the played lane is saved, kept when the result changes, and never points at an empty pick", () => {
  const meta = { result: "won", probability: 0.5, lens: "ranked" };
  let results = logResult(createEmptyResults(), BOARD, { ...meta, myLane: "mid", id: "a" });
  assert.equal(myHeroId(results.entries[0]), 3);
  results = logResult(results, BOARD, { ...meta, result: "lost" });
  assert.equal(results.entries[0].myLane, "mid");
  results = setMyLane(results, "a", "gold");
  assert.equal(myHeroId(results.entries[0]), 4);
  assert.equal(myHeroId(setMyLane(results, "a", null).entries[0]), null);
  assert.equal(setMyLane(results, "a", "nowhere").entries[0].myLane, null);
  assert.equal(myHeroId(logResult(createEmptyResults(), board([1]), { ...meta, myLane: "exp" }).entries[0]), null);
  assert.equal(myHeroId({ ourPicks: { mid: 3 } }), null); // logged before this existed
});

test("CSV names the played lane and hero", () => {
  const bundle = makeBundle({ heroCount: 14 });
  const results = logResult(createEmptyResults(), BOARD, { result: "won", probability: 0.5, lens: "ranked", myLane: "mid" });
  const [, row] = resultsToCsv(results, bundle).split("\n");
  assert.ok(row.endsWith(`,mid,${bundle.heroes[2].name}`), row);
});

const fieldsOf = (entry, changes = {}) => ({
  result: entry.result,
  at: entry.at,
  ourSide: entry.ourSide,
  ourPicks: { ...entry.ourPicks },
  enemyPicks: { ...entry.enemyPicks },
  ourBans: entry.ourBans,
  enemyBans: entry.enemyBans,
  myLane: entry.myLane,
  ...changes,
});

test("editing a game's result, date or bans keeps the app's estimate", () => {
  let results = log(createEmptyResults(), BOARD, "won");
  results = log(results, board([1, 2, 3, 4, 14], [6, 7, 8, 9, 10]), "won");
  const [first, second] = results.entries;
  const at = "2026-12-20T08:00:00.000Z";
  const edited = editResult(results, first.id, fieldsOf(first, { result: "lost", at, ourBans: [20], myLane: "mid" }));
  // The games stay in order of date.
  assert.deepEqual(edited.entries.map(({ id }) => id), [second.id, first.id]);
  const entry = edited.entries[1];
  assert.deepEqual([entry.result, entry.at, entry.ourBans, entry.myLane], ["lost", at, [20], "mid"]);
  assert.deepEqual([entry.probability, entry.edited], [0.55, undefined]);
  assert.equal(myHeroId(entry), 3);
});

test("editing a hero or the side removes the estimate for good", () => {
  const results = log(createEmptyResults(), BOARD, "won");
  const [entry] = results.entries;
  const heroes = editResult(results, entry.id, fieldsOf(entry, { ourPicks: { ...entry.ourPicks, mid: 30 } }));
  assert.deepEqual([heroes.entries[0].probability, heroes.entries[0].edited], [null, true]);
  assert.equal(summarizeResults(heroes).called, 0);
  assert.equal(summarizeResults(heroes).wins, 1);
  assert.equal(editResult(results, entry.id, fieldsOf(entry, { ourSide: "red" })).entries[0].probability, null);
  // The board still belongs to this game, and tapping a result does not bring the estimate back.
  const again = log(heroes, BOARD, "lost");
  assert.equal(again.entries.length, 1);
  assert.deepEqual([again.entries[0].result, again.entries[0].probability, again.entries[0].at], ["lost", null, heroes.entries[0].at]);
});

test("an impossible game is refused", () => {
  const results = log(createEmptyResults(), BOARD, "won");
  const [entry] = results.entries;
  const edit = (changes) => () => editResult(results, entry.id, fieldsOf(entry, changes), (id) => `Hero ${id}`);
  assert.throws(edit({ ourPicks: { ...entry.ourPicks, mid: 6 } }), /Hero 6 is in this game twice/);
  assert.throws(edit({ enemyBans: [3] }), /Hero 3 is in this game twice/);
  assert.throws(edit({ ourBans: [40, 40] }), /Hero 40 is in this game twice/);
  assert.throws(edit({ ourPicks: { ...entry.ourPicks, mid: null } }), /every lane/);
  assert.throws(edit({ at: "" }), /date/);
  assert.throws(() => editResult(results, "gone", fieldsOf(entry)), /deleted/);
  assert.doesNotThrow(edit({ ourBans: [40], enemyBans: [40] }));
});
