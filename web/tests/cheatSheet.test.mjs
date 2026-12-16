import test from "node:test";
import assert from "node:assert/strict";

import {
  heroProfileSummary,
  heroCombos,
  comboLegendEntries,
  resolveBuildVariants,
} from "../js/cheatSheet.js";

test("heroProfileSummary maps compact 4-int ratings array and object form, returning null when absent", () => {
  assert.equal(heroProfileSummary(null), null);
  assert.equal(heroProfileSummary({ id: 1, name: "Miya" }), null);

  const summary = heroProfileSummary({
    id: 1,
    name: "Miya",
    profile: { ratings: [10, 70, 40, 10], skillOrder: ["Ult", "S1", "S2"] },
  });
  assert.deepEqual(summary, {
    ratings: [
      { key: "durability", label: "Durability", value: 10 },
      { key: "offense", label: "Offense", value: 70 },
      { key: "control", label: "Control", value: 40 },
      { key: "difficulty", label: "Difficulty", value: 10 },
    ],
    skillOrder: ["Ult", "S1", "S2"],
  });

  const objectForm = heroProfileSummary({
    id: 2,
    profile: { ratings: { durability: 80, offense: 10, control: 100, difficulty: 10 }, skillOrder: [] },
  });
  assert.equal(objectForm.ratings[2].value, 100);
  assert.deepEqual(objectForm.skillOrder, []);
});

test("heroCombos normalizes compact tuples, expands BA, preserves S4, and returns [] when absent", () => {
  assert.deepEqual(heroCombos(null), []);
  assert.deepEqual(heroCombos({ id: 1 }), []);

  const combos = heroCombos({
    id: 52,
    combos: [
      {
        title: "Laning",
        steps: [["S1", "Curse of Crow"], ["S2", "Energy Impact"], ["BA"]],
        desc: "Mark then stun.",
      },
      {
        title: "Teamfight",
        steps: [{ key: "S4", name: "Wings by Wings" }, ["Ult", "Feathered Air Strike"]],
        desc: "Reposition then Ult.",
      },
    ],
  });
  assert.equal(combos.length, 2);
  assert.deepEqual(combos[0].steps, [
    { key: "S1", name: "Curse of Crow" },
    { key: "S2", name: "Energy Impact" },
    { key: "BA", name: "Basic Attack" },
  ]);
  assert.deepEqual(combos[1].steps, [
    { key: "S4", name: "Wings by Wings" },
    { key: "Ult", name: "Feathered Air Strike" },
  ]);
});

test("resolveBuildVariants resolves alts via bundle.items + buildCatalog and preserves legacy builds", () => {
  assert.deepEqual(resolveBuildVariants({}, null), []);

  const primary = {
    items: [{ id: "3005", name: "Swift Boots", icon: "swift.png" }],
    emblem: { name: "Marksman", attrs: "+15% AS", icon: "mm.png" },
    spell: { id: "20030", name: "Inspire", icon: "inspire.png" },
    runes: [{ id: "1211", name: "Fatal" }],
    pickRate: 0.25,
    winRate: 0.56,
  };
  // Legacy single build (no alts)
  const legacyVariants = resolveBuildVariants({}, primary);
  assert.equal(legacyVariants.length, 1);
  assert.equal(legacyVariants[0].label, "Build 1");
  assert.equal(legacyVariants[0].items[0].name, "Swift Boots");

  // Multi-build with bundle.items + buildCatalog + missing-id graceful fallbacks
  const multi = {
    ...primary,
    alts: [
      {
        itemIds: ["3003", "3006", "9999"],
        spellId: "20020",
        emblem: "Assassin",
        runeIds: ["521", "8888"],
        pickRate: 0.12,
        winRate: 0.58,
      },
    ],
  };
  const bundle = {
    items: {
      "3003": { name: "Haas' Claws", icon: "haas.png" },
    },
    buildCatalog: {
      items: {
        "3006": { name: "Warrior Boots", icon: "warrior.png" },
      },
      spells: {
        "20020": { name: "Flicker", icon: "flicker.png" },
      },
      emblems: {
        Assassin: { attrs: "+14 Pen", icon: "assn.png" },
      },
      runes: {
        "521": "Bargain Hunter",
      },
    },
  };
  const variants = resolveBuildVariants(bundle, multi);
  assert.equal(variants.length, 2);
  assert.equal(variants[0].label, "Build 1");
  assert.equal(variants[1].label, "Build 2");
  assert.deepEqual(variants[1].items, [
    { id: "3003", name: "Haas' Claws", icon: "haas.png" },
    { id: "3006", name: "Warrior Boots", icon: "warrior.png" },
    { id: "9999", name: "Item 9999", icon: "" },
  ]);
  assert.deepEqual(variants[1].spell, { id: "20020", name: "Flicker", icon: "flicker.png" });
  assert.deepEqual(variants[1].emblem, { name: "Assassin", attrs: "+14 Pen", icon: "assn.png" });
  assert.deepEqual(variants[1].runes, [
    { id: "521", name: "Bargain Hunter" },
    { id: "8888", name: "Talent 8888" },
  ]);
  assert.equal(variants[1].pickRate, 0.12);
  assert.equal(variants[1].winRate, 0.58);
  // Original build object was not mutated
  assert.equal(primary.label, undefined);
});

test("heroProfileSummary rejects null, empty string, and boolean ratings", () => {
  assert.equal(
    heroProfileSummary({ id: 1, profile: { ratings: [80, null, "", false], skillOrder: [] } }),
    null
  );
  const partial = heroProfileSummary({
    id: 1,
    profile: { ratings: { durability: 80, offense: null, control: 60, difficulty: 40 }, skillOrder: ["Ult", "S1"] },
  });
  assert.deepEqual(partial, { ratings: [], skillOrder: ["Ult", "S1"] });
});

test("comboLegendEntries preserves alternate-form skills under the same key", () => {
  const steps = [
    { key: "Ult", name: "Bravest Fighter" },
    { key: "Ult", name: "Raging Slash" },
    { key: "BA", name: "Basic Attack" },
    { key: "S1", name: "Justice Blade" },
    { key: "S1", name: "Land Shaker" },
    { key: "Ult", name: "Raging Slash" },
  ];
  assert.deepEqual(comboLegendEntries(steps), [
    "Ult Bravest Fighter / Raging Slash",
    "S1 Justice Blade / Land Shaker",
  ]);
});

test("resolveBuildVariants keeps sequential labels on malformed alts, filters null IDs, and tolerates missing buildCatalog", () => {
  const build = {
    items: [],
    emblem: {},
    spell: {},
    runes: [],
    pickRate: 0.2,
    winRate: 0.5,
    alts: [
      null,
      {
        itemIds: [null, "", "3005", undefined],
        spellId: "20030",
        emblem: "Marksman",
        runeIds: [null, "1211", ""],
        pickRate: 0.1,
        winRate: 0.55,
      },
    ],
  };
  const variants = resolveBuildVariants({}, build);
  assert.equal(variants.length, 2);
  assert.equal(variants[1].label, "Build 2");
  assert.deepEqual(variants[1].items, [{ id: "3005", name: "Item 3005", icon: "" }]);
  assert.deepEqual(variants[1].runes, [{ id: "1211", name: "Talent 1211" }]);
});
