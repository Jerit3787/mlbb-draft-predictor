/** Compares the app's Ranked predictions with real ranked games: npm run check:ranked
 *
 * Options after `--`: a rank tier, and `--since 2027-01-01` for only the games from that day on.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { staticLaneScore } from "../web/js/engine.js";
import { draftPrediction } from "../web/js/prediction.js";
import { createEmptyDraft } from "../web/js/state.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROUNDS = 2000;
export const FEW_GAMES = 500;

/** Rows of a CSV file as objects. Quoted fields may hold commas, quotes and line breaks. */
export function readCsv(text) {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const row = rows.at(-1);
    if (char === '"') {
      if (quoted && text[i + 1] === '"') row[row.length - 1] += text[(i += 1)];
      else quoted = !quoted;
    } else if (!quoted && char === ",") row.push("");
    else if (!quoted && char === "\n") rows.push([""]);
    else if (quoted || char !== "\r") row[row.length - 1] += char;
  }
  const [header, ...body] = rows.filter((row) => row.length > 1);
  return body.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])));
}

function* orders(items) {
  if (items.length === 0) yield [];
  for (const [i, item] of items.entries()) {
    for (const rest of orders(items.toSpliced(i, 1))) yield [item, ...rest];
  }
}

/** Videos do not show lanes, so each team gets its most usual ones. */
export function usualLanes(bundle, heroIds, rankTier) {
  let best = null;
  for (const lanes of orders(bundle.lanes)) {
    let score = 0;
    heroIds.forEach((id, i) => {
      const value = staticLaneScore(bundle, id, lanes[i], { rankTier });
      // A hero out of its lanes is allowed, but only when nothing else fits.
      score += Number.isFinite(value) ? value : -10;
    });
    if (!best || score > best.score) best = { lanes, score };
  }
  return Object.fromEntries(best.lanes.map((lane, i) => [lane, heroIds[i]]));
}

/** Games as { group: streamer, video, won, chance }, and how many had a hero the app does not know. */
export function predictGames(bundle, rows, rankTier) {
  const ids = new Map(bundle.heroes.map((hero) => [hero.name, Number(hero.id)]));
  const games = [];
  let skipped = 0;
  for (const row of rows) {
    const [ours, theirs] = [row.blue_heroes, row.red_heroes].map((names) => JSON.parse(names).map((name) => ids.get(name)));
    if ([...ours, ...theirs].filter(Boolean).length !== 10) {
      skipped += 1;
      continue;
    }
    const draft = {
      ...createEmptyDraft(bundle),
      ourPicks: usualLanes(bundle, ours, rankTier),
      enemyPicks: usualLanes(bundle, theirs, rankTier),
    };
    const { probability } = draftPrediction(bundle, draft, { lens: "ranked", rankTier });
    games.push({ group: row.channel, video: row.video_id, won: row.blue_win === "1", chance: probability });
  }
  return { games, skipped };
}

/**
 * How often the app rates a won draft above a lost one by the same streamer. 0.5 is guessing.
 * Comparing within a streamer keeps their skill out of it.
 */
export function rankingScore(games) {
  let right = 0;
  let pairs = 0;
  for (const group of Map.groupBy(games, (game) => game.group).values()) {
    const lost = group.filter((game) => !game.won);
    for (const win of group.filter((game) => game.won)) {
      for (const loss of lost) {
        pairs += 1;
        right += win.chance > loss.chance ? 1 : win.chance === loss.chance ? 0.5 : 0;
      }
    }
  }
  return pairs > 0 ? right / pairs : null;
}

/**
 * How much more real results swing than the chance shown: 1 is right, 2 means the app is too careful
 * by half. Each streamer has their own base chance, so skill is not mistaken for a good draft.
 */
