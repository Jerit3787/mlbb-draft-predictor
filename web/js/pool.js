/**
 * Hero pool storage and ranking-only pool preferences.
 * Pool tiers adjust ordering only; raw model probabilities are never modified.
 */

export const POOL_STORAGE_KEY = "mlbb-draft-assistant:pool:v1";
export const POOL_TIERS = ["main", "comfort", "learning"];
/** In win chance points. Ranked chances lie further apart than Pro ones, so the bonus is larger there. */
export const POOL_BONUS_PP = {
  ranked: { main: 3.0, comfort: 1.5, learning: 0.8 },
  pro: { main: 2.0, comfort: 1.0, learning: 0.5 },
};

const BADGE_BY_TIER = { main: "MAIN", comfort: "COMFORT", learning: "LEARNING" };

function validTier(tier) {
  return typeof tier === "string" && POOL_TIERS.includes(tier) ? tier : null;
}

function validHeroId(heroId) {
  const id = Number(heroId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function createEmptyPool() {
  return { version: 1, tiers: {} };
}

export function setPoolTier(pool, heroId, tier) {
  const id = validHeroId(heroId);
  if (id === null) throw new Error(`Invalid hero: ${heroId}`);
  const current =
    pool && typeof pool === "object" && pool.tiers && typeof pool.tiers === "object"
      ? { ...pool.tiers }
      : {};
  if (tier === null) {
    delete current[String(id)];
  } else {
    const normalized = validTier(tier);
    if (normalized === null) throw new Error(`Invalid pool tier: ${tier}`);
    current[String(id)] = normalized;
  }
  return { version: 1, tiers: current };
}

export function poolTier(pool, heroId) {
  const id = validHeroId(heroId);
  if (id === null || !pool || typeof pool !== "object") return null;
  const tiers = pool.tiers;
  if (!tiers || typeof tiers !== "object") return null;
  return validTier(tiers[String(id)]);
}

export function poolBadge(tier) {
  return BADGE_BY_TIER[validTier(tier)] ?? null;
}

export function serializePool(pool) {
  const tiers = {};
  if (pool && typeof pool === "object" && pool.tiers && typeof pool.tiers === "object" && !Array.isArray(pool.tiers)) {
    for (const [rawId, rawTier] of Object.entries(pool.tiers)) {
      const id = validHeroId(rawId);
      const tier = validTier(rawTier);
      if (id === null || tier === null) continue;
      tiers[String(id)] = tier;
    }
  }
  return JSON.stringify({ version: 1, tiers });
}

export function deserializePool(json, bundle) {
  const empty = createEmptyPool();
  try {
    const raw = typeof json === "string" ? JSON.parse(json) : null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.version !== 1) {
      return empty;
    }
    if (!raw.tiers || typeof raw.tiers !== "object" || Array.isArray(raw.tiers)) {
      return empty;
    }
    const known = new Set((bundle?.heroes ?? []).map((hero) => String(Number(hero.id))));
    const tiers = {};
    for (const [rawId, rawTier] of Object.entries(raw.tiers)) {
      const id = validHeroId(rawId);
      const tier = validTier(rawTier);
      if (id === null || tier === null) continue;
      if (known.size > 0 && !known.has(String(id))) continue;
      tiers[String(id)] = tier;
    }
    return { version: 1, tiers };
  } catch {
    return empty;
  }
}

/**
 * Rank pick recommendation rows with optional pool bonuses.
 * Returns copies; raw row fields (probability, preReplyProbability, swingPp, ...) stay intact.
 */
export function rankPickRows(bundle, rows, pool, { preferPool = true, poolOnly = false, lens = "ranked" } = {}) {
  const heroById = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const laneOrder = new Map((bundle?.lanes ?? []).map((lane, index) => [lane, index]));
  const hasPoolTiers =
    pool && typeof pool === "object" && pool.tiers && Object.keys(pool.tiers).length > 0;
  const bonusActive = Boolean(preferPool && hasPoolTiers);

  const prepared = [];
  for (const row of rows ?? []) {
    const tier = poolTier(pool, row.heroId);
    if (poolOnly && tier === null) continue;
    const poolBonusPp = bonusActive && tier !== null ? POOL_BONUS_PP[lens][tier] : 0;
    prepared.push({
      ...row,
      poolTier: tier,
      poolBonusPp,
      rankingScore: Number(row.probability) * 100 + poolBonusPp,
    });
  }

  const rawCompare = (a, b) => {
    if (b.probability !== a.probability) return b.probability - a.probability;
    const aPre = Number.isFinite(a.preReplyProbability) ? a.preReplyProbability : -Infinity;
    const bPre = Number.isFinite(b.preReplyProbability) ? b.preReplyProbability : -Infinity;
    if (bPre !== aPre) return bPre - aPre;
    const aName = String(heroById.get(Number(a.heroId))?.name ?? "");
    const bName = String(heroById.get(Number(b.heroId))?.name ?? "");
    const byName = aName.localeCompare(bName);
    if (byName !== 0) return byName;
    return (
      (laneOrder.get(a.lane) ?? Number.MAX_SAFE_INTEGER) -
      (laneOrder.get(b.lane) ?? Number.MAX_SAFE_INTEGER)
    );
  };

  const poolCompare = (a, b) => {
    if (b.rankingScore !== a.rankingScore) return b.rankingScore - a.rankingScore;
    if (b.probability !== a.probability) return b.probability - a.probability;
    const aName = String(heroById.get(Number(a.heroId))?.name ?? "");
    const bName = String(heroById.get(Number(b.heroId))?.name ?? "");
    const byName = aName.localeCompare(bName);
    if (byName !== 0) return byName;
    return (
      (laneOrder.get(a.lane) ?? Number.MAX_SAFE_INTEGER) -
      (laneOrder.get(b.lane) ?? Number.MAX_SAFE_INTEGER)
    );
  };

  prepared.sort(bonusActive ? poolCompare : rawCompare);
  return prepared;
}
