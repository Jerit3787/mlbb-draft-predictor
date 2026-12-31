/**
 * Pure draft state and persistence helpers.
 * Every mutation returns a new state object; inputs are never modified.
 */

import { banLimit, staticLaneScore } from "./engine.js";

export const DRAFT_VERSION = 5;
/** The most any rank allows. `banLimit` has the number for one rank. */
export const MAX_BANS = 5;
export const MODEL_LENSES = ["ranked", "pro"];
export const DEFAULT_MODEL_LENS = "ranked";
export const RANK_TIERS = ["epic", "legend", "mythic", "honor", "glory"];
export const DEFAULT_RANK_TIER = "mythic";
/** How many of our five draft together. The game has no ranked party of four. */
export const PARTY_SIZES = [1, 2, 3, 5];
export const PREFERENCES = ["preferPool", "poolOnly", "prioritizeBan", "soundsEnabled"];
export const DEFAULT_PREFERENCES = {
  preferPool: true,
  poolOnly: false,
  prioritizeBan: true,
  soundsEnabled: true,
};

function bundleLanes(bundle) {
  return [...(bundle.lanes ?? [])];
}

function emptyPickMap(lanes) {
  return Object.fromEntries(lanes.map((lane) => [lane, null]));
}

function pickField(side) {
  if (side === "our") return "ourPicks";
  if (side === "enemy") return "enemyPicks";
  throw new Error(`Invalid side: ${side}`);
}

function banField(side) {
  if (side === "our") return "ourBans";
  if (side === "enemy") return "enemyBans";
  throw new Error(`Invalid side: ${side}`);
}

function pickedHeroIds(state, lanes) {
  const picked = new Set();
  for (const lane of lanes) {
    for (const value of [state.ourPicks?.[lane], state.enemyPicks?.[lane]]) {
      const id = Number(value);
      if (value !== null && value !== undefined && Number.isFinite(id)) picked.add(id);
    }
  }
  for (const value of state.enemyFlex ?? []) {
    const id = Number(value);
    if (value !== null && value !== undefined && Number.isFinite(id)) picked.add(id);
  }
  return picked;
}

/**
 * Exact backtracking check: can all hero IDs in `enemyFlexIds` be placed into distinct
 * open lanes of `enemyPicks` such that every hero is eligible for its assigned lane?
 * Unplaced flex heroes are only ever guessed into their usual lanes; an off-lane
 * placement needs an explicit lock (assignEnemyFlex) or a direct pick.
 */
