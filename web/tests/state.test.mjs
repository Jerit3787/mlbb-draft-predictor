import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle, findHeroForLane, LANES } from "./helpers.mjs";
import { recommendBans } from "../js/engine.js";
import {
  createEmptyDraft,
  addPick,
  removePick,
  addBan,
  removeBan,
  setLaneFocus,
  setTab,
  setPreference,
  setOurSide,
  setModelLens,
  RANK_TIERS,
  DEFAULT_RANK_TIER,
  setRankTier,
  canAssignFlex,
  movePick,
  addEnemyFlex,
  removeEnemyFlex,
  assignEnemyFlex,
  selectCandidate,
  resetBoard,
  desiredTab,
  tabOrder,
  stateHasAnyPick,
  applyAutoTab,
  undoDraft,
  restoreDraftFromStorage,
  boardSnapshot,
  restoreBoard,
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
    "enemyFlex",
    "enemyPicks",
    "laneFocus",
    "modelLens",
    "ourBans",
    "ourPicks",
    "ourSide",
    "party",
    "partyLanes",
    "poolOnly",
    "preferPool",
    "prioritizeBan",
    "rankTier",
    "selected",
    "soundsEnabled",
    "tab",
    "version",
  ]);
  assert.equal(state.version, 5);
  assert.deepEqual(state.enemyFlex, []);
  assert.equal(state.modelLens, "ranked");
  assert.equal(state.ourSide, "blue");
  assert.equal(state.laneFocus, "all");
  assert.equal(state.tab, "ban");
  assert.equal(state.selected, null);
  assert.equal(state.preferPool, true);
  assert.equal(state.poolOnly, false);
  assert.equal(state.prioritizeBan, true);
  assert.equal(state.soundsEnabled, true);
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
  // An explicit off-lane choice is accepted (off-meta lanes happen in real matches).
  const offLane = LANES.find((l) => !flex.lanes.includes(l));
  const offLanePick = addPick(state, bundle, "our", flex.id, offLane);
  assert.equal(offLanePick.ourPicks[offLane], flex.id);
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
  assert.throws(() => addBan(addedEnemy, bundle, "our", ids[0]), /already/i);
  // Cross-side duplicate bans are allowed (blind ranked bans).
  const shared = addBan(addedEnemy, bundle, "our", ids[1]);
  assert.deepEqual(shared.ourBans, [ids[0], ids[1]]);
  assert.deepEqual(shared.enemyBans, [ids[1]]);
  assert.throws(() => addBan(addedEnemy, bundle, "our", 99999), /unknown hero/i);

  const pickedState = addPick(addedEnemy, bundle, "our", ids[2]);
  assert.throws(() => addBan(pickedState, bundle, "enemy", ids[2]), /already picked/i);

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
    "enemyFlex",
    "enemyPicks",
    "laneFocus",
    "modelLens",
    "ourBans",
    "ourPicks",
    "ourSide",
    "party",
    "partyLanes",
    "poolOnly",
    "preferPool",
    "prioritizeBan",
    "rankTier",
    "soundsEnabled",
    "tab",
    "version",
  ]);
  assert.equal(raw.selected, undefined);
  assert.equal(raw.history, undefined);
  assert.equal(raw.version, 5);
  assert.deepEqual(raw.enemyFlex, []);
  assert.equal(raw.modelLens, "ranked");
  assert.equal(raw.preferPool, true);
  assert.equal(raw.poolOnly, false);
  assert.equal(raw.prioritizeBan, true);
  assert.equal(raw.soundsEnabled, true);

  const restored = deserializeDraft(serialized, bundle);
  assert.equal(restored.version, 5);
  assert.deepEqual(restored.enemyFlex, []);
  assert.equal(restored.modelLens, "ranked");
  assert.equal(restored.selected, null);
  assert.equal(restored.preferPool, true);
  assert.equal(restored.poolOnly, false);
  assert.equal(restored.prioritizeBan, true);
  assert.equal(restored.soundsEnabled, true);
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
  for (const bad of ["", "{", "null", "[]", "42", '"text"', JSON.stringify({ version: 99, ourPicks: {} })]) {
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
  used.add(ineligibleForExp.id);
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
  assert.equal(state.version, 5);
  assert.equal(state.ourSide, "blue");
  assert.equal(state.laneFocus, "all");
  assert.equal(state.tab, "pick");
  assert.equal(state.selected, null);
  assert.equal(state.preferPool, true);
  assert.equal(state.poolOnly, false);
  assert.equal(state.prioritizeBan, true);
  assert.equal(state.soundsEnabled, true);
  assert.equal(state.ourPicks.roam, roamHero);
  assert.equal(state.ourPicks.gold, null);
  assert.equal(state.ourPicks.jungle, null);
  assert.equal(state.ourPicks.mid, null);
  assert.equal(state.enemyPicks.roam, null);
  assert.equal(state.enemyPicks.gold, goldHero);
  // Off-lane picks survive a reload; only unknown heroes are dropped.
  assert.equal(state.enemyPicks.exp, ineligibleForExp.id);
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
  assert.equal(all.length, 13);
  assert.equal(new Set(all).size, 13);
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
      party: 1,
      partyLanes: [],
      tab: "pick",
    }),
    bundle
  );
  const empty = createEmptyDraft(bundle);
  assert.deepEqual(state, { ...empty, tab: "pick" });
});

