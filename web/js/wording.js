/**
 * Plain-language text and bar sizes for the suggestion list and the game plan.
 * Reads numbers the model already produced; never changes them.
 */

import { blindSafetyInfo } from "./explain.js";
import { TIMING_EDGE_PP } from "./strategy.js";

const MIN_BAR = 3;

function sentence(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function points(value) {
  return Math.abs(value).toFixed(1);
}

/**
 * Why a pick is suggested. `edges` comes from pickEdges, `nameOf` turns a hero id into a
 * name and `wrDeltaPp` is the hero's recent win-rate change, or null.
 */
export function pickReason(row, edges, { nameOf = String, tierLabel = "Mythic", wrDeltaPp = null } = {}) {
  const blind = blindSafetyInfo(row)?.level ?? null;
  const good = [
    edges.strength > 0 && `strong in ${tierLabel}`,
    edges.goodInto !== null && `good into ${nameOf(edges.goodInto)}`,
    edges.pairsWith !== null && `pairs well with ${nameOf(edges.pairsWith)}`,
    edges.addsFrontline && "adds a frontline",
    // Would sound wrong beside "weak to" one of their picks.
    blind === "safe" && edges.weakTo === null && "hard to counter",
    wrDeltaPp > 0 && `win rate up ${points(wrDeltaPp)} points`,
  ];
  const bad = [
    edges.weakTo !== null && `weak to ${nameOf(edges.weakTo)}`,
    edges.clashesWith !== null && `pairs badly with ${nameOf(edges.clashesWith)}`,
    blind === "risky" && "easy to counter",
    edges.strength < 0 && `weaker in ${tierLabel}`,
    wrDeltaPp < 0 && `win rate down ${points(wrDeltaPp)} points`,
  ];
  // Two of each keeps it to a line or two.
  const pros = good.filter(Boolean).slice(0, 2).join(", ");
  const cons = bad.filter(Boolean).slice(0, 2).join(", ");
  if (!pros && !cons) return "No single reason stands out";
  return sentence(pros && cons ? `${pros}, but ${cons}` : pros || cons);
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

/** A signed number of points, e.g. "+1.3" or "−0.4". */
export function signedPoints(value) {
  const rounded = Number(value).toFixed(1);
  if (Number(rounded) === 0) return "0.0";
  return Number(value) > 0 ? `+${rounded}` : `\u2212${points(value)}`;
}

/** What the win chance on a pick means, one sentence each. */
export function chanceNotes(row) {
  const swing = Number(row?.swingPp);
  const notes = [];
  if (Number.isFinite(swing)) {
    const now = `Your chance is ${rate(Number(row.probability) - swing / 100)} before this pick`;
    if (Math.abs(swing) < 0.05) notes.push(`${now}, and it stays there.`);
    else if (swing > 0) notes.push(`${now}. It adds ${points(swing)} points.`);
    else if (row.worstReply) {
      notes.push(`${now}. It drops ${points(swing)} points because this counts their best answer too.`);
    } else notes.push(`${now}. It drops ${points(swing)} points.`);
  }
  const risk = { safe: "hard to counter", moderate: "some risk", risky: "easy to counter" };
  const blind = blindSafetyInfo(row);
  if (blind) notes.push(`Their best answer costs you ${points(row.counterDropPp)} points: ${risk[blind.level]}.`);
  return notes;
}

const PARTS = {
  ally: () => "Teamwork",
  counter: () => "Matchups",
  composition: () => "Team balance",
  hero: () => "Hero overall",
  meta: (tier) => `Strength in ${tier}`,
};

/** What pushes the win chance up or down, team against team, biggest first. Widths are in % of the biggest. */
export function chanceParts(breakdown, { tierLabel = "Mythic" } = {}) {
  const parts = Object.keys(PARTS)
    .map((key) => ({ label: PARTS[key](tierLabel), value: Number(breakdown?.[key] ?? 0) }))
    .filter(({ value }) => Number.isFinite(value) && Math.abs(value) >= 0.005)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const biggest = Math.abs(parts[0]?.value ?? 1);
  return parts.map(({ label, value }) => ({
    label,
    helps: value > 0,
    width: Math.max(MIN_BAR, Math.round((Math.abs(value) / biggest) * 100)),
  }));
}

/** "57.6%, 0.9 points above its average" for one part of the game. */
export function shapeText(winRate, shapePp) {
  if (winRate === null || winRate === undefined) return "\u2014";
  if (shapePp === null || shapePp === undefined) return rate(winRate);
  if (Math.abs(shapePp) < 0.05) return `${rate(winRate)}, the same as its average`;
  return `${rate(winRate)}, ${points(shapePp)} points ${shapePp > 0 ? "above" : "below"} its average`;
}
