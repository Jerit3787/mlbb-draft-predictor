/**
 * The text of How it works, built from the figures in the app data so it can't go stale.
 * `intro` is the plain explanation, `details` the closed sections below it. A block is one
 * of { text }, { list }, { facts: [[label, value]] } or { table: { head, rows } }.
 */

import { ratesDay } from "./dataAge.js";
import { POOL_BONUS_PP } from "./pool.js";

const NONE = "\u2014";
const isNumber = (value) => value !== null && value !== undefined && Number.isFinite(Number(value));
const pct = (value) => (isNumber(value) ? `${(Number(value) * 100).toFixed(1)}%` : NONE);
const fixed = (value, digits = 4) => (isNumber(value) ? Number(value).toFixed(digits) : NONE);
const count = (value) => (isNumber(value) ? Number(value).toLocaleString("en-US") : NONE);
const day = (value) => String(value ?? NONE).slice(0, 10);
const FAULTS = {
  dup_ban_same_team: "same ban twice",
  dup_pick_team: "same pick twice",
  pick_and_ban: "picked and banned",
};
const listCounts = (counts, name = (key) => key) =>
  Object.entries(counts ?? {})
    .map(([key, value]) => `${name(key)} ${count(value)}`)
    .join(", ") || NONE;

function intro({ metrics, games }) {
  const newest = metrics.chronological ?? {};
  const pro = newest.draftOnly ?? {};
  const ranked = metrics.rankedLens?.proCheck?.chronologicalHoldout ?? {};
  const withTeams = newest.eloPlusDraft ?? {};
  const tested = isNumber(pro.accuracy) && isNumber(ranked.accuracy);
  const heroOnly = metrics.modelKind === "hero_only";
  return [
    {
      title: "What the win chance means",
      text: "How often your side would win if both teams play equally well. It only looks at the heroes, so it can't see skill, teamwork or how well someone plays a hero. Treat picks less than a point apart as a tie.",
    },
    {
      title: "How far to trust it",
      text: [
        tested
          ? `Use it as a nudge, not a forecast. On the ${count(newest.nTest)} newest top-level pro games, the draft alone named the winner ${pct(pro.accuracy)} of the time with Pro and ${pct(ranked.accuracy)} with Ranked. A coin flip gets 50%.`
          : "Use it as a nudge, not a forecast.",
        tested && isNumber(withTeams.accuracy)
          ? `Also knowing how strong the teams were raised Pro to ${pct(withTeams.accuracy)}, so skill counts for more than the draft.`
          : "",
        "It has not been tested on ranked games. My results shows how it does in yours.",
      ]
        .filter(Boolean)
        .join(" "),
    },
    {
      title: "How suggestions are chosen",
      text: "For each hero, the app assumes the other team gives its best answer and fills the open places with typical heroes. Then it compares the win chances. Bans are ranked by how much they take away from the other team's best picks.",
    },
    {
      title: "Ranked or Pro",
      text: `Ranked uses current win rates for your rank, plus how heroes pair up and match up. Pro learned from ${count(games)} pro games${heroOnly ? " and rates each hero by itself, without pairs or matchups" : ""}.`,
    },
  ];
}

function sources({ bundle, meta, metrics, pro, games }) {
  const fetched = meta.dataFetchedAt ?? {};
  const span = [day(fetched.oldest), day(fetched.latest)];
  const skipped = listCounts(pro.skippedReasons, (key) => `${FAULTS[key] ?? key.replace(/_/g, " ")}:`);
  const unknownBans = pro.unresolvedBanNames ?? [];
  const coverage = metrics.heroCoverage ?? {};
  return {
    key: "how-data",
    title: "Where the data comes from",
    figure: day(ratesDay(meta)),
    blocks: [
      {
        facts: [
          ["Heroes", count(meta.heroCount ?? bundle.heroes?.length)],
          ["Ranked data", `Moonton game services, updated ${day(ratesDay(meta))}`],
          ["Fetched", span[0] === span[1] ? span[0] : `${span[0]} to ${span[1]}`],
          ["App data built", day(meta.generatedAt)],
          ["Pro games", `${count(games)} in ${count(pro.series ?? meta.proSeriesCount)} series, from Liquipedia`],
          ["Played", `${day(pro.dateRange?.oldest)} to ${day(pro.dateRange?.latest)}`],
          [
            "Levels",
            `S-tier ${count(pro.sTierGames)}, of which MPL, MSC and M-Series ${count(pro.tier1Games)}. A-tier ${count(pro.aTierGames)}`,
          ],
          ["Tournaments", listCounts(pro.leagues)],
          ["MPL seasons", listCounts(pro.seasons, (key) => `S${key}:`)],
          ["Heroes seen", `${count(coverage.heroesWithAnyPick)} of ${count(coverage.totalHeroes)} picked in pro games`],
          ["Blue side", `Won ${pct(pro.blueWinRate)} of pro games. The app does not use this`],
          ["Left out", `${count(pro.skippedRows)} faulty games${pro.skippedRows ? ` (${skipped})` : ""}`],
          unknownBans.length > 0 && ["Unknown bans", `${unknownBans.join(", ")}, not counted`],
        ].filter(Boolean),
      },
      { text: "The ranked date is the oldest fetch used, so it never looks newer than it is." },
    ],
  };
}

