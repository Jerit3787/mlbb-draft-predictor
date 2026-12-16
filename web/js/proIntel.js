/**
 * Pure Pro Draft Intelligence helpers: enrich hero pro duos, pro counters,
 * MPL ID S18 lane splits, and perspective-aware live-board callouts.
 * Descriptive only — never modifies model probabilities.
 */

export const PRO_FLEX_SECONDARY_SHARE = 0.15;

function toIdSet(values) {
  const out = new Set();
  if (!values) return out;
  const list = Array.isArray(values) ? values : Object.values(values);
  for (const raw of list) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) out.add(num);
  }
  return out;
}

/**
 * Determine which team perspective applies when inspecting `selected` on `draft`.
 * - "enemy": Ban recommendation, or hero currently in enemyPicks / enemyFlex.
 * - "neutral": Banned hero (ourBans / enemyBans) not currently picked.
 * - "ours": Pick recommendation, hero in ourPicks, or Meta/pool browse.
 */
export function detailPerspective(selected, draft) {
  if (!selected) return "ours";
  const heroId = Number(selected.heroId);
  if (Number.isFinite(heroId)) {
    const enemyIds = new Set([
      ...toIdSet(draft?.enemyPicks),
      ...toIdSet(draft?.enemyFlex),
    ]);
    if (enemyIds.has(heroId)) return "enemy";
    const ourIds = toIdSet(draft?.ourPicks);
    if (ourIds.has(heroId)) return "ours";
    const bannedIds = new Set([
      ...toIdSet(draft?.ourBans),
      ...toIdSet(draft?.enemyBans),
    ]);
    if (bannedIds.has(heroId)) return "neutral";
  }
  return selected.tab === "ban" ? "enemy" : "ours";
}

function buildNameMap(bundle) {
  const map = new Map();
  for (const hero of bundle?.heroes ?? []) {
    const id = Number(hero?.id);
    if (Number.isFinite(id) && typeof hero?.name === "string") {
      map.set(id, hero.name);
    }
  }
  return map;
}

/**
 * Enrich a hero's proMatchups and proLanes against the current draft board.
 * Returns null if the hero has neither pro matchups nor pro lane splits.
 */
export function heroProIntel(bundle, hero, draft, { perspective = "ours" } = {}) {
  if (!hero) return null;
  const rawMatchups = hero.proMatchups && typeof hero.proMatchups === "object" ? hero.proMatchups : null;
  const rawDuos = Array.isArray(rawMatchups?.duos) ? rawMatchups.duos : [];
  const rawCounters = Array.isArray(rawMatchups?.counters) ? rawMatchups.counters : [];
  const rawLanes =
    hero.proLanes && typeof hero.proLanes === "object" && Array.isArray(hero.proLanes.lanes)
      ? hero.proLanes
      : null;
  const hasMatchups = rawDuos.length > 0 || rawCounters.length > 0;
  const hasLanes = Boolean(rawLanes && rawLanes.lanes.length > 0);
  if (!hasMatchups && !hasLanes) return null;

  const mode = perspective === "enemy" || perspective === "neutral" ? perspective : "ours";
  const selfId = Number(hero.id);
  const ourIds = toIdSet(draft?.ourPicks);
  const enemyIds = new Set([
    ...toIdSet(draft?.enemyPicks),
    ...toIdSet(draft?.enemyFlex),
  ]);
  ourIds.delete(selfId);
  enemyIds.delete(selfId);

  const allySet = mode === "ours" ? ourIds : mode === "enemy" ? enemyIds : new Set();
  const oppSet = mode === "ours" ? enemyIds : mode === "enemy" ? ourIds : new Set();
  const names = buildNameMap(bundle);

  const enrichEntry = (entry, matchSet) => {
    const heroId = Number(entry.heroId);
    return {
      heroId,
      name: names.get(heroId) ?? `Hero #${heroId}`,
      games: Number(entry.games) || 0,
      winRate: Number(entry.winRate) || 0,
      liftPp: Number(entry.liftPp) || 0,
      matchedOnBoard: matchSet.has(heroId),
    };
  };

  const duos = rawDuos.map((entry) => enrichEntry(entry, allySet));
  const counters = rawCounters.map((entry) => enrichEntry(entry, oppSet));

  const boardAlerts = [];
  if (mode === "ours") {
    for (const d of duos) {
      if (d.matchedOnBoard) {
        boardAlerts.push({
          kind: "duo",
          tone: "good",
          label: "Pro duo on team",
          heroId: d.heroId,
          name: d.name,
          games: d.games,
          winRate: d.winRate,
          liftPp: d.liftPp,
        });
      }
    }
    for (const c of counters) {
      if (c.matchedOnBoard) {
        boardAlerts.push({
          kind: "counter",
          tone: "bad",
          label: "Pro counter on enemy",
          heroId: c.heroId,
          name: c.name,
          games: c.games,
          winRate: c.winRate,
          liftPp: c.liftPp,
        });
      }
    }
  } else if (mode === "enemy") {
    for (const d of duos) {
      if (d.matchedOnBoard) {
        boardAlerts.push({
          kind: "enemy_duo",
          tone: "bad",
          label: "Pro duo on enemy",
          heroId: d.heroId,
          name: d.name,
          games: d.games,
          winRate: d.winRate,
          liftPp: d.liftPp,
        });
      }
    }
    for (const c of counters) {
      if (c.matchedOnBoard) {
        boardAlerts.push({
          kind: "our_counter",
          tone: "good",
          label: "Countered by our team",
          heroId: c.heroId,
          name: c.name,
          games: c.games,
          winRate: c.winRate,
          liftPp: c.liftPp,
        });
      }
    }
  }

  let lanes = null;
  if (hasLanes) {
    const laneList = rawLanes.lanes.map((item) => ({
      lane: String(item.lane),
      games: Number(item.games) || 0,
      share: Number(item.share) || 0,
    }));
    const isFlex = laneList.length >= 2 && laneList[1].share >= PRO_FLEX_SECONDARY_SHARE;
    lanes = {
      games: Number(rawLanes.games) || 0,
      isFlex,
      lanes: laneList,
    };
  }

  return {
    perspective: mode,
    games: hasMatchups ? Number(rawMatchups.games) || 0 : null,
    winRate: hasMatchups && Number.isFinite(Number(rawMatchups.winRate)) ? Number(rawMatchups.winRate) : null,
    duos,
    counters,
    lanes,
    boardAlerts,
  };
}