export function canAssignFlex(bundle, enemyPicks, enemyFlexIds) {
  const flex = (enemyFlexIds ?? []).map(Number).filter(Number.isFinite);
  if (flex.length === 0) return true;
  const lanes = bundleLanes(bundle);
  const openLanes = lanes.filter(
    (lane) => enemyPicks?.[lane] === null || enemyPicks?.[lane] === undefined
  );
  if (flex.length > openLanes.length) return false;
  const heroMap = new Map((bundle?.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const options = [];
  for (const id of flex) {
    const hero = heroMap.get(id);
    if (!hero) return false;
    const eligible = openLanes.filter((lane) => hero.lanes.includes(lane));
    if (eligible.length === 0) return false;
    options.push(eligible);
  }
  // Most-constrained hero first for fast backtracking.
  options.sort((a, b) => a.length - b.length);
  const used = new Set();
  function backtrack(pos) {
    if (pos === options.length) return true;
    for (const lane of options[pos]) {
      if (used.has(lane)) continue;
      used.add(lane);
      if (backtrack(pos + 1)) return true;
      used.delete(lane);
    }
    return false;
  }
  return backtrack(0);
}

function blockedHeroes(state, lanes) {
  const blocked = pickedHeroIds(state, lanes);
  for (const value of [...(state.ourBans ?? []), ...(state.enemyBans ?? [])]) {
    const id = Number(value);
    if (Number.isFinite(id)) blocked.add(id);
  }
  return blocked;
}

function validHeroId(raw) {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizedPreferences(source) {
  const prefs = { ...DEFAULT_PREFERENCES };
  if (source && typeof source === "object" && !Array.isArray(source)) {
    for (const key of PREFERENCES) {
      if (typeof source[key] === "boolean") prefs[key] = source[key];
    }
  }
  return prefs;
}

/** The tab that fits the board: bans, then picks, then the game plan once both teams are full. */
export function desiredTab(state, prioritizeBan) {
  if (!prioritizeBan) return null;
  if (bothTeamsFull(state)) return "strategy";
  if (stateHasAnyPick(state)) return "pick";
  const limit = banLimit(state?.rankTier);
  return (state?.ourBans ?? []).length >= limit && (state?.enemyBans ?? []).length >= limit ? "pick" : "ban";
}

function bothTeamsFull(state) {
  const count = (picks) => Object.values(picks ?? {}).filter((id) => id !== null && id !== undefined).length;
  const lanes = Object.keys(state?.ourPicks ?? {}).length;
  return (
    lanes > 0 &&
    count(state.ourPicks) === lanes &&
    count(state.enemyPicks) + (state.enemyFlex ?? []).length >= lanes
  );
}

export function tabOrder(prioritizeBan) {
  return prioritizeBan ? ["ban", "pick", "strategy"] : ["pick", "ban", "strategy"];
}

export function stateHasAnyPick(state) {
  if ((state?.enemyFlex ?? []).length > 0) return true;
  const lanes = new Set([
    ...Object.keys(state?.ourPicks ?? {}),
    ...Object.keys(state?.enemyPicks ?? {}),
  ]);
  for (const lane of lanes) {
    if (state?.ourPicks?.[lane] !== null && state?.ourPicks?.[lane] !== undefined) return true;
    if (state?.enemyPicks?.[lane] !== null && state?.enemyPicks?.[lane] !== undefined) return true;
  }
  return false;
}

export function applyAutoTab(state, autoTab) {
  if (!state || !autoTab || !state.prioritizeBan) return state;
  const tab = desiredTab(state, true);
  if (!tab || tab === state.tab) return state;
  return { ...state, tab, selected: null };
}

function normalizedLens(value) {
  return MODEL_LENSES.includes(value) ? value : DEFAULT_MODEL_LENS;
}

function normalizedRankTier(value) {
  return RANK_TIERS.includes(value) ? value : DEFAULT_RANK_TIER;
}

/** A party of two or three chooses its lanes, oldest choice first. A squad always has all five. */
function normalizedParty(source, lanes) {
  const party = PARTY_SIZES.includes(source?.party) ? source.party : 1;
  if (party === 1) return { party, partyLanes: [] };
  if (party === lanes.length) return { party, partyLanes: [...lanes] };
  const chosen = Array.isArray(source.partyLanes) ? source.partyLanes : [];
  return { party, partyLanes: [...new Set(chosen)].filter((lane) => lanes.includes(lane)).slice(0, party) };
}

export function setParty(state, party) {
  if (!PARTY_SIZES.includes(party)) throw new Error(`Invalid party size: ${party}`);
  const lanes = Object.keys(state.ourPicks ?? {});
  const mine = state.laneFocus === "all" ? [] : [state.laneFocus];
  // A squad's lanes were not chosen one by one, so they say nothing about a smaller party.
  const before = state.party === lanes.length ? [] : (state.partyLanes ?? []);
  return { ...state, ...normalizedParty({ party, partyLanes: [...mine, ...before] }, lanes) };
}

/** Adds or removes a friend's lane. When the party is full, the lane chosen first makes room; yours stays. */
export function togglePartyLane(state, lane) {
  const lanes = Object.keys(state.ourPicks ?? {});
  if (!lanes.includes(lane)) throw new Error(`Invalid lane: ${lane}`);
  const chosen = state.partyLanes ?? [];
  if (state.party === 1 || state.party === lanes.length || lane === state.laneFocus) return state;
  if (chosen.includes(lane)) return { ...state, partyLanes: chosen.filter((other) => other !== lane) };
  const drop = chosen.length < state.party ? null : chosen.find((other) => other !== state.laneFocus);
  return { ...state, partyLanes: [...chosen.filter((other) => other !== drop), lane] };
}

export function createEmptyDraft(bundle) {
  const lanes = bundleLanes(bundle);
  return {
    version: DRAFT_VERSION,
    ourSide: "blue",
    ourPicks: emptyPickMap(lanes),
    enemyPicks: emptyPickMap(lanes),
    enemyFlex: [],
    ourBans: [],
    enemyBans: [],
    laneFocus: "all",
    party: 1,
    partyLanes: [],
    modelLens: DEFAULT_MODEL_LENS,
    rankTier: DEFAULT_RANK_TIER,
    tab: "ban",
    selected: null,
    ...DEFAULT_PREFERENCES,
  };
}

export function addPick(state, bundle, side, heroId, lane = null) {
  const field = pickField(side);
  const lanes = bundleLanes(bundle);
  const heroMap = new Map(bundle.heroes.map((hero) => [Number(hero.id), hero]));
  const id = Number(heroId);
  const hero = heroMap.get(id);
  if (!Number.isFinite(id) || !hero) throw new Error(`Unknown hero: ${heroId}`);

  const blocked = blockedHeroes(state, lanes);
  if (blocked.has(id)) throw new Error("Hero is already picked or banned");

  const picks = { ...state[field] };
  const enemyFlex = side === "enemy" ? state.enemyFlex ?? [] : [];
  const flexFits = (candidateLane) =>
    enemyFlex.length === 0 || canAssignFlex(bundle, { ...picks, [candidateLane]: id }, enemyFlex);

  let chosenLane = lane;
  if (chosenLane === null || chosenLane === undefined) {
    // Auto-lane: the hero's own lanes by static score (ties keep lane order), then any
    // other open lane, skipping lanes that unplaced Enemy Flex heroes still need.
    const open = lanes.filter((l) => picks[l] === null || picks[l] === undefined);
    if (open.length === 0) throw new Error("No open lane for this hero");
    const ranked = open
      .map((l, order) => ({ lane: l, order, score: staticLaneScore(bundle, id, l) }))
      .sort((a, b) => b.score - a.score || a.order - b.order);
    const fit = ranked.find((candidate) => flexFits(candidate.lane));
    if (!fit) throw new Error("Cannot assign existing enemy flex picks if this lane is filled");
    chosenLane = fit.lane;
  } else {
    // An explicit lane is trusted even when the hero is not usually played there:
    // off-meta lanes do happen in real matches and must be loggable.
    if (!lanes.includes(chosenLane)) throw new Error(`Invalid lane: ${chosenLane}`);
    if (picks[chosenLane] !== null && picks[chosenLane] !== undefined) {
      throw new Error(`Lane is already filled: ${chosenLane}`);
    }
    if (!flexFits(chosenLane)) {
      throw new Error("Cannot assign existing enemy flex picks if this lane is filled");
    }
  }

  picks[chosenLane] = id;
  return { ...state, [field]: picks, selected: null };
}

export function movePick(state, bundle, side, fromLane, toLane) {
  const field = pickField(side);
  const lanes = bundleLanes(bundle);
  if (!lanes.includes(fromLane) || !lanes.includes(toLane)) {
    throw new Error(`Invalid lane: ${fromLane} -> ${toLane}`);
  }
  if (fromLane === toLane) return state;
  const picks = { ...state[field] };
  const fromId = picks[fromLane];
  if (fromId === null || fromId === undefined) {
    throw new Error(`No pick in ${fromLane} to move`);
  }
  // Moves and swaps are explicit user actions, so off-lane placements are allowed.
  const toId = picks[toLane];
  if (toId !== null && toId !== undefined) {
    picks[fromLane] = toId;
    picks[toLane] = fromId;
  } else {
    picks[fromLane] = null;
    picks[toLane] = fromId;
  }
  if (side === "enemy" && !canAssignFlex(bundle, picks, state.enemyFlex ?? [])) {
    throw new Error("Cannot assign existing enemy flex picks after moving this lane");
  }
  return { ...state, [field]: picks, selected: null };
}

export function addEnemyFlex(state, bundle, heroId) {
  const lanes = bundleLanes(bundle);
  const heroMap = new Map(bundle.heroes.map((hero) => [Number(hero.id), hero]));
  const id = Number(heroId);
  if (!Number.isFinite(id) || !heroMap.has(id)) throw new Error(`Unknown hero: ${heroId}`);
  if (blockedHeroes(state, lanes).has(id)) {
    throw new Error("Hero is already picked or banned");
  }
  const nextFlex = [...(state.enemyFlex ?? []), id];
  if (!canAssignFlex(bundle, state.enemyPicks, nextFlex)) {
    throw new Error("Cannot assign enemy flex picks into remaining open lanes");
  }
  return { ...state, enemyFlex: nextFlex, selected: null };
}

export function removeEnemyFlex(state, heroId) {
  const id = Number(heroId);
  const nextFlex = (state.enemyFlex ?? []).filter((v) => Number(v) !== id);
  return { ...state, enemyFlex: nextFlex, selected: null };
}

export function assignEnemyFlex(state, bundle, heroId, lane) {
  const lanes = bundleLanes(bundle);
  const id = Number(heroId);
  const flex = state.enemyFlex ?? [];
  if (!flex.some((v) => Number(v) === id)) {
    throw new Error("Hero is not in enemy flex picks");
  }
  if (!lanes.includes(lane)) throw new Error(`Invalid lane: ${lane}`);
  // Locking a flex hero is an explicit choice, so an off-lane lock is allowed.
  if (state.enemyPicks?.[lane] !== null && state.enemyPicks?.[lane] !== undefined) {
    throw new Error(`Lane is already filled: ${lane}`);
  }
  const nextPicks = { ...state.enemyPicks, [lane]: id };
  const nextFlex = flex.filter((v) => Number(v) !== id);
  if (!canAssignFlex(bundle, nextPicks, nextFlex)) {
    throw new Error("Cannot assign remaining enemy flex picks into open lanes");
  }
  return { ...state, enemyPicks: nextPicks, enemyFlex: nextFlex, selected: null };
}

export function removePick(state, side, lane) {
  const field = pickField(side);
  const picks = { ...state[field] };
  if (Object.prototype.hasOwnProperty.call(picks, lane)) picks[lane] = null;
  return { ...state, [field]: picks, selected: null };
}

export function addBan(state, bundle, side, heroId) {
  const field = banField(side);
  const lanes = bundleLanes(bundle);
  const heroMap = new Map(bundle.heroes.map((hero) => [Number(hero.id), hero]));
  const id = Number(heroId);
  if (!Number.isFinite(id) || !heroMap.has(id)) throw new Error(`Unknown hero: ${heroId}`);

  if (pickedHeroIds(state, lanes).has(id)) {
    throw new Error("Hero is already picked");
  }
  const bans = [...(state[field] ?? [])];
  if (bans.some((value) => Number(value) === id)) {
    throw new Error(`${side === "our" ? "Your" : "Enemy"} team already has this hero banned`);
  }
  if (bans.length >= banLimit(state.rankTier)) {
    throw new Error(`${side === "our" ? "Your" : "Enemy"} ban slots are full`);
  }
  bans.push(id);
  return { ...state, [field]: bans, selected: null };
}

export function removeBan(state, side, heroId) {
  const field = banField(side);
  const id = Number(heroId);
  const bans = (state[field] ?? []).filter((value) => Number(value) !== id);
  return { ...state, [field]: bans, selected: null };
}

export function setLaneFocus(state, laneFocus) {
  const lanes = Object.keys(state.ourPicks ?? {});
  if (laneFocus !== "all" && !lanes.includes(laneFocus)) {
    throw new Error(`Invalid lane focus: ${laneFocus}`);
  }
  const next = { ...state, laneFocus };
  if (laneFocus === "all" || !(state.party > 1) || state.partyLanes.includes(laneFocus)) return next;
  // Your new lane takes the place of your old one, not of a friend's.
  const friends = state.partyLanes.filter((lane) => lane !== state.laneFocus);
  return { ...next, ...normalizedParty({ party: state.party, partyLanes: [laneFocus, ...friends] }, lanes) };
}

export function setTab(state, tab) {
  if (tab !== "pick" && tab !== "ban" && tab !== "strategy") {
    throw new Error(`Invalid tab: ${tab}`);
  }
  return { ...state, tab, selected: null };
}

export function setPreference(state, key, value) {
  if (!PREFERENCES.includes(key)) throw new Error(`Invalid preference: ${key}`);
  if (typeof value !== "boolean") throw new Error(`Preference ${key} must be a boolean`);
  return { ...state, [key]: value };
}

export function setOurSide(state, side) {
  if (side !== "blue" && side !== "red") throw new Error(`Invalid side: ${side}`);
  return { ...state, ourSide: side };
}

export function setModelLens(state, lens) {
  if (!MODEL_LENSES.includes(lens)) throw new Error(`Invalid model lens: ${lens}`);
  return { ...state, modelLens: lens };
}

export function setRankTier(state, tier) {
  if (!RANK_TIERS.includes(tier)) throw new Error(`Invalid rank tier: ${tier}`);
  return { ...state, rankTier: tier };
}

export function selectCandidate(state, selected) {
  if (selected === null || selected === undefined) return { ...state, selected: null };
  return {
    ...state,
    selected: {
      heroId: Number(selected.heroId),
      lane: selected.lane ?? null,
      tab: selected.tab ?? state.tab,
    },
  };
}

export function resetBoard(state, bundle) {
  const lanes = bundleLanes(bundle);
  const laneFocus =
    state.laneFocus === "all" || lanes.includes(state.laneFocus) ? state.laneFocus : "all";
  const prefs = normalizedPreferences(state);
  return {
    version: DRAFT_VERSION,
    ourSide: state.ourSide === "red" ? "red" : "blue",
    ourPicks: emptyPickMap(lanes),
    enemyPicks: emptyPickMap(lanes),
    enemyFlex: [],
    ourBans: [],
    enemyBans: [],
    laneFocus,
    ...normalizedParty(state, lanes),
    modelLens: normalizedLens(state.modelLens),
    rankTier: normalizedRankTier(state.rankTier),
    tab: prefs.prioritizeBan ? "ban" : "pick",
    selected: null,
    ...prefs,
  };
}

export function boardSnapshot(state) {
  return {
    ourPicks: { ...(state.ourPicks ?? {}) },
    enemyPicks: { ...(state.enemyPicks ?? {}) },
    enemyFlex: [...(state.enemyFlex ?? [])],
    ourBans: [...(state.ourBans ?? [])],
    enemyBans: [...(state.enemyBans ?? [])],
  };
}

export function restoreBoard(state, snapshot) {
  const lanes = Object.keys(state.ourPicks ?? {});
  const ourPicks = {};
  const enemyPicks = {};
  for (const lane of lanes) {
    const ourId = snapshot?.ourPicks?.[lane] ?? null;
    const enemyId = snapshot?.enemyPicks?.[lane] ?? null;
    ourPicks[lane] = ourId === undefined ? null : ourId;
    enemyPicks[lane] = enemyId === undefined ? null : enemyId;
  }
  return {
    ...state,
    ourPicks,
    enemyPicks,
    enemyFlex: [...(snapshot?.enemyFlex ?? [])],
    ourBans: [...(snapshot?.ourBans ?? [])],
    enemyBans: [...(snapshot?.enemyBans ?? [])],
    // Ordinary snapshots never carry side or lens, so undoing a pick never reverts them.
    // A snapshot taken before loading a shared link does, so that load is fully undoable.
    ...(snapshot?.ourSide === "blue" || snapshot?.ourSide === "red"
      ? { ourSide: snapshot.ourSide }
      : {}),
    ...(MODEL_LENSES.includes(snapshot?.modelLens) ? { modelLens: snapshot.modelLens } : {}),
    ...(RANK_TIERS.includes(snapshot?.rankTier) ? { rankTier: snapshot.rankTier } : {}),
    selected: null,
  };
}

export function undoDraft(current, snapshot, autoTab) {
  return applyAutoTab(restoreBoard(current, snapshot), autoTab);
}

function draftHasBoardData(state) {
  if ((state?.enemyFlex ?? []).length > 0) return true;
  for (const field of ["ourPicks", "enemyPicks"]) {
    for (const value of Object.values(state?.[field] ?? {})) {
      if (value !== null && value !== undefined) return true;
    }
  }
  return (state?.ourBans ?? []).length > 0 || (state?.enemyBans ?? []).length > 0;
}

export function restoreDraftFromStorage(json, bundle) {
  const empty = createEmptyDraft(bundle);
  if (typeof json !== "string" || !json) return { draft: empty, restored: false };
  let raw;
  try {
    raw = JSON.parse(json);
  } catch {
    return { draft: empty, restored: false };
  }
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    (raw.version !== 1 &&
      raw.version !== 2 &&
      raw.version !== 3 &&
      raw.version !== 4 &&
      raw.version !== DRAFT_VERSION)
  ) {
    return { draft: empty, restored: false };
  }
  const draft = deserializeDraft(json, bundle);
  return { draft, restored: draftHasBoardData(draft) };
}

export function serializeDraft(state) {
  const prefs = normalizedPreferences(state);
  const payload = {
    version: DRAFT_VERSION,
    ourSide: state.ourSide,
    ourPicks: state.ourPicks,
    enemyPicks: state.enemyPicks,
    enemyFlex: [...(state.enemyFlex ?? [])],
    ourBans: state.ourBans,
    enemyBans: state.enemyBans,
    laneFocus: state.laneFocus,
    party: state.party,
    partyLanes: state.partyLanes,
    modelLens: normalizedLens(state.modelLens),
    rankTier: normalizedRankTier(state.rankTier),
    tab: state.tab,
    ...prefs,
  };
  return JSON.stringify(payload);
}

export function deserializeDraft(json, bundle) {
  const empty = createEmptyDraft(bundle);
  try {
    const raw = typeof json === "string" ? JSON.parse(json) : null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
    const version = raw.version;
    if (
      version !== 1 &&
      version !== 2 &&
      version !== 3 &&
      version !== 4 &&
      version !== DRAFT_VERSION
    ) {
      return empty;
    }

    const lanes = bundleLanes(bundle);
    const heroMap = new Map(bundle.heroes.map((hero) => [Number(hero.id), hero]));
    const ourSide = raw.ourSide === "blue" || raw.ourSide === "red" ? raw.ourSide : "blue";
    const laneFocus =
      raw.laneFocus === "all" || lanes.includes(raw.laneFocus) ? raw.laneFocus : "all";
    const modelLens =
      version >= 3 ? normalizedLens(raw.modelLens) : DEFAULT_MODEL_LENS;
    const rankTier =
      version >= 5 ? normalizedRankTier(raw.rankTier) : DEFAULT_RANK_TIER;
    const prefs = version === 1 ? { ...DEFAULT_PREFERENCES } : normalizedPreferences(raw);
    let tab;
    if (version === 1) {
      tab = raw.tab === "ban" ? "ban" : "pick";
    } else if (raw.tab === "pick" || raw.tab === "ban" || raw.tab === "strategy") {
      tab = raw.tab;
    } else {
      tab = prefs.prioritizeBan ? "ban" : "pick";
    }

    const picked = new Set();
    const ourPicks = emptyPickMap(lanes);
    const enemyPicks = emptyPickMap(lanes);

    const readPicks = (source, target) => {
      if (!source || typeof source !== "object" || Array.isArray(source)) return;
      for (const lane of lanes) {
        const id = validHeroId(source[lane]);
        if (id === null || picked.has(id)) continue;
        // Off-lane picks are valid user input, so only unknown heroes are dropped.
        if (!heroMap.has(id)) continue;
        target[lane] = id;
        picked.add(id);
      }
    };
    readPicks(raw.ourPicks, ourPicks);
    readPicks(raw.enemyPicks, enemyPicks);

    const enemyFlex = [];
    if (version >= 4 && Array.isArray(raw.enemyFlex)) {
      for (const rawId of raw.enemyFlex) {
        const id = validHeroId(rawId);
        if (id === null || picked.has(id) || !heroMap.has(id)) continue;
        const candidate = [...enemyFlex, id];
        if (!canAssignFlex(bundle, enemyPicks, candidate)) continue;
        enemyFlex.push(id);
        picked.add(id);
      }
    }

    const readBans = (source) => {
      const bans = [];
      if (!Array.isArray(source)) return bans;
      for (const rawId of source) {
        if (bans.length >= MAX_BANS) break;
        const id = validHeroId(rawId);
        if (id === null || picked.has(id) || !heroMap.has(id)) continue;
        if (bans.includes(id)) continue;
        bans.push(id);
      }
      return bans;
    };
    const ourBans = readBans(raw.ourBans);
    const enemyBans = readBans(raw.enemyBans);

    return {
      version: DRAFT_VERSION,
      ourSide,
      ourPicks,
      enemyPicks,
      enemyFlex,
      ourBans,
      enemyBans,
      laneFocus,
      ...normalizedParty(raw, lanes),
      modelLens,
      rankTier,
      tab,
      selected: null,
      ...prefs,
    };
  } catch {
    return empty;
  }
}