test("tabOrder orders tabs by prioritizeBan preference", () => {
  assert.deepEqual(tabOrder(true), ["ban", "pick", "strategy"]);
  assert.deepEqual(tabOrder(false), ["pick", "ban", "strategy"]);
});

test("stateHasAnyPick and applyAutoTab follow prioritizeBan and autoTab state", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const base = createEmptyDraft(bundle);
  assert.equal(stateHasAnyPick(base), false);
  assert.equal(stateHasAnyPick({ ...base, enemyBans: [1] }), false, "bans alone are not picks");

  const hero = findHeroForLane(bundle, "roam");
  const picked = addPick(base, bundle, "our", hero);
  assert.equal(stateHasAnyPick(picked), true);
  const enemyPicked = addPick(base, bundle, "enemy", hero);
  assert.equal(stateHasAnyPick(enemyPicked), true);

  const selected = selectCandidate({ ...picked, tab: "ban" }, { heroId: hero, lane: "roam", tab: "ban" });
  const auto = applyAutoTab(selected, true);
  assert.equal(auto.tab, "pick");
  assert.equal(auto.selected, null);

  const emptySelected = selectCandidate({ ...base, tab: "pick" }, { heroId: hero, lane: "roam", tab: "pick" });
  const backToBan = applyAutoTab(emptySelected, true);
  assert.equal(backToBan.tab, "ban");
  assert.equal(backToBan.selected, null);

  const unchangedTab = applyAutoTab({ ...base, tab: "ban", selected: { heroId: hero } }, true);
  assert.equal(unchangedTab.tab, "ban");
  assert.deepEqual(unchangedTab.selected, { heroId: hero }, "selection kept when tab does not change");

  assert.equal(applyAutoTab(selected, false).tab, "ban", "autoTab=false keeps the current tab");
  assert.equal(applyAutoTab(selected, false).selected.heroId, hero);
  const noPriority = applyAutoTab({ ...picked, prioritizeBan: false, tab: "ban" }, true);
  assert.equal(noPriority.tab, "ban");
});

test("undoDraft restores board snapshots and recomputes tab only while auto-tab is active", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const roamHero = findHeroForLane(bundle, "roam");
  const goldHero = findHeroForLane(bundle, "gold", new Set([roamHero]));
  const empty = createEmptyDraft(bundle);
  const emptySnapshot = boardSnapshot(empty);
  let state = addPick(empty, bundle, "our", roamHero, "roam");
  state = setPreference(state, "preferPool", false);
  state = setTab(state, "strategy");
  state = selectCandidate(state, { heroId: roamHero, lane: "roam", tab: "strategy" });

  const undone = undoDraft(state, emptySnapshot, true);
  assert.equal(undone.ourPicks.roam, null);
  assert.equal(undone.preferPool, false);
  assert.equal(undone.tab, "ban");
  assert.equal(undone.selected, null);

  const keptTab = undoDraft(state, emptySnapshot, false);
  assert.equal(keptTab.tab, "strategy");
  assert.equal(keptTab.selected, null);

  const withPickSnapshot = boardSnapshot(addPick(empty, bundle, "our", goldHero, "gold"));
  const withPickState = addPick(state, bundle, "enemy", findHeroForLane(bundle, "mid", new Set([roamHero, goldHero])), "mid");
  const undoneToPick = undoDraft(withPickState, withPickSnapshot, true);
  assert.equal(undoneToPick.ourPicks.gold, goldHero);
  assert.equal(undoneToPick.enemyPicks.mid, null);
  assert.equal(undoneToPick.preferPool, false);
  assert.equal(undoneToPick.tab, "pick");
});

