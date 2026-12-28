import test from "node:test";
import assert from "node:assert/strict";
import { heroMatchups, pickEdges } from "../js/matchups.js";

const LANES = ["roam", "jungle", "mid", "gold", "exp"];
const NO_PICKS = { roam: null, jungle: null, mid: null, gold: null, exp: null };
// Hero 1's edge over heroes 1 to 7.
const EDGE = [0, 0.03, -0.02, 0.004, 0.015, -0.04, 0.02];
const bundle = {
  lanes: LANES,
  heroes: EDGE.map((_, i) => ({ id: i + 1, lanes: [LANES[i % 5]] })),
  model: {
    heroIds: EDGE.map((_, i) => i + 1),
    counterMatrix: EDGE.map((_, i) => EDGE.map((__, j) => (i === 0 ? EDGE[j] : j === 0 ? -EDGE[i] : 0))),
  },
};
const draft = (over = {}) => ({
  ourPicks: { ...NO_PICKS },
  enemyPicks: { ...NO_PICKS },
  enemyFlex: [],
  ourBans: [],
  enemyBans: [],
  ...over,
});
const short = (list) => list.map(({ heroId, points }) => [heroId, Number(points.toFixed(1))]);

test("lists who can still be picked, strongest edge first, without the noise", () => {
  const m = heroMatchups(bundle, draft(), 1);
  assert.deepEqual(short(m.good), [[2, 3], [7, 2], [5, 1.5]]);
  assert.deepEqual(short(m.bad), [[6, -4], [3, -2]]);
  assert.deepEqual(m.facing, []);
});

test("their picks are listed apart, flex included, even when the edge is small", () => {
  const m = heroMatchups(bundle, draft({ enemyPicks: { ...NO_PICKS, gold: 4 }, enemyFlex: [6] }), 1);
  assert.deepEqual(short(m.facing), [[4, 0.4], [6, -4]]);
  assert.deepEqual(short(m.bad), [[3, -2]]);
});

test("banned, picked and laneless heroes are left out", () => {
  const m = heroMatchups(
    bundle,
    draft({ ourPicks: { ...NO_PICKS, exp: 5 }, ourBans: [6], enemyPicks: { ...NO_PICKS, jungle: 4 } }),
    1
  );
  // Heroes 2 and 7 only play jungle, which they have filled.
  assert.deepEqual(short(m.good), []);
  assert.deepEqual(short(m.bad), [[3, -2]]);
});

test("for an enemy hero the points are still ours", () => {
  const m = heroMatchups(bundle, draft({ ourPicks: { ...NO_PICKS, mid: 3 } }), 1, { perspective: "enemy" });
  assert.deepEqual(short(m.facing), [[3, 2]]);
  assert.deepEqual(short(m.good), [[6, 4]]);
  assert.deepEqual(short(m.bad), [[2, -3], [7, -2], [5, -1.5]]);
});

test("a full enemy team leaves nothing to watch for", () => {
  const m = heroMatchups(
    bundle,
    draft({ enemyPicks: { roam: 6, jungle: 2, mid: 3, gold: 4, exp: null }, enemyFlex: [7] }),
    1
  );
  assert.equal(m.facing.length, 5);
  assert.deepEqual([m.good, m.bad], [[], []]);
});

test("an unknown hero or a bundle without the table gives empty lists", () => {
  const none = { facing: [], good: [], bad: [] };
  assert.deepEqual(heroMatchups(bundle, draft(), 99), none);
  assert.deepEqual(heroMatchups({ model: {} }, draft(), 1), none);
});

test("pickEdges looks only at the real picks", () => {
  const matrix = EDGE.map((_, i) => EDGE.map((__, j) => (i === 0 ? EDGE[j] : 0)));
  const model = {
    ...bundle.model,
    allyMatrix: matrix,
    heroPrior: [0.2, 0, 0, 0, 0, 0, 0],
    rankPriors: { epic: [-0.2, 0, 0, 0, 0, 0, 0] },
    heroFrontline: [1, 0, 0, 0, 0, 1, 0],
  };
  const edges = (over, options) => pickEdges({ ...bundle, model }, draft(over), 1, options);
  const none = { goodInto: null, weakTo: null, pairsWith: null, clashesWith: null, addsFrontline: false };
  assert.deepEqual(edges(), { strength: 1, ...none });
  assert.equal(edges({}, { rankTier: "epic" }).strength, -1);
  // Hero 4's edge is under a point, so it is not worth naming.
  assert.deepEqual(edges({ enemyPicks: { ...NO_PICKS, gold: 4 } }), { strength: 1, ...none });
  assert.deepEqual(
    edges({ enemyPicks: { ...NO_PICKS, jungle: 2, exp: 5 }, enemyFlex: [6], ourPicks: { ...NO_PICKS, mid: 3, gold: 7 } }),
    { strength: 1, goodInto: 2, weakTo: 6, pairsWith: 7, clashesWith: 3, addsFrontline: true }
  );
  assert.equal(edges({ ourPicks: { ...NO_PICKS, mid: 3, roam: 6 } }).addsFrontline, false);
});
