/**
 * Pure model evaluation for a completed 10-hero draft.
 * The feature contract matches pipeline/train_model.py:
 *   z = hero·diff + Σ_k otherWeight[k] * otherRaw[k] / otherScale[k]
 *   p(A beats B) = sigmoid(z / temperature)
 */

export function sigmoid(x) {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

// Avoid signed zero (-0) leaking into terms and strict comparisons.
function cleanZero(x) {
  return x === 0 ? 0 : x;
}

const indexCache = new WeakMap();

function deriveHeroVectors(heroes, heroIds) {
  const byId = new Map((heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const frontline = [];
  const hardCc = [];
  const earlyWr = [];
  const lateWr = [];
  for (const id of heroIds) {
    const hero = byId.get(id) ?? {};
    const roles = new Set((hero.roles ?? []).map((r) => String(r).toLowerCase()));
    frontline.push(roles.has("tank") || roles.has("fighter") ? 1 : 0);
    const cc = Number(hero.traits?.hardCcSkills ?? 0);
    hardCc.push(Number.isFinite(cc) && cc > 0 ? cc : 0);
    const curves = hero.laneCurves ?? {};
    const laneEarly = [];
    const laneLate = [];
    for (const buckets of Object.values(curves)) {
      if (!Array.isArray(buckets)) continue;
      const eb = [];
      const lb = [];
      for (const b of buckets) {
        const rate = Number(b?.winRate);
        if (!Number.isFinite(rate)) continue;
        if (b?.max !== null && b?.max !== undefined && Number(b.max) <= 14) eb.push(rate);
        if (b?.min !== null && b?.min !== undefined && Number(b.min) >= 18) lb.push(rate);
      }
      if (eb.length) laneEarly.push(eb.reduce((s, v) => s + v, 0) / eb.length);
      if (lb.length) laneLate.push(lb.reduce((s, v) => s + v, 0) / lb.length);
    }
    earlyWr.push(laneEarly.length ? laneEarly.reduce((s, v) => s + v, 0) / laneEarly.length : 0.5);
    lateWr.push(laneLate.length ? laneLate.reduce((s, v) => s + v, 0) / laneLate.length : 0.5);
  }
  return { frontline, hardCc, earlyWr, lateWr };
}

function indexModel(bundle) {
  const cached = indexCache.get(bundle);
  if (cached) return cached;
  const model = bundle.model ?? {};
  const heroIds = (model.heroIds ?? []).map(Number);
  const indexById = new Map();
  heroIds.forEach((id, idx) => indexById.set(id, idx));
  const roles = bundle.roles ?? [];
  const roleSlot = new Map(roles.map((role, i) => [role, i]));
  const heroRoleIdx = new Map();
  for (const hero of bundle.heroes ?? []) {
    const indices = [];
    for (const role of new Set(hero.roles ?? [])) {
      const r = roleSlot.get(role);
      if (r !== undefined) indices.push(r);
    }
    heroRoleIdx.set(Number(hero.id), indices);
  }
  const derived = deriveHeroVectors(bundle.heroes, heroIds);
  const heroFrontline =
    Array.isArray(model.heroFrontline) && model.heroFrontline.length === heroIds.length
      ? model.heroFrontline.map(Number)
      : derived.frontline;
  const heroHardCc =
    Array.isArray(model.heroHardCc) && model.heroHardCc.length === heroIds.length
      ? model.heroHardCc.map(Number)
      : derived.hardCc;
  const heroEarlyWr =
    Array.isArray(model.heroEarlyWr) && model.heroEarlyWr.length === heroIds.length
      ? model.heroEarlyWr.map(Number)
      : derived.earlyWr;
  const heroLateWr =
    Array.isArray(model.heroLateWr) && model.heroLateWr.length === heroIds.length
      ? model.heroLateWr.map(Number)
      : derived.lateWr;
  const otherNames = model.otherNames ?? [];
  const otherIndex = new Map(otherNames.map((name, i) => [name, i]));
  const hasV3Comp =
    otherIndex.has("frontline") ||
    otherIndex.has("hard_cc") ||
    otherIndex.has("early_wr") ||
    otherIndex.has("late_wr");

  const indexed = {
    model,
    heroIds,
    indexById,
    heroRoleIdx,
    heroFrontline,
    heroHardCc,
    heroEarlyWr,
    heroLateWr,
    otherNames,
    otherIndex,
    hasV3Comp,
  };
  indexCache.set(bundle, indexed);
  return indexed;
}

function resolveLineup(teamIds, sideLabel, indexById, seen) {
  if (!Array.isArray(teamIds) || teamIds.length !== 5) {
    throw new Error(`Each team must contain exactly 5 heroes (${sideLabel})`);
  }
  const indices = [];
  const ids = [];
  for (const raw of teamIds) {
    const heroId = Number(raw);
    if (!Number.isFinite(heroId) || !indexById.has(heroId)) {
      throw new Error(`Unknown hero in lineup: ${raw}`);
    }
    if (seen.has(heroId)) {
      throw new Error(`Duplicate hero in draft: ${heroId}`);
    }
    seen.add(heroId);
    ids.push(heroId);
    indices.push(indexById.get(heroId));
  }
  return { ids, indices };
}

function pairSum(indices, matrix) {
  let total = 0;
  const sorted = [...indices].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    const row = matrix[sorted[i]];
    for (let j = i + 1; j < sorted.length; j += 1) {
      total += Number(row?.[sorted[j]] ?? 0);
    }
  }
  return total;
}

/**
 * Evaluate a complete 5v5 board.
 *
 * @param {object} bundle exported draft bundle
 * @param {number[]} teamAIds five hero IDs for team A
 * @param {number[]} teamBIds five hero IDs for team B
 * @param {{detailed?: boolean}} options
 * @returns {{probability:number, logit:number, terms:{hero:number,meta:number,ally:number,counter:number,composition:number}, details?:object}}
 */
export function evaluateBoard(bundle, teamAIds, teamBIds, { detailed = true, lens = null } = {}) {
  const {
    model,
    heroIds,
    indexById,
    heroRoleIdx,
    heroFrontline,
    heroHardCc,
    heroEarlyWr,
    heroLateWr,
    otherIndex,
    hasV3Comp,
  } = indexModel(bundle);
  const seen = new Set();
  const teamA = resolveLineup(teamAIds, "team A", indexById, seen);
  const teamB = resolveLineup(teamBIds, "team B", indexById, seen);

  const lensKey = lens ?? model.defaultLens ?? null;
  const activeLens = lensKey && model.lenses?.[lensKey] ? model.lenses[lensKey] : null;
  const heroWeights = activeLens?.heroWeights ?? model.heroWeights ?? [];
  const heroPrior = model.heroPrior ?? [];
  const allyMatrix = model.allyMatrix ?? [];
  const counterMatrix = model.counterMatrix ?? [];
  const otherScales = activeLens?.otherScales ?? model.otherScales ?? [];
  const otherWeights = activeLens?.otherWeights ?? model.otherWeights ?? [];
  const temperature = Number(activeLens?.temperature ?? model.temperature ?? 1) || 1;

  function otherContribution(name, raw) {
    const i = otherIndex.get(name);
    if (i === undefined) return 0;
    const scale = Number(otherScales[i] ?? 1) || 1;
    return cleanZero((Number(otherWeights[i] ?? 0) * raw) / scale);
  }

  const sortedA = [...teamA.indices].sort((a, b) => a - b);
  const sortedB = [...teamB.indices].sort((a, b) => a - b);

  // Hero term.
  let heroTerm = 0;
  for (const idx of teamA.indices) heroTerm += Number(heroWeights[idx] ?? 0);
  for (const idx of teamB.indices) heroTerm -= Number(heroWeights[idx] ?? 0);

  // Mythic meta prior.
  let metaRaw = 0;
  for (const idx of teamA.indices) metaRaw += Number(heroPrior[idx] ?? 0);
  for (const idx of teamB.indices) metaRaw -= Number(heroPrior[idx] ?? 0);
  const metaTerm = otherContribution("meta", metaRaw);

  // Ally synergy.
  const allyRaw = pairSum(sortedA, allyMatrix) - pairSum(sortedB, allyMatrix);
  const allyTerm = otherContribution("ally_synergy", allyRaw);

  // Enemy counter edge.
  let counterRaw = 0;
  for (const ia of sortedA) {
    for (const ib of sortedB) {
      counterRaw += Number(counterMatrix[ia]?.[ib] ?? 0);
    }
  }
  const counterTerm = otherContribution("counter_edge", counterRaw);

  // Composition: v3 non-linear features (frontline, hard_cc, early_wr, late_wr) or legacy roles.
  let compositionContribs;
  if (hasV3Comp) {
    let frontA = 0;
    let frontB = 0;
    let ccA = 0;
    let ccB = 0;
    let earlyA = 0;
    let earlyB = 0;
    let lateA = 0;
    let lateB = 0;
    for (const idx of sortedA) {
      frontA += Number(heroFrontline[idx] ?? 0);
      ccA += Number(heroHardCc[idx] ?? 0);
      earlyA += Number(heroEarlyWr[idx] ?? 0.5);
      lateA += Number(heroLateWr[idx] ?? 0.5);
    }
    for (const idx of sortedB) {
      frontB += Number(heroFrontline[idx] ?? 0);
      ccB += Number(heroHardCc[idx] ?? 0);
      earlyB += Number(heroEarlyWr[idx] ?? 0.5);
      lateB += Number(heroLateWr[idx] ?? 0.5);
    }
    const frontDiff = Math.min(frontA, 2) - Math.min(frontB, 2);
    const ccDiff = Math.log1p(Math.max(0, ccA)) - Math.log1p(Math.max(0, ccB));
    const earlyDiff = earlyA - earlyB;
    const lateDiff = lateA - lateB;
    compositionContribs = [
      { role: "frontline", diff: frontDiff, contribution: otherContribution("frontline", frontDiff) },
      { role: "hard_cc", diff: ccDiff, contribution: otherContribution("hard_cc", ccDiff) },
      { role: "early_wr", diff: earlyDiff, contribution: otherContribution("early_wr", earlyDiff) },
      { role: "late_wr", diff: lateDiff, contribution: otherContribution("late_wr", lateDiff) },
    ];
  } else {
    const roles = bundle.roles ?? [];
    const countsA = new Array(roles.length).fill(0);
    const countsB = new Array(roles.length).fill(0);
    for (const heroId of teamA.ids) {
      for (const r of heroRoleIdx.get(heroId) ?? []) countsA[r] += 1;
    }
    for (const heroId of teamB.ids) {
      for (const r of heroRoleIdx.get(heroId) ?? []) countsB[r] += 1;
    }
    compositionContribs = roles.map((role, r) => {
      const diff = countsA[r] - countsB[r];
      return { role, diff, contribution: otherContribution(role, diff) };
    });
  }
  const compositionTerm = compositionContribs.reduce((acc, item) => acc + item.contribution, 0);

  const terms = {
    hero: cleanZero(heroTerm),
    meta: cleanZero(metaTerm),
    ally: cleanZero(allyTerm),
    counter: cleanZero(counterTerm),
    composition: cleanZero(compositionTerm),
  };
  const logit = cleanZero(terms.hero + terms.meta + terms.ally + terms.counter + terms.composition);
  const result = {
    probability: sigmoid(logit / temperature),
    logit,
    terms,
  };

  if (detailed) {
    const scaleFor = (name) => {
      const i = otherIndex.get(name);
      return i === undefined ? 1 : Number(otherScales[i] ?? 1) || 1;
    };
    const heroes = [];
    for (const idx of teamA.indices) {
      const weight = Number(heroWeights[idx] ?? 0);
      heroes.push({ heroId: heroIds[idx], side: 1, weight, contribution: weight });
    }
    for (const idx of teamB.indices) {
      const weight = Number(heroWeights[idx] ?? 0);
      heroes.push({ heroId: heroIds[idx], side: -1, weight, contribution: -weight });
    }

    const allyPairs = [];
    const pushAllyPairs = (sorted, side) => {
      const scale = scaleFor("ally_synergy");
      for (let i = 0; i < sorted.length; i += 1) {
        for (let j = i + 1; j < sorted.length; j += 1) {
          const ia = sorted[i];
          const ib = sorted[j];
          const pairContribution = otherContribution("ally_synergy", Number(allyMatrix[ia]?.[ib] ?? 0));
          allyPairs.push({
            side,
            a: heroIds[ia],
            b: heroIds[ib],
            contribution: side === 1 ? pairContribution : -pairContribution,
          });
        }
      }
      void scale;
    };
    pushAllyPairs(sortedA, 1);
    pushAllyPairs(sortedB, -1);

    const counterPairs = [];
    for (const ia of sortedA) {
      for (const ib of sortedB) {
        counterPairs.push({
          a: heroIds[ia],
          b: heroIds[ib],
          contribution: otherContribution("counter_edge", Number(counterMatrix[ia]?.[ib] ?? 0)),
        });
      }
    }

    result.details = {
      heroes,
      allyPairs,
      counterPairs,
      composition: compositionContribs,
    };
  }

  return result;
}
