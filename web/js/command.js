/**
 * Quick-entry commands: parse what was typed, preview what Enter would do for each
 * matching hero, and apply it through the same state functions as the picker.
 */

import { matchHeroes } from "./heroSearch.js";
import { addPick, addBan, addEnemyFlex } from "./state.js";

export const LANE_WORDS = {
  roam: "roam",
  jungle: "jungle",
  jg: "jungle",
  jung: "jungle",
  mid: "mid",
  gold: "gold",
  gl: "gold",
  exp: "exp",
  xp: "exp",
};

const PREFIXES = {
  e: { action: "pick", side: "enemy" },
  f: { action: "flex", side: "enemy" },
  b: { action: "ban", side: "our" },
  eb: { action: "ban", side: "enemy" },
};

const UNDO_WORDS = new Set(["u", "undo"]);

export function parseCommand(text) {
  const words = String(text ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  if (words.length === 1 && UNDO_WORDS.has(words[0])) return { kind: "undo" };

  let action = "pick";
  let side = "our";
  if (words.length > 1 && PREFIXES[words[0]]) {
    ({ action, side } = PREFIXES[words.shift()]);
  }
  let lane = null;
  if (words.length > 1 && LANE_WORDS[words[words.length - 1]]) {
    lane = LANE_WORDS[words.pop()];
  }
  // A known lane means the enemy hero is no longer a flex pick.
  if (action === "flex" && lane) action = "pick";
  if (action === "ban") lane = null;
  return { kind: "hero", action, side, lane, query: words.join(" ") };
}

export function applyCommand(bundle, draft, parsed, heroId) {
  if (!parsed || parsed.kind !== "hero") throw new Error("Not a hero command");
  const id = Number(heroId);
  if (parsed.action === "ban") {
    return { next: addBan(draft, bundle, parsed.side, id), lane: null, cueAction: "addBan" };
  }
  if (parsed.action === "flex") {
    return { next: addEnemyFlex(draft, bundle, id), lane: null, cueAction: "addEnemyFlex" };
  }
  const next = addPick(draft, bundle, parsed.side, id, parsed.lane ?? null);
  const picks = parsed.side === "enemy" ? next.enemyPicks : next.ourPicks;
  const lane = Object.keys(picks).find((key) => Number(picks[key]) === id) ?? null;
  return { next, lane, cueAction: "addPick" };
}

function laneLabel(bundle, lane) {
  return bundle?.laneLabels?.[lane] ?? lane;
}

function rowLabel(bundle, draft, parsed, heroId, lane) {
  if (parsed.action === "flex") return "Enemy flex (lane TBD)";
  if (parsed.action === "ban") {
    const otherBans = parsed.side === "enemy" ? draft.ourBans : draft.enemyBans;
    const duplicate = (otherBans ?? []).some((value) => Number(value) === heroId);
    if (parsed.side === "enemy") return duplicate ? "Enemy ban (also banned by you)" : "Enemy ban";
    return duplicate ? "Ban (also banned by enemy)" : "Ban";
  }
  const base = parsed.side === "enemy" ? "Enemy pick" : "Pick";
  if (!lane) return base;
  return `${base} → ${laneLabel(bundle, lane)}${parsed.lane ? "" : " (auto)"}`;
}

export function commandRows(bundle, draft, parsed, { limit = 5 } = {}) {
  if (!parsed || parsed.kind !== "hero") return [];
  return matchHeroes(bundle?.heroes ?? [], parsed.query, { limit }).map(({ hero }) => {
    const heroId = Number(hero.id);
    try {
      const { lane } = applyCommand(bundle, draft, parsed, heroId);
      return { hero, label: rowLabel(bundle, draft, parsed, heroId, lane), disabled: null };
    } catch (error) {
      return {
        hero,
        label: rowLabel(bundle, draft, parsed, heroId, null),
        disabled: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

const TYPING_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);
// Inputs that take no typed text: focus left on them after a click must not swallow keys.
const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
]);

/**
 * Decide what a page-level keydown does: open quick entry with a letter, open it empty
 * with "/", undo with Ctrl/Cmd+Z, or nothing. Never acts while the user is typing in a
 * field, while a modal is open, or while the bar is already open.
 */
export function shouldOpenCommandBar({
  key,
  ctrlKey = false,
  metaKey = false,
  altKey = false,
  targetTag = "",
  targetType = "",
  targetEditable = false,
  modalOpen = false,
  barOpen = false,
} = {}) {
  if (barOpen || modalOpen || targetEditable) return null;
  const tag = String(targetTag).toUpperCase();
  const nonTextInput = tag === "INPUT" && NON_TEXT_INPUT_TYPES.has(String(targetType).toLowerCase());
  if (TYPING_TAGS.has(tag) && !nonTextInput) return null;
  const k = String(key ?? "");
  if (!altKey && ctrlKey !== metaKey && k.toLowerCase() === "z") return "undo";
  if (ctrlKey || metaKey || altKey) return null;
  if (k === "/") return "slash";
  if (/^[a-z]$/i.test(k)) return "letter";
  return null;
}
