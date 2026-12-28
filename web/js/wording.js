/**
 * Plain-language text and bar sizes for the suggestion list and the game plan.
 * Reads numbers the model already produced; never changes them.
 */

import { blindSafetyInfo } from "./explain.js";
import { TIMING_EDGE_PP } from "./strategy.js";

/** Smaller contributions than this are not worth a mention in one short line. */
const WORTH_SAYING = 0.05;
const MIN_BAR = 3;

const FOR = {
  ally: () => "fits your team",
  counter: (tier, facing) => `good into ${facing}`,
  composition: () => "balances your team",
  hero: () => "strong hero overall",
  meta: (tier) => `strong in ${tier}`,
};
const AGAINST = {
  ally: () => "less fit with your team",
  counter: (tier, facing) => `struggles into ${facing}`,
  composition: () => "leaves your team unbalanced",
  hero: () => "weaker hero overall",
  meta: (tier) => `weaker in ${tier}`,
};

function sentence(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function strongest(breakdown, sign, keys) {
  let best = null;
  for (const key of keys) {
    const value = Number(breakdown?.[key] ?? 0) * sign;
    if (Number.isFinite(value) && value >= WORTH_SAYING && (!best || value > best.value)) {
      best = { key, value };
    }
  }
  return best?.key ?? null;
}

function points(value) {
  return Math.abs(value).toFixed(1);
}

/**
 * Why a pick is suggested. `wrDeltaPp` is its recent win-rate change, or null.
 * The model fills empty lanes with average heroes, so team fit is only mentioned
 * once there is a team, and "their picks" only once they have some.
 */
export function pickReason(
  row,
  { tierLabel = "Mythic", wrDeltaPp = null, ourPicks = 1, enemyPicks = 1 } = {}
) {
  const keys = ourPicks > 0 ? Object.keys(FOR) : ["counter", "hero", "meta"];
  const facing = enemyPicks > 0 ? "their picks" : "their best answer";
  const good = [];
  const bad = [];
  const plus = strongest(row?.breakdown, 1, keys);
  const minus = strongest(row?.breakdown, -1, keys);
  const blind = blindSafetyInfo(row)?.level ?? null;
  if (plus) good.push(FOR[plus](tierLabel, facing));
  // "Hard to counter" would sound wrong beside "struggles into their picks".
  const facesCounters = minus === "counter";
  if (blind === "safe" && !facesCounters) good.push("hard to counter");
  if (wrDeltaPp > 0) good.push(`win rate up ${points(wrDeltaPp)} points`);
  if (minus) bad.push(AGAINST[minus](tierLabel, facing));
  if (blind === "risky" && !facesCounters) bad.push("easy to counter");
  if (wrDeltaPp < 0) bad.push(`win rate down ${points(wrDeltaPp)} points`);
  if (good.length === 0 && bad.length === 0) return "No single reason stands out";
  if (good.length === 0) return sentence(bad.join(", "));
  return sentence(good.join(", ") + (bad.length > 0 ? `, but ${bad.join(", ")}` : ""));
}

/** The Pro lens rates a hero by pro results alone, so its record is the reason. */
export function proReason(pro) {
  const picks = Number(pro?.picks) || 0;
  if (picks === 0) return "No recent pro games";
  return `Won ${((Number(pro.winRate) || 0) * 100).toFixed(1)}% of ${picks} pro ${picks === 1 ? "game" : "games"}`;
}

/** How contested a ban target is. `banDeltaPp` is its recent ban-rate change, or null. */
export function banReason({ banRate, pickRate }, { tierLabel = "Mythic", banDeltaPp = null } = {}) {
  const share = (rate) => `${((Number(rate) || 0) * 100).toFixed(1)}%`;
  const trend = banDeltaPp
    ? `. Bans ${banDeltaPp > 0 ? "up" : "down"} ${points(banDeltaPp)} points`
    : "";
  return `Banned in ${share(banRate)} of ${tierLabel} games, picked in ${share(pickRate)}${trend}`;
}

/** Bar width in %: each point behind the best pick costs a tenth, so near-ties look like ties. */
export function pickBar(probability, best) {
  const behind = (Number(best) - Number(probability)) * 100;
  return Math.max(MIN_BAR, Math.min(100, Math.round(100 - behind * 10)));
}

/** Bar width in %: in proportion to the best ban, measured against at least one point. */
export function banBar(valuePp, bestPp) {
  const share = (Number(valuePp) || 0) / Math.max(1, Number(bestPp) || 0);
  return Math.max(MIN_BAR, Math.min(100, Math.round(share * 100)));
}

export function damageWords(mix) {
  const parts = ["physical", "magic", "mixed"]
    .filter((kind) => mix?.[kind] > 0)
    .map((kind) => `${mix[kind]} ${kind}`);
  return parts.length > 0 ? parts.join(", ") : "\u2014";
}

const ROLES = [
  ["tank", "tank", "tanks"],
  ["fighter", "fighter", "fighters"],
  ["assassin", "assassin", "assassins"],
  ["mage", "mage", "mages"],
  ["marksman", "marksman", "marksmen"],
  ["support", "support", "supports"],
];

export function roleWords(counts) {
  const parts = ROLES.filter(([key]) => counts?.[key] > 0).map(
    ([key, one, many]) => `${counts[key]} ${counts[key] === 1 ? one : many}`
  );
  return parts.length > 0 ? parts.join(", ") : "\u2014";
}

function rate(value) {
  return value === null || value === undefined ? "\u2014" : `${(value * 100).toFixed(1)}%`;
}

function timingNote(gapPp, ahead, behind) {
  if (gapPp === null || gapPp === undefined) return "";
  if (gapPp >= TIMING_EDGE_PP) return ahead;
  if (gapPp <= -TIMING_EDGE_PP) return behind;
  return "About even";
}

function damageNote(theirs) {
  if (theirs.pickedCount < 3) return "";
  const { physical = 0, magic = 0 } = theirs.damageMix ?? {};
  if (physical / theirs.pickedCount >= 0.6) return "Armour works well against them";
  if (magic / theirs.pickedCount >= 0.6) return "Magic defence works well against them";
  return "You need both kinds of defence";
}

/** The game plan table: one line per comparison, with what it means for the player. */
export function planRows({ ours, theirs, diff }) {
  const both = ours.pickedCount > 0 && theirs.pickedCount > 0;
  const say = (text) => (both ? text : "");
  const rows = [
    {
      label: "Early game, 10 to 14 min",
      ours: rate(ours.earlyWinRate),
      theirs: rate(theirs.earlyWinRate),
      note: say(timingNote(diff.earlyWinRatePp, "Look for early fights", "Play safe early")),
    },
    {
      label: "Late game, 18 min on",
      ours: rate(ours.lateWinRate),
      theirs: rate(theirs.lateWinRate),
      note: say(timingNote(diff.lateWinRatePp, "A long game suits you", "Try to finish before it gets late")),
    },
    {
      label: "Hard crowd control skills",
      ours: String(ours.hardCcSkills),
      theirs: String(theirs.hardCcSkills),
      note: say(
        diff.hardCcSkills >= 2
          ? "You can lock them down"
          : diff.hardCcSkills <= -2
            ? "Expect to be locked down"
            : "About even"
      ),
    },
    {
      label: "All crowd control skills",
      ours: String(ours.ccSkills),
      theirs: String(theirs.ccSkills),
      note: "",
    },
    {
      label: "Frontline heroes",
      ours: String(ours.frontline),
      theirs: String(theirs.frontline),
      note: say(
        diff.frontline > 0
          ? "You can hold the front"
          : diff.frontline < 0
            ? "They are harder to push through"
            : "Even"
      ),
    },
    {
      label: "Damage",
      ours: damageWords(ours.damageMix),
      theirs: damageWords(theirs.damageMix),
      note: damageNote(theirs),
    },
    { label: "Roles", ours: roleWords(ours.roleCounts), theirs: roleWords(theirs.roleCounts), note: "" },
  ];
  if (ours.pickedCount !== 5 || theirs.pickedCount !== 5) {
    rows.unshift({
      label: "Picks so far",
      ours: `${ours.pickedCount} of 5`,
      theirs: `${theirs.pickedCount} of 5`,
      note: "",
    });
  }
  return rows;
}
