import test from "node:test";
import assert from "node:assert/strict";
import { makeBundle } from "./helpers.mjs";
import { createEmptyDraft, addPick, addBan } from "../js/state.js";
import {
  LANE_WORDS,
  parseCommand,
  commandRows,
  applyCommand,
  shouldOpenCommandBar,
} from "../js/command.js";

test("lane words", () => {
  assert.deepEqual(LANE_WORDS, {
    roam: "roam",
    jungle: "jungle",
    jg: "jungle",
    jung: "jungle",
    mid: "mid",
    gold: "gold",
    gl: "gold",
    exp: "exp",
    xp: "exp",
  });
});

test("parse", () => {
  assert.deepEqual(parseCommand("fanny"), {
    kind: "hero",
    action: "pick",
    side: "our",
    lane: null,
    query: "fanny",
  });
  assert.equal(parseCommand("fanny jungle").lane, "jungle");
  assert.equal(parseCommand("fanny jg").lane, "jungle");
  assert.deepEqual(parseCommand("e kagura mid"), {
    kind: "hero",
    action: "pick",
    side: "enemy",
    lane: "mid",
    query: "kagura",
  });
  assert.deepEqual(parseCommand("f kagura"), {
    kind: "hero",
    action: "flex",
    side: "enemy",
    lane: null,
    query: "kagura",
  });
  assert.deepEqual(parseCommand("f kagura mid"), {
    kind: "hero",
    action: "pick",
    side: "enemy",
    lane: "mid",
    query: "kagura",
  });
  assert.deepEqual(parseCommand("b lolita"), {
    kind: "hero",
    action: "ban",
    side: "our",
    lane: null,
    query: "lolita",
  });
  assert.equal(parseCommand("eb lolita").side, "enemy");
  assert.equal(parseCommand("eb lolita").action, "ban");
  for (const text of ["u", "undo", "  UNDO "]) assert.deepEqual(parseCommand(text), { kind: "undo" });
  assert.equal(parseCommand("e").query, "e");
  assert.equal(parseCommand("e").side, "our");
  assert.equal(parseCommand("e mid").query, "mid");
  assert.equal(parseCommand("e mid").lane, null);
  assert.deepEqual(
    [parseCommand("yu zhong exp").query, parseCommand("yu zhong exp").lane],
    ["yu zhong", "exp"]
  );
  assert.equal(parseCommand("Luo  Yi").query, "luo yi");
  assert.equal(parseCommand(""), null);
  assert.equal(parseCommand("   "), null);
});

function setup() {
  const bundle = makeBundle();
  return { bundle, draft: createEmptyDraft(bundle) };
}

test("our pick without a lane auto-places and labels the lane", () => {
  const { bundle, draft } = setup();
  const parsed = parseCommand("hero 1");
  const rows = commandRows(bundle, draft, parsed);
  assert.equal(rows[0].hero.id, 1);
  assert.equal(rows[0].disabled, null);
  const applied = applyCommand(bundle, draft, parsed, 1);
  assert.equal(applied.cueAction, "addPick");
  assert.equal(applied.next.ourPicks[applied.lane], 1);
  assert.equal(rows[0].label, `Pick → ${bundle.laneLabels[applied.lane]} (auto)`);
});

test("lane given, enemy pick, flex labels", () => {
  const { bundle, draft } = setup();
  assert.equal(commandRows(bundle, draft, parseCommand("hero 1 mid"))[0].label, "Pick → Mid");
  const enemy = commandRows(bundle, draft, parseCommand("e hero 1"))[0];
  assert.ok(enemy.label.startsWith("Enemy pick → "), enemy.label);
  assert.ok(enemy.label.endsWith(" (auto)"), enemy.label);
  const flexParsed = parseCommand("f hero 1");
  assert.equal(commandRows(bundle, draft, flexParsed)[0].label, "Enemy flex (lane TBD)");
  const flex = applyCommand(bundle, draft, flexParsed, 1);
  assert.equal(flex.cueAction, "addEnemyFlex");
  assert.equal(flex.lane, null);
  assert.deepEqual(flex.next.enemyFlex, [1]);
});

test("ban labels, including blind duplicate bans", () => {
  const { bundle, draft } = setup();
  assert.equal(commandRows(bundle, draft, parseCommand("b hero 1"))[0].label, "Ban");
  const ourBanned = addBan(draft, bundle, "our", 1);
  const enemyRow = commandRows(bundle, ourBanned, parseCommand("eb hero 1"))[0];
  assert.equal(enemyRow.label, "Enemy ban (also banned by you)");
  assert.equal(enemyRow.disabled, null);
  const enemyBanned = addBan(draft, bundle, "enemy", 1);
  assert.equal(
    commandRows(bundle, enemyBanned, parseCommand("b hero 1"))[0].label,
    "Ban (also banned by enemy)"
  );
  const applied = applyCommand(bundle, ourBanned, parseCommand("eb hero 1"), 1);
  assert.equal(applied.cueAction, "addBan");
  assert.deepEqual(applied.next.enemyBans, [1]);
});

