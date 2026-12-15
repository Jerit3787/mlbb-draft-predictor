import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle, findHeroForLane, LANES } from "./helpers.mjs";
import {
  createEmptyDraft,
  addPick,
  removePick,
  addBan,
  removeBan,
  setLaneFocus,
  setTab,
  setOurSide,
  selectCandidate,
  resetBoard,
  serializeDraft,
  deserializeDraft,
} from "../js/state.js";
import { staticLaneScore } from "../js/engine.js";

function bestAutoLane(bundle, state, hero) {
  let best = null;
  for (const lane of bundle.lanes) {
    if (state.ourPicks[lane] !== null) continue;
    if (!hero.lanes.includes(lane)) continue;
    const score = staticLaneScore(bundle, hero.id, lane);
    if (best === null || score > best.score) best = { lane, score };
  }
  return best?.lane ?? null;
}

test("createEmptyDraft returns the default draft shape", () => {
  const bundle = makeBundle();
  const state = createEmptyDraft(bundle);
  assert.deepEqual(Object.keys(state).sort(), [
    "enemyBans",
    "enemyPicks",
    "laneFocus",
    "ourBans",
    "ourPicks",
    "ourSide",
    "selected",
    "tab",
    "version",
  ]);
  assert.equal(state.version, 1);
  assert.equal(state.ourSide, "blue");
  assert.equal(state.laneFocus, "all");
  assert.equal(state.tab, "pick");
  assert.equal(state.selected, null);
  assert.deepEqual(state.ourBans, []);
  assert.deepEqual(state.enemyBans, []);
  for (const lane of LANES) {
    assert.equal(state.ourPicks[lane], null);
    assert.equal(state.enemyPicks[lane], null);
  }
});

test("addPick auto-assigns the best eligible open lane and respects explicit lanes", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const state = createEmptyDraft(bundle);
  const flex = bundle.heroes.find((h) => h.lanes.length >= 2);
  const expectedLane = bestAutoLane(bundle, state, flex);
  const auto = addPick(state, bundle, "our", flex.id);
  assert.equal(auto.ourPicks[expectedLane], flex.id);
  assert.equal(auto.selected, null);
  assert.equal(state.ourPicks[expectedLane], null, "input state must not be mutated");

  const explicitLane = flex.lanes.find((l) => l !== expectedLane);
  const explicit = addPick(state, bundle, "enemy", flex.id, explicitLane);
  assert.equal(explicit.enemyPicks[explicitLane], flex.id);

  // Ties on static score prefer earlier lane order.
  const tied = structuredClone(bundle);
  const tiedHero = tied.heroes.find((h) => h.lanes.length >= 2);
  for (const lane of tiedHero.lanes) tiedHero.laneWinRates[lane] = tiedHero.winRate;
  const tiedState = createEmptyDraft(tied);
  const tiedResult = addPick(tiedState, tied, "our", tiedHero.id);
  const a = tiedHero.lanes[0];
  const b = tiedHero.lanes[1];
  const earlier = LANES.indexOf(a) < LANES.indexOf(b) ? a : b;
  assert.equal(tiedResult.ourPicks[earlier], tiedHero.id);

  assert.throws(() => addPick(state, bundle, "our", 9999), /unknown hero/i);
  const ineligibleLane = LANES.find((l) => !flex.lanes.includes(l));
  assert.throws(() => addPick(state, bundle, "our", flex.id, ineligibleLane), /not eligible/i);
  assert.throws(() => addPick(state, bundle, "our", flex.id, "top"), /invalid lane/i);
  assert.throws(() => addPick(state, bundle, "middle", flex.id), /invalid side/i);
});

test("addPick rejects duplicated or blocked heroes and filled lanes", () => {
  const bundle = makeBundle({ heroCount: 24 });
  let state = createEmptyDraft(bundle);
  const hero = bundle.heroes.find((h) => h.lanes.length >= 2);
  state = addPick(state, bundle, "our", hero.id);
  const lane = hero.lanes.find((l) => state.ourPicks[l] === hero.id);
  assert.throws(() => addPick(state, bundle, "our", hero.id), /already picked or banned/i);
  assert.throws(() => addPick(state, bundle, "enemy", hero.id), /already picked or banned/i);

  const other = findHeroForLane(bundle, lane, new Set([hero.id]));
  assert.throws(() => addPick(state, bundle, "our", other, lane), /already filled/i);

  const banned = addBan(state, bundle, "enemy", other);
  assert.throws(() => addPick(banned, bundle, "our", other), /already picked or banned/i);

  const removed = removePick(state, "our", lane);
  assert.equal(removed.ourPicks[lane], null);
  assert.equal(state.ourPicks[lane], hero.id);
});