test("restoreDraftFromStorage treats corrupt or effectively empty saves as fresh", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const empty = createEmptyDraft(bundle);
  for (const bad of ["", "{", "null", "[]", "42", JSON.stringify({ version: 99 })]) {
    const result = restoreDraftFromStorage(bad, bundle);
    assert.deepEqual(result.draft, empty, `input ${bad}`);
    assert.equal(result.restored, false, `input ${bad}`);
  }
  const none = restoreDraftFromStorage(undefined, bundle);
  assert.deepEqual(none.draft, empty);
  assert.equal(none.restored, false);

  const emptyWithPref = serializeDraft(setPreference(empty, "preferPool", false));
  const prefOnly = restoreDraftFromStorage(emptyWithPref, bundle);
  assert.equal(prefOnly.restored, false, "empty board with changed prefs is effectively fresh");
  assert.equal(prefOnly.draft.preferPool, false);
  assert.equal(prefOnly.draft.tab, "ban");

  const emptyPickTab = restoreDraftFromStorage(
    JSON.stringify({ ...JSON.parse(serializeDraft(empty)), tab: "pick" }),
    bundle
  );
  assert.equal(emptyPickTab.restored, false);

  const hero = findHeroForLane(bundle, "roam");
  const withPick = serializeDraft(addPick(empty, bundle, "our", hero, "roam"));
  const restored = restoreDraftFromStorage(withPick, bundle);
  assert.equal(restored.restored, true);
  assert.equal(restored.draft.ourPicks.roam, hero);

  const withBan = serializeDraft(addBan(empty, bundle, "our", hero));
  const restoredBan = restoreDraftFromStorage(withBan, bundle);
  assert.equal(restoredBan.restored, true);
  assert.deepEqual(restoredBan.draft.ourBans, [hero]);

  const v1 = JSON.stringify({
    version: 1,
    ourPicks: { roam: hero },
    enemyPicks: {},
    ourBans: [],
    enemyBans: [],
    tab: "ban",
  });
  const restoredV1 = restoreDraftFromStorage(v1, bundle);
  assert.equal(restoredV1.restored, true);
  assert.equal(restoredV1.draft.version, 5);
  assert.equal(restoredV1.draft.tab, "ban");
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

test("duplicate ban across teams is allowed and blocks picks once", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const hero = bundle.heroes[0].id;
  let state = createEmptyDraft(bundle);
  state = addBan(state, bundle, "our", hero);
  state = addBan(state, bundle, "enemy", hero);
  assert.deepEqual(state.ourBans, [hero]);
  assert.deepEqual(state.enemyBans, [hero]);
  assert.throws(() => addBan(state, bundle, "our", hero), /already/i);
  assert.throws(() => addBan(state, bundle, "enemy", hero), /already/i);
  assert.throws(() => addPick(state, bundle, "our", hero), /already picked or banned/i);

  const removed = removeBan(state, "enemy", hero);
  assert.deepEqual(removed.ourBans, [hero]);
  assert.deepEqual(removed.enemyBans, []);
  assert.deepEqual(state.enemyBans, [hero], "input state must not be mutated");
});

test("deserialize v2 allows shared bans while deduping per side and capping", () => {
  const bundle = makeBundle({ heroCount: 26 });
  const roamHero = findHeroForLane(bundle, "roam");
  const goldHero = findHeroForLane(bundle, "gold", new Set([roamHero]));
  const picked = new Set([roamHero, goldHero]);
  const unused = bundle.heroes.map((h) => h.id).filter((id) => !picked.has(id));
  const shared = unused[0];
  const raw = {
    version: 2,
    ourSide: "red",
    laneFocus: "gold",
    tab: "strategy",
    preferPool: false,
    poolOnly: true,
    prioritizeBan: false,
    soundsEnabled: false,
    ourPicks: { roam: roamHero },
    enemyPicks: { gold: goldHero },
    ourBans: [shared, shared, roamHero, ...unused.slice(1, 7)],
    enemyBans: [shared, ...unused.slice(2, 8)],
  };
  const state = deserializeDraft(JSON.stringify(raw), bundle);
  assert.equal(state.version, 5);
  assert.equal(state.tab, "strategy");
  assert.equal(state.preferPool, false);
  assert.equal(state.poolOnly, true);
  assert.equal(state.prioritizeBan, false);
  assert.equal(state.soundsEnabled, false);
  assert.equal(state.ourPicks.roam, roamHero);
  assert.equal(state.enemyPicks.gold, goldHero);
  assert.equal(state.ourBans.length, 5);
  assert.equal(state.enemyBans.length, 5);
  assert.equal(state.ourBans[0], shared);
  assert.equal(state.enemyBans[0], shared);
  assert.equal(new Set(state.ourBans).size, 5);
  assert.equal(new Set(state.enemyBans).size, 5);
  assert.ok(!state.ourBans.includes(roamHero));
  assert.ok(!state.enemyBans.includes(goldHero));
  assert.equal(state.selected, null);
});

