import test from "node:test";
import assert from "node:assert/strict";
import {
  pickReason,
  proReason,
  chanceNotes,
  chanceParts,
  shapeText,
  signedPoints,
  banReason,
  pickBar,
  banBar,
  damageWords,
  roleWords,
  planRows,
} from "../js/wording.js";

const row = (breakdown, counterDropPp = 1.5) => ({
  breakdown,
  counterDropPp,
  counterAware: true,
  worstReply: { heroId: 1 },
});

const EVEN = { strength: 0, goodInto: null, weakTo: null, pairsWith: null, clashesWith: null, addsFrontline: false };
const reason = (edges, drop, options) =>
  pickReason(row({}, drop), { ...EVEN, ...edges }, { nameOf: (id) => `Hero ${id}`, ...options });

test("pickReason names the hero behind each strength and drawback", () => {
  assert.equal(reason({ strength: 1, goodInto: 4, weakTo: 5 }), "Strong in Mythic, good into Hero 4, but weak to Hero 5");
  assert.equal(reason({ pairsWith: 2, addsFrontline: true }), "Pairs well with Hero 2, adds a frontline");
  assert.equal(reason({ strength: 1, clashesWith: 3 }, 3, { tierLabel: "Epic" }), "Strong in Epic, but pairs badly with Hero 3, easy to counter");
  assert.equal(reason({ strength: -1 }, 1.5, { wrDeltaPp: -1 }), "Weaker in Mythic, win rate down 1.0 points");
});

test("pickReason keeps to two of each and does not contradict itself", () => {
  assert.equal(reason({ strength: 1, goodInto: 4, pairsWith: 2 }, 0.4, { wrDeltaPp: 1.6 }), "Strong in Mythic, good into Hero 4");
  assert.equal(reason({ strength: 1 }, 0.4), "Strong in Mythic, hard to counter");
  assert.equal(reason({ strength: 1, weakTo: 5 }, 0.4), "Strong in Mythic, but weak to Hero 5");
  assert.equal(reason({}), "No single reason stands out");
});

test("proReason gives the pro record", () => {
  assert.equal(proReason({ picks: 309, winRate: 0.489 }), "Won 48.9% of 309 pro games");
  assert.equal(proReason({ picks: 1, winRate: 1 }), "Won 100.0% of 1 pro game");
  assert.equal(proReason({ picks: 0, winRate: 0 }), "No recent pro games");
  assert.equal(proReason(undefined), "No recent pro games");
});

test("banReason gives ban and pick rates, plus a trend when there is one", () => {
  assert.equal(
    banReason({ banRate: 0.206, pickRate: 0.01 }),
    "Banned in 20.6% of Mythic games, picked in 1.0%"
  );
  assert.equal(
    banReason({ banRate: 0.073, pickRate: 0.018 }, { tierLabel: "Honor", banDeltaPp: -5 }),
    "Banned in 7.3% of Honor games, picked in 1.8%. Bans down 5.0 points"
  );
  assert.equal(banReason({}), "Banned in 0.0% of Mythic games, picked in 0.0%");
});

test("bars keep near-ties looking like ties and never vanish", () => {
  assert.equal(pickBar(0.563, 0.563), 100);
  assert.equal(pickBar(0.56, 0.563), 97);
  assert.equal(pickBar(0.3, 0.563), 3);
  assert.equal(pickBar(0.42, 0.45), 70, "the same gap looks the same below 50%");
  assert.equal(pickBar(0.6, 0.55), 100, "a pool hero ranked below a better one stays in the track");
  assert.equal(banBar(2, 4), 50);
  assert.equal(banBar(0.1, 0.1), 10, "a tiny best ban does not fill the bar");
  assert.equal(banBar(0, 1.1), 3);
  assert.equal(banBar(-1, 0), 3);
});

test("damage and roles read as words", () => {
  assert.equal(damageWords({ physical: 3, magic: 1, mixed: 0 }), "3 physical, 1 magic");
  assert.equal(damageWords({}), "\u2014");
  assert.equal(roleWords({ tank: 2, marksman: 1, mage: 0 }), "2 tanks, 1 marksman");
  assert.equal(roleWords(null), "\u2014");
});