test("ban add/remove rules and limits", () => {
  const bundle = makeBundle({ heroCount: 24 });
  let state = createEmptyDraft(bundle);
  const ids = bundle.heroes.slice(0, 7).map((h) => h.id);

  state = addBan(state, bundle, "our", ids[0]);
  assert.deepEqual(state.ourBans, [ids[0]]);
  const addedEnemy = addBan(state, bundle, "enemy", ids[1]);
  assert.deepEqual(addedEnemy.enemyBans, [ids[1]]);
  assert.deepEqual(addedEnemy.ourBans, [ids[0]]);
  assert.throws(() => addBan(addedEnemy, bundle, "our", ids[0]), /already picked or banned/i);
  assert.throws(() => addBan(addedEnemy, bundle, "our", ids[1]), /already picked or banned/i);
  assert.throws(() => addBan(addedEnemy, bundle, "our", 99999), /unknown hero/i);

  const pickedState = addPick(addedEnemy, bundle, "our", ids[2]);
  assert.throws(() => addBan(pickedState, bundle, "enemy", ids[2]), /already picked or banned/i);

  state = addedEnemy;
  for (const id of ids.slice(2, 6)) state = addBan(state, bundle, "our", id);
  assert.equal(state.ourBans.length, 5);
  assert.throws(() => addBan(state, bundle, "our", ids[6]), /ban slots are full/i);

  const removed = removeBan(state, "our", ids[2]);
  assert.deepEqual(removed.ourBans, [ids[0], ids[3], ids[4], ids[5]]);
  assert.equal(state.ourBans.length, 5);
  const removingMissing = removeBan(state, "enemy", 123456);
  assert.deepEqual(removingMissing.enemyBans, [ids[1]]);
});

test("draft helpers update preferences and selection immutably", () => {
  const bundle = makeBundle({ heroCount: 20 });
  let state = createEmptyDraft(bundle);
  const hero = findHeroForLane(bundle, "roam");
  state = addPick(state, bundle, "our", hero);
  state = addBan(state, bundle, "our", findHeroForLane(bundle, "mid", new Set([hero])));
  state = setOurSide(state, "red");
  state = setLaneFocus(state, "gold");
  const sel = { heroId: hero, lane: "roam", tab: "pick" };
  const selected = selectCandidate(state, sel);
  assert.deepEqual(selected.selected, sel);
  assert.equal(state.selected, null);

  const tabbed = setTab(selected, "ban");
  assert.equal(tabbed.tab, "ban");
  assert.equal(tabbed.selected, null);

  const reset = resetBoard(tabbed, bundle);
  assert.equal(reset.ourSide, "red");
  assert.equal(reset.laneFocus, "gold");
  assert.equal(reset.tab, "ban");
  assert.equal(reset.selected, null);
  assert.deepEqual(reset.ourBans, []);
  assert.deepEqual(reset.enemyBans, []);
  for (const lane of bundle.lanes) {
    assert.equal(reset.ourPicks[lane], null);
    assert.equal(reset.enemyPicks[lane], null);
  }
  assert.equal(tabbed.tab, "ban");
  assert.equal(tabbed.laneFocus, "gold");

  assert.throws(() => setLaneFocus(state, "top"), /invalid lane focus/i);
  assert.throws(() => setTab(state, "draft"), /invalid tab/i);
  assert.throws(() => setOurSide(state, "green"), /invalid side/i);
});

test("serialize and deserialize roundtrip, dropping selection and extra fields", () => {
  const bundle = makeBundle({ heroCount: 24 });
  let state = createEmptyDraft(bundle);
  const roamHero = findHeroForLane(bundle, "roam");
  state = addPick(state, bundle, "our", roamHero, "roam");
  const enemyHero = findHeroForLane(bundle, "gold", new Set([roamHero]));
  state = addPick(state, bundle, "enemy", enemyHero, "gold");
  const banHero = findHeroForLane(bundle, "mid", new Set([roamHero, enemyHero]));
  state = addBan(state, bundle, "enemy", banHero);
  state = setOurSide(state, "red");
  state = setLaneFocus(state, "mid");
  state = setTab(state, "ban");
  state = selectCandidate(state, { heroId: roamHero, lane: "roam", tab: "pick" });
  state.history = ["not", "serialized"];

  const serialized = serializeDraft(state);
  const raw = JSON.parse(serialized);
  assert.deepEqual(Object.keys(raw).sort(), [
    "enemyBans",
    "enemyPicks",
    "laneFocus",
    "ourBans",
    "ourPicks",
    "ourSide",
    "tab",
    "version",
  ]);
  assert.equal(raw.selected, undefined);
  assert.equal(raw.history, undefined);

  const restored = deserializeDraft(serialized, bundle);
  assert.equal(restored.selected, null);
  assert.equal(restored.ourSide, "red");
  assert.equal(restored.laneFocus, "mid");
  assert.equal(restored.tab, "ban");
  assert.equal(restored.ourPicks.roam, roamHero);
  assert.equal(restored.enemyPicks.gold, enemyHero);
  assert.deepEqual(restored.enemyBans, [banHero]);
  assert.deepEqual(restored.ourBans, []);
  assert.deepEqual(restored.ourPicks, state.ourPicks);
  assert.deepEqual(restored.enemyPicks, state.enemyPicks);
});

