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
        if (!b || typeof b !== "object") continue;
        const rate = b.winRate;
        if (typeof rate !== "number" || !Number.isFinite(rate)) continue;
        if (typeof b.max === "number" && Number.isFinite(b.max) && b.max <= 14) eb.push(rate);
        if (typeof b.min === "number" && Number.isFinite(b.min) && b.min >= 18) lb.push(rate);
      }
      if (eb.length) laneEarly.push(eb.reduce((s, v) => s + v, 0) / eb.length);
      if (lb.length) laneLate.push(lb.reduce((s, v) => s + v, 0) / lb.length);
    }
    earlyWr.push(laneEarly.length ? laneEarly.reduce((s, v) => s + v, 0) / laneEarly.length : 0.5);
    lateWr.push(laneLate.length ? laneLate.reduce((s, v) => s + v, 0) / laneLate.length : 0.5);
  }
  return { frontline, hardCc, earlyWr, lateWr };
}

function compileLensParams(model, otherIndex, roles, heroCount, rawLens) {
  const src = rawLens ?? model;
  const hw = src.heroWeights ?? [];
  const heroWeightsF64 = new Float64Array(heroCount);
  for (let i = 0; i < heroCount; i += 1) heroWeightsF64[i] = Number(hw[i] ?? 0);

  const weights = src.otherWeights ?? [];
  const scales = src.otherScales ?? [];
  const scaled = (name) => {
    const i = otherIndex.get(name);
    if (i === undefined) return 0;
    const s = Number(scales[i] ?? 1) || 1;
    return Number(weights[i] ?? 0) / s;
  };

  const legacyRoleScaleW = new Float64Array(roles.length);
  for (let r = 0; r < roles.length; r += 1) {
    legacyRoleScaleW[r] = scaled(roles[r]);
  }
  const temperature = Number(src.temperature ?? model.temperature ?? 1) || 1;

  return {
    heroWeightsF64,
    metaScaleW: scaled("meta"),
    allyScaleW: scaled("ally_synergy"),
    counterScaleW: scaled("counter_edge"),
    frontScaleW: scaled("frontline"),
    ccScaleW: scaled("hard_cc"),
    earlyScaleW: scaled("early_wr"),
    lateScaleW: scaled("late_wr"),
    legacyRoleScaleW,
    temperature,
    invTemperature: 1 / temperature,
  };
}

