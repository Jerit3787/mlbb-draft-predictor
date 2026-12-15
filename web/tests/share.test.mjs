import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import { createEmptyDraft, undoDraft } from "../js/state.js";
import {
  SHARE_VERSION,
  encodeBoard,
  decodeBoard,
  applySharedBoard,
  shareTextFromHash,
  shareUndoSnapshot,
} from "../js/share.js";

const bundle = makeBundle({ heroCount: 40 });
const EMPTY = "-_-_-_-_-";

function draftWith(fields) {
  return { ...createEmptyDraft(bundle), ...fields };
}

const FULL = draftWith({
  ourSide: "blue",
  modelLens: "ranked",
  ourPicks: { roam: 1, jungle: 36, mid: null, gold: 3, exp: 4 },
  enemyPicks: { roam: 5, jungle: 6, mid: 7, gold: null, exp: null },
  enemyFlex: [9],
  ourBans: [12, 13],
  enemyBans: [14],
});

test("version", () => {
  assert.equal(SHARE_VERSION, "1");
});

test("round trip", () => {
  const text = encodeBoard(FULL, bundle);
  assert.equal(text, "1.b.ranked.1_10_-_3_4.5_6_7_-_-.9.c_d.e");
  const decoded = decodeBoard(text, bundle);
  assert.equal(decoded.dropped, 0);
  assert.deepEqual(decoded.board, {
    ourSide: "blue",
    modelLens: "ranked",
    rankTier: "mythic",
    ourPicks: FULL.ourPicks,
    enemyPicks: FULL.enemyPicks,
    enemyFlex: [9],
    ourBans: [12, 13],
    enemyBans: [14],
  });
});

test("empty board encodes and decodes", () => {
  const text = encodeBoard(createEmptyDraft(bundle), bundle);
  assert.equal(text, `1.b.ranked.${EMPTY}.${EMPTY}...`);
  const { board, dropped } = decodeBoard(text, bundle);
  assert.equal(dropped, 0);
  assert.deepEqual(board.ourBans, []);
  assert.deepEqual(board.enemyFlex, []);
});

test("both teams banning the same hero keeps both bans", () => {
  const { board, dropped } = decodeBoard(`1.b.ranked.${EMPTY}.${EMPTY}..c.c`, bundle);
  assert.equal(dropped, 0);
  assert.deepEqual(board.ourBans, [12]);
  assert.deepEqual(board.enemyBans, [12]);
});

test("unknown heroes are skipped and counted", () => {
  const { board, dropped } = decodeBoard(`1.b.ranked.1_2_-_-_-.zz_-_-_-_-...`, bundle);
  assert.equal(dropped, 1);
  assert.equal(board.enemyPicks.roam, null);
  assert.equal(board.ourPicks.jungle, 2);
});

test("conflicts are dropped", () => {
  const bannedAndPicked = decodeBoard(`1.b.ranked.5_-_-_-_-.${EMPTY}..5.`, bundle);
  assert.equal(bannedAndPicked.dropped, 1);
  assert.equal(bannedAndPicked.board.ourPicks.roam, null);
  assert.deepEqual(bannedAndPicked.board.ourBans, [5]);

  const pickedTwice = decodeBoard(`1.b.ranked.5_-_-_-_-.5_-_-_-_-...`, bundle);
  assert.equal(pickedTwice.dropped, 1);
  assert.equal(pickedTwice.board.ourPicks.roam, 5);
  assert.equal(pickedTwice.board.enemyPicks.roam, null);

  const sameTeamTwice = decodeBoard(`1.b.ranked.${EMPTY}.${EMPTY}..c_c.`, bundle);
  assert.equal(sameTeamTwice.dropped, 1);
  assert.deepEqual(sameTeamTwice.board.ourBans, [12]);

  const sixBans = decodeBoard(`1.b.ranked.${EMPTY}.${EMPTY}..1_2_3_4_5_6.`, bundle);
  assert.equal(sixBans.dropped, 1);
  assert.deepEqual(sixBans.board.ourBans, [1, 2, 3, 4, 5]);

  // Hero 8 only plays Mid, which the enemy already filled.
  const flexNoFit = decodeBoard(`1.b.ranked.${EMPTY}.-_-_7_-_-.8..`, bundle);
  assert.equal(flexNoFit.dropped, 1);
  assert.deepEqual(flexNoFit.board.enemyFlex, []);
});

test("lens and side", () => {
  const { board } = decodeBoard(`1.r.zzz.${EMPTY}.${EMPTY}...`, bundle);
  assert.equal(board.modelLens, null);
  assert.equal(board.ourSide, "red");
  assert.equal(decodeBoard(`1.b.pro.${EMPTY}.${EMPTY}...`, bundle).board.modelLens, "pro");
});