const team = (over = {}) => ({
  pickedCount: 5,
  earlyWinRate: 0.52,
  lateWinRate: 0.5,
  hardCcSkills: 6,
  ccSkills: 6,
  frontline: 2,
  damageMix: { physical: 4, magic: 1, mixed: 0 },
  roleCounts: { tank: 1 },
  ...over,
});
const diffOf = (over = {}) => ({
  earlyWinRatePp: 3,
  lateWinRatePp: -0.8,
  hardCcSkills: -2,
  frontline: 0,
  ...over,
});
const noteFor = (rows, start) => rows.find((r) => r.label.startsWith(start)).note;

test("planRows says what each comparison means", () => {
  const rows = planRows({ ours: team(), theirs: team(), diff: diffOf() });
  assert.equal(noteFor(rows, "Early"), "Look for early fights");
  assert.equal(noteFor(rows, "Late"), "Try to finish before it gets late");
  assert.equal(noteFor(rows, "Hard"), "Expect to be locked down");
  assert.equal(noteFor(rows, "Frontline"), "Even");
  assert.equal(noteFor(rows, "Damage"), "Armour works well against them");
  assert.equal(rows.some((r) => r.label === "Picks so far"), false);
});

test("planRows stays quiet when there is nothing to compare", () => {
  const theirs = team({ pickedCount: 0, earlyWinRate: null, lateWinRate: null, damageMix: {} });
  const rows = planRows({
    ours: team({ pickedCount: 2 }),
    theirs,
    diff: diffOf({ earlyWinRatePp: null, lateWinRatePp: null }),
  });
  assert.equal(rows[0].ours, "2 of 5");
  assert.equal(noteFor(rows, "Early"), "");
  assert.equal(noteFor(rows, "Hard"), "");
  assert.equal(noteFor(rows, "Damage"), "");
  assert.equal(rows.find((r) => r.label.startsWith("Early")).theirs, "\u2014");
});

test("signedPoints keeps the sign and never shows a signed zero", () => {
  assert.deepEqual([1.26, -0.44, 0.04, -0.04].map(signedPoints), ["+1.3", "\u22120.4", "0.0", "0.0"]);
});

test("chanceNotes says where you stood, what the pick does and what is assumed", () => {
  const reply = { worstReply: { heroId: 2 }, counterAware: true };
  assert.deepEqual(chanceNotes({ probability: 0.563, swingPp: -1.9, counterDropPp: 0.4, ...reply }), [
    "Your chance is 58.2% before this pick. It drops 1.9 points because this counts their best answer too.",
    "Their best answer costs you 0.4 points: hard to counter.",
  ]);
  assert.equal(
    chanceNotes({ probability: 0.53, swingPp: 2.6 })[0],
    "Your chance is 50.4% before this pick. It adds 2.6 points."
  );
  assert.equal(
    chanceNotes({ probability: 0.5, swingPp: 0 })[0],
    "Your chance is 50.0% before this pick, and it stays there."
  );
  assert.equal(
    chanceNotes({ probability: 0.5, swingPp: -1 })[0],
    "Your chance is 51.0% before this pick. It drops 1.0 points."
  );
});

test("chanceParts orders what matters and drops the rest", () => {
  assert.deepEqual(chanceParts({ ally: -0.08, composition: 0.1, meta: 0.02, hero: 0.004 }, { tierLabel: "Epic" }), [
    { label: "Team balance", helps: true, width: 100 },
    { label: "Teamwork", helps: false, width: 80 },
    { label: "Strength in Epic", helps: true, width: 20 },
  ]);
  assert.deepEqual(chanceParts({}), []);
});

test("shapeText compares a part of the game with the hero's average", () => {
  assert.equal(shapeText(0.576, 0.9), "57.6%, 0.9 points above its average");
  assert.equal(shapeText(0.552, -1.5), "55.2%, 1.5 points below its average");
  assert.equal(shapeText(0.5, 0), "50.0%, the same as its average");
  assert.equal(shapeText(0.5, null), "50.0%");
  assert.equal(shapeText(null, null), "\u2014");
});
