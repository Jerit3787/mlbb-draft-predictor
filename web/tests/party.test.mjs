import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { recommendPicks, topEnemyReplies } from "../js/engine.js";
import { groupReason, partyPlan, recommendGroups } from "../js/party.js";
import { setPoolTier } from "../js/pool.js";
import {
  addBan, addPick, createEmptyDraft, deserializeDraft, resetBoard, serializeDraft, setLaneFocus, setParty, setPreference, togglePartyLane,
} from "../js/state.js";
import { LANES, makeBundle } from "./helpers.mjs";

const bundle = makeBundle({ heroCount: 30 });
const options = { lens: "ranked", rankTier: "mythic" };
const start = createEmptyDraft(bundle);
const real = JSON.parse(fs.readFileSync(new URL("../data/draft-data.json", import.meta.url), "utf8"));

test("your lane is always in the party, and a friend's lane can change", () => {
  let draft = setParty(setLaneFocus(start, "gold"), 2);
  assert.deepEqual(draft.partyLanes, ["gold"]);
  draft = togglePartyLane(draft, "roam");
  assert.deepEqual(draft.partyLanes, ["gold", "roam"]);
  assert.deepEqual(togglePartyLane(draft, "mid").partyLanes, ["gold", "mid"], "a new lane replaces the friend's");
  assert.equal(togglePartyLane(draft, "gold"), draft, "yours stays");
  assert.deepEqual(togglePartyLane(draft, "roam").partyLanes, ["gold"]);
  assert.deepEqual(setLaneFocus(draft, "exp").partyLanes, ["exp", "roam"], "your new lane replaces your old one");
  assert.deepEqual(setLaneFocus(draft, "roam").partyLanes, ["gold", "roam"], "swapping with a friend keeps both");
});

test("party sizes: two, three or five, and no four", () => {
  assert.throws(() => setParty(start, 4), /Invalid party size/);
  const squad = setParty(start, 5);
  assert.deepEqual(squad.partyLanes, LANES);
  assert.deepEqual(setParty(squad, 2).partyLanes, []);
  const trio = ["roam", "mid", "gold"].reduce(togglePartyLane, setParty(start, 3));
  assert.deepEqual(setParty(trio, 2).partyLanes, ["roam", "mid"]);
  assert.deepEqual(setParty(trio, 1).partyLanes, []);
});

test("the party is saved, survives a new draft, and bad data becomes solo", () => {
  const duo = togglePartyLane(togglePartyLane(setParty(start, 2), "roam"), "gold");
  for (const draft of [deserializeDraft(serializeDraft(duo), bundle), resetBoard(duo, bundle)]) {
    assert.deepEqual([draft.party, draft.partyLanes], [2, ["roam", "gold"]]);
  }
  const saved = JSON.parse(serializeDraft(start));
  for (const bad of [{ party: 4 }, { party: "2" }, { party: undefined, partyLanes: ["mid"] }]) {
    const draft = deserializeDraft(JSON.stringify({ ...saved, ...bad }), bundle);
    assert.deepEqual([draft.party, draft.partyLanes], [1, []]);
  }
  const odd = deserializeDraft(JSON.stringify({ ...saved, party: 3, partyLanes: ["mid", "mid", "moon", 7, "exp"] }), bundle);
  assert.deepEqual(odd.partyLanes, ["mid", "exp"]);
});

test("the list follows the party's picks: group, partner, then the others", () => {
  assert.equal(partyPlan(start).kind, "solo");
  let draft = togglePartyLane(setParty(start, 2), "roam");
  assert.equal(partyPlan(draft).kind, "choose");
  draft = togglePartyLane(draft, "gold");
  assert.deepEqual(partyPlan(draft), { kind: "group", lanes: ["roam", "gold"] });
  const [roamer, marksman] = ["roam", "gold"].map((lane) => bundle.heroes.find(({ lanes }) => lanes[0] === lane).id);
  draft = addPick(draft, bundle, "our", roamer, "roam");
  assert.deepEqual(partyPlan(draft), { kind: "partner", lanes: ["gold"] });
  assert.equal(partyPlan(addPick(draft, bundle, "our", marksman, "gold")).kind, "others");
});