test("deserialize v1 draft migrates to v2 defaults", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const roamHero = findHeroForLane(bundle, "roam");
  const goldHero = findHeroForLane(bundle, "gold", new Set([roamHero]));
  const banHero = findHeroForLane(bundle, "mid", new Set([roamHero, goldHero]));
  const raw = {
    version: 1,
    ourSide: "red",
    laneFocus: "roam",
    tab: "ban",
    ourPicks: { roam: roamHero },
    enemyPicks: { gold: goldHero },
    ourBans: [banHero],
    enemyBans: [],
    selected: { heroId: roamHero },
    preferPool: false,
    poolOnly: "yes",
    prioritizeBan: false,
    soundsEnabled: 0,
  };
  const state = deserializeDraft(JSON.stringify(raw), bundle);
  assert.equal(state.version, 5);
  assert.equal(state.ourSide, "red");
  assert.equal(state.laneFocus, "roam");
  assert.equal(state.tab, "ban");
  assert.equal(state.ourPicks.roam, roamHero);
  assert.equal(state.enemyPicks.gold, goldHero);
  assert.deepEqual(state.ourBans, [banHero]);
  assert.equal(state.selected, null);
  assert.equal(state.preferPool, true);
  assert.equal(state.poolOnly, false);
  assert.equal(state.prioritizeBan, true);
  assert.equal(state.soundsEnabled, true);

  const invalidTab = deserializeDraft(JSON.stringify({ ...raw, tab: "weird" }), bundle);
  assert.equal(invalidTab.tab, "pick");

  const strategyTab = deserializeDraft(JSON.stringify({ ...raw, tab: "strategy" }), bundle);
  assert.equal(strategyTab.tab, "pick", "v1 drafts must not carry the v2 strategy tab");
  assert.equal(strategyTab.version, 5);
});

test("setPreference validates and setTab supports strategy", () => {
  const bundle = makeBundle({ heroCount: 20 });
  const base = createEmptyDraft(bundle);
  const updated = setPreference(base, "preferPool", false);
  assert.equal(updated.preferPool, false);
  assert.equal(base.preferPool, true);
  assert.equal(updated.poolOnly, false);
  assert.throws(() => setPreference(base, "unknown", true), /invalid preference/i);
  assert.throws(() => setPreference(base, "poolOnly", "yes"), /boolean/i);
  assert.throws(() => setPreference(base, "prioritizeBan", 1), /boolean/i);

  const hero = findHeroForLane(bundle, "roam");
  const selected = selectCandidate(base, { heroId: hero, lane: "roam", tab: "ban" });
  const strategy = setTab(selected, "strategy");
  assert.equal(strategy.tab, "strategy");
  assert.equal(strategy.selected, null);
  assert.throws(() => setTab(base, "draft"), /invalid tab/i);
});

test("resetBoard keeps preferences and chooses tab by prioritizeBan", () => {
  const bundle = makeBundle({ heroCount: 20 });
  let state = createEmptyDraft(bundle);
  const hero = findHeroForLane(bundle, "roam");
  state = addBan(state, bundle, "our", hero);
  state = setPreference(state, "prioritizeBan", false);
  state = setPreference(state, "preferPool", false);
  state = setPreference(state, "soundsEnabled", false);
  state = setOurSide(state, "red");
  state = setLaneFocus(state, "mid");
  const reset = resetBoard(state, bundle);
  assert.equal(reset.version, 5);
  assert.equal(reset.tab, "pick");
  assert.equal(reset.ourSide, "red");
  assert.equal(reset.laneFocus, "mid");
  assert.equal(reset.prioritizeBan, false);
  assert.equal(reset.preferPool, false);
  assert.equal(reset.poolOnly, false);
  assert.equal(reset.soundsEnabled, false);
  assert.deepEqual(reset.ourBans, []);
  assert.equal(reset.selected, null);
});

