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
  const indexed = { model, heroIds, indexById, heroRoleIdx };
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
export function evaluateBoard(bundle, teamAIds, teamBIds, { detailed = true } = {}) {
  const { model, heroIds, indexById, heroRoleIdx } = indexModel(bundle);
  const seen = new Set();
  const teamA = resolveLineup(teamAIds, "team A", indexById, seen);
  const teamB = resolveLineup(teamBIds, "team B", indexById, seen);

  const heroWeights = model.heroWeights ?? [];
  const heroPrior = model.heroPrior ?? [];
  const allyMatrix = model.allyMatrix ?? [];
  const counterMatrix = model.counterMatrix ?? [];
  const otherNames = model.otherNames ?? [];
  const otherScales = model.otherScales ?? [];
  const otherWeights = model.otherWeights ?? [];
  const temperature = Number(model.temperature ?? 1) || 1;
  const otherIndex = new Map(otherNames.map((name, i) => [name, i]));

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

  // Composition role counts.
  const roles = bundle.roles ?? [];
  const countsA = new Array(roles.length).fill(0);
  const countsB = new Array(roles.length).fill(0);
  for (const heroId of teamA.ids) {
    for (const r of heroRoleIdx.get(heroId) ?? []) countsA[r] += 1;
  }
  for (const heroId of teamB.ids) {
    for (const r of heroRoleIdx.get(heroId) ?? []) countsB[r] += 1;
  }
  const compositionContribs = roles.map((role, r) => {
    const diff = countsA[r] - countsB[r];
    return { role, diff, contribution: otherContribution(role, diff) };
  });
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
