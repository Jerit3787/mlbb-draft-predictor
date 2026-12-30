/** Compares the app's Ranked predictions with real ranked games: npm run check:ranked */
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

/** The range the score could really have (95%), and how often luck alone does as well. */
export function uncertainty(games, rounds = ROUNDS) {
  const random = randomNumbers(1);
  const score = rankingScore(games);
  // Whole videos are drawn, because games of one evening are alike.
  const videos = [...Map.groupBy(games, (game) => game.video).values()];
  const scores = [];
  for (let i = 0; i < rounds; i += 1) {
    const value = rankingScore(videos.flatMap(() => videos[Math.floor(random() * videos.length)]));
    if (value !== null) scores.push(value);
  }
  scores.sort((a, b) => a - b);
  const at = (share) => scores[Math.min(scores.length - 1, Math.floor(share * scores.length))];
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
  return { low: at(0.025), high: at(0.975), luck: (luck + 1) / (rounds + 1) };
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
  for (const [name, group] of Map.groupBy(games, (game) => game.group)) {
    const own = rankingScore(group);
    console.log(`  ${name}: ${own === null ? "no comparison" : percent(own)} from ${group.length} games`);
  }
  if (games.length < FEW_GAMES) console.log(`\nA first sign, not proof: about ${FEW_GAMES} games are needed for a dependable answer.`);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
  report(JSON.parse(read("web/data/draft-data.json")), readCsv(read("data/external/youtube_streamer_games.csv")), process.argv[2] ?? "mythic");
}