function rankedModel({ metrics }) {
  const lens = metrics.rankedLens;
  if (!lens) return null;
  const { weights = {}, boardSpread: spread = {} } = lens;
  return {
    key: "how-ranked",
    title: "How Ranked is built",
    figure: "Moonton",
    blocks: [
      {
        text: "It adds up five things for both teams. Numbers based on few games are pulled towards average. It was not trained on the results of ranked games.",
      },
      {
        facts: [
          ["Hero win rates", `weight ${weights.meta}`],
          ["Pairs", `weight ${weights.ally_synergy}`],
          ["Matchups", `weight ${weights.counter_edge}`],
          ["Frontline", `weight ${weights.frontline}, for up to two tanks or fighters`],
          ["Hard CC", `weight ${weights.hard_cc}, with less for each extra skill`],
          ...(lens.chanceStretch ? [["Win chance", `made ${lens.chanceStretch} times stronger, to match real ranked games`]] : []),
          ["Shrinkage", String(lens.metaPickShrink ?? NONE)],
          ["Usual range", `${pct(spread.p05)} to ${pct(spread.p95)} on 9 in 10 real pro drafts`],
          ["Extreme range", `${pct(spread.p01)} to ${pct(spread.p99)}`],
        ],
      },
      {
        text: "Your rank changes the hero win rates and which heroes fill open places. Pairs, matchups and game-length numbers come from Mythic at every rank.",
      },
    ],
  };
}

function proModel({ model, metrics, pro }) {
  const training = model.training ?? {};
  const selected = metrics.selected ?? {};
  const kind = metrics.modelKind ?? selected.kind ?? training.modelKind;
  const pick = (key) => selected[key] ?? training[key] ?? NONE;
  const fallback = metrics.unseenHeroFallback ?? {};
  return {
    key: "how-pro",
    title: "How Pro is built",
    figure: `${count(training.nGames ?? metrics.nGames)} games`,
    blocks: [
      {
        text: `A logistic model that treats both sides the same. While training it accounts for how strong each team was, so a hero isn't credited for being played by a good team. In a draft it assumes equal teams. ${
          kind === "hero_only"
            ? "It rates heroes by themselves, because the version with pairs, matchups and team make-up was not clearly better in tests."
            : "It includes pairs, matchups and team make-up."
        }`,
      },
      {
        facts: [
          ["Version chosen", kind ?? NONE],
          ["Newer games count more", `half-life ${pick("halfLifeDays")} days`],
          ["A-tier weight", String(pick("aTierWeight"))],
          ["Gamma", String(pick("gamma"))],
          ["L2, heroes and other", `${pick("l2Hero")} and ${pick("l2Other")}`],
          ["Team Elo K", String(training.eloK ?? NONE)],
          ["Temperature", `${fixed(metrics.temperature ?? model.temperature, 3)}, with Elo ${fixed(metrics.eloDraftTemperature, 3)}`],
          ["Folds and seed", `${training.folds ?? NONE}, grouped by series, and ${training.seed ?? NONE}`],
          ["Trained on", `${count(training.nGames)} games in ${count(training.nSeries)} series`],
          ["Heroes without pro games", `${count(fallback.count ?? 0)}, rated from Mythic at scale ${fixed(fallback.scale ?? 0, 3)}`],
          ["Data set", String(training.dataSource ?? NONE)],
          ["CSV SHA-256", pro.csvSha256 ? `${String(pro.csvSha256).slice(0, 12)}\u2026` : NONE],
        ],
      },
    ],
  };
}