test("the best pair is the best of all pairs, after the enemy's best answer", () => {
  const lanes = ["roam", "gold"];
  const chance = (picks) => {
    const draft = { ...start, ourPicks: { ...start.ourPicks, ...picks } };
    return 1 - topEnemyReplies(bundle, draft, 1, options)[0].quickScore;
  };
  let best = 0;
  for (const roam of bundle.heroes.filter((hero) => hero.lanes.includes("roam"))) {
    for (const gold of bundle.heroes.filter((hero) => hero.lanes.includes("gold") && hero !== roam)) {
      best = Math.max(best, chance({ roam: roam.id, gold: gold.id }));
    }
  }
  const [top] = recommendGroups(bundle, start, lanes, options);
  assert.equal(top.probability, best);
  assert.equal(top.probability, chance(top.picks));
});

test("narrowing the search does not lose the best trio", () => {
  const lanes = ["roam", "mid", "gold"];
  const by = (lane) => bundle.heroes.filter((hero) => hero.lanes.includes(lane));
  let best = 0;
  for (const { id: roam } of by("roam")) {
    for (const { id: mid } of by("mid")) {
      for (const { id: gold } of by("gold")) {
        if (new Set([roam, mid, gold]).size < 3) continue;
        const draft = { ...start, ourPicks: { ...start.ourPicks, roam, mid, gold } };
        best = Math.max(best, 1 - topEnemyReplies(bundle, draft, 1, options)[0].quickScore);
      }
    }
  }
  assert.ok(best - recommendGroups(bundle, start, lanes, options)[0].probability < 1e-9);
});

test("rows are legal and varied: no taken hero, no hero twice in a team or in more than three rows", () => {
  let draft = createEmptyDraft(real);
  const banned = recommendGroups(real, draft, LANES, options)[0].picks.roam;
  draft = addBan(draft, real, "enemy", banned);
  const rows = recommendGroups(real, draft, LANES, options);
  assert.ok(rows.length > 0);
  const uses = new Map();
  for (const { picks } of rows) {
    const ids = Object.values(picks);
    assert.equal(new Set(ids).size, 5);
    assert.ok(!ids.includes(banned));
    for (const [lane, id] of Object.entries(picks)) uses.set(`${lane} ${id}`, (uses.get(`${lane} ${id}`) ?? 0) + 1);
  }
  assert.ok(Math.max(...uses.values()) <= 3);
});

test("the hero pool counts in your lane only", () => {
  const marksman = recommendPicks(bundle, start, { ...options, laneFocus: "gold" }).rows.at(-1).heroId;
  const pool = setPoolTier(null, marksman, "main");
  const mine = { ...setPreference(setLaneFocus(start, "gold"), "poolOnly", true) };
  const rows = recommendGroups(bundle, mine, ["roam", "gold"], { ...options, pool });
  assert.ok(rows.length > 3, "one hero in the pool still gives a full list of partners");
  assert.ok(rows.every(({ picks, poolTier }) => picks.gold === marksman && poolTier === "main"));
  const unset = recommendGroups(bundle, setLaneFocus(mine, "all"), ["roam", "gold"], { ...options, pool });
  assert.ok(unset.some(({ picks }) => picks.gold !== marksman));
  assert.deepEqual(recommendGroups(bundle, mine, ["roam", "gold"], options), [], "an empty pool has nothing to show");
});

test("the reason names the pair, the matchup and the weak spot", () => {
  const tiny = makeBundle();
  const zero = () => tiny.model.heroIds.map(() => tiny.model.heroIds.map(() => 0));
  Object.assign(tiny.model, { allyMatrix: zero(), counterMatrix: zero(), heroPrior: tiny.model.heroIds.map(() => 0), rankPriors: {} });
  const [a, b, c] = [1, 2, 3];
  const at = (id) => tiny.model.heroIds.indexOf(id);
  const draft = { ...start, enemyPicks: { ...start.enemyPicks, mid: c } };
  const text = () => groupReason(tiny, draft, { roam: a, gold: b }, { ...options, tierLabel: "Mythic", nameOf: (id) => `H${id}` });
  assert.equal(text(), "No single reason stands out");
  tiny.model.allyMatrix[at(a)][at(b)] = 0.03;
  tiny.model.counterMatrix[at(b)][at(c)] = 0.02;
  tiny.model.counterMatrix[at(a)][at(c)] = -0.02;
  assert.equal(text(), "H1 + H2 pair well, H2 is good into H3, but H1 is weak to H3");
  tiny.model.heroPrior[at(a)] = 0.2;
  tiny.model.allyMatrix[at(a)][at(b)] = -0.03;
  tiny.model.counterMatrix = zero();
  assert.equal(text(), "H1 is strong in Mythic, but H1 + H2 pair badly");
});