test("deserializeDraft returns an empty draft for corrupt or wrong-version input", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const empty = createEmptyDraft(bundle);
  for (const bad of ["", "{", "null", "[]", "42", '"text"', JSON.stringify({ version: 2, ourPicks: {} })]) {
    assert.deepEqual(deserializeDraft(bad, bundle), empty, `input ${bad}`);
  }
  assert.deepEqual(deserializeDraft(undefined, bundle), empty);
});

test("deserializeDraft sanitises invalid heroes, lanes, duplicates, bans and enums", () => {
  const bundle = makeBundle({ heroCount: 26 });
  const roamHero = findHeroForLane(bundle, "roam");
  const used = new Set([roamHero]);
  const goldHero = findHeroForLane(bundle, "gold", used);
  used.add(goldHero);
  const ineligibleForExp = bundle.heroes.find((h) => !h.lanes.includes("exp") && !used.has(h.id));
  const banned = [];
  for (const hero of bundle.heroes) {
    if (banned.length === 12) break;
    if (!used.has(hero.id)) {
      banned.push(hero.id);
      used.add(hero.id);
    }
  }
  const raw = {
    version: 1,
    ourSide: "green",
    laneFocus: "top",
    tab: "draft",
    ourPicks: {
      roam: roamHero,
      gold: 9999,
      jungle: roamHero, // duplicate of the roam pick
      mid: null,
    },
    enemyPicks: {
      roam: roamHero, // duplicate of our pick
      gold: goldHero,
      exp: ineligibleForExp.id,
      jungle: "not-a-number",
    },
    ourBans: [roamHero, 8888, ...banned.slice(0, 7)],
    enemyBans: [goldHero, ...banned.slice(5, 12)],
  };
  const state = deserializeDraft(JSON.stringify(raw), bundle);
  assert.equal(state.version, 1);
  assert.equal(state.ourSide, "blue");
  assert.equal(state.laneFocus, "all");
  assert.equal(state.tab, "pick");
  assert.equal(state.selected, null);
  assert.equal(state.ourPicks.roam, roamHero);
  assert.equal(state.ourPicks.gold, null);
  assert.equal(state.ourPicks.jungle, null);
  assert.equal(state.ourPicks.mid, null);
  assert.equal(state.enemyPicks.roam, null);
  assert.equal(state.enemyPicks.gold, goldHero);
  assert.equal(state.enemyPicks.exp, null);
  assert.equal(state.enemyPicks.jungle, null);
  assert.deepEqual(state.ourBans, banned.slice(0, 5));
  assert.equal(state.enemyBans.length, 5);
  assert.deepEqual(state.enemyBans, banned.slice(5, 10));
  const all = [
    ...Object.values(state.ourPicks).filter((v) => v !== null),
    ...Object.values(state.enemyPicks).filter((v) => v !== null),
    ...state.ourBans,
    ...state.enemyBans,
  ];
  assert.equal(new Set(all).size, 12);
});

test("deserializeDraft tolerates non-object pick maps and non-array bans", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const state = deserializeDraft(
    JSON.stringify({
      version: 1,
      ourSide: "blue",
      ourPicks: [],
      enemyPicks: "nope",
      ourBans: "not-an-array",
      enemyBans: { 0: 1 },
      laneFocus: "all",
      tab: "pick",
    }),
    bundle
  );
  const empty = createEmptyDraft(bundle);
  assert.deepEqual(state, empty);
});

test("every state mutation returns a new object and leaves the input snapshot intact", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const base = createEmptyDraft(bundle);
  const snapshot = JSON.stringify(base);
  const h1 = findHeroForLane(bundle, "roam");
  const h2 = findHeroForLane(bundle, "gold", new Set([h1]));
  const steps = [
    addPick(base, bundle, "our", h1),
    addBan(base, bundle, "our", h2),
    setLaneFocus(base, "mid"),
    setTab(base, "ban"),
    setOurSide(base, "red"),
    selectCandidate(base, { heroId: h1, tab: "pick", lane: "roam" }),
    resetBoard(base, bundle),
    removePick(addPick(base, bundle, "our", h1), "our", bestAutoLane(bundle, base, bundle.heroes.find((h) => h.id === h1))),
    removeBan(addBan(base, bundle, "enemy", h2), "enemy", h2),
  ];
  for (const next of steps) {
    assert.equal(JSON.stringify(base), snapshot);
    assert.notEqual(next, base);
  }
});
