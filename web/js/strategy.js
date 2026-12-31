/**
 * Historical game-length timing insights, team profile comparison and draft reads.
 * These are heuristic analysis helpers; they do not alter the calibrated model.
 */

import { staticLaneScore } from "./engine.js";
import { enemyProfileText, teamSwaps } from "./counterbuild.js";
import { POOL_BONUS_PP, poolTier } from "./pool.js";

export const TIMING_EDGE_PP = 0.75;

const ROLE_KEYS = ["tank", "fighter", "assassin", "mage", "marksman", "support"];
const TIER_LABELS = { main: "Main", comfort: "Comfort", learning: "Learning" };

function finiteRate(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function mean(values) {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function curveForHeroLane(hero, lane) {
  const curve = hero?.laneCurves?.[lane];
  return Array.isArray(curve) ? curve : [];
}

export function timingSummary(curve) {
  const buckets = Array.isArray(curve) ? curve : [];
  const early = [];
  const late = [];
  for (const bucket of buckets) {
    if (!bucket || typeof bucket !== "object") continue;
    const min = Number(bucket.min);
    const max = bucket.max === null || bucket.max === undefined ? null : Number(bucket.max);
    const rate = finiteRate(bucket.winRate);
    if (!Number.isFinite(min) || rate === null) continue;
    if (max !== null && Number.isFinite(max) && max <= 14) early.push(rate);
    if (min >= 18) late.push(rate);
  }
  return { earlyWinRate: mean(early), lateWinRate: mean(late) };
}

export function shapeSummary(hero, lane) {
  const { earlyWinRate, lateWinRate } = timingSummary(curveForHeroLane(hero, lane));
  const rawTotal = hero?.laneWinRates?.[lane];
  const totalWinRate = finiteRate(rawTotal);
  return {
    earlyWinRate,
    lateWinRate,
    earlyShapePp:
      earlyWinRate !== null && totalWinRate !== null ? (earlyWinRate - totalWinRate) * 100 : null,
    lateShapePp:
      lateWinRate !== null && totalWinRate !== null ? (lateWinRate - totalWinRate) * 100 : null,
    totalWinRate,
  };
}

export function bestLaneForHero(bundle, heroId, { rankTier = null } = {}) {
  const hero = (bundle?.heroes ?? []).find((item) => Number(item.id) === Number(heroId));
  if (!hero) return null;
  let best = null;
  for (const lane of bundle?.lanes ?? []) {
    if (!hero.lanes?.includes(lane)) continue;
    const score = staticLaneScore(bundle, Number(heroId), lane, { rankTier });
    if (best === null || score > best.score) best = { lane, score };
  }
  return best?.lane ?? null;
}

function emptyRoleCounts() {
  return Object.fromEntries(ROLE_KEYS.map((role) => [role, 0]));
}

export function teamProfile(bundle, picksMap, extraFlexIds = []) {
  const heroMap = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const roleCounts = emptyRoleCounts();
  const earlyValues = [];
  const lateValues = [];
  let pickedCount = 0;
  let frontline = 0;
  let ccSkills = 0;
  let hardCcSkills = 0;
  const hardCcTypes = new Set();
  const damageMix = { physical: 0, magic: 0, mixed: 0 };
  let timingHeroes = 0;

  const addHero = (hero, lane) => {
    pickedCount += 1;
    for (const role of hero.roles ?? []) {
      if (Object.prototype.hasOwnProperty.call(roleCounts, role)) roleCounts[role] += 1;
    }
    if ((hero.roles ?? []).some((role) => role === "tank" || role === "fighter")) frontline += 1;
    ccSkills += Number(hero.traits?.ccSkills) || 0;
    hardCcSkills += Number(hero.traits?.hardCcSkills) || 0;
    for (const type of hero.traits?.hardCcTypes ?? []) hardCcTypes.add(type);
    const damageType = hero.traits?.damageType;
    if (Object.prototype.hasOwnProperty.call(damageMix, damageType)) damageMix[damageType] += 1;

    // Off-lane picks have no curve for that lane, so use the hero's usual lane instead.
    const effectiveLane =
      lane && (hero.lanes ?? []).includes(lane) ? lane : bestLaneForHero(bundle, hero.id);
    const timing = effectiveLane ? timingSummary(curveForHeroLane(hero, effectiveLane)) : { earlyWinRate: null, lateWinRate: null };
    let contributes = false;
    if (timing.earlyWinRate !== null) {
      earlyValues.push(timing.earlyWinRate);
      contributes = true;
    }
    if (timing.lateWinRate !== null) {
      lateValues.push(timing.lateWinRate);
      contributes = true;
    }
    if (contributes) timingHeroes += 1;
  };

  for (const lane of bundle?.lanes ?? []) {
    const rawId = picksMap?.[lane];
    if (rawId === null || rawId === undefined) continue;
    const hero = heroMap.get(Number(rawId));
    if (!hero) continue;
    addHero(hero, lane);
  }
  for (const rawId of extraFlexIds ?? []) {
    if (rawId === null || rawId === undefined) continue;
    const hero = heroMap.get(Number(rawId));
    if (!hero) continue;
    addHero(hero, null);
  }

  return {
    pickedCount,
    roleCounts,
    frontline,
    ccSkills,
    hardCcSkills,
    hardCcTypes: [...hardCcTypes].sort(),
    earlyWinRate: mean(earlyValues),
    lateWinRate: mean(lateValues),
    timingHeroes,
    damageMix,
  };
}

/** "2P 2M 1X" (physical, magic, mixed); zero parts left out, a dash when empty. */
export function damageMixText(mix) {
  const parts = [];
  if (mix?.physical > 0) parts.push(`${mix.physical}P`);
  if (mix?.magic > 0) parts.push(`${mix.magic}M`);
  if (mix?.mixed > 0) parts.push(`${mix.mixed}X`);
  return parts.length > 0 ? parts.join(" ") : "\u2014";
}

function buildSwapsBullet(bundle, swaps) {
  if (!swaps.available) return null;
  const heroes = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const itemName = (id) => bundle?.items?.[String(id)]?.name ?? `Item ${id}`;
  const lines = [];
  for (const entry of Object.values(swaps.byLane)) {
    const name = heroes.get(entry.heroId)?.name ?? `Hero ${entry.heroId}`;
    for (const swap of entry.swaps) lines.push(`${name}: ${itemName(swap.out)} \u2192 ${itemName(swap.in)}`);
  }
  const entries = Object.values(swaps.byLane);
  const heroName = (id) => heroes.get(Number(id))?.name ?? `Hero ${id}`;
  const threatLabel = { marksman: "marksman", twoMarksmen: "two marksmen", magic: "magic damage" };
  const blocked = entries
    .map((entry) => {
      const threats = entry.notes.filter((note) => note.kind === "noSlot").map((note) => threatLabel[note.threat] ?? note.threat);
      return threats.length > 0 ? `${heroName(entry.heroId)} (${threats.join(", ")})` : null;
    })
    .filter(Boolean);
  const segments = [];
  if (lines.length > 0) segments.push(lines.join("; "));
  if (blocked.length > 0) segments.push(`No free slot to swap: ${blocked.join("; ")}`);
  const antiHeal = swaps.antiHeal;
  if (antiHeal.status === "assigned") segments.push(`anti-heal: ${heroName(antiHeal.heroId)}`);
  else if (antiHeal.status === "none") segments.push("anti-heal: no one on your team usually builds it");
  else if (antiHeal.status === "covered") {
    if (segments.length === 0 && entries.some((entry) => entry.advice)) segments.push("no build swaps needed yet");
    segments.push(`anti-heal: covered by ${itemName(antiHeal.itemId)} (${heroName(antiHeal.heroId)})`);
  }
  let text;
  if (segments.length > 0) {
    text = segments.join(" \u00b7 ");
    text = text[0].toUpperCase() + text.slice(1);
  } else if (entries.length > 0 && !entries.some((entry) => entry.advice)) {
    text = "No item data for your picks yet.";
  } else {
    text = "No build swaps needed yet.";
  }
  return bullet("info", "Build swaps", text);
}

export function timingCoverageText(ours, theirs) {
  return `Timing coverage: your team ${ours?.timingHeroes ?? 0}/${
    ours?.pickedCount ?? 0
  } picks \u00b7 enemy ${theirs?.timingHeroes ?? 0}/${theirs?.pickedCount ?? 0} picks.`;
}

export function banPriorityTier(rank) {
  const value = Number(rank);
  if (!Number.isFinite(value) || value <= 3) return "Top priority";
  if (value <= 6) return "High priority";
  return "Situational";
}

function fmtPct(rate) {
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtPp(value) {
  const rounded = Math.abs(value) < 1e-9 ? 0 : value;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)} pp`;
}

function bullet(tone, topic, text) {
  return { tone, topic, text };
}

function timingBullet(ours, theirs) {
  if (ours.pickedCount === 0 || theirs.pickedCount === 0) return null;
  if (
    ours.earlyWinRate === null ||
    ours.lateWinRate === null ||
    theirs.earlyWinRate === null ||
    theirs.lateWinRate === null
  ) {
    return null;
  }
  const earlyGap = (ours.earlyWinRate - theirs.earlyWinRate) * 100;
  const lateGap = (ours.lateWinRate - theirs.lateWinRate) * 100;
  const earlyEdge = Math.abs(earlyGap) >= TIMING_EDGE_PP;
  const lateEdge = Math.abs(lateGap) >= TIMING_EDGE_PP;
  if (!earlyEdge && !lateEdge) {
    return bullet(
      "info",
      "Timing",
      `Timing profiles are close (early ${fmtPp(earlyGap)}, late ${fmtPp(lateGap)}).`
    );
  }
  const earlyText = `${fmtPct(ours.earlyWinRate)} vs ${fmtPct(theirs.earlyWinRate)} (${fmtPp(earlyGap)})`;
  const lateText = `${fmtPct(ours.lateWinRate)} vs ${fmtPct(theirs.lateWinRate)} (${fmtPp(lateGap)})`;
  if (earlyEdge && lateEdge) {
    const earlyOurs = earlyGap > 0;
    const lateOurs = lateGap > 0;
    if (earlyOurs && lateOurs) {
      return bullet(
        "good",
        "Timing",
        `You hold both timing windows: early ${earlyText}, late ${lateText}.`
      );
    }
    if (!earlyOurs && !lateOurs) {
      return bullet(
        "warn",
        "Timing",
        `Enemy holds both timing windows: early ${earlyText}, late ${lateText}.`
      );
    }
    if (earlyOurs) {
      return bullet(
        "info",
        "Timing",
        `You hold the early window: early ${earlyText}, while enemy scales late: late ${lateText}.`
      );
    }
    return bullet(
      "info",
      "Timing",
      `Enemy holds the early window: early ${earlyText}, while you scale late: late ${lateText}.`
    );
  }
  if (earlyEdge) {
    return earlyGap > 0
      ? bullet(
          "good",
          "Timing",
          `You hold the early window: early ${earlyText}; late is close (${fmtPp(lateGap)}).`
        )
      : bullet(
          "warn",
          "Timing",
          `Enemy holds the early window: early ${earlyText}; late is close (${fmtPp(lateGap)}).`
        );
  }
  return lateGap > 0
    ? bullet(
        "good",
        "Timing",
        `You hold the late scaling: late ${lateText}; early is close (${fmtPp(earlyGap)}).`
      )
    : bullet(
        "warn",
        "Timing",
        `Enemy holds the late scaling: late ${lateText}; early is close (${fmtPp(earlyGap)}).`
      );
}

function hardCcBullet(ours, theirs) {
  if (theirs.hardCcSkills >= ours.hardCcSkills + 2 && theirs.hardCcSkills >= 2) {
    const types = theirs.hardCcTypes.length ? theirs.hardCcTypes.join(", ") : "hard CC";
    return bullet(
      "warn",
      "Hard CC",
      `Enemy has ${theirs.hardCcSkills} hard CC skills (${types}) vs your ${ours.hardCcSkills} — consider Purify, a CC-immune pick or a backline-safe hero.`
    );
  }
  if (ours.hardCcSkills >= theirs.hardCcSkills + 2 && ours.hardCcSkills >= 2) {
    const types = ours.hardCcTypes.length ? ours.hardCcTypes.join(", ") : "hard CC";
    return bullet(
      "good",
      "Hard CC",
      `You have ${ours.hardCcSkills} hard CC skills (${types}) vs enemy ${theirs.hardCcSkills} — good setup for picks and chain CC.`
    );
  }
  if (ours.hardCcSkills < 2 && ours.pickedCount >= 3) {
    return bullet(
      "warn",
      "Hard CC",
      `Your comp has only ${ours.hardCcSkills} hard CC skill${ours.hardCcSkills === 1 ? "" : "s"} across ${ours.pickedCount} picks — consider adding reliable stun or setup.`
    );
  }
  return null;
}

function frontlineBullet(ours, theirs) {
  if (ours.frontline < theirs.frontline && ours.frontline < 2) {
    if (ours.frontline === 0 && ours.pickedCount >= 2) {
      return bullet(
        "warn",
        "Frontline",
        `You have no frontline yet (0 tanks/fighters vs enemy ${theirs.frontline}) — add a tank or fighter.`
      );
    }
    return bullet(
      "warn",
      "Frontline",
      `You trail on frontline (${ours.frontline} vs ${theirs.frontline} tanks/fighters).`
    );
  }
  return null;
}

function wastedBanNames(bundle, draft) {
  const ourBans = (draft?.ourBans ?? []).map(Number).filter(Number.isFinite);
  const enemySet = new Set((draft?.enemyBans ?? []).map(Number).filter(Number.isFinite));
  const heroMap = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const names = [];
  const seen = new Set();
  for (const id of ourBans) {
    if (!enemySet.has(id) || seen.has(id)) continue;
    seen.add(id);
    names.push(heroMap.get(id)?.name ?? `Hero ${id}`);
  }
  return names;
}

function blockedIds(draft, lanes, bundle) {
  const blocked = new Set();
  for (const lane of lanes) {
    for (const value of [draft?.ourPicks?.[lane], draft?.enemyPicks?.[lane]]) {
      if (value !== null && value !== undefined && Number.isFinite(Number(value))) {
        blocked.add(Number(value));
      }
    }
  }
  for (const value of [
    ...(draft?.ourBans ?? []),
    ...(draft?.enemyBans ?? []),
    ...(draft?.enemyFlex ?? []),
  ]) {
    if (Number.isFinite(Number(value))) blocked.add(Number(value));
  }
  return blocked;
}

function poolOptionsBullet(bundle, draft, pool, rankedPickRows) {
  const tiers = pool?.tiers && typeof pool.tiers === "object" ? pool.tiers : {};
  if (Object.keys(tiers).length === 0) {
    return bullet("info", "Pool options", "No hero pool saved yet — add heroes in Meta & pool.");
  }
  const lanes = bundle?.lanes ?? [];
  const blocked = blockedIds(draft, lanes, bundle);
  const heroMap = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const rowByHero = new Map();
  for (const row of rankedPickRows ?? []) {
    const id = Number(row.heroId);
    if (!rowByHero.has(id)) rowByHero.set(id, row);
  }
  const openLanes = lanes.filter((lane) => draft?.ourPicks?.[lane] === null || draft?.ourPicks?.[lane] === undefined);
  if (openLanes.length === 0) {
    return bullet("info", "Pool options", "Pool options — all your lanes are filled.");
  }
  const segments = [];
  for (const lane of openLanes) {
    const label = bundle?.laneLabels?.[lane] ?? lane;
    const candidates = (bundle?.heroes ?? [])
      .filter((hero) => {
        const id = Number(hero.id);
        return (
          !blocked.has(id) &&
          hero.lanes?.includes(lane) &&
          poolTier(pool, id) !== null
        );
      })
      .map((hero) => {
        const tier = poolTier(pool, hero.id);
        const row = rowByHero.get(Number(hero.id));
        const probability =
          row && Number.isFinite(Number(row.probability)) ? Number(row.probability) : -Infinity;
        return { hero, tier, probability, bonus: POOL_BONUS_PP.ranked[tier] ?? 0 };
      })
      .sort(
        (a, b) =>
          b.bonus - a.bonus ||
          b.probability - a.probability ||
          String(a.hero.name).localeCompare(String(b.hero.name))
      );
    const top = candidates
      .slice(0, 2)
      .map((item) => `${item.hero.name} (${TIER_LABELS[item.tier] ?? item.tier})`);
    segments.push(`${label}: ${top.length ? top.join(", ") : "none"}`);
  }
  return bullet("info", "Pool options", `Pool options — ${segments.join("; ")}.`);
}

function pickPlanBullet(bundle, rankedPickRows) {
  const rows = rankedPickRows ?? [];
  if (rows.length === 0) {
    return bullet(
      "info",
      "Pick plan",
      "No pick plan available — your lanes are full or no eligible heroes remain."
    );
  }
  const heroMap = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const items = rows.slice(0, 2).map((row, index) => {
    const name = heroMap.get(Number(row.heroId))?.name ?? `Hero ${row.heroId}`;
    const lane = bundle?.laneLabels?.[row.lane] ?? row.lane;
    const estimate = `${(Number(row.probability) * 100).toFixed(1)}%`;
    const tier = row.poolTier ? ` [${TIER_LABELS[row.poolTier] ?? row.poolTier}]` : "";
    return `${index + 1}) ${name} (${lane}) estimate ${estimate}${tier}`;
  });
  return bullet("info", "Pick plan", `Pick plan: ${items.join("; ")}.`);
}

function banPlanBullet(bundle, banRecs) {
  if (banRecs?.available && (banRecs.rows ?? []).length > 0) {
    const heroMap = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
    const items = banRecs.rows.slice(0, 2).map((row, index) => {
      const name = heroMap.get(Number(row.heroId))?.name ?? `Hero ${row.heroId}`;
      const value = Number(row.banValuePp);
      return `${index + 1}) ${name} — denies +${Number.isFinite(value) ? value.toFixed(1) : "0.0"} pp`;
    });
    return bullet("info", "Ban plan", `Ban plan: ${items.join("; ")}.`);
  }
  const reason = String(banRecs?.reason || "no ban recommendations available").trim();
  const trimmed = reason.replace(/\.+$/, "");
  return bullet("info", "Ban plan", `Ban plan unavailable — ${trimmed}.`);
}

export function buildStrategyRead(bundle, draft, { pool, rankedPickRows, banRecs } = {}) {
  const ours = teamProfile(bundle, draft?.ourPicks);
  const theirs = teamProfile(bundle, draft?.enemyPicks, draft?.enemyFlex ?? []);
  const roleCounts = {};
  for (const role of ROLE_KEYS) {
    roleCounts[role] = (ours.roleCounts[role] ?? 0) - (theirs.roleCounts[role] ?? 0);
  }
  const diff = {
    pickedCount: ours.pickedCount - theirs.pickedCount,
    roleCounts,
    frontline: ours.frontline - theirs.frontline,
    ccSkills: ours.ccSkills - theirs.ccSkills,
    hardCcSkills: ours.hardCcSkills - theirs.hardCcSkills,
    earlyWinRatePp:
      ours.earlyWinRate !== null && theirs.earlyWinRate !== null
        ? (ours.earlyWinRate - theirs.earlyWinRate) * 100
        : null,
    lateWinRatePp:
      ours.lateWinRate !== null && theirs.lateWinRate !== null
        ? (ours.lateWinRate - theirs.lateWinRate) * 100
        : null,
  };

  const bullets = [];
  const timing = timingBullet(ours, theirs);
  if (timing) bullets.push(timing);
  const hardCc = hardCcBullet(ours, theirs);
  if (hardCc) bullets.push(hardCc);
  const frontline = frontlineBullet(ours, theirs);
  if (frontline) bullets.push(frontline);
  const swaps = teamSwaps(bundle, draft);
  const swapsBullet = buildSwapsBullet(bundle, swaps);
  if (swapsBullet) bullets.push(swapsBullet);
  const enemyLine =
    swaps.available && swaps.profile.heroIds.length > 0
      ? `Enemy: ${enemyProfileText(bundle, swaps.profile)}`
      : null;
  const wasted = wastedBanNames(bundle, draft);
  if (wasted.length > 0) {
    bullets.push(
      bullet("warn", "Wasted bans", `Wasted bans: ${wasted.join(", ")} (banned by both teams)`)
    );
  }
  bullets.push(poolOptionsBullet(bundle, draft, pool, rankedPickRows));
  if (draft?.poolOnly || (draft?.laneFocus && draft.laneFocus !== "all")) {
    bullets.push(
      bullet(
        "info",
        "Scope",
        "Pool-only filter and lane focus apply to Picks only; this overview covers all lanes."
      )
    );
  }
  bullets.push(pickPlanBullet(bundle, rankedPickRows));
  bullets.push(banPlanBullet(bundle, banRecs));
  return { ours, theirs, diff, bullets, enemyLine, swaps };
}