test("Epic has 3 bans for each team, Legend 4 and the ranks above 5", () => {
  const bundle = makeBundle();
  const ids = bundle.heroes.map((hero) => hero.id);
  for (const [tier, limit] of [["epic", 3], ["legend", 4], ["mythic", 5], ["honor", 5], ["glory", 5]]) {
    let state = setRankTier(createEmptyDraft(bundle), tier);
    for (let i = 0; i < limit; i += 1) {
      assert.equal(desiredTab(state, true), "ban", tier);
      state = addBan(state, bundle, "our", ids[i]);
      state = addBan(state, bundle, "enemy", ids[i]);
    }
    assert.equal(desiredTab(state, true), "pick", tier);
    for (const side of ["our", "enemy"]) assert.throws(() => addBan(state, bundle, side, ids[9]), /slots are full/);
    const recs = recommendBans(bundle, state);
    assert.deepEqual([recs.available, recs.reason], [false, `Your ${limit} ban slots are full.`]);
  }
});

test("a lower rank keeps the bans that are already logged", () => {
  const bundle = makeBundle();
  const ids = bundle.heroes.map((hero) => hero.id);
  let state = createEmptyDraft(bundle);
  for (const id of ids.slice(0, 5)) state = addBan(state, bundle, "our", id);
  state = setRankTier(state, "epic");
  assert.equal(state.ourBans.length, 5);
  assert.throws(() => addBan(state, bundle, "our", ids[6]), /slots are full/);
  state = removeBan(removeBan(removeBan(state, "our", ids[0]), "our", ids[1]), "our", ids[2]);
  assert.equal(addBan(state, bundle, "our", ids[6]).ourBans.length, 3);
});

test("desiredTab and board snapshots/restore", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const start = createEmptyDraft(bundle);
  const full = { roam: 1, jungle: 2, mid: 3, gold: 4, exp: 5 };
  assert.equal(desiredTab(start, true), "ban");
  assert.equal(desiredTab({ ...start, ourBans: [1, 2, 3, 4, 5], enemyBans: [6, 7, 8, 9] }, true), "ban");
  assert.equal(desiredTab({ ...start, ourBans: [1, 2, 3, 4, 5], enemyBans: [6, 7, 8, 9, 10] }, true), "pick");
  assert.equal(desiredTab({ ...start, enemyFlex: [1] }, true), "pick");
  assert.equal(desiredTab({ ...start, ourPicks: full }, true), "pick", "one full team is not a full draft");
  assert.equal(desiredTab({ ...start, ourPicks: full, enemyPicks: full }, true), "strategy");
  assert.equal(
    desiredTab({ ...start, ourPicks: full, enemyPicks: { ...full, exp: null }, enemyFlex: [9] }, true),
    "strategy",
    "an enemy without a lane yet still counts"
  );
  assert.equal(desiredTab(start, false), null);
  assert.equal(desiredTab({ ...start, ourPicks: full }, false), null);

  const roamHero = findHeroForLane(bundle, "roam");
  const goldHero = findHeroForLane(bundle, "gold", new Set([roamHero]));
  let state = createEmptyDraft(bundle);
  state = addPick(state, bundle, "our", roamHero, "roam");
  state = addBan(state, bundle, "enemy", goldHero);
  const snapshot = boardSnapshot(state);
  assert.deepEqual(snapshot.ourPicks, state.ourPicks);
  assert.notEqual(snapshot.ourPicks, state.ourPicks);
  assert.notEqual(snapshot.enemyBans, state.enemyBans);

  snapshot.ourPicks.roam = 9999;
  snapshot.enemyBans.push(8888);
  assert.equal(state.ourPicks.roam, roamHero);
  assert.deepEqual(state.enemyBans, [goldHero]);

  const latest = boardSnapshot(state);
  let changed = addPick(state, bundle, "enemy", findHeroForLane(bundle, "mid", new Set([roamHero, goldHero])), "mid");
  changed = setPreference(changed, "preferPool", false);
  changed = setPreference(changed, "prioritizeBan", false);
  changed = setTab(changed, "strategy");
  changed = setOurSide(changed, "red");
  changed = setLaneFocus(changed, "mid");
  changed = selectCandidate(changed, { heroId: roamHero, lane: "roam", tab: "pick" });

  const restored = restoreBoard(changed, latest);
  assert.equal(restored.version, 5);
  assert.deepEqual(restored.ourPicks, latest.ourPicks);
  assert.deepEqual(restored.enemyPicks, latest.enemyPicks);
  assert.deepEqual(restored.ourBans, latest.ourBans);
  assert.deepEqual(restored.enemyBans, latest.enemyBans);
  assert.equal(restored.preferPool, false);
  assert.equal(restored.prioritizeBan, false);
  assert.equal(restored.poolOnly, false);
  assert.equal(restored.soundsEnabled, true);
  assert.equal(restored.tab, "strategy");
  assert.equal(restored.ourSide, "red");
  assert.equal(restored.laneFocus, "mid");
  assert.equal(restored.selected, null);
  assert.equal(changed.enemyPicks.mid !== null, true, "input state unchanged");

  latest.enemyBans.push(7777);
  assert.ok(!restored.enemyBans.includes(7777));
});

