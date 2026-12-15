/**
 * Counter-build swaps (Phase 3): for each hero on our team, up to two core-item swaps
 * against the enemy picks, only for threats pro players measurably counter.
 *
 * Inputs come from the bundle (see pipeline/item_insights.py):
 * - `bundle.items[id].tags`: counter tags read from item stats and passives;
 * - `hero.itemAffinity`: how often players build each item on that hero;
 * - `hero.traits.damageType` / `hero.traits.skillTags`;
 * - `bundle.counterEvidence`: pro adoption of each counter with vs without the threat.
 * Pure and synchronous; it never changes a win estimate.
 */

import { staticLaneScore } from "./engine.js";

export const REACTION_MIN_LIFT = 0.05;
export const REACTION_MIN_N = 30;
export const AFFINITY_MIN = 0.05;
export const LANE_MIN_BUILDS = 10;
export const MAX_SWAPS_PER_HERO = 2;
export const MAGIC_SHARE_MIN = 0.6;
export const MAGIC_MIN_HEROES = 3;
/** Same map as pipeline/item_insights.py COUNTER_TAG. */
export const COUNTER_TAG = { marksman: "antiAttackSpeed", twoMarksmen: "antiCrit", magic: "magicDefense" };
const ANTI_HEAL = "antiHeal";
// Spec 6.2 severity order (its threat table): marksman carry, two marksmen, magic.
const THREAT_ORDER = ["marksman", "twoMarksmen", "magic"];
const ANTI_HEAL_ROLE_ORDER = ["mage", "tank", "fighter"];
const EPS = 1e-9;

function heroMap(bundle) {
  return new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
}

function itemTags(bundle, itemId) {
  return bundle?.items?.[String(itemId)]?.tags ?? [];
}

function hasTag(bundle, itemId, tag) {
  return itemTags(bundle, itemId).includes(tag);
}

export function hasItemData(bundle) {
  const items = bundle?.items;
  return (
    items !== null &&
    typeof items === "object" &&
    Object.keys(items).length > 0 &&
    typeof bundle?.counterEvidence?.threats === "object" &&
    bundle.counterEvidence.threats !== null
  );
}

/** Enemy heroes from locked picks plus Enemy Flex, each counted once. */
/** Primary role only (same rule as pipeline threats_present): hybrids like Roger or Edith do not count. */
function isMarksman(hero) {
  return hero?.roles?.[0] === "marksman";
}

export function enemyProfile(bundle, draft) {
  const heroes = heroMap(bundle);
  const ids = [];
  for (const id of [...Object.values(draft?.enemyPicks ?? {}), ...(draft?.enemyFlex ?? [])]) {
    const heroId = Number(id);
    if (id === null || id === undefined || !heroes.has(heroId) || ids.includes(heroId)) continue;
    ids.push(heroId);
  }
  const profile = { heroIds: ids, physical: 0, magic: 0, mixed: 0, marksmen: 0, sustainHeroIds: [] };
  for (const heroId of ids) {
    const hero = heroes.get(heroId);
    const type = hero.traits?.damageType;
    if (type === "physical" || type === "magic" || type === "mixed") profile[type] += 1;
    if (isMarksman(hero)) profile.marksmen += 1;
    const tags = hero.traits?.skillTags ?? {};
    if (tags.heal || tags.shield) profile.sustainHeroIds.push(heroId);
  }
  return profile;
}

/**
 * "3 magic · 2 physical · 1 marksman · sustain (Estes)"; zero counts are left out.
 * With `names: false` the sustain part is just "sustain".
 */
export function enemyProfileText(bundle, profile, { names = true } = {}) {
  const parts = [];
  if (profile.magic > 0) parts.push(`${profile.magic} magic`);
  if (profile.physical > 0) parts.push(`${profile.physical} physical`);
  if (profile.mixed > 0) parts.push(`${profile.mixed} mixed`);
  if (profile.marksmen > 0) parts.push(`${profile.marksmen} ${profile.marksmen === 1 ? "marksman" : "marksmen"}`);
  if (profile.sustainHeroIds.length > 0) {
    const heroes = heroMap(bundle);
    const who = profile.sustainHeroIds.map((id) => heroes.get(id)?.name ?? `Hero ${id}`).join(", ");
    parts.push(names ? `sustain (${who})` : "sustain");
  }
  return parts.join(" \u00b7 ");
}

export function enemyThreats(bundle, draft) {
  const heroes = heroMap(bundle);
  const profile = enemyProfile(bundle, draft);
  const marksmen = profile.heroIds.filter((id) => isMarksman(heroes.get(id)));
  const threats = [];
  if (marksmen.length >= 2) threats.push({ key: "twoMarksmen", severity: marksmen.length, because: marksmen });
  if (marksmen.length >= 1) threats.push({ key: "marksman", severity: marksmen.length, because: marksmen });
  const n = profile.heroIds.length;
  if (n >= MAGIC_MIN_HEROES) {
    const share = (profile.magic + 0.5 * profile.mixed) / n;
    if (share >= MAGIC_SHARE_MIN - EPS) {
      const because = profile.heroIds.filter((id) => {
        const type = heroes.get(id).traits?.damageType;
        return type === "magic" || type === "mixed";
      });
      threats.push({ key: "magic", severity: share, because });
    }
  }
  return threats.sort((a, b) => THREAT_ORDER.indexOf(a.key) - THREAT_ORDER.indexOf(b.key));
}