test("unreadable links", () => {
  for (const text of [
    `2.b.ranked.${EMPTY}.${EMPTY}...`,
    "1.b.ranked",
    `1.x.ranked.${EMPTY}.${EMPTY}...`,
    `1.b.ranked.-_-_-.${EMPTY}...`,
    "",
    "garbage",
    null,
  ]) {
    assert.equal(decodeBoard(text, bundle), null, String(text));
  }
});

test("applying a shared board keeps preferences", () => {
  const state = draftWith({
    preferPool: false,
    soundsEnabled: false,
    tab: "pick",
    laneFocus: "mid",
    modelLens: "pro",
    selected: { heroId: 3 },
  });
  const { board } = decodeBoard(encodeBoard(FULL, bundle), bundle);
  const next = applySharedBoard(state, { ...board, modelLens: null });
  assert.equal(next.preferPool, false);
  assert.equal(next.soundsEnabled, false);
  assert.equal(next.tab, "pick");
  assert.equal(next.laneFocus, "mid");
  assert.equal(next.modelLens, "pro");
  assert.equal(next.selected, null);
  assert.deepEqual(next.ourPicks, FULL.ourPicks);
  assert.deepEqual(next.enemyFlex, [9]);
  assert.equal(applySharedBoard(state, board).modelLens, "ranked");
});

test("hash parsing", () => {
  assert.equal(shareTextFromHash("#d=1.b.ranked...."), "1.b.ranked....");
  assert.equal(shareTextFromHash("#d=1.b.ranked.a%5Fb"), "1.b.ranked.a_b");
  assert.equal(shareTextFromHash("#x=1"), null);
  assert.equal(shareTextFromHash(""), null);
  assert.equal(shareTextFromHash("#d="), null);
  assert.equal(shareTextFromHash("#d=%E0%A4%A"), null);
});

test("undo after loading a shared link restores side and lens too", () => {
  const mine = draftWith({ ourSide: "blue", modelLens: "ranked", ourBans: [20] });
  const { board } = decodeBoard(`1.r.pro.1_-_-_-_-.${EMPTY}...`, bundle);
  const loaded = applySharedBoard(mine, board);
  assert.equal(loaded.ourSide, "red");
  assert.equal(loaded.modelLens, "pro");
  const undone = undoDraft(loaded, shareUndoSnapshot(mine), false);
  assert.equal(undone.ourSide, "blue");
  assert.equal(undone.modelLens, "ranked");
  assert.deepEqual(undone.ourBans, [20]);
  assert.equal(undone.ourPicks.roam, null);
});

test("trailing empty sections may be cut off by chat apps", () => {
  const full = `1.b.ranked.1_-_-_-_-.${EMPTY}...`;
  for (const cut of [full.slice(0, -1), full.slice(0, -2), full.slice(0, -3)]) {
    const decoded = decodeBoard(cut, bundle);
    assert.ok(decoded, cut);
    assert.equal(decoded.board.ourPicks.roam, 1);
    assert.deepEqual(decoded.board.enemyBans, []);
  }
  const withBans = decodeBoard(`1.b.ranked.${EMPTY}.${EMPTY}..c`, bundle);
  assert.deepEqual(withBans.board.ourBans, [12]);
  assert.deepEqual(withBans.board.enemyBans, []);
  assert.equal(decodeBoard(`1.b.ranked.${EMPTY}`, bundle), null);
});

test("share links omit 9th section for mythic and roundtrip non-mythic rankTier with undo", () => {
  const gloryDraft = draftWith({
    ourSide: "red",
    modelLens: "ranked",
    rankTier: "glory",
    ourPicks: { roam: 1, jungle: null, mid: null, gold: null, exp: null },
  });
  const encoded = encodeBoard(gloryDraft, bundle);
  assert.ok(encoded.endsWith(".glory"), encoded);
  const decoded = decodeBoard(encoded, bundle);
  assert.equal(decoded.dropped, 0);
  assert.equal(decoded.board.rankTier, "glory");

  // Corrupt 9th section is rejected
  assert.equal(decodeBoard(`1.b.ranked.${EMPTY}.${EMPTY}....bronze`, bundle), null);

  // Applying and undoing restores previous rankTier
  const mine = draftWith({ ourSide: "blue", modelLens: "ranked", rankTier: "epic", ourBans: [20] });
  const loaded = applySharedBoard(mine, decoded.board);
  assert.equal(loaded.rankTier, "glory");
  const undone = undoDraft(loaded, shareUndoSnapshot(mine), false);
  assert.equal(undone.rankTier, "epic");
  assert.deepEqual(undone.ourBans, [20]);
});