function indexModel(bundle) {
  const cached = indexCache.get(bundle);
  if (cached) return cached;
  const model = bundle.model ?? {};
  const heroIds = (model.heroIds ?? []).map(Number);
  const heroCount = heroIds.length;
  const indexById = new Map();
  heroIds.forEach((id, idx) => indexById.set(id, idx));
  const roles = bundle.roles ?? [];
  const roleSlot = new Map(roles.map((role, i) => [role, i]));
  const heroRoleIdx = new Map();
  const heroRoleMask = new Uint8Array(heroCount);
  for (const hero of bundle.heroes ?? []) {
    const id = Number(hero.id);
    const indices = [];
    let mask = 0;
    for (const role of new Set(hero.roles ?? [])) {
      const r = roleSlot.get(role);
      if (r !== undefined) {
        indices.push(r);
        if (r < 8) mask |= 1 << r;
      }
    }
    heroRoleIdx.set(id, indices);
    const mIdx = indexById.get(id);
    if (mIdx !== undefined) heroRoleMask[mIdx] = mask;
  }
  const derived = deriveHeroVectors(bundle.heroes, heroIds);
  const heroFrontline =
    Array.isArray(model.heroFrontline) && model.heroFrontline.length === heroCount
      ? model.heroFrontline.map(Number)
      : derived.frontline;
  const heroHardCc =
    Array.isArray(model.heroHardCc) && model.heroHardCc.length === heroCount
      ? model.heroHardCc.map(Number)
      : derived.hardCc;
  const heroEarlyWr =
    Array.isArray(model.heroEarlyWr) && model.heroEarlyWr.length === heroCount
      ? model.heroEarlyWr.map(Number)
      : derived.earlyWr;
  const heroLateWr =
    Array.isArray(model.heroLateWr) && model.heroLateWr.length === heroCount
      ? model.heroLateWr.map(Number)
      : derived.lateWr;
  const otherNames = model.otherNames ?? [];
  const otherIndex = new Map(otherNames.map((name, i) => [name, i]));
  const hasV3Comp =
    otherIndex.has("frontline") ||
    otherIndex.has("hard_cc") ||
    otherIndex.has("early_wr") ||
    otherIndex.has("late_wr");

  const heroPriorF64 = new Float64Array(heroCount);
  const heroFrontlineF64 = new Float64Array(heroCount);
  const heroHardCcF64 = new Float64Array(heroCount);
  const heroEarlyWrF64 = new Float64Array(heroCount);
  const heroLateWrF64 = new Float64Array(heroCount);
  for (let i = 0; i < heroCount; i += 1) {
    heroPriorF64[i] = Number(model.heroPrior?.[i] ?? 0);
    heroFrontlineF64[i] = Number(heroFrontline[i] ?? 0);
    heroHardCcF64[i] = Number(heroHardCc[i] ?? 0);
    heroEarlyWrF64[i] = Number(heroEarlyWr[i] ?? 0.5);
    heroLateWrF64[i] = Number(heroLateWr[i] ?? 0.5);
  }

  const rankPriorsF64 = new Map();
  if (model.rankPriors && typeof model.rankPriors === "object") {
    for (const [tierKey, rawPrior] of Object.entries(model.rankPriors)) {
      if (!Array.isArray(rawPrior) || rawPrior.length !== heroCount) continue;
      const arr = new Float64Array(heroCount);
      for (let i = 0; i < heroCount; i += 1) arr[i] = Number(rawPrior[i] ?? heroPriorF64[i]);
      rankPriorsF64.set(tierKey, arr);
    }
  }

  const allyFlat = new Float64Array(heroCount * heroCount);
  const counterFlat = new Float64Array(heroCount * heroCount);
  const allyMatrix = model.allyMatrix ?? [];
  const counterMatrix = model.counterMatrix ?? [];
  for (let i = 0; i < heroCount; i += 1) {
    const aRow = allyMatrix[i];
    const cRow = counterMatrix[i];
    const baseOffset = i * heroCount;
    for (let j = 0; j < heroCount; j += 1) {
      allyFlat[baseOffset + j] = Number(aRow?.[j] ?? 0);
      counterFlat[baseOffset + j] = Number(cRow?.[j] ?? 0);
    }
  }

  const fallbackParams = compileLensParams(model, otherIndex, roles, heroCount, model);
  const lensParamMap = new Map();
  if (model.lenses && typeof model.lenses === "object") {
    for (const [key, rawLens] of Object.entries(model.lenses)) {
      lensParamMap.set(key, compileLensParams(model, otherIndex, roles, heroCount, rawLens));
    }
  }
  const defaultLensKey = model.defaultLens ?? null;
  const getLensParams = (lens = null) => {
    const key = lens ?? defaultLensKey;
    if (key && lensParamMap.has(key)) return lensParamMap.get(key);
    return fallbackParams;
  };
  const getHeroPriorF64 = (lens = null, rankTier = null) => {
    const resolvedLens = lens ?? defaultLensKey;
    if (resolvedLens === "pro") return heroPriorF64;
    if (rankTier && rankPriorsF64.has(rankTier)) return rankPriorsF64.get(rankTier);
    return heroPriorF64;
  };

  const indexed = {
    model,
    heroIds,
    heroCount,
    indexById,
    rolesCount: roles.length,
    heroRoleIdx,
    heroRoleMask,
    heroFrontline,
    heroHardCc,
    heroEarlyWr,
    heroLateWr,
    heroPriorF64,
    rankPriorsF64,
    heroFrontlineF64,
    heroHardCcF64,
    heroEarlyWrF64,
    heroLateWrF64,
    allyFlat,
    counterFlat,
    otherNames,
    otherIndex,
    hasV3Comp,
    getLensParams,
    getHeroPriorF64,
  };
  indexCache.set(bundle, indexed);
  return indexed;
}

export function getCompiledModel(bundle) {
  return indexModel(bundle);
}

/**
 * Zero-allocation fast probability evaluation for two 5-hero model-index arrays.
 * Numerically matches evaluateBoard(bundle, teamAIds, teamBIds, { lens }).probability.
 */