test("setModelLens, v2->v3 migration, Undo and Reset preserve modelLens", () => {
  const bundle = makeBundle({ heroCount: 24 });
  const roamHero = findHeroForLane(bundle, "roam");
  let state = createEmptyDraft(bundle);
  assert.equal(state.modelLens, "ranked");

  const pro = setModelLens(state, "pro");
  assert.equal(pro.modelLens, "pro");
  assert.equal(state.modelLens, "ranked", "input unchanged");
  assert.throws(() => setModelLens(state, "classic"), /invalid model lens/i);

  // Reset preserves modelLens.
  const picked = addPick(pro, bundle, "our", roamHero, "roam");
  const reset = resetBoard(picked, bundle);
  assert.equal(reset.modelLens, "pro");
  assert.equal(reset.ourPicks.roam, null);

  // Undo restores board only and never reverts modelLens.
  const snap = boardSnapshot(state);
  const undone = undoDraft(picked, snap, true);
  assert.equal(undone.ourPicks.roam, null);
  assert.equal(undone.modelLens, "pro");

  // v2 draft migrates cleanly to v3 with modelLens="ranked" and keeps picks.
  const v2Payload = JSON.stringify({
    version: 2,
    ourSide: "red",
    ourPicks: { roam: roamHero },
    enemyPicks: {},
    ourBans: [],
    enemyBans: [],
    laneFocus: "all",
    party: 1,
    partyLanes: [],
    tab: "pick",
    preferPool: false,
    poolOnly: false,
    prioritizeBan: true,
    soundsEnabled: false,
  });
  const migrated = restoreDraftFromStorage(v2Payload, bundle);
  assert.equal(migrated.restored, true);
  assert.equal(migrated.draft.version, 5);
  assert.deepEqual(migrated.draft.enemyFlex, []);
  assert.equal(migrated.draft.modelLens, "ranked");
  assert.equal(migrated.draft.ourPicks.roam, roamHero);
  assert.equal(migrated.draft.preferPool, false);

  // Corrupt, null, or missing modelLens in v3 sanitizes to "ranked" without dropping picks.
  for (const badLens of ["classic", null, undefined]) {
    const payload = {
      version: 3,
      ourSide: "blue",
      ourPicks: { roam: roamHero },
      enemyPicks: {},
      ourBans: [],
      enemyBans: [],
    };
    if (badLens !== undefined) payload.modelLens = badLens;
    const sanitized = deserializeDraft(JSON.stringify(payload), bundle);
    assert.equal(sanitized.version, 5);
    assert.deepEqual(sanitized.enemyFlex, []);
    assert.equal(sanitized.modelLens, "ranked");
    assert.equal(sanitized.ourPicks.roam, roamHero);
  }
});

test("movePick moves and swaps flex heroes and rejects ineligible moves", () => {
  const base = makeBundle({ heroCount: 16 });
  const heroes = base.heroes.map((h, i) => {
    if (i === 0) return { ...h, lanes: ["roam", "exp"] };
    if (i === 1) return { ...h, lanes: ["exp", "roam"] };
    if (i === 2) return { ...h, lanes: ["mid"] };
    return h;
  });
  const bundle = { ...base, heroes };
  let state = createEmptyDraft(bundle);
  state = addPick(state, bundle, "our", 1, "roam");

  // Move to empty eligible lane
  const moved = movePick(state, bundle, "our", "roam", "exp");
  assert.equal(moved.ourPicks.roam, null);
  assert.equal(moved.ourPicks.exp, 1);
  assert.equal(state.ourPicks.roam, 1, "immutable");

  // Swap two mutually eligible heroes
  const both = addPick(moved, bundle, "our", 2, "roam");
  const swapped = movePick(both, bundle, "our", "exp", "roam");
  assert.equal(swapped.ourPicks.roam, 1);
  assert.equal(swapped.ourPicks.exp, 2);

  // Off-lane moves and swaps are explicit user choices and are allowed.
  const offLane = movePick(state, bundle, "our", "roam", "mid");
  assert.equal(offLane.ourPicks.mid, 1);
  assert.equal(offLane.ourPicks.roam, null);
  const withMid = addPick(state, bundle, "our", 3, "mid");
  const offSwap = movePick(withMid, bundle, "our", "roam", "mid");
  assert.equal(offSwap.ourPicks.mid, 1);
  assert.equal(offSwap.ourPicks.roam, 3);
  assert.throws(() => movePick(state, bundle, "our", "mid", "roam"), /no pick/i);
});