test("disabled rows carry the state error", () => {
  const { bundle, draft } = setup();
  const picked = addPick(draft, bundle, "our", 1, "mid");
  assert.equal(
    commandRows(bundle, picked, parseCommand("hero 1"))[0].disabled,
    "Hero is already picked or banned"
  );
  const banned = addBan(draft, bundle, "our", 1);
  assert.equal(
    commandRows(bundle, banned, parseCommand("b hero 1"))[0].disabled,
    "Your team already has this hero banned"
  );
  let full = draft;
  for (const [id, lane] of [[2, "roam"], [3, "jungle"], [4, "mid"], [5, "gold"], [6, "exp"]]) {
    full = addPick(full, bundle, "our", id, lane);
  }
  const row = commandRows(bundle, full, parseCommand("hero 1"))[0];
  assert.equal(row.hero.id, 1);
  assert.equal(row.disabled, "No open lane for this hero");
  assert.throws(() => applyCommand(bundle, full, parseCommand("hero 1"), 1), /No open lane/);
});

test("row limit and undo", () => {
  const { bundle, draft } = setup();
  assert.equal(commandRows(bundle, draft, parseCommand("hero")).length, 5);
  assert.equal(commandRows(bundle, draft, parseCommand("hero"), { limit: 2 }).length, 2);
  assert.deepEqual(commandRows(bundle, draft, { kind: "undo" }), []);
  assert.deepEqual(commandRows(bundle, draft, null), []);
});

const key = (overrides) => ({
  key: "a",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  targetTag: "BODY",
  targetEditable: false,
  modalOpen: false,
  barOpen: false,
  ...overrides,
});

test("which keys open the command bar or undo", () => {
  assert.equal(shouldOpenCommandBar(key({})), "letter");
  assert.equal(shouldOpenCommandBar(key({ key: "Q" })), "letter");
  assert.equal(shouldOpenCommandBar(key({ targetTag: "INPUT" })), null);
  assert.equal(shouldOpenCommandBar(key({ targetTag: "SELECT" })), null);
  assert.equal(shouldOpenCommandBar(key({ targetTag: "TEXTAREA" })), null);
  assert.equal(shouldOpenCommandBar(key({ targetEditable: true })), null);
  assert.equal(shouldOpenCommandBar(key({ modalOpen: true })), null);
  assert.equal(shouldOpenCommandBar(key({ ctrlKey: true })), null);
  assert.equal(shouldOpenCommandBar(key({ altKey: true })), null);
  assert.equal(shouldOpenCommandBar(key({ barOpen: true })), null);
  assert.equal(shouldOpenCommandBar(key({ key: "/" })), "slash");
  assert.equal(shouldOpenCommandBar(key({ key: "z", ctrlKey: true })), "undo");
  assert.equal(shouldOpenCommandBar(key({ key: "Z", metaKey: true })), "undo");
  assert.equal(shouldOpenCommandBar(key({ key: "z", ctrlKey: true, metaKey: true })), null);
  assert.equal(shouldOpenCommandBar(key({ key: "z", ctrlKey: true, altKey: true })), null);
  assert.equal(shouldOpenCommandBar(key({ key: "z", ctrlKey: true, targetTag: "INPUT" })), null);
  assert.equal(shouldOpenCommandBar(key({ key: "Enter" })), null);
  assert.equal(shouldOpenCommandBar(key({ key: "1" })), null);
  assert.equal(shouldOpenCommandBar(key({ key: "Shift" })), null);
});

test("clicked checkboxes and buttons do not swallow typing", () => {
  assert.equal(shouldOpenCommandBar(key({ targetTag: "INPUT", targetType: "checkbox" })), "letter");
  assert.equal(shouldOpenCommandBar(key({ targetTag: "INPUT", targetType: "radio" })), "letter");
  assert.equal(shouldOpenCommandBar(key({ targetTag: "INPUT", targetType: "text" })), null);
  assert.equal(shouldOpenCommandBar(key({ targetTag: "INPUT", targetType: "search" })), null);
  assert.equal(shouldOpenCommandBar(key({ targetTag: "INPUT" })), null);
  assert.equal(shouldOpenCommandBar(key({ targetTag: "BUTTON" })), "letter");
  assert.equal(
    shouldOpenCommandBar(key({ key: "z", ctrlKey: true, targetTag: "INPUT", targetType: "checkbox" })),
    "undo"
  );
});
