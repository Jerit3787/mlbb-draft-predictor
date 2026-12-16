import test from "node:test";
import assert from "node:assert/strict";

import { detailPerspective, heroProIntel } from "../js/proIntel.js";

const BUNDLE = {
  heroes: [
    { id: 17, name: "Fanny" },
    { id: 44, name: "Grock" },
    { id: 77, name: "Badang" },
    { id: 103, name: "Paquito" },
  ],
};

const FANNY = {
  id: 17,
  name: "Fanny",
  proMatchups: {
    games: 631,
    winRate: 0.4374,
    duos: [{ heroId: 44, games: 34, winRate: 0.5882, liftPp: 15.1 }],
    counters: [{ heroId: 77, games: 90, winRate: 0.3222, liftPp: -11.5 }],
  },
  proLanes: {
    games: 97,
    lanes: [
      { lane: "jungle", games: 60, share: 0.619 },
      { lane: "gold", games: 37, share: 0.381 },
    ],
  },
};

test("heroProIntel returns null for legacy heroes without proMatchups or proLanes", () => {
  assert.equal(heroProIntel(BUNDLE, { id: 17, name: "Fanny" }, {}), null);
  assert.equal(heroProIntel(BUNDLE, null, {}), null);
  assert.equal(
    heroProIntel(
      BUNDLE,
      { id: 17, name: "Fanny", proMatchups: { games: 10, winRate: 0.5, duos: [], counters: [] } },
      {}
    ),
    null
  );
});

test("heroProIntel ours perspective highlights team duos and enemy/enemyFlex counters", () => {
  const draft = {
    ourPicks: { roam: 44 },
    enemyPicks: {},
    enemyFlex: [77],
    ourBans: [],
    enemyBans: [],
  };
  const intel = heroProIntel(BUNDLE, FANNY, draft, { perspective: "ours" });
  assert.ok(intel);
  assert.equal(intel.perspective, "ours");
  assert.equal(intel.duos[0].name, "Grock");
  assert.equal(intel.duos[0].matchedOnBoard, true);
  assert.equal(intel.counters[0].name, "Badang");
  assert.equal(intel.counters[0].matchedOnBoard, true);
  assert.equal(intel.lanes.isFlex, true);
  assert.deepEqual(
    intel.boardAlerts.map((a) => ({ kind: a.kind, tone: a.tone, label: a.label, name: a.name })),
    [
      { kind: "duo", tone: "good", label: "Pro duo on team", name: "Grock" },
      { kind: "counter", tone: "bad", label: "Pro counter on enemy", name: "Badang" },
    ]
  );
});

test("heroProIntel enemy perspective flips ally/opponent sets for bans and enemy picks", () => {
  const draft = {
    ourPicks: { exp: 77 },
    enemyPicks: { roam: 44 },
    enemyFlex: [],
    ourBans: [],
    enemyBans: [],
  };
  const intel = heroProIntel(BUNDLE, FANNY, draft, { perspective: "enemy" });
  assert.ok(intel);
  assert.equal(intel.duos[0].matchedOnBoard, true);
  assert.equal(intel.counters[0].matchedOnBoard, true);
  assert.deepEqual(
    intel.boardAlerts.map((a) => ({ kind: a.kind, tone: a.tone, label: a.label, name: a.name })),
    [
      { kind: "enemy_duo", tone: "bad", label: "Pro duo on enemy", name: "Grock" },
      { kind: "our_counter", tone: "good", label: "Countered by our team", name: "Badang" },
    ]
  );
});

test("heroProIntel neutral perspective suppresses board highlights and alerts", () => {
  const draft = {
    ourPicks: { roam: 44 },
    enemyPicks: { exp: 77 },
    enemyFlex: [],
  };
  const intel = heroProIntel(BUNDLE, FANNY, draft, { perspective: "neutral" });
  assert.ok(intel);
  assert.equal(intel.duos[0].matchedOnBoard, false);
  assert.equal(intel.counters[0].matchedOnBoard, false);
  assert.deepEqual(intel.boardAlerts, []);
});

test("heroProIntel enforces 15% secondary lane share threshold for isFlex and handles lanes-only heroes", () => {
  const monoLaneHero = {
    id: 103,
    name: "Paquito",
    proLanes: {
      games: 20,
      lanes: [
        { lane: "jungle", games: 18, share: 0.9 },
        { lane: "exp", games: 2, share: 0.1 },
      ],
    },
  };
  const intel = heroProIntel(BUNDLE, monoLaneHero, {});
  assert.ok(intel);
  assert.deepEqual(intel.duos, []);
  assert.deepEqual(intel.counters, []);
  assert.equal(intel.lanes.isFlex, false);
});

test("heroProIntel falls back gracefully when hero id is missing from bundle.heroes", () => {
  const hero = {
    id: 17,
    name: "Fanny",
    proMatchups: {
      games: 30,
      winRate: 0.5,
      duos: [{ heroId: 999, games: 20, winRate: 0.65, liftPp: 15.0 }],
      counters: [],
    },
  };
  const intel = heroProIntel(BUNDLE, hero, {});
  assert.equal(intel.duos[0].name, "Hero #999");
});

test("detailPerspective classifies pick, ban, enemy pick, enemyFlex, our pick, and banned heroes", () => {
  const draft = {
    ourPicks: { gold: 1 },
    enemyPicks: { roam: 44 },
    enemyFlex: [77],
    ourBans: [17],
    enemyBans: [103],
  };
  // Unplaced Ban recommendation -> enemy perspective
  assert.equal(detailPerspective({ tab: "ban", heroId: 50 }, draft), "enemy");
  // Clicking an enemy pick or enemyFlex -> enemy perspective
  assert.equal(detailPerspective({ tab: "pick", heroId: 44 }, draft), "enemy");
  assert.equal(detailPerspective({ tab: "pick", heroId: 77 }, draft), "enemy");
  // Clicking our pick -> ours perspective
  assert.equal(detailPerspective({ tab: "pick", heroId: 1 }, draft), "ours");
  // Clicking a banned hero chip (board ban-chip passes tab: "ban") -> neutral perspective
  assert.equal(detailPerspective({ tab: "ban", heroId: 17 }, draft), "neutral");
  assert.equal(detailPerspective({ tab: "ban", heroId: 103 }, draft), "neutral");
  assert.equal(detailPerspective({ tab: "pick", heroId: 17 }, draft), "neutral");
  assert.equal(detailPerspective({ tab: "pick", heroId: 103 }, draft), "neutral");
  // Unplaced Pick recommendation / Meta hero -> ours perspective
  assert.equal(detailPerspective({ tab: "pick", heroId: 50 }, draft), "ours");
});