test("addPick auto-lane skips lanes Enemy Flex heroes need and falls back to off-lane", () => {
  const base = makeBundle({ heroCount: 16 });
  const heroes = base.heroes.map((h, i) => {
    if (i === 0) return { ...h, lanes: ["roam", "exp"] }; // hero 1: pick under test
    if (i === 1) return { ...h, lanes: ["exp"] }; // hero 2: enemy flex, needs exp
    if (i === 2) return { ...h, lanes: ["roam"] }; // hero 3
    return h;
  });
  const bundle = { ...base, heroes };
  let state = createEmptyDraft(bundle);
  state = addEnemyFlex(state, bundle, 2);

  // Even if exp scores higher for hero 1, the flex hero needs exp, so roam is chosen.
  const tuned = structuredClone(bundle);
  tuned.heroes[0].laneWinRates = { roam: 0.4, exp: 0.6 };
  const auto = addPick(state, tuned, "enemy", 1);
  assert.equal(auto.enemyPicks.roam, 1);
  assert.equal(auto.enemyPicks.exp, null);

  // With both of hero 1's lanes unusable, auto-lane places it in another open lane.
  let crowded = addPick(state, bundle, "enemy", 3, "roam");
  const fallback = addPick(crowded, bundle, "enemy", 1);
  const lane = LANES.find((l) => fallback.enemyPicks[l] === 1);
  assert.ok(lane && lane !== "roam" && lane !== "exp", `placed off-lane, got ${lane}`);

  // An explicit lane the flex hero needs is still refused.
  assert.throws(() => addPick(state, bundle, "enemy", 1, "exp"), /cannot assign/i);
});

test("enemyFlex add/assign/remove, backtracking constraints, v4 deserialization and Undo/Reset", () => {
  const base = makeBundle({ heroCount: 16 });
  const heroes = base.heroes.map((h, i) => {
    if (i === 0) return { ...h, lanes: ["roam", "exp"] };
    if (i === 1) return { ...h, lanes: ["exp"] };
    if (i === 2) return { ...h, lanes: ["roam"] };
    return h;
  });
  const bundle = { ...base, heroes };
  let state = createEmptyDraft(bundle);

  // Add hero 1 (roam/exp) and hero 2 (exp) to enemyFlex -> valid (1->roam, 2->exp)
  state = addEnemyFlex(state, bundle, 1);
  assert.deepEqual(state.enemyFlex, [1]);
  assert.equal(stateHasAnyPick(state), true);
  state = addEnemyFlex(state, bundle, 2);
  assert.deepEqual(state.enemyFlex, [1, 2]);

  // Adding hero 3 (roam only) makes [1(roam/exp), 2(exp), 3(roam)] unassignable -> must reject!
  assert.equal(canAssignFlex(bundle, state.enemyPicks, [1, 2, 3]), false);
  assert.throws(() => addEnemyFlex(state, bundle, 3), /cannot assign/i);

  // Picking hero 3 into enemy roam slot would also break existing enemyFlex [1, 2] -> must reject!
  assert.throws(() => addPick(state, bundle, "enemy", 3, "roam"), /cannot assign/i);

  // Cannot ban an enemyFlex hero
  assert.throws(() => addBan(state, bundle, "our", 1), /already picked/i);

  // Assign hero 1 to roam
  const snapBeforeAssign = boardSnapshot(state);
  const assigned = assignEnemyFlex(state, bundle, 1, "roam");
  assert.deepEqual(assigned.enemyFlex, [2]);
  assert.equal(assigned.enemyPicks.roam, 1);

  // Undo restores enemyFlex without touching modelLens
  const proAssigned = setModelLens(assigned, "pro");
  const undone = undoDraft(proAssigned, snapBeforeAssign, false);
  assert.deepEqual(undone.enemyFlex, [1, 2]);
  assert.equal(undone.enemyPicks.roam, null);
  assert.equal(undone.modelLens, "pro");

  // Remove and reset
  const removed = removeEnemyFlex(undone, 2);
  assert.deepEqual(removed.enemyFlex, [1]);
  const reset = resetBoard(removed, bundle);
  assert.deepEqual(reset.enemyFlex, []);
  assert.equal(reset.modelLens, "pro");

  // v4 deserialization drops unassignable / duplicate enemyFlex cleanly
  const v4Raw = JSON.stringify({
    version: 4,
    ourSide: "blue",
    ourPicks: {},
    enemyPicks: {},
    enemyFlex: [1, 1, 2, 3, 9999],
    ourBans: [],
    enemyBans: [],
    modelLens: "pro",
  });
  const parsed = deserializeDraft(v4Raw, bundle);
  assert.equal(parsed.version, 5);
  assert.deepEqual(parsed.enemyFlex, [1, 2]);
  assert.equal(parsed.modelLens, "pro");
});