export function evaluateIndicesFast(bundle, teamAIdx, teamBIdx, lens = null, rankTier = null) {
  const idx = indexModel(bundle);
  const params = idx.getLensParams(lens);
  const H = idx.heroCount;
  const hw = params.heroWeightsF64;
  const hp = idx.getHeroPriorF64(lens, rankTier);

  const a0 = teamAIdx[0];
  const a1 = teamAIdx[1];
  const a2 = teamAIdx[2];
  const a3 = teamAIdx[3];
  const a4 = teamAIdx[4];
  const b0 = teamBIdx[0];
  const b1 = teamBIdx[1];
  const b2 = teamBIdx[2];
  const b3 = teamBIdx[3];
  const b4 = teamBIdx[4];

  let logit =
    hw[a0] + hw[a1] + hw[a2] + hw[a3] + hw[a4] - (hw[b0] + hw[b1] + hw[b2] + hw[b3] + hw[b4]);

  if (params.metaScaleW !== 0) {
    const metaRaw =
      hp[a0] + hp[a1] + hp[a2] + hp[a3] + hp[a4] - (hp[b0] + hp[b1] + hp[b2] + hp[b3] + hp[b4]);
    logit += params.metaScaleW * metaRaw;
  }

  if (params.allyScaleW !== 0) {
    const af = idx.allyFlat;
    const allyA =
      af[a0 * H + a1] +
      af[a0 * H + a2] +
      af[a0 * H + a3] +
      af[a0 * H + a4] +
      af[a1 * H + a2] +
      af[a1 * H + a3] +
      af[a1 * H + a4] +
      af[a2 * H + a3] +
      af[a2 * H + a4] +
      af[a3 * H + a4];
    const allyB =
      af[b0 * H + b1] +
      af[b0 * H + b2] +
      af[b0 * H + b3] +
      af[b0 * H + b4] +
      af[b1 * H + b2] +
      af[b1 * H + b3] +
      af[b1 * H + b4] +
      af[b2 * H + b3] +
      af[b2 * H + b4] +
      af[b3 * H + b4];
    logit += params.allyScaleW * (allyA - allyB);
  }

  if (params.counterScaleW !== 0) {
    const cf = idx.counterFlat;
    const ra0 = a0 * H;
    const ra1 = a1 * H;
    const ra2 = a2 * H;
    const ra3 = a3 * H;
    const ra4 = a4 * H;
    const counterRaw =
      cf[ra0 + b0] + cf[ra0 + b1] + cf[ra0 + b2] + cf[ra0 + b3] + cf[ra0 + b4] +
      cf[ra1 + b0] + cf[ra1 + b1] + cf[ra1 + b2] + cf[ra1 + b3] + cf[ra1 + b4] +
      cf[ra2 + b0] + cf[ra2 + b1] + cf[ra2 + b2] + cf[ra2 + b3] + cf[ra2 + b4] +
      cf[ra3 + b0] + cf[ra3 + b1] + cf[ra3 + b2] + cf[ra3 + b3] + cf[ra3 + b4] +
      cf[ra4 + b0] + cf[ra4 + b1] + cf[ra4 + b2] + cf[ra4 + b3] + cf[ra4 + b4];
    logit += params.counterScaleW * counterRaw;
  }

  if (idx.hasV3Comp) {
    if (params.frontScaleW !== 0) {
      const hf = idx.heroFrontlineF64;
      const fa = hf[a0] + hf[a1] + hf[a2] + hf[a3] + hf[a4];
      const fb = hf[b0] + hf[b1] + hf[b2] + hf[b3] + hf[b4];
      logit += params.frontScaleW * ((fa > 2 ? 2 : fa) - (fb > 2 ? 2 : fb));
    }
    if (params.ccScaleW !== 0) {
      const hc = idx.heroHardCcF64;
      const ca = hc[a0] + hc[a1] + hc[a2] + hc[a3] + hc[a4];
      const cb = hc[b0] + hc[b1] + hc[b2] + hc[b3] + hc[b4];
      logit += params.ccScaleW * (Math.log1p(ca > 0 ? ca : 0) - Math.log1p(cb > 0 ? cb : 0));
    }
    if (params.earlyScaleW !== 0) {
      const he = idx.heroEarlyWrF64;
      logit +=
        params.earlyScaleW *
        (he[a0] + he[a1] + he[a2] + he[a3] + he[a4] - (he[b0] + he[b1] + he[b2] + he[b3] + he[b4]));
    }
    if (params.lateScaleW !== 0) {
      const hl = idx.heroLateWrF64;
      logit +=
        params.lateScaleW *
        (hl[a0] + hl[a1] + hl[a2] + hl[a3] + hl[a4] - (hl[b0] + hl[b1] + hl[b2] + hl[b3] + hl[b4]));
    }
  } else {
    const masks = idx.heroRoleMask;
    const roleW = params.legacyRoleScaleW;
    const ma0 = masks[a0], ma1 = masks[a1], ma2 = masks[a2], ma3 = masks[a3], ma4 = masks[a4];
    const mb0 = masks[b0], mb1 = masks[b1], mb2 = masks[b2], mb3 = masks[b3], mb4 = masks[b4];
    for (let r = 0; r < idx.rolesCount; r += 1) {
      const rw = roleW[r];
      if (rw === 0) continue;
      const bit = 1 << r;
      const diff =
        ((ma0 & bit) ? 1 : 0) +
        ((ma1 & bit) ? 1 : 0) +
        ((ma2 & bit) ? 1 : 0) +
        ((ma3 & bit) ? 1 : 0) +
        ((ma4 & bit) ? 1 : 0) -
        (((mb0 & bit) ? 1 : 0) +
          ((mb1 & bit) ? 1 : 0) +
          ((mb2 & bit) ? 1 : 0) +
          ((mb3 & bit) ? 1 : 0) +
          ((mb4 & bit) ? 1 : 0));
      logit += rw * diff;
    }
  }

  return sigmoid(logit * params.invTemperature);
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
export function evaluateBoard(
  bundle,
  teamAIds,
  teamBIds,
  { detailed = true, lens = null, rankTier = null } = {}
) {
  const indexed = indexModel(bundle);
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
  } = indexed;
  const seen = new Set();
  const teamA = resolveLineup(teamAIds, "team A", indexById, seen);
  const teamB = resolveLineup(teamBIds, "team B", indexById, seen);

  const lensKey = lens ?? model.defaultLens ?? null;
  const activeLens = lensKey && model.lenses?.[lensKey] ? model.lenses[lensKey] : null;
  const heroWeights = activeLens?.heroWeights ?? model.heroWeights ?? [];
  const heroPrior = indexed.getHeroPriorF64(lensKey, rankTier);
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