/** Pro reaction for a (threat, role), or null unless it clears the evidence bar. */
export function reactionFor(bundle, key, role) {
  const cell = bundle?.counterEvidence?.threats?.[key]?.[role];
  if (!cell) return null;
  const withRate = Number(cell.with);
  const withoutRate = Number(cell.without);
  const nWith = Number(cell.nWith);
  if (!Number.isFinite(withRate) || !Number.isFinite(withoutRate)) return null;
  if (withRate - withoutRate < REACTION_MIN_LIFT - EPS || !(nWith >= REACTION_MIN_N)) return null;
  return { with: withRate, without: withoutRate, nWith };
}

function affinityFor(hero, lane) {
  const affinity = hero?.itemAffinity;
  const laneData = affinity?.byLane?.[lane];
  if (laneData && Number(laneData.builds) >= LANE_MIN_BUILDS) return laneData.items ?? {};
  return affinity?.items ?? {};
}

/** The hero's usual lane (same rule as strategy.js bestLaneForHero). */
function usualLane(bundle, hero) {
  let best = null;
  for (const lane of bundle?.lanes ?? []) {
    if (!(hero.lanes ?? []).includes(lane)) continue;
    const score = staticLaneScore(bundle, Number(hero.id), lane);
    if (best === null || score > best.score) best = { lane, score };
  }
  return best?.lane ?? null;
}

function bestItemWithTag(bundle, affinity, tag, exclude) {
  let best = null;
  for (const [itemId, share] of Object.entries(affinity)) {
    if (share < AFFINITY_MIN - EPS || exclude.has(itemId) || !hasTag(bundle, itemId, tag)) continue;
    if (best === null || share > best.share || (share === best.share && Number(itemId) < Number(best.itemId))) {
      best = { itemId, share };
    }
  }
  return best;
}

function makeEntry(bundle, hero, lane, protectedTags) {
  const buildLane = (hero.lanes ?? []).includes(lane) ? lane : usualLane(bundle, hero);
  const core = (bundle?.builds?.[String(hero.id)]?.[buildLane]?.items ?? []).map((item) => String(item.id));
  const affinity = affinityFor(hero, buildLane);
  // No item data (missing or empty affinity) or no full reference build: no advice either way.
  const usable = core.length >= 3 && Number(hero?.itemAffinity?.builds) > 0;
  return {
    hero,
    out: { heroId: Number(hero.id), buildLane, advice: usable, swaps: [], notes: [] },
    core,
    affinity,
    usable,
    protectedSlots: protectOnePerTag(bundle, core, affinity, protectedTags),
    usedSlots: new Set(),
  };
}

/**
 * One core slot per present counter tag is kept; a second item countering the same threat
 * can be swapped. Per tag, prefer a slot already kept (one item covering two threats), then
 * core item 1 (never swapped anyway), then the item the hero relies on most (ties: earlier slot).
 */
function protectOnePerTag(bundle, core, affinity, tags) {
  const kept = new Set();
  for (const tag of tags) {
    const slots = core.map((id, slot) => (hasTag(bundle, id, tag) ? slot : -1)).filter((slot) => slot >= 0);
    if (slots.length === 0 || slots.some((slot) => kept.has(slot))) continue;
    if (slots.includes(0)) {
      kept.add(0);
      continue;
    }
    const share = (slot) => Number(affinity[core[slot]] ?? 0);
    kept.add(slots.reduce((best, slot) => (share(slot) > share(best) ? slot : best)));
  }
  return kept;
}

/** Core items 2-3: the unprotected, unused one the hero relies on least (ties: later slot). */
function pickSlot(entry) {
  let best = null;
  for (const slot of [1, 2]) {
    if (slot >= entry.core.length || entry.protectedSlots.has(slot) || entry.usedSlots.has(slot)) continue;
    const share = Number(entry.affinity[entry.core[slot]] ?? 0);
    if (best === null || share <= best.share) best = { slot, share };
  }
  return best?.slot ?? null;
}

function currentBuild(entry) {
  const build = [...entry.core];
  for (const swap of entry.out.swaps) build[entry.core.indexOf(swap.out)] = swap.in;
  return build;
}

function applySwap(entry, slot, itemId, threat, because, evidence) {
  entry.usedSlots.add(slot);
  entry.out.swaps.push({ out: entry.core[slot], in: itemId, threat, because, evidence });
}

