import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import { analyseGames, verdict } from "../js/myGames.js";

const LANES = ["roam", "jungle", "mid", "gold", "exp"];
const bundle = makeBundle({ heroCount: 30 });
const picks = (ids) => Object.fromEntries(LANES.map((lane, i) => [lane, ids[i] ?? null]));
let next = 0;
/** One game; the player has the mid hero unless told otherwise. */
const game = (won, { ours = [1, 2, 3, 4, 5], theirs = [6, 7, 8, 9, 10], myLane = "mid", side = "blue" } = {}) => ({
  id: `g${next++}`,
  result: won ? "won" : "lost",
  ourSide: side,
  ourPicks: picks(ours),
  enemyPicks: picks(theirs),
  myLane,
});
const many = (wins, games, options) => Array.from({ length: games }, (_, i) => game(i < wins, options));
const analyse = (...lists) => analyseGames({ version: 1, entries: lists.flat() }, bundle);

test("no games give empty lists", () => {
  assert.deepEqual(analyseGames(null, bundle), {
    games: 0, wins: 0, enough: false, missingHero: 0, heroes: [], lanes: [], sides: [], hard: [], good: [],
  });
});

test("heroes and lanes count only the hero the player had", () => {
  const out = analyse(many(2, 3), many(1, 1, { myLane: "gold" }), many(0, 2, { myLane: null }));
  assert.deepEqual(out.heroes.map(({ key, games, wins }) => [key, games, wins]), [[3, 3, 2], [4, 1, 1]]);
  assert.deepEqual(out.lanes.map(({ key, games }) => [key, games]), [["mid", 3], ["gold", 1]]);
  assert.equal(out.missingHero, 2);
  assert.equal(out.sides[0].games, 6); // side needs no hero
  assert.ok(out.heroes[0].everyone > 0);
});

test("a comment needs enough games and a gap luck rarely makes", () => {
  assert.equal(verdict(9, 9, 20, 60), null); // under ten games
  assert.equal(verdict(20, 30, 25, 35), null); // too few other games
  assert.equal(verdict(12, 20, 32, 60), null); // 60% against 50%
  assert.equal(verdict(18, 20, 38, 60), "better");
  assert.equal(verdict(2, 20, 22, 60), "worse");
  assert.equal(verdict(20, 20, 60, 60), null); // nothing to tell apart
  assert.equal(verdict(18, 20, 38, 60, 40), null); // one of forty rows: luck again
});

test("enemy heroes appear from 20 games and five meetings, hardest first", () => {
  const vs = (id) => ({ theirs: [id] });
  const few = analyse(many(5, 19));
  assert.equal(few.enough, false);
  assert.deepEqual([few.hard, few.good], [[], []]);
  const out = analyse(
    many(0, 8, vs(11)),
    many(1, 6, vs(12)),
    many(0, 4, vs(13)), // met four times
    many(7, 8, vs(14)),
    many(12, 24, { theirs: [15, 16, 17, 18, 19] })
  );
  assert.deepEqual(out.hard.map(({ key }) => key), [11, 12]);
  assert.equal(out.good[0].key, 14);
  assert.ok(!out.good.some(({ key }) => key === 13));
});

test("eight losses in eight games is not called clear, thirty is", () => {
  const vs = { theirs: [11] };
  assert.equal(analyse(many(0, 8, vs), many(20, 40)).hard[0].verdict, null);
  assert.equal(analyse(many(5, 30, vs), many(35, 60)).hard[0].verdict, "worse");
});

test("heroes the app does not know are left out", () => {
  const out = analyse(many(1, 2, { ours: [1, 2, 999, 4, 5] }));
  assert.deepEqual(out.heroes, []);
  assert.equal(out.lanes[0].games, 2);
});