export function chanceStrength(games) {
  const groups = [...Map.groupBy(games, (game) => game.group).values()].filter((group) => new Set(group.map(({ won }) => won)).size > 1);
  const slopeOf = (strength) => {
    let slope = 0;
    for (const group of groups) {
      const logits = group.map(({ chance }) => Math.log(chance / (1 - chance)));
      const wins = group.filter(({ won }) => won).length;
      const expected = (base) => logits.map((logit) => 1 / (1 + Math.exp(-base - strength * logit)));
      // The base that gives this streamer their real number of wins.
      let [low, high] = [-60, 60];
      for (let i = 0; i < 40; i += 1) {
        const middle = (low + high) / 2;
        if (expected(middle).reduce((sum, value) => sum + value, 0) < wins) low = middle;
        else high = middle;
      }
      expected((low + high) / 2).forEach((value, i) => (slope += logits[i] * (Number(group[i].won) - value)));
    }
    return slope;
  };
  let [low, high] = [-10, 10];
  if (groups.length === 0 || slopeOf(low) <= 0 || slopeOf(high) >= 0) return null;
  for (let i = 0; i < 20; i += 1) {
    const middle = (low + high) / 2;
    if (slopeOf(middle) > 0) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/** Repeatable random numbers, so the same games always give the same report. */
function randomNumbers(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The range a figure could really have (95%). */
function likelyRange(games, figure, rounds, random) {
  // Whole videos are drawn, because games of one evening are alike.
  const videos = [...Map.groupBy(games, (game) => game.video).values()];
  const values = [];
  for (let i = 0; i < rounds; i += 1) {
    const value = figure(videos.flatMap(() => videos[Math.floor(random() * videos.length)]));
    if (value !== null) values.push(value);
  }
  values.sort((a, b) => a - b);
  const at = (share) => values[Math.min(values.length - 1, Math.floor(share * values.length))];
  return { low: at(0.025), high: at(0.975) };
}

/** The range the score could really have (95%), and how often luck alone does as well. */
export function uncertainty(games, rounds = ROUNDS) {
  const random = randomNumbers(1);
  const score = rankingScore(games);
  const { low, high } = likelyRange(games, rankingScore, rounds, random);
  let luck = 0;
  const groups = [...Map.groupBy(games, (game) => game.group).values()];
  for (let i = 0; i < rounds; i += 1) {
    const shuffled = groups.flatMap((group) => {
      const results = group.map((game) => game.won);
      for (let j = results.length - 1; j > 0; j -= 1) {
        const k = Math.floor(random() * (j + 1));
        [results[j], results[k]] = [results[k], results[j]];
      }
      return group.map((game, j) => ({ ...game, won: results[j] }));
    });
    if (rankingScore(shuffled) >= score) luck += 1;
  }
  return { low, high, luck: (luck + 1) / (rounds + 1) };
}

const percent = (value) => `${Math.round(value * 100)}%`;

function report(bundle, rows, rankTier) {
  const { games, skipped } = predictGames(bundle, rows, rankTier);
  const score = rankingScore(games);
  if (score === null) return console.log("There must be won and lost games by the same streamer.");
  const { low, high, luck } = uncertainty(games);
  const won = (list) => (list.length > 0 ? `won ${percent(list.filter((game) => game.won).length / list.length)} of ${list.length}` : "none");
  console.log(`${games.length} ranked games, app data of ${bundle.meta?.snapshotDate ?? "unknown date"}, rates at ${rankTier}`);
  if (skipped > 0) console.log(`${skipped} games skipped: a hero is not in the app's data`);
  console.log(`\nAll games:                  ${won(games)}`);
  console.log(`App favoured their draft:   ${won(games.filter((game) => game.chance > 0.5))}`);
  console.log(`App did not:                ${won(games.filter((game) => game.chance <= 0.5))}`);
  console.log(`\nRates a won draft above a lost one by the same streamer: ${percent(score)} (guessing: 50%)`);
  console.log(`The real figure is probably between ${percent(low)} and ${percent(high)}.`);
  console.log(`Luck alone does this well in ${luck < 0.01 ? "fewer than 1" : `about ${Math.round(luck * 100)}`} of 100 tries.`);
  const strength = chanceStrength(games);
  if (strength !== null) {
    const range = likelyRange(games, chanceStrength, 200, randomNumbers(2));
    console.log(`\nReal results swing ${strength.toFixed(1)} times as much as the chance shown (1.0 is right).`);
    console.log(`The real figure is probably between ${range.low.toFixed(1)} and ${range.high.toFixed(1)}.\n`);
  }
  for (const [name, group] of Map.groupBy(games, (game) => game.group)) {
    const own = rankingScore(group);
    console.log(`  ${name}: ${own === null ? "no comparison" : percent(own)} from ${group.length} games`);
  }
  if (games.length < FEW_GAMES) console.log(`\nA first sign, not proof: about ${FEW_GAMES} games are needed for a dependable answer.`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  const options = process.argv.slice(2);
  const at = options.indexOf("--since");
  const [, since = ""] = at < 0 ? [] : options.splice(at, 2);
  const rows = readCsv(read("data/external/youtube_streamer_games.csv")).filter((row) => row.date >= since);
  report(JSON.parse(read("web/data/draft-data.json")), rows, options[0] ?? "mythic");
}
