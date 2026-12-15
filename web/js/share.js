/**
 * Share links: the board (side, lens, picks, flex, bans) as compact text in the URL hash.
 * Format: 1.<b|r>.<lens>.<ourPicks>.<enemyPicks>.<flex>.<ourBans>.<enemyBans>
 * Picks are one base-36 hero id per lane in bundle lane order ("-" = empty), joined by "_";
 * flex and bans are base-36 ids joined by "_" (empty when none).
 */

import {
  boardSnapshot,
  canAssignFlex,
  DEFAULT_RANK_TIER,
  MAX_BANS,
  MODEL_LENSES,
  RANK_TIERS,
} from "./state.js";

export const SHARE_VERSION = "1";

const SECTION_COUNT = 8;
const MAX_SECTION_COUNT = 9;
// Chat apps often drop trailing dots from links; those can only be empty list sections.
const MIN_SECTION_COUNT = 5;
const ID_PATTERN = /^[0-9a-z]+$/;

const encodeId = (id) => Number(id).toString(36);

function encodePicks(picks, lanes) {
  return lanes
    .map((lane) => {
      const id = picks?.[lane];
      return id === null || id === undefined ? "-" : encodeId(id);
    })
    .join("_");
}

const encodeList = (ids) => (ids ?? []).map(encodeId).join("_");

export function encodeBoard(draft, bundle) {
  const lanes = bundle?.lanes ?? [];
  const parts = [
    SHARE_VERSION,
    draft?.ourSide === "red" ? "r" : "b",
    draft?.modelLens ?? "ranked",
    encodePicks(draft?.ourPicks, lanes),
    encodePicks(draft?.enemyPicks, lanes),
    encodeList(draft?.enemyFlex),
    encodeList(draft?.ourBans),
    encodeList(draft?.enemyBans),
  ];
  const tier = draft?.rankTier;
  if (RANK_TIERS.includes(tier) && tier !== DEFAULT_RANK_TIER) {
    parts.push(tier);
  }
  return parts.join(".");
}

function parseTokens(section) {
  return section === "" ? [] : section.split("_");
}

export function decodeBoard(text, bundle) {
  if (typeof text !== "string" || !text) return null;
  const sections = text.split(".");
  if (sections.length < MIN_SECTION_COUNT || sections.length > MAX_SECTION_COUNT) return null;
  if (sections[0] !== SHARE_VERSION) return null;
  let rankTier = DEFAULT_RANK_TIER;
  if (sections.length === MAX_SECTION_COUNT) {
    const rawTier = sections.pop();
    if (rawTier !== "") {
      if (!RANK_TIERS.includes(rawTier)) return null;
      rankTier = rawTier;
    }
  }
  while (sections.length < SECTION_COUNT) sections.push("");
  const [, sideCode, lensCode, ourSection, enemySection, flexSection, ourBanSection, enemyBanSection] =
    sections;
  if (sideCode !== "b" && sideCode !== "r") return null;
  const lanes = bundle?.lanes ?? [];
  const ourTokens = ourSection.split("_");
  const enemyTokens = enemySection.split("_");
  if (ourTokens.length !== lanes.length || enemyTokens.length !== lanes.length) return null;
  const lists = [flexSection, ourBanSection, enemyBanSection].map(parseTokens);
  const allTokens = [...ourTokens, ...enemyTokens, ...lists.flat()];
  if (allTokens.some((token) => token !== "-" && !ID_PATTERN.test(token))) return null;
  if (lists.flat().includes("-")) return null;

  const known = new Set((bundle?.heroes ?? []).map((hero) => Number(hero.id)));
  let dropped = 0;
  const heroId = (token) => {
    const id = parseInt(token, 36);
    if (!known.has(id)) {
      dropped += 1;
      return null;
    }
    return id;
  };

  const readBans = (tokens) => {
    const bans = [];
    for (const token of tokens) {
      const id = heroId(token);
      if (id === null) continue;
      if (bans.includes(id) || bans.length >= MAX_BANS) {
        dropped += 1;
        continue;
      }
      bans.push(id);
    }
    return bans;
  };
  const ourBans = readBans(lists[1]);
  const enemyBans = readBans(lists[2]);
  const taken = new Set([...ourBans, ...enemyBans]);

  const readPicks = (tokens) => {
    const picks = {};
    lanes.forEach((lane, index) => {
      picks[lane] = null;
      if (tokens[index] === "-") return;
      const id = heroId(tokens[index]);
      if (id === null) return;
      if (taken.has(id)) {
        dropped += 1;
        return;
      }
      taken.add(id);
      picks[lane] = id;
    });
    return picks;
  };
  const ourPicks = readPicks(ourTokens);
  const enemyPicks = readPicks(enemyTokens);

  const enemyFlex = [];
  for (const token of lists[0]) {
    const id = heroId(token);
    if (id === null) continue;
    if (taken.has(id) || !canAssignFlex(bundle, enemyPicks, [...enemyFlex, id])) {
      dropped += 1;
      continue;
    }
    taken.add(id);
    enemyFlex.push(id);
  }

  return {
    board: {
      ourSide: sideCode === "r" ? "red" : "blue",
      modelLens: MODEL_LENSES.includes(lensCode) ? lensCode : null,
      rankTier,
      ourPicks,
      enemyPicks,
      enemyFlex,
      ourBans,
      enemyBans,
    },
    dropped,
  };
}

export function applySharedBoard(state, board) {
  return {
    ...state,
    ourSide: board.ourSide,
    ourPicks: { ...board.ourPicks },
    enemyPicks: { ...board.enemyPicks },
    enemyFlex: [...board.enemyFlex],
    ourBans: [...board.ourBans],
    enemyBans: [...board.enemyBans],
    modelLens: board.modelLens ?? state.modelLens,
    rankTier: board.rankTier ?? state.rankTier ?? DEFAULT_RANK_TIER,
    selected: null,
  };
}

/** Undo snapshot taken before loading a link: the board plus the side, lens and rank tier it replaces. */
export function shareUndoSnapshot(state) {
  return {
    ...boardSnapshot(state),
    ourSide: state.ourSide,
    modelLens: state.modelLens,
    rankTier: state.rankTier ?? DEFAULT_RANK_TIER,
  };
}

export function shareTextFromHash(hash) {
  const value = String(hash ?? "");
  if (!value.startsWith("#d=")) return null;
  try {
    const text = decodeURIComponent(value.slice(3));
    return text || null;
  } catch {
    return null;
  }
}
