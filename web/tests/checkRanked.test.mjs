import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { chanceStrength, predictGames, rankingScore, readCsv, uncertainty, usualLanes } from "../../scripts/check_ranked.mjs";

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const bundle = JSON.parse(read("web/data/draft-data.json"));
const file = readCsv(read("data/external/youtube_streamer_games.csv"));
const game = (group, video, won, chance) => ({ group, video, won, chance });

test("reads quoted CSV fields", () => {
  assert.deepEqual(readCsv('a,b\r\n"[""X"", ""Y""]","1\n2"\r\n,3\n'), [
    { a: '["X", "Y"]', b: "1\n2" },
    { a: "", b: "3" },
  ]);
});

test("the score compares games of the same streamer only", () => {
  // The better player has higher chances throughout, which must not count as a good prediction.
  const games = [
    game("a", "1", true, 0.6), game("a", "1", false, 0.7),
    game("b", "2", true, 0.4), game("b", "2", false, 0.3), game("b", "2", false, 0.4),
  ];
  assert.equal(rankingScore(games), 1.5 / 3);
  assert.equal(rankingScore([game("a", "1", true, 0.6)]), null);
});

test("tells a real difference from luck", () => {
  const make = (chance) => Array.from({ length: 120 }, (_, i) => game("a", String(i % 10), i % 2 === 0, chance(i)));
  const good = uncertainty(make((i) => (i % 2 === 0 ? 0.6 : 0.4) + (i % 7) / 100), 300);
  assert.ok(good.low > 0.9 && good.luck < 0.01);
  const none = uncertainty(make((i) => ((i * 37) % 101) / 101), 300);
  assert.ok(none.low < 0.5 && none.high > 0.5 && none.luck > 0.05);
});

test("measures whether the chances shown are strong enough, whatever the streamer's skill", () => {
  // Two players of different skill. Their results follow twice the logit of the chance shown.
  const games = [["a", 1.2], ["b", -0.8]].flatMap(([group, skill]) =>
    [-0.6, -0.3, 0, 0.3, 0.6].flatMap((logit) => {
      const wins = Math.round(200 / (1 + Math.exp(-skill - 2 * logit)));
      return Array.from({ length: 200 }, (_, i) => game(group, "1", i < wins, 1 / (1 + Math.exp(-logit))));
    })
  );
  assert.ok(Math.abs(chanceStrength(games) - 2) < 0.05);
  assert.equal(chanceStrength([game("a", "1", true, 0.6)]), null);
});

test("gives a team its usual lanes, in any order", () => {
  const usual = bundle.lanes.map((lane) => bundle.heroes.find((hero) => hero.lanes.length === 1 && hero.lanes[0] === lane));
  const expected = Object.fromEntries(bundle.lanes.map((lane, i) => [lane, usual[i].id]));
  assert.deepEqual(usualLanes(bundle, usual.map(({ id }) => id).reverse(), "mythic"), expected);
});

test("the published games are usable and hold no on-screen text", () => {
  assert.ok(file.length >= 137);
  assert.ok(!("result_words" in file[0]));
  const { games, skipped } = predictGames(bundle, [...file, { ...file[0], blue_heroes: '["No Such Hero"]' }], "mythic");
  assert.deepEqual([games.length, skipped], [file.length, 1]);
  assert.ok(games.every(({ chance }) => chance > 0 && chance < 1));
});
