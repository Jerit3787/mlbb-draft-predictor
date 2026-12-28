import test from "node:test";
import assert from "node:assert/strict";
import {
  pickReason,
  proReason,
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

test("pickReason names the main strength and only drawbacks worth saying", () => {
  assert.equal(pickReason(row({ meta: 0.24, composition: -0.04 }, 0.4)), "Strong in Mythic, hard to counter");
  assert.equal(
    pickReason(row({ meta: 0.27, ally: -0.07 }), { tierLabel: "Epic" }),
    "Strong in Epic, but less fit with your team"
  );
  assert.equal(
    pickReason(row({ meta: 0.32, counter: -0.09 }, 3), { wrDeltaPp: 1.6 }),
    "Strong in Mythic, win rate up 1.6 points, but struggles into their picks"
  );
  assert.equal(pickReason(row({ meta: 0.3, counter: -0.09 }, 0.4)), "Strong in Mythic, but struggles into their picks");
  assert.equal(pickReason(row({ meta: 0.3 }, 3)), "Strong in Mythic, but easy to counter");
  assert.equal(pickReason(row({ counter: -0.2 }), { wrDeltaPp: -1 }), "Struggles into their picks, win rate down 1.0 points");
  assert.equal(pickReason(row({})), "No single reason stands out");
  assert.equal(pickReason({}), "No single reason stands out");
});

test("pickReason does not mention teams that have no picks yet", () => {
  const breakdown = { ally: -0.08, composition: 0.09, counter: -0.06 };
  assert.equal(
    pickReason(row(breakdown), { ourPicks: 0, enemyPicks: 0 }),
    "Struggles into their best answer"
  );
  assert.equal(pickReason(row(breakdown)), "Balances your team, but less fit with your team");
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