function tests({ metrics }) {
  const { baselines = {}, variants = {}, cv = {}, cvEloPlusDraft, chronological = {} } = metrics;
  const other = variants[metrics.modelKind === "hero_only" ? "full" : "tunedHeroOnly"] ?? {};
  const otherName = metrics.modelKind === "hero_only" ? "Version with pairs and matchups" : "Heroes-only version";
  const proCheck = metrics.rankedLens?.proCheck ?? {};
  const newest = chronological.draftOnly ?? chronological;
  const withGames = (score) => score && { ...score, n: score.n ?? chronological.nTest };
  const table = (title, rows) => ({
    table: {
      head: [title, "Right", "Log loss", "Brier", "Games"],
      rows: rows
        .filter(([, score]) => isNumber(score?.logLoss))
        .map(([label, score]) => [label, pct(score.accuracy), fixed(score.logLoss), fixed(score.brier), count(score.n)]),
    },
  });
  return {
    key: "how-tests",
    title: "Test results",
    figure: isNumber(newest.accuracy) ? `${pct(newest.accuracy)} right` : "",
    blocks: [
      {
        text: `Lower log loss and Brier scores are better. Always saying 50% scores 0.6931 and 0.2500.${
          metrics.cvEvalScope === "tier1" ? " Pro was scored on MPL, MSC and M-Series games only." : ""
        }`,
      },
      table("Pro, draft only", [
        ["Newest games, not used in training", withGames(newest)],
        ["Cross-validation", cv],
        [otherName, other.draftOnly ?? other],
        ["Hero strength only, first version", baselines.heroOnly],
        ["Mythic win rates only", baselines.metaOnly],
        ["Always 50%", baselines.constant50 && { ...baselines.constant50, accuracy: null }],
      ]),
      table("Pro, with team strength", [
        ["Newest games, not used in training", withGames(chronological.eloPlusDraft)],
        ["Cross-validation", cvEloPlusDraft],
        [otherName, other.eloPlusDraft],
        ["Team strength only", baselines.eloOnly],
      ]),
      table("Ranked, on pro games", [
        ["Newest games", proCheck.chronologicalHoldout],
        ["All pro games, older patches too", proCheck.allGames],
      ]),
    ].filter((block) => !block.table || block.table.rows.length > 0),
  };
}

function calibration({ metrics }) {
  const bins = Array.isArray(metrics.calibration) ? metrics.calibration : [];
  if (bins.length === 0) return null;
  return {
    key: "how-calibration",
    title: "Does 60% really mean 60%?",
    figure: `${count(bins.reduce((sum, bin) => sum + Number(bin.n), 0))} games`,
    blocks: [
      { text: "Pro estimates for games it had not seen, grouped by what it said." },
      {
        table: {
          head: ["App said", "On average", "Really won", "Games"],
          rows: bins.map((bin) => [
            `${Math.round(bin.lo * 100)} to ${Math.round(bin.hi * 100)}%`,
            pct(bin.predicted),
            pct(bin.observed),
            count(bin.n),
          ]),
        },
      },
    ],
  };
}

function limits() {
  const bonus = (lens) => Object.values(POOL_BONUS_PP[lens]).map((points) => points.toFixed(1)).join(", ");
  const list = [
    "Every number is an estimate of draft strength, not a guarantee or an official win rate.",
    "Open places are filled with typical heroes. That is a stand-in, not a prediction of what anyone will pick.",
    "The app looks one answer ahead, not through the whole draft.",
    "Pro data has the final five heroes and the bans, not the order they were picked in.",
    "Ranked bans are blind, so both teams can ban the same hero. One of the two bans is then marked as wasted.",
    "A pending flex pick is counted in the open lane that fits it best.",
    `Your pool only changes the order of picks: Main, Comfort and Learning count as ${bonus("ranked")} points in Ranked, and ${bonus("pro")} in Pro. Pool only and lane focus apply to picks, not bans or the game plan.`,
    "The pro duos and counters in the hero detail are for information and don't change the win chance. They need at least 20 games. Pro lane splits come from MPL Indonesia season 18 and need at least 5.",
    "Crowd control is counted from the game's skill tags and descriptions, so it is a rough guide.",
    "Early and late numbers compare win rates by game length. They don't prove that a hero gets stronger at that point.",
    "Builds, ratings, skill order and combos are published by Moonton and don't change the win chance.",
    "Weekly changes compare the last 7 days with 7 days that ended at least a week earlier. Without such data, they compare with the last 30 days.",
  ];
  return { key: "how-limits", title: "Known limits", figure: `${list.length}`, blocks: [{ list }] };
}

export function howItWorks(bundle) {
  const meta = bundle?.meta ?? {};
  const model = bundle?.model ?? {};
  const metrics = model.metrics ?? {};
  const pro = meta.proData ?? {};
  const facts = { bundle, meta, model, metrics, pro, games: pro.games ?? meta.proGameCount ?? metrics.nGames };
  return {
    intro: intro(facts),
    details: [sources, rankedModel, proModel, tests, calibration, limits].map((make) => make(facts)).filter(Boolean),
  };
}
