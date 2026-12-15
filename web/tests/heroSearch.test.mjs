import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  normalize,
  damerauLevenshtein,
  matchHeroes,
  MATCH_SCORES,
  orderPickerHeroes,
} from "../js/heroSearch.js";
import { HERO_ALIASES } from "../js/aliases.js";

const NAMES = [
  "Yi Sun-shin",
  "Popol and Kupa",
  "Esmeralda",
  "Chang'e",
  "X.Borg",
  "Lapu-Lapu",
  "Kagura",
  "Karrie",
  "Karina",
  "Kadita",
  "Lylia",
  "Luo Yi",
  "Yu Zhong",
  "Fanny",
  "Gusion",
  "Guinevere",
  "Natalia",
  "Natan",
];
const HEROES = NAMES.map((name, i) => ({ id: i + 1, name }));
const top = (q, opts) => matchHeroes(HEROES, q, opts)[0];

test("normalize keeps only lowercase letters and digits", () => {
  assert.equal(normalize("Chang'e"), "change");
  assert.equal(normalize("X.Borg"), "xborg");
  assert.equal(normalize("Lapu-Lapu"), "lapulapu");
  assert.equal(normalize("  Yu Zhong "), "yuzhong");
});

test("score tiers are ordered", () => {
  assert.deepEqual(MATCH_SCORES, {
    exact: 100,
    prefix: 80,
    word: 60,
    substring: 40,
    subsequence: 20,
    typo: 10,
  });
});

test("nicknames and punctuation", () => {
  assert.equal(top("yss").hero.name, "Yi Sun-shin");
  assert.equal(top("yss").how, "exact");
  assert.equal(top("change").hero.name, "Chang'e");
  assert.equal(top("xborg").hero.name, "X.Borg");
  assert.equal(top("borg").hero.name, "X.Borg");
  assert.equal(top("gwen").hero.name, "Guinevere");
  assert.equal(top("pnk").hero.name, "Popol and Kupa");
});

test("prefix ties are alphabetical", () => {
  assert.deepEqual(
    matchHeroes(HEROES, "ka").map((m) => m.hero.name),
    ["Kadita", "Kagura", "Karina", "Karrie"]
  );
  assert.deepEqual(
    matchHeroes(HEROES, "nat").map((m) => m.hero.name),
    ["Natalia", "Natan"]
  );
  assert.equal(matchHeroes(HEROES, "ka", { limit: 2 }).length, 2);
});

test("words and initials", () => {
  assert.equal(top("yz").hero.name, "Yu Zhong");
  assert.equal(top("yz").how, "word");
  assert.equal(top("zhong").hero.name, "Yu Zhong");
});

test("loose tiers", () => {
  assert.equal(top("kagrua").hero.name, "Kagura");
  assert.equal(top("kagrua").how, "typo");
  assert.equal(top("fany").hero.name, "Fanny");
  assert.equal(top("kgr").hero.name, "Kagura");
  assert.equal(top("kgr").how, "subsequence");
  assert.deepEqual(matchHeroes(HEROES, "kg"), []);
  assert.deepEqual(matchHeroes(HEROES, "kagrua", { allowLoose: false }), []);
});

test("empty and no match", () => {
  assert.deepEqual(matchHeroes(HEROES, ""), []);
  assert.deepEqual(matchHeroes(HEROES, "   "), []);
  assert.deepEqual(matchHeroes(HEROES, "zzzz"), []);
});

test("distance", () => {
  assert.equal(damerauLevenshtein("kagrua", "kagura"), 1);
  assert.equal(damerauLevenshtein("fanny", "fany"), 1);
  assert.equal(damerauLevenshtein("abc", "abc"), 0);
  assert.equal(damerauLevenshtein("", "abc"), 3);
});

test("aliases fit the real bundle", () => {
  const bundlePath = fileURLToPath(new URL("../data/draft-data.json", import.meta.url));
  const bundle = JSON.parse(readFileSync(bundlePath, "utf8"));
  const names = new Set(bundle.heroes.map((hero) => hero.name));
  const normalizedNames = new Map(bundle.heroes.map((hero) => [normalize(hero.name), hero.name]));
  const owner = new Map();
  for (const [name, aliases] of Object.entries(HERO_ALIASES)) {
    assert.ok(names.has(name), `alias key is not a hero: ${name}`);
    for (const alias of aliases) {
      assert.equal(alias, normalize(alias), `alias not normalized: ${alias}`);
      assert.ok(!owner.has(alias) || owner.get(alias) === name, `alias ${alias} shared`);
      owner.set(alias, name);
      const other = normalizedNames.get(alias);
      assert.ok(!other || other === name, `alias ${alias} equals hero ${other}`);
    }
  }
});

test("picker order: no query keeps usual-lane first then A-Z", () => {
  const isOffLane = (hero) => hero.name === "Kadita";
  const ordered = orderPickerHeroes(HEROES, "", isOffLane).map((h) => h.name);
  assert.equal(ordered.length, HEROES.length);
  assert.equal(ordered.at(-1), "Kadita");
  assert.deepEqual(ordered.slice(0, 3), ["Chang'e", "Esmeralda", "Fanny"]);
});

test("picker order: query ranks by match, then usual lane, then A-Z", () => {
  const isOffLane = (hero) => hero.name === "Kadita";
  assert.deepEqual(
    orderPickerHeroes(HEROES, "ka", isOffLane).map((h) => h.name),
    ["Kagura", "Karina", "Karrie", "Kadita"]
  );
  assert.deepEqual(
    orderPickerHeroes(HEROES, "yss", isOffLane).map((h) => h.name),
    ["Yi Sun-shin"]
  );
});