test("restoreBoard changes side and lens only when the snapshot carries them", () => {
  const bundle = makeBundle();
  const state = { ...createEmptyDraft(bundle), ourSide: "red", modelLens: "pro" };
  const plain = restoreBoard(state, boardSnapshot(createEmptyDraft(bundle)));
  assert.equal(plain.ourSide, "red");
  assert.equal(plain.modelLens, "pro");
  const withView = restoreBoard(state, {
    ...boardSnapshot(createEmptyDraft(bundle)),
    ourSide: "blue",
    modelLens: "ranked",
  });
  assert.equal(withView.ourSide, "blue");
  assert.equal(withView.modelLens, "ranked");
  const badLens = restoreBoard(state, { ...boardSnapshot(state), modelLens: "zzz", ourSide: "x" });
  assert.equal(badLens.modelLens, "pro");
  assert.equal(badLens.ourSide, "red");
});

test("setRankTier, v4->v5 migration, Undo and Reset preserve rankTier", () => {
  const bundle = makeBundle();
  assert.deepEqual(RANK_TIERS, ["epic", "legend", "mythic", "honor", "glory"]);
  assert.equal(DEFAULT_RANK_TIER, "mythic");

  const empty = createEmptyDraft(bundle);
  assert.equal(empty.version, 5);
  assert.equal(empty.rankTier, "mythic");

  const selected = selectCandidate(empty, { heroId: 1, lane: "roam", tab: "pick" });
  const glory = setRankTier(selected, "glory");
  assert.equal(glory.rankTier, "glory");
  assert.deepEqual(glory.selected, selected.selected);
  assert.throws(() => setRankTier(empty, "bronze"), /invalid rank tier/i);

  // Serialize/deserialize roundtrip
  const rt = deserializeDraft(serializeDraft(glory), bundle);
  assert.equal(rt.version, 5);
  assert.equal(rt.rankTier, "glory");

  // v4 migration defaults rankTier to mythic
  const v4 = JSON.stringify({
    version: 4,
    ourSide: "red",
    ourPicks: {},
    enemyPicks: {},
    enemyFlex: [],
    ourBans: [],
    enemyBans: [],
    modelLens: "ranked",
  });
  const migrated = deserializeDraft(v4, bundle);
  assert.equal(migrated.version, 5);
  assert.equal(migrated.rankTier, "mythic");

  // Invalid stored v5 rankTier sanitises to mythic
  const badTier = deserializeDraft(JSON.stringify({ version: 5, rankTier: "bronze" }), bundle);
  assert.equal(badTier.rankTier, "mythic");

  // Ordinary Undo preserves rankTier; share-undo snapshot carrying rankTier restores it
  const snap = boardSnapshot(glory);
  const picked = addPick(glory, bundle, "our", bundle.heroes[0].id);
  const inEpic = setRankTier(picked, "epic");
  const undone = undoDraft(inEpic, snap, false);
  assert.equal(undone.rankTier, "epic");

  const restoredShare = restoreBoard(inEpic, { ...snap, rankTier: "glory" });
  assert.equal(restoredShare.rankTier, "glory");

  // Reset preserves rankTier
  const reset = resetBoard(inEpic, bundle);
  assert.equal(reset.rankTier, "epic");
});