function antiHealRank(entry) {
  const index = ANTI_HEAL_ROLE_ORDER.indexOf(entry.hero.roles?.[0]);
  return index === -1 ? ANTI_HEAL_ROLE_ORDER.length : index;
}

function assignAntiHeal(bundle, entries, profile) {
  if (profile.sustainHeroIds.length === 0) return { status: "notNeeded" };
  for (const entry of entries) {
    const holder = entry.core.find((id) => hasTag(bundle, id, ANTI_HEAL));
    if (holder) return { status: "covered", heroId: entry.out.heroId, itemId: holder };
  }
  let best = null;
  entries.forEach((entry, order) => {
    if (!entry.usable || pickSlot(entry) === null) return;
    const item = bestItemWithTag(bundle, entry.affinity, ANTI_HEAL, new Set(entry.core));
    if (!item) return;
    const candidate = { entry, item, rank: antiHealRank(entry), order };
    if (
      best === null ||
      item.share > best.item.share ||
      (item.share === best.item.share && (candidate.rank < best.rank || (candidate.rank === best.rank && order < best.order)))
    ) {
      best = candidate;
    }
  });
  if (!best) return { status: "none" };
  const teamShare = Number(bundle?.counterEvidence?.antiHeal?.teamShare);
  applySwap(best.entry, pickSlot(best.entry), best.item.itemId, "sustain", [...profile.sustainHeroIds], {
    teamShare: Number.isFinite(teamShare) ? teamShare : null,
  });
  return { status: "assigned", heroId: best.entry.out.heroId, itemId: best.item.itemId };
}

function threatSwaps(bundle, entry, threats) {
  const role = entry.hero.roles?.[0];
  for (const threat of threats) {
    const evidence = reactionFor(bundle, threat.key, role);
    if (!evidence) continue;
    const tag = COUNTER_TAG[threat.key];
    const build = currentBuild(entry);
    const holder = build.find((id) => hasTag(bundle, id, tag));
    if (holder) {
      entry.out.notes.push({ kind: "alreadyInBuild", threat: threat.key, itemId: holder });
      continue;
    }
    const item = bestItemWithTag(bundle, entry.affinity, tag, new Set(build));
    if (!item) continue;
    const slot = entry.out.swaps.length < MAX_SWAPS_PER_HERO ? pickSlot(entry) : null;
    if (slot === null) {
      entry.out.notes.push({ kind: "noSlot", threat: threat.key });
      continue;
    }
    applySwap(entry, slot, item.itemId, threat.key, [...threat.because], {
      role,
      with: evidence.with,
      without: evidence.without,
    });
  }
}

/** Swaps for every hero on our team, plus the team-level anti-heal check. */
export function teamSwaps(bundle, draft) {
  const profile = enemyProfile(bundle, draft);
  if (!hasItemData(bundle)) {
    return { available: false, profile, threats: [], antiHeal: { status: "notNeeded" }, byLane: {} };
  }
  const threats = enemyThreats(bundle, draft);
  const protectedTags = threats.map((threat) => COUNTER_TAG[threat.key]);
  if (profile.sustainHeroIds.length > 0) protectedTags.push(ANTI_HEAL);
  const heroes = heroMap(bundle);
  const entries = [];
  const lanes = [];
  for (const lane of bundle?.lanes ?? []) {
    const hero = heroes.get(Number(draft?.ourPicks?.[lane]));
    if (!hero) continue;
    entries.push(makeEntry(bundle, hero, lane, protectedTags));
    lanes.push(lane);
  }
  const antiHeal = assignAntiHeal(bundle, entries, profile);
  for (const entry of entries) {
    if (entry.usable) threatSwaps(bundle, entry, threats);
  }
  const byLane = Object.fromEntries(entries.map((entry, i) => [lanes[i], entry.out]));
  return { available: true, profile, threats, antiHeal, byLane };
}

/**
 * The draft with a not-yet-locked hero (a pick recommendation) placed in `lane`
 * (its usual lane when null), removed from any other lane of ours. Input is not changed.
 */
export function placeCandidate(bundle, draft, heroId, lane) {
  const hero = heroMap(bundle).get(Number(heroId));
  if (!hero) return null;
  const placeLane = lane ?? usualLane(bundle, hero);
  if (!placeLane) return null;
  const ourPicks = { ...(draft?.ourPicks ?? {}) };
  for (const key of Object.keys(ourPicks)) {
    if (Number(ourPicks[key]) === Number(heroId)) ourPicks[key] = null;
  }
  ourPicks[placeLane] = Number(heroId);
  return { draft: { ...draft, ourPicks }, lane: placeLane };
}

/** Swaps for a hero not yet locked (a pick recommendation), as if placed in `lane`. */
export function swapsForCandidate(bundle, draft, heroId, lane) {
  if (!hasItemData(bundle)) return null;
  const placed = placeCandidate(bundle, draft, heroId, lane);
  if (!placed) return null;
  return teamSwaps(bundle, placed.draft).byLane[placed.lane] ?? null;
}
