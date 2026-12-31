import {
  createEmptyDraft,
  addPick,
  addBan,
  removePick,
  removeBan,
  movePick,
  addEnemyFlex,
  removeEnemyFlex,
  assignEnemyFlex,
  canAssignFlex,
  setLaneFocus,
  setTab,
  setPreference,
  setOurSide,
  setModelLens,
  RANK_TIERS,
  DEFAULT_RANK_TIER,
  setRankTier,
  selectCandidate,
  resetBoard,
  desiredTab,
  PARTY_SIZES,
  setParty,
  togglePartyLane,
  tabOrder,
  applyAutoTab,
  undoDraft,
  restoreDraftFromStorage,
  boardSnapshot,
  serializeDraft,
  MAX_BANS,
} from "./state.js";
import { dataAge } from "./dataAge.js";
import { changesSince, describeUpdate, releaseName, reloadAction } from "./updates.js";
import { createBackup, loadBackup } from "./backup.js";
import { createProfiles } from "./profiles.js";
import { soundForAction, createSoundPlayer } from "./sounds.js";
import {
  POOL_STORAGE_KEY,
  POOL_BONUS_PP,
  createEmptyPool,
  setPoolTier,
  poolTier,
  poolBadge,
  serializePool,
  deserializePool,
  rankPickRows,
} from "./pool.js";
import {
  shapeSummary,
  curveForHeroLane,
  bestLaneForHero,
  timingCoverageText,
  buildStrategyRead,
} from "./strategy.js";
import { placeCandidate, teamSwaps } from "./counterbuild.js";
import {
  META_SORT_KEYS,
  MOMENTUM_WR_BADGE_PP,
  MOMENTUM_BAN_BADGE_PP,
  heroRankStats,
  heroMomentum,
  metaRows,
  filterAndSortMetaHeroes,
  metaMovers,
  META_GROUPS,
  groupForSort,
} from "./meta.js";
import { PARTY_NAMES, groupReason, partyPlan, recommendGroups } from "./party.js";
import { standouts, weeklyTrend } from "./standouts.js";
import { analyseGames } from "./myGames.js";
import { draftPrediction } from "./prediction.js";
import { orderPickerHeroes } from "./heroSearch.js";
import { parseCommand, commandRows, applyCommand, shouldOpenCommandBar } from "./command.js";
import {
  encodeBoard,
  decodeBoard,
  applySharedBoard,
  shareTextFromHash,
  shareUndoSnapshot,
} from "./share.js";
import {
  RESULTS_STORAGE_KEY,
  MIN_GAMES_TO_JUDGE,
  createEmptyResults,
  editResult,
  logResult,
  latestEntryFor,
  removeResult,
  setMyLane,
  summarizeResults,
  resultsToCsv,
  deserializeResults,
  updateStoredResults,
} from "./results.js";
import { banLimit, recommendPicks, recommendBans } from "./engine.js";
import {
  formatPercent,
  formatPp,
  buildCardFor,
} from "./explain.js";
import {
  banBar,
  banReason,
  chanceNotes,
  chanceParts,
  pickBar,
  pickReason,
  planRows,
  proReason,
  shapeText,
  signedPoints,
} from "./wording.js";
import { howItWorks } from "./howItWorks.js";
import { changeNote, coverageLabel, openChange, patchLines, recentPatches, shortDay } from "./patches.js";
import { heroMatchups, pickEdges } from "./matchups.js";
import { heroProIntel, detailPerspective } from "./proIntel.js";
import {
  heroProfileSummary,
  heroCombos,
  comboLegendEntries,
  resolveBuildVariants,
} from "./cheatSheet.js";

const STORAGE_KEY = "mlbb-draft-assistant:v1";
const MAX_HISTORY = 50;
const PRO_ATTRIBUTION =
  "Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.";
const PRO_MIRROR_CREDIT = "CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).";
const MPL_ID_S18_ATTRIBUTION =
  "MPL Indonesia S18 lane splits from id-mpl.com via MPLAnalisis (CC BY 4.0).";

/** Logged games listed at first, and how many each "Show older games" adds. */
const RECENT_GAMES = 20;

const app = {
  bundle: null,
  heroById: new Map(),
  draft: null,
  history: [],
  showAllRecs: false,
  autoTab: true,
  sounds: null,
  recs: {
    mode: null,
    rows: [],
    rawRows: [],
    baseline: null,
    available: true,
    reason: null,
    error: null,
    strategy: null,
  },
  prediction: null,
  pool: createEmptyPool(),
  picker: {
    open: false,
    purpose: "pick",
    side: "our",
    lane: null,
    search: "",
    poolOnly: false,
    anyLane: false,
  },
  metaOpen: false,
  meta: {
    search: "",
    lane: "all",
    role: "all",
    rankTier: DEFAULT_RANK_TIER,
    sortKey: "presence",
    sortDir: "desc",
    group: "ranked",
  },
  howOpen: false,
  resultsOpen: false,
  // Set only when the server can update itself (the Docker image).
  updates: { open: false, status: null, commit: null, loaded: null, password: "", working: "", message: "" },
  results: createEmptyResults(),
  // An open form keeps its element, so drawing the list again does not lose what was typed.
  gameEdit: null, // { id, node }
  profileForm: null, // { kind, node }
  command: { open: false, text: "", highlight: 0, rows: [], status: "", statusError: false },
  toastTimer: null,
  detailContextKey: null,
  detailBuildIdx: 0,
  detailComboIdx: 0,
  detailOpen: new Set(),
  // The hero opened from What stands out, whose weekly line leads the detail: { heroId, tier }.
  trendLead: null,
  standoutsSeen: false,
  resultsShown: RECENT_GAMES,
  lastFocus: null,
};

const $ = (id) => document.getElementById(id);

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "disabled" || key === "hidden" || key === "value") node[key] = value;
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  appendChildren(node, children);
  return node;
}

function capitalize(text) {
  const value = String(text ?? "");
  return value.charAt(0).toUpperCase() + value.slice(1);
}

const LANE_SHORT_LABELS = {
  exp: "Exp",
  jungle: "Jg",
  mid: "Mid",
  gold: "Gold",
  roam: "Roam",
};

function laneLabel(lane) {
  return app.bundle?.laneLabels?.[lane] ?? capitalize(lane);
}

function laneShortLabel(lane) {
  return LANE_SHORT_LABELS[lane] ?? laneLabel(lane);
}

function roleLabel(role) {
  return capitalize(role);
}

function initials(name) {
  const text = String(name ?? "").trim();
  if (!text) return "?";
  const words = text.split(/[\s\-'.]+/).filter(Boolean);
  if (words.length >= 2) {
    return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase();
  }
  return Array.from(text).slice(0, 2).join("").toUpperCase();
}

function portraitEl(hero, extraClass = "") {
  const wrap = h("span", {
    class: `portrait ${extraClass}`.trim(),
    "aria-hidden": "true",
  });
  wrap.appendChild(h("span", { class: "portrait-fallback", text: initials(hero?.name) }));
  const url = hero?.portrait;
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    const img = h("img", {
      src: url,
      alt: "",
      loading: "lazy",
      decoding: "async",
      referrerpolicy: "no-referrer",
    });
    img.addEventListener("error", () => img.remove());
    wrap.appendChild(img);
  }
  return wrap;
}

function pickerBlockedSet() {
  const blocked = new Set();
  if (!app.draft) return blocked;
  for (const lane of app.bundle.lanes) {
    for (const field of ["ourPicks", "enemyPicks"]) {
      const value = app.draft[field]?.[lane];
      if (value !== null && value !== undefined) blocked.add(Number(value));
    }
  }
  for (const value of app.draft.enemyFlex ?? []) {
    blocked.add(Number(value));
  }
  if (app.picker.purpose === "ban") {
    const ownBans =
      app.picker.side === "enemy" ? app.draft.enemyBans ?? [] : app.draft.ourBans ?? [];
    for (const value of ownBans) blocked.add(Number(value));
  } else {
    for (const value of [...(app.draft.ourBans ?? []), ...(app.draft.enemyBans ?? [])]) {
      blocked.add(Number(value));
    }
  }
  return blocked;
}

/* Persistence */

function loadDraft() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) return restoreDraftFromStorage(saved, app.bundle);
  } catch {
    // Storage can be unavailable (private mode, file origins); fall back to an empty draft.
  }
  return { draft: createEmptyDraft(app.bundle), restored: false };
}

function persistDraft() {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeDraft(app.draft));
  } catch {
    // Ignore quota/security errors: the draft still works for this session.
  }
}

/** The open profile's settings and games, or this browser's own when no profile is open. */
const profiles = createProfiles({ storage: browserStorage(), onChange: handleProfileSync });

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function loadPool() {
  if (profiles.active()) return deserializePool(JSON.stringify({ version: 1, tiers: profiles.data().tiers }), app.bundle);
  return loadBrowserPool();
}

function loadBrowserPool() {
  try {
    return deserializePool(window.localStorage.getItem(POOL_STORAGE_KEY), app.bundle);
  } catch {
    return createEmptyPool();
  }
}

function persistPool() {
  if (profiles.active()) {
    // Heroes this copy of the app does not know stay in the profile.
    const known = (id) => app.heroById.has(Number(id));
    profiles.update((data) => ({
      ...data,
      tiers: { ...Object.fromEntries(Object.entries(data.tiers).filter(([id]) => !known(id))), ...app.pool.tiers },
    }));
    return;
  }
  try {
    window.localStorage.setItem(POOL_STORAGE_KEY, serializePool(app.pool));
  } catch {
    // Ignore quota/security errors: the pool still works for this session.
  }
}

function loadResults() {
  if (profiles.active()) return deserializeResults(JSON.stringify({ version: 1, entries: profiles.data().entries }));
  return loadBrowserResults();
}

function loadBrowserResults() {
  try {
    return deserializeResults(window.localStorage.getItem(RESULTS_STORAGE_KEY));
  } catch {
    return createEmptyResults();
  }
}

function changeResults(mutate) {
  if (profiles.active()) {
    profiles.update((data) => ({ ...data, entries: mutate({ version: 1, entries: data.entries }).entries }));
    app.results = loadResults();
    return;
  }
  const storage = browserStorage();
  app.results = storage ? updateStoredResults(storage, mutate, app.results) : mutate(app.results);
}

function handleStorage(event) {
  // Another tab logged a game, or opened a profile.
  if (event.key === RESULTS_STORAGE_KEY || profiles.owns(event.key)) showStoredData();
}

/** Shows the games and pool of the open profile, or of this browser. */
function showStoredData() {
  if (!app.draft) return;
  const before = JSON.stringify([app.pool, app.results]);
  app.pool = loadPool();
  app.results = loadResults();
  renderResultsButton();
  // Nothing new, so an open list or half-filled form is left alone.
  if (JSON.stringify([app.pool, app.results]) === before) return;
  render();
  if (app.resultsOpen && !app.gameEdit && !app.profileForm) renderResultsBody();
}

function handleProfileSync() {
  showStoredData();
  const status = $("profile-status");
  if (status) status.textContent = profileStatusText();
}

/** Lane focus and rank tier belong to the profile. They change only when it is opened, not mid-draft. */
function openedProfile() {
  let next = app.draft;
  const { laneFocus, rankTier } = profiles.active() ? profiles.data().prefs : {};
  try {
    if (laneFocus) next = setLaneFocus(next, laneFocus);
    if (rankTier) next = setRankTier(next, rankTier);
  } catch {
    // A setting from another version of the app.
  }
  app.profileForm = null;
  app.gameEdit = null;
  app.resultsShown = RECENT_GAMES;
  commit(next);
  showStoredData();
  renderResultsBody();
  profiles.sync();
}

function saveProfilePrefs() {
  if (!profiles.active()) return;
  const { laneFocus, rankTier } = app.draft;
  profiles.update((data) => ({ ...data, prefs: { ...data.prefs, laneFocus, rankTier } }));
}

function poolTierCount(pool) {
  return Object.keys(pool?.tiers ?? {}).length;
}

function rerankPickRowsOnly() {
  if (!app.draft || app.recs.error) return;
  if (
    app.draft.tab === "strategy" &&
    app.recs.mode === "strategy" &&
    app.recs.strategy
  ) {
    const pickRows = rankPickRows(
      app.bundle,
      app.recs.strategy.rawPickRows ?? [],
      app.pool,
      { preferPool: app.draft.preferPool, poolOnly: false, lens: activeLensKey() }
    );
    const read = buildStrategyRead(app.bundle, app.draft, {
      pool: app.pool,
      rankedPickRows: pickRows,
      banRecs: app.recs.strategy.banRecs,
    });
    app.recs = {
      ...app.recs,
      strategy: { ...app.recs.strategy, read, pickRows },
    };
    return;
  }
  if (app.draft.tab !== "pick" || app.recs.mode !== "pick") return;
  if (app.recs.party) return computeRecommendations();
  const rows = rankPickRows(app.bundle, app.recs.rawRows ?? [], app.pool, {
    preferPool: app.draft.preferPool,
    poolOnly: app.draft.poolOnly,
    lens: activeLensKey(),
  });
  app.recs = { ...app.recs, rows };
  reconcileSelection();
}

function changePoolTier(heroId, tier) {
  try {
    app.pool = setPoolTier(app.pool, Number(heroId), tier);
    persistPool();
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
    return false;
  }
  rerankPickRowsOnly();
  renderRecommendations();
  renderDetail();
  return true;
}

function duplicateBanIds(state) {
  const ourBans = (state?.ourBans ?? []).map(Number).filter(Number.isFinite);
  const enemySet = new Set((state?.enemyBans ?? []).map(Number).filter(Number.isFinite));
  return [...new Set(ourBans.filter((id) => enemySet.has(id)))];
}

function syncSounds() {
  if (app.sounds) app.sounds.setEnabled(app.draft?.soundsEnabled !== false);
}

function commit(next, { pushHistory = false, allowAutoTab = false } = {}) {
  if (!next) return;
  if (pushHistory) {
    app.history.push(boardSnapshot(app.draft));
    if (app.history.length > MAX_HISTORY) app.history.shift();
  }
  const final = applyAutoTab(next, allowAutoTab && app.autoTab);
  if (final.tab !== app.draft?.tab) app.showAllRecs = false;
  app.draft = final;
  syncSounds();
  persistDraft();
  render();
}

/* Rendering */

function render() {
  if (!app.bundle || !app.draft) return;
  app.prediction = draftPrediction(app.bundle, app.draft);
  renderHeader();
  renderControls();
  renderBoard();
  renderPredictionBar();
  computeRecommendations();
  renderRecommendations();
  renderDetail();
  renderCommand();
}

const FALLBACK_TIER_LABELS = {
  epic: "Epic",
  legend: "Legend",
  mythic: "Mythic",
  honor: "Honor",
  glory: "Glory",
};

function hasRankMeta() {
  return Boolean(app.bundle?.meta?.rankMeta || app.bundle?.model?.rankPriors);
}

function activeRankTier() {
  if (!hasRankMeta()) return DEFAULT_RANK_TIER;
  const tier = app.draft?.rankTier;
  return RANK_TIERS.includes(tier) ? tier : DEFAULT_RANK_TIER;
}

function rankTierLabel(tier = activeRankTier()) {
  return (
    app.bundle?.meta?.rankMeta?.tierLabels?.[tier] ??
    FALLBACK_TIER_LABELS[tier] ??
    capitalize(tier)
  );
}

/** What the change numbers compare with, to follow "change in points". */
function momentumBasisLabel() {
  const basis = app.bundle?.meta?.rankMeta?.momentumBasis;
  if (basis?.mode !== "weekly") return "against the last 30 days";
  return basis.previousDate ? `against the 7 days up to ${basis.previousDate}` : "against the week before";
}

function activeLensKey() {
  return app.draft?.modelLens === "pro" ? "pro" : "ranked";
}

function activeLensLabel(lens = activeLensKey(), rankTier = activeRankTier()) {
  if (lens === "pro") return "Pro, MPL";
  return `Ranked, ${rankTierLabel(rankTier)}`;
}

function renderPredictionBar() {
  const prediction = app.prediction;
  const bar = $("prediction-bar");
  const idle = !prediction?.ok || prediction.verdict === "none";
  if (idle) {
    const text =
      prediction && !prediction.ok
        ? `Win chance unavailable: ${prediction.error ?? "unable to evaluate this board."}`
        : "Add picks or bans to see your chance to win.";
    bar.replaceChildren(h("span", { class: "odds-wait", text }));
    return;
  }
  const tier = rankTierLabel(hasRankMeta() ? prediction.rankTier ?? activeRankTier() : DEFAULT_RANK_TIER);
  const basis =
    prediction.lens === "pro"
      ? "Pro MPL estimate for equal-skill teams, not a guarantee."
      : `Estimate for ${tier} on the current patch, not a guarantee.`;
  const fill = h("span", { class: "odds-fill" });
  fill.style.width = `${(prediction.probability * 100).toFixed(1)}%`;
  bar.replaceChildren(
    h("strong", { class: "odds-value", title: basis, text: formatPercent(prediction.probability) }),
    h("span", { class: "odds-track", "aria-hidden": "true" }, fill),
    h(
      "span",
      { class: "odds-text", title: basis },
      h("b", { text: prediction.strength }),
      prediction.complete
        ? null
        : h("span", {
            class: "odds-progress",
            text: `Picks: you ${prediction.ourPicks}, them ${prediction.enemyPicks}`,
          })
    ),
    ...[resultLogNode()].filter(Boolean)
  );
}

function boardReadyToLog() {
  return Boolean(app.prediction?.complete) && (app.draft?.enemyFlex ?? []).length === 0;
}

function resultLogNode() {
  if (!boardReadyToLog()) return null;
  const logged = latestEntryFor(app.results, app.draft);
  const button = (result, text) =>
    h("button", {
      class: `btn result-btn ${result}`,
      type: "button",
      "data-action": "log-result",
      "data-result": result,
      "aria-pressed": logged?.result === result ? "true" : "false",
      text,
    });
  return h(
    "div",
    { class: "result-log" },
    h("span", { class: "result-log-label", text: logged ? `Saved${profiles.active() ? ` for ${profiles.active().name}` : ""}:` : "How did it go?" }),
    button("won", "We won"),
    button("lost", "We lost"),
    logged ? playedSelect(logged) : null
  );
}

/** Which of our five heroes the player had in a logged game. */
function playedSelect(entry) {
  const lanes = (app.bundle?.lanes ?? []).filter((lane) => entry.ourPicks?.[lane] != null);
  const select = h(
    "select",
    { class: "played-select", "data-played": entry.id, "aria-label": "The hero you played" },
    h("option", { value: "", text: "Your hero?" }),
    ...lanes.map((lane) =>
      h("option", { value: lane, text: `You: ${heroName(entry.ourPicks[lane])}, ${laneLabel(lane)}` })
    )
  );
  select.value = lanes.includes(entry.myLane) ? entry.myLane : "";
  return select;
}

function formatResultDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso ?? "");
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function teamNames(picks) {
  return (app.bundle?.lanes ?? Object.keys(picks ?? {}))
    .map((lane) => picks?.[lane])
    .filter((id) => id !== null && id !== undefined)
    .map((id) => app.heroById.get(Number(id))?.name ?? `#${id}`)
    .join(", ");
}

function renderResultsBody() {
  const body = $("results-body");
  if (!body) return;
  const summary = summarizeResults(app.results);
  if (summary.games === 0) {
    body.replaceChildren(
      ...[
        profileNode(),
        h("p", { text: "No games yet. When both teams have five picks, tap We won or We lost under the board." }),
        backupNode(),
      ].filter(Boolean)
    );
    return;
  }
  const pct = (value) => (value === null ? "\u2014" : `${Math.round(value * 100)}%`);
  const recent = [...app.results.entries].slice(-app.resultsShown).reverse();
  const nodes = [
    profileNode(),
    h("p", { class: "dialog-lead results-record", text: `${summary.wins} won, ${summary.losses} lost` }),
    h("p", {
      text:
        summary.callRate === null
          ? "The app has not favoured a side in any of these games."
          : `The app named the winner in ${summary.callsRight} of ${summary.called} games (${pct(summary.callRate)}).`,
    }),
    summary.enoughGames
      ? null
      : h("p", {
          class: "muted",
          text: `That says little yet: ${summary.games} of the ${MIN_GAMES_TO_JUDGE} games needed to judge it.`,
        }),
    ...gamesAnalysisNodes(),
    h("h3", { text: "What it said, and what happened" }),
    plainTable(
      ["App said", "On average", "You won", "Games"],
      summary.bands.map((band) => [band.label, pct(band.avgEstimate), pct(band.winRate), String(band.games)])
    ),
    h("h3", { text: summary.games > recent.length ? `Last ${recent.length} games` : "Your games" }),
    h("ul", { class: "game-list" }, ...recent.map(gameRow)),
    summary.games > recent.length
      ? h("button", { class: "btn more-games", type: "button", "data-action": "more-games", text: "Show older games" })
      : null,
    h(
      "div",
      { class: "dialog-actions" },
      h("button", { class: "btn", type: "button", "data-action": "export-results", text: "Export CSV" }),
      h("button", { class: "btn", type: "button", "data-action": "clear-results", text: "Clear all" })
    ),
    backupNode(),
  ];
  body.replaceChildren(...nodes.filter(Boolean));
}

/** What the logged games show by hero, lane, side and enemy hero. */
function gamesAnalysisNodes() {
  const tier = activeRankTier();
  const found = analyseGames(app.results, app.bundle, { rankTier: tier });
  const compared = { better: "Better than your other games", worse: "Worse than your other games" };
  const row = (item, name, extra) =>
    h(
      "li",
      { class: "standout-row" },
      item.hero ? portraitEl(item.hero, "small") : null,
      h(
        "span",
        {},
        h("strong", { text: name }),
        h("span", {
          class: "standout-why",
          text: `Won ${item.wins} of ${item.games}, ${Math.round((item.wins / item.games) * 100)}%${extra ? `. ${extra}` : ""}`,
        }),
        item.verdict ? h("span", { class: `game-verdict ${item.verdict}`, text: compared[item.verdict] }) : null
      )
    );
  const group = (title, rows, none) =>
    h(
      "section",
      { class: "standout-group" },
      h("h4", { text: title }),
      rows.length > 0 ? h("ul", { class: "standout-list" }, ...rows) : h("p", { class: "muted", text: none })
    );
  const chooseHero = "Choose your hero in the games below.";
  const later = `Appears after ${MIN_GAMES_TO_JUDGE} games. You have ${found.games}.`;
  const enemies = (list) => list.map((item) => row(item, item.hero.name));
  const missing = found.missingHero;
  return [
    h("h3", { text: "What your games show" }),
    missing > 0
      ? h("p", {
          text: `Your hero is missing in ${missing} game${missing === 1 ? "" : "s"}. Choose it in the list of games to count ${missing === 1 ? "it" : "them"} by hero and lane.`,
        })
      : null,
    h(
      "div",
      { class: "standout-groups" },
      group(
        "Your heroes",
        found.heroes.slice(0, 6).map((item) =>
          row(item, item.hero.name, `All ${rankTierLabel(tier)} players: ${formatPercent(item.everyone)}`)
        ),
        chooseHero
      ),
      group("Your lanes", found.lanes.map((item) => row(item, laneLabel(item.key))), chooseHero),
      group("Lost most against", enemies(found.hard), found.enough ? "No enemy hero stands out." : later),
      group("Won most against", enemies(found.good), found.enough ? "No enemy hero stands out." : later),
      group("Your side", found.sides.map((item) => row(item, `${capitalize(item.key)} side`)), later)
    ),
    h("p", {
      class: "muted",
      text: "Differences are often luck. A comment such as \u201cbetter than your other games\u201d appears only when luck is unlikely to explain it.",
    }),
  ];
}

function gameRow(entry) {
  if (app.gameEdit?.id === entry.id) return h("li", { class: "game-editing" }, app.gameEdit.node);
  const won = entry.result === "won";
  const estimate = entry.probability === null || entry.probability === undefined ? null : Math.round(entry.probability * 100);
  const when = formatResultDate(entry.at);
  return h(
    "li",
    {},
    h("strong", { class: `result-cell ${entry.result}`, text: won ? "Won" : "Lost" }),
    h(
      "div",
      {},
      h("p", { class: "muted", text: estimate === null ? when : `${when}. App said ${estimate}%` }),
      h("p", {}, h("span", { class: "muted", text: "You: " }), teamNames(entry.ourPicks)),
      h("p", {}, h("span", { class: "muted", text: "Them: " }), teamNames(entry.enemyPicks)),
      playedSelect(entry)
    ),
    h(
      "div",
      { class: "game-actions" },
      h("button", {
        class: "btn",
        type: "button",
        "data-action": "edit-result",
        "data-id": entry.id,
        "aria-label": `Edit the game of ${when}`,
        text: "Edit",
      }),
      h("button", {
        class: "icon-btn",
        type: "button",
        "data-action": "delete-result",
        "data-id": entry.id,
        "aria-label": `Delete the game of ${when}`,
        text: "\u00d7",
      })
    )
  );
}

/* Editing a logged game */

/** A date as <input type="datetime-local"> wants it, in the user's time zone. */
function localDateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function gameForm(entry) {
  const heroes = [...app.bundle.heroes].sort((a, b) => a.name.localeCompare(b.name));
  const select = (name, options, value, label) => {
    const node = h(
      "select",
      { name, "aria-label": label },
      ...options.map(([key, text]) => h("option", { value: key, text }))
    );
    node.value = value;
    return node;
  };
  const heroSelect = (name, id, label, empty) => {
    const options = [["", empty], ...heroes.map((hero) => [String(hero.id), hero.name])];
    if (id != null && !app.heroById.has(Number(id))) options.push([String(id), heroName(id)]);
    return select(name, options, id == null ? "" : String(id), label);
  };
  const field = (text, control, extra = "") => h("label", { class: `form-field ${extra}` }, h("span", { text }), control);
  const { lanes } = app.bundle;
  const bans = (key, team) =>
    h(
      "div",
      { class: "game-form-bans" },
      h("span", { text: `${team} bans` }),
      ...Array.from({ length: MAX_BANS }, (_, i) =>
        heroSelect(`${key}-${i}`, entry[key]?.[i], `${team} ban ${i + 1}`, "No ban")
      )
    );
  const lane = lanes.includes(entry.myLane) ? entry.myLane : "";
  return h(
    "form",
    { class: "inline-form game-form", "data-form": "edit-game", "aria-label": "Edit this game" },
    h(
      "div",
      { class: "form-grid" },
      field("Result", select("result", [["won", "Won"], ["lost", "Lost"]], entry.result)),
      field("Date", h("input", { type: "datetime-local", name: "at", required: true, value: localDateTime(entry.at) }), "form-wide"),
      field("Your side", select("ourSide", [["blue", "Blue"], ["red", "Red"]], entry.ourSide ?? "blue")),
      field("You played", select("myLane", [["", "Not chosen"], ...lanes.map((key) => [key, laneLabel(key)])], lane), "form-wide")
    ),
    h(
      "div",
      { class: "game-form-picks" },
      h("span"),
      h("strong", { text: "Your team" }),
      h("strong", { text: "Their team" }),
      ...lanes.flatMap((key) => [
        h("span", { text: laneLabel(key) }),
        heroSelect(`ourPicks-${key}`, entry.ourPicks?.[key], `Your ${laneLabel(key)}`, "Choose a hero"),
        heroSelect(`enemyPicks-${key}`, entry.enemyPicks?.[key], `Their ${laneLabel(key)}`, "Choose a hero"),
      ])
    ),
    h("details", {}, h("summary", { text: "Bans" }), h("div", { class: "form-grid" }, bans("ourBans", "Your"), bans("enemyBans", "Their"))),
    entry.probability === null || entry.probability === undefined
      ? null
      : h("p", {
          class: "muted",
          text: "If you change a hero or the side, the app's estimate is removed, because it was for a different draft. The game still counts in your win rates.",
        }),
    h("p", { class: "form-error", role: "alert" }),
    h(
      "div",
      { class: "dialog-actions" },
      h("button", { class: "btn btn-primary", type: "submit", text: "Save game" }),
      h("button", { class: "btn", type: "button", "data-action": "cancel-edit", text: "Cancel" })
    )
  );
}

function openGameEdit(id) {
  const entry = app.results.entries.find((item) => item.id === id);
  if (!entry) return;
  app.gameEdit = { id, node: gameForm(entry) };
  renderResultsBody();
  app.gameEdit.node.querySelector("select").focus();
}

function closeGameEdit() {
  const id = app.gameEdit?.id;
  app.gameEdit = null;
  renderResultsBody();
  document.querySelector(`[data-action="edit-result"][data-id="${CSS.escape(id ?? "")}"]`)?.focus();
}

function saveGameEdit(form) {
  const { id } = app.gameEdit;
  const values = new FormData(form);
  const hero = (name) => (values.get(name) ? Number(values.get(name)) : null);
  const picks = (key) => Object.fromEntries(app.bundle.lanes.map((lane) => [lane, hero(`${key}-${lane}`)]));
  const bans = (key) => Array.from({ length: MAX_BANS }, (_, i) => hero(`${key}-${i}`)).filter((ban) => ban !== null);
  const old = app.results.entries.find((entry) => entry.id === id);
  const at = values.get("at");
  const fields = {
    result: values.get("result"),
    // The field has no seconds, so an unchanged date keeps the exact time.
    at: old && at === localDateTime(old.at) ? old.at : at,
    ourSide: values.get("ourSide"),
    ourPicks: picks("ourPicks"),
    enemyPicks: picks("enemyPicks"),
    ourBans: bans("ourBans"),
    enemyBans: bans("enemyBans"),
    myLane: values.get("myLane") || null,
  };
  changeResults((current) => editResult(current, id, fields, heroName));
  closeGameEdit();
  renderPredictionBar();
  showToast("Game saved.");
}

/* Profiles */

function renderResultsButton() {
  const name = profiles.active()?.name;
  $("results-btn").textContent = name ? `My results: ${name}` : "My results";
}

/** The address where profiles are made, signed in to and shared. Elsewhere a browser needs a link. */
const isPrivateAddress = () => Boolean(profiles.server()?.create);

function profileStatusText() {
  return {
    saved: "Saved on the server, for all your devices.",
    sending: "Saving\u2026",
    offline: "Not on the server yet. This device keeps your changes and tries again.",
    "signed-out": `This device was signed out. ${isPrivateAddress() ? "Sign in again" : "Ask for a new link"} to save your changes.`,
  }[profiles.active() ? profiles.status() : ""] ?? "These games are only in this browser. A profile keeps them for all your devices.";
}

function profileNode() {
  const active = profiles.active();
  const known = profiles.list();
  if (!isPrivateAddress() && known.length === 0) {
    return app.profileForm ? h("section", { class: "profile-panel", "aria-label": "Profile" }, app.profileForm.node) : null;
  }
  const choice = h(
    "select",
    { id: "profile-choice" },
    h("option", { value: "", text: "This browser" }),
    ...known.map(({ id, name }) => h("option", { value: id, text: name }))
  );
  choice.value = active?.id ?? "";
  const button = (kind, text) =>
    h("button", {
      class: "btn",
      type: "button",
      "data-action": "profile-form",
      "data-kind": kind,
      "aria-expanded": app.profileForm?.kind === kind ? "true" : "false",
      text,
    });
  return h(
    "section",
    { class: "profile-panel", "aria-label": "Profile" },
    h(
      "div",
      { class: "profile-row" },
      h("label", { class: "profile-choice" }, h("span", { text: "Profile" }), choice),
      isPrivateAddress() ? button("sign-in", "Sign in") : null,
      isPrivateAddress() ? button("create", "New profile") : null,
      active && isPrivateAddress() ? button("share", "Share link") : null,
      active ? button("manage", "Manage") : null
    ),
    h("p", { id: "profile-status", class: "muted", role: "status", text: profileStatusText() }),
    app.profileForm?.node ?? null
  );
}

function profileForm(kind) {
  const input = (name, label, props) =>
    h("label", { class: "form-field" }, h("span", { text: label }), h("input", { name, required: true, maxlength: 64, ...props }));
  const nameInput = (value = "") => input("name", "Name", { type: "text", maxlength: 24, autocomplete: "username", value });
  const newPin = (name, label) => input(name, label, { type: "password", minlength: 6, autocomplete: "new-password" });
  const pin = (label) => input("pin", label, { type: "password", autocomplete: "current-password" });
  const error = () => h("p", { class: "form-error", role: "alert" });
  const cancel = () => h("button", { class: "btn", type: "button", "data-action": "close-profile-form", text: "Cancel" });
  const submit = (text) => h("button", { class: "btn btn-primary", type: "submit", text });
  if (kind === "share") return shareForm();
  if (kind === "manage") {
    return h(
      "div",
      { class: "profile-manage" },
      h(
        "form",
        { class: "inline-form", "data-form": "rename-profile" },
        nameInput(profiles.active().name),
        error(),
        h("div", { class: "dialog-actions" }, submit("Save name"))
      ),
      isPrivateAddress()
        ? [
            h(
              "form",
              { class: "inline-form", "data-form": "change-pin" },
              h("div", { class: "form-grid" }, pin("Current PIN"), newPin("newPin", "New PIN")),
              h("p", { class: "muted", text: "Changing the PIN signs out every other device and cancels unused links." }),
              error(),
              h("div", { class: "dialog-actions" }, submit("Change PIN"))
            ),
            h(
              "form",
              { class: "inline-form", "data-form": "delete-profile" },
              pin("PIN, to delete this profile"),
              error(),
              h("div", { class: "dialog-actions" }, h("button", { class: "btn btn-danger", type: "submit", text: "Delete profile" }))
            ),
          ]
        : null,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { class: "btn", type: "button", "data-action": "sign-out", text: "Sign out on this device" }),
        h("button", { class: "btn", type: "button", "data-action": "close-profile-form", text: "Close" })
      )
    );
  }
  const create = kind === "create";
  const join = kind === "join";
  const games = loadBrowserResults().entries.length;
  const heroes = poolTierCount(loadBrowserPool());
  const copy = h("input", { type: "checkbox", name: "copy" });
  copy.checked = create;
  const counted = [
    games > 0 ? `${games} game${games === 1 ? "" : "s"}` : null,
    heroes > 0 ? `${heroes} pool hero${heroes === 1 ? "" : "es"}` : null,
  ].filter(Boolean);
  return h(
    "form",
    { class: "inline-form", "data-form": create ? "create-profile" : join ? "join-profile" : "sign-in" },
    join
      ? [
          h("strong", { text: "Someone shared a profile with you" }),
          h("p", {
            text: "Connect it to this browser to keep games and a hero pool on the server. The link works once, so open it in the browser you will keep using.",
          }),
        ]
      : h("div", { class: "form-grid" }, nameInput(), create ? newPin("pin", "PIN, 6 or more characters") : pin("PIN")),
    counted.length > 0
      ? h("label", { class: "toggle-field" }, copy, h("span", { text: `Copy the ${counted.join(" and ")} saved in this browser into it` }))
      : null,
    create
      ? h("p", { class: "muted", text: "The PIN works only at this address. Everywhere else, use Share link." })
      : null,
    error(),
    h("div", { class: "dialog-actions" }, submit(create ? "Create profile" : join ? "Connect this browser" : "Sign in"), cancel())
  );
}

function shareForm() {
  return h(
    "form",
    { class: "inline-form", "data-form": "share-profile" },
    h("p", {
      text: `Make a link that connects one other browser to ${profiles.active().name}. That browser can then see and change its games. The link works once, for 7 days.`,
    }),
    h("label", { class: "form-field share-result hidden" }, h("span", { text: "Link" }), h("input", { name: "link", readonly: true })),
    h("p", { class: "form-error", role: "alert" }),
    h(
      "div",
      { class: "dialog-actions" },
      h("button", { class: "btn btn-primary", type: "submit", text: "Make link" }),
      h("button", { class: "btn hidden", type: "button", "data-action": "copy-profile-link", text: "Copy link" }),
      h("button", { class: "btn", type: "button", "data-action": "close-profile-form", text: "Close" })
    )
  );
}

async function copyProfileLink(button) {
  const input = button.closest("form").elements.link;
  input.select();
  try {
    await navigator.clipboard.writeText(input.value);
    showToast("Link copied.");
  } catch {
    showToast("Copy the marked link yourself.");
  }
}

const JOIN_HASH = "#join=";

/** Opens the form for a shared profile link. The address keeps the link until it is used, to move it to another browser. */
function loadProfileLink() {
  if (!window.location.hash.startsWith(JOIN_HASH)) return;
  app.profileForm = { kind: "join", node: profileForm("join"), code: window.location.hash.slice(JOIN_HASH.length) };
  if (app.resultsOpen) renderResultsBody();
  else openResults();
  app.profileForm.node.querySelector('[type="submit"]').focus();
}

function clearProfileLink() {
  if (window.location.hash.startsWith(JOIN_HASH)) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
}

function toggleProfileForm(kind) {
  if (app.profileForm?.kind === "join") clearProfileLink();
  app.profileForm = app.profileForm?.kind === kind ? null : { kind, node: profileForm(kind) };
  renderResultsBody();
  if (app.profileForm) app.profileForm.node.querySelector(kind === "share" ? "button" : "input").focus();
  else document.querySelector(`[data-action="profile-form"][data-kind="${kind}"]`)?.focus();
}

function copyBrowserDataToProfile() {
  const loaded = loadBackup(createBackup(loadBrowserPool(), loadBrowserResults()), {
    pool: app.pool,
    results: app.results,
    bundle: app.bundle,
  });
  changeResults(() => loaded.results);
  app.pool = loaded.pool;
  persistPool();
}

const FORMS = {
  "edit-game": (form) => saveGameEdit(form),
  async "sign-in"(form, values) {
    await profiles.signIn(values.get("name"), values.get("pin"));
    showOpenedProfile(values.get("copy"));
  },
  async "join-profile"(form, values) {
    await profiles.join(app.profileForm.code);
    clearProfileLink();
    showOpenedProfile(values.get("copy"));
  },
  async "share-profile"(form) {
    form.elements.link.value = await profiles.link(window.location.origin + window.location.pathname);
    form.querySelector(".share-result").classList.remove("hidden");
    form.querySelector('[type="submit"]').textContent = "Make another link";
    const copy = form.querySelector('[data-action="copy-profile-link"]');
    copy.classList.remove("hidden");
    copy.focus();
  },
  async "create-profile"(form, values) {
    await profiles.create(values.get("name"), values.get("pin"));
    saveProfilePrefs();
    showOpenedProfile(values.get("copy"));
  },
  async "rename-profile"(form, values) {
    await profiles.rename(values.get("name"));
    finishProfileForm("Name saved.");
  },
  async "change-pin"(form, values) {
    await profiles.changePin(values.get("pin"), values.get("newPin"));
    finishProfileForm("PIN changed. Your other devices must sign in again.");
  },
  async "delete-profile"(form, values) {
    const { name } = profiles.active();
    const count = app.results.entries.length;
    const games = `${count} game${count === 1 ? "" : "s"}`;
    if (!window.confirm(`Delete the profile ${name} and its ${games} on every device? This cannot be undone.`)) return;
    await profiles.remove(values.get("pin"));
    openedProfile();
    showToast(`${name} was deleted.`);
  },
};

function showOpenedProfile(copy) {
  openedProfile();
  if (copy) {
    copyBrowserDataToProfile();
    render();
    renderResultsBody();
  }
  $("profile-choice")?.focus();
  showToast(`${profiles.active().name} is open.`);
}

function finishProfileForm(message) {
  app.profileForm = null;
  renderResultsButton();
  renderPredictionBar();
  renderResultsBody();
  $("profile-choice")?.focus();
  showToast(message);
}

async function handleSubmit(event) {
  const form = event.target;
  const action = FORMS[form?.dataset?.form];
  if (!action) return;
  event.preventDefault();
  const error = form.querySelector(".form-error");
  const button = form.querySelector('[type="submit"]');
  error.textContent = "";
  button.disabled = true;
  try {
    await action(form, new FormData(form));
  } catch (problem) {
    error.textContent = problem.status === undefined && problem instanceof TypeError ? "The server cannot be reached. Try again." : problem.message;
  }
  button.disabled = false;
}

async function signOutProfile() {
  const { name } = profiles.active();
  if (profiles.hasUnsent() && !window.confirm(`Some of ${name}'s changes are not on the server yet. Sign out and lose them?`)) return;
  await profiles.signOut();
  openedProfile();
  showToast(`${name} was signed out on this device.`);
}

const PROFILE_RETRY_MS = 60_000;

async function startProfiles() {
  await profiles.findServer();
  if (app.resultsOpen && !app.gameEdit && !app.profileForm) renderResultsBody();
  profiles.sync();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) profiles.sync();
  });
  window.addEventListener("online", () => profiles.sync());
  window.setInterval(() => {
    if (profiles.active() && profiles.hasUnsent() && profiles.status() !== "signed-out") profiles.sync();
  }, PROFILE_RETRY_MS);
}

function backupNode() {
  return h(
    "section",
    {},
    h("h3", { text: profiles.active() ? "Backup" : "Move to another browser" }),
    h("p", {
      text: profiles.active()
        ? `Save ${profiles.active().name}'s pool and games to a file, or load a file into this profile. Loading adds to what is there.`
        : "Your pool and games are stored only in this browser. Save them to a file, then load it in the other browser. Loading adds to what is there.",
    }),
    h(
      "div",
      { class: "dialog-actions" },
      h("button", { class: "btn", type: "button", "data-action": "save-backup", text: "Save backup" }),
      h("button", { class: "btn", type: "button", "data-action": "load-backup", text: "Load backup" }),
      h("input", { id: "backup-file", class: "hidden", type: "file", accept: ".json,application/json" })
    )
  );
}

async function loadBackupFile(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const loaded = loadBackup(await file.text(), {
      pool: app.pool,
      results: app.results,
      bundle: app.bundle,
    });
    changeResults(() => loaded.results);
    app.pool = loaded.pool;
    persistPool();
    render();
    renderResultsBody();
    const heroes = poolTierCount(app.pool);
    showToast(
      `Backup loaded: ${loaded.addedGames} game${loaded.addedGames === 1 ? "" : "s"} added, ${heroes} hero${heroes === 1 ? "" : "es"} in your pool.`
    );
  } catch (error) {
    showToast(error.message);
  }
}

function openResults() {
  app.resultsShown = RECENT_GAMES;
  app.lastFocus = document.activeElement;
  app.resultsOpen = true;
  renderResultsBody();
  showDialog("results");
  profiles.sync();
}

function closeResults() {
  if (!app.resultsOpen) return;
  app.resultsOpen = false;
  app.gameEdit = null;
  if (app.profileForm?.kind === "join") clearProfileLink();
  app.profileForm = null;
  hideDialog("results");
}

function localDateStamp(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function exportResultsCsv() {
  downloadFile(resultsToCsv(app.results, app.bundle), "text/csv;charset=utf-8", "mlbb-results", "csv");
}

function downloadFile(text, type, name, extension) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = h("a", { href: url, download: `${name}-${localDateStamp(new Date())}.${extension}` });
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What to do about old data. Visitors who cannot update the server get no advice. */
function ageHint() {
  if (app.updates.status) return " · see Updates";
  return app.updates.commit ? "" : " · run git pull";
}

function renderHeader() {
  const meta = app.bundle.meta ?? {};
  const chipScope = activeLensKey() === "pro" ? "Pro · MPL" : rankTierLabel(activeRankTier());
  const age = dataAge(meta.snapshotDate);
  const chip = $("meta-chip");
  chip.textContent = `${chipScope} · ${coverageLabel(app.bundle, activeLensKey())}${
    age.stale ? ` · ${age.label}${ageHint()}` : ""
  }`;
  chip.title = `Snapshot ${meta.snapshotDate ?? "—"}`;
  chip.classList.toggle("chip-stale", age.stale);
  $("attribution").textContent =
    meta.attribution ??
    "Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.";
  const proAttr = $("pro-attribution");
  if (proAttr) proAttr.textContent = meta.proData?.attribution ?? PRO_ATTRIBUTION;
  const proMirror = $("pro-mirror");
  if (proMirror) proMirror.textContent = PRO_MIRROR_CREDIT;
  $("footer-snapshot").textContent = meta.snapshotDate ? `Snapshot ${meta.snapshotDate}` : "";
  const soundEnabled = app.draft.soundsEnabled !== false;
  const soundBtn = $("sound-btn");
  if (soundBtn) {
    soundBtn.textContent = `Sounds: ${soundEnabled ? "On" : "Off"}`;
    soundBtn.setAttribute("aria-pressed", soundEnabled ? "true" : "false");
  }
  syncSounds();
  $("undo-btn").disabled = app.history.length === 0;
  const lane = app.draft.laneFocus === "all" ? "All lanes" : `${laneLabel(app.draft.laneFocus)} lane`;
  $("settings-btn").textContent = [
    activeLensLabel(),
    `You are ${app.draft.ourSide}`,
    ...(app.draft.party > 1 ? [PARTY_NAMES[app.draft.party]] : []),
    app.draft.poolOnly ? `${lane}, pool only` : lane,
  ].join(" \u00b7 ");
}

function renderTabOrder() {
  const tabs = document.querySelector(".tabs");
  if (!tabs) return;
  const order = tabOrder(Boolean(app.draft.prioritizeBan));
  const current = [...tabs.children].map((child) => child.dataset?.tab);
  if (current.length === order.length && current.every((tab, index) => tab === order[index])) {
    return;
  }
  order.forEach((name, index) => {
    const button = tabs.querySelector(`[data-tab="${name}"]`);
    if (!button) return;
    const atIndex = tabs.children[index];
    if (atIndex !== button) tabs.insertBefore(button, atIndex ?? null);
  });
}

function renderControls() {
  const select = $("lane-focus");
  const options = [h("option", { value: "all", text: "All lanes" })];
  for (const lane of app.bundle.lanes) {
    options.push(h("option", { value: lane, text: laneLabel(lane) }));
  }
  select.replaceChildren(...options);
  select.value = app.draft.laneFocus;
  $("party").replaceChildren(
    ...PARTY_SIZES.map((size) => h("option", { value: String(size), text: size > 1 ? `${PARTY_NAMES[size]} (${size})` : PARTY_NAMES[size] }))
  );
  $("party").value = String(app.draft.party);

  for (const button of document.querySelectorAll(".seg-btn[data-side]")) {
    const active = button.dataset.side === app.draft.ourSide;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
  const currentLens = activeLensKey();
  const hasLenses = Boolean(app.bundle?.model?.lenses);
  for (const button of document.querySelectorAll(".seg-btn[data-lens]")) {
    const active = button.dataset.lens === currentLens;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
    button.disabled = !hasLenses;
    const field = button.closest(".control-field");
    if (field) field.hidden = !hasLenses;
  }
  const rankField = $("rank-tier-field");
  const rankSelect = $("rank-tier");
  if (rankField && rankSelect) {
    const showRank = hasRankMeta();
    rankField.hidden = !showRank;
    if (showRank) {
      const tiers = app.bundle?.meta?.rankMeta?.tiers ?? RANK_TIERS;
      rankSelect.replaceChildren(
        ...tiers.map((tier) => h("option", { value: tier, text: rankTierLabel(tier) }))
      );
      rankSelect.value = activeRankTier();
      const inPro = currentLens === "pro";
      rankSelect.disabled = inPro;
      rankSelect.title = inPro
        ? "Applies to the Ranked lens; Pro · MPL uses Liquipedia pro data"
        : "Ranked bracket used for hero priors, ban threat context, and Meta & pool";
    }
  }
  for (const input of document.querySelectorAll("input[data-pref]")) {
    input.checked = Boolean(app.draft[input.dataset.pref]);
  }
  renderTabOrder();
}

// Ban rows below the engine's exact top-k are fast estimates; mark them with "≈".
function banValueText(row) {
  return `${row.exact === false ? "\u2248" : ""}${formatPp(row.banValuePp)}`;
}

function renderPicks(side) {
  const container = $(side === "our" ? "our-picks" : "enemy-picks");
  const field = side === "our" ? "ourPicks" : "enemyPicks";
  const picks = app.draft[field];
  const rows = [];
  for (const lane of app.bundle.lanes) {
    const heroId = picks[lane];
    const hero = heroId !== null && heroId !== undefined ? app.heroById.get(Number(heroId)) : null;
    const row = h("div", { class: "pick-row" });
    const offLane = hero && !(hero.lanes ?? []).includes(lane);
    if (hero) {
      row.appendChild(
        h(
          "button",
          {
            type: "button",
            class: "pick-slot filled",
            dataset: { action: "pick-slot", side, lane },
            title: offLane ? `${hero.name} is not usually played in this lane` : null,
            "aria-label": `${laneLabel(lane)}${offLane ? ", off-lane" : ""}: ${hero.name}. View hero details.`,
          },
          portraitEl(hero),
          h("span", {
            class: `pick-name${hero.name.length > 8 ? " long" : ""}${offLane ? " off-lane" : ""}`,
            text: hero.name,
          })
        )
      );
      const swapButtons = [];
      // Buttons move a hero to one of its usual lanes; that also covers moving an
      // off-lane pick back to where the hero is normally played.
      if (Array.isArray(hero.lanes) && hero.lanes.some((l) => l !== lane)) {
        const enemyFlex = app.draft.enemyFlex ?? [];
        for (const toLane of hero.lanes) {
          if (toLane === lane || !app.bundle.lanes.includes(toLane)) continue;
          const occupantId = picks[toLane];
          const hasOccupant = occupantId !== null && occupantId !== undefined;
          const occupant = hasOccupant ? app.heroById.get(Number(occupantId)) : null;
          if (hasOccupant && !(occupant?.lanes ?? []).includes(lane)) continue;
          if (side === "enemy" && enemyFlex.length > 0) {
            const candidatePicks = {
              ...picks,
              [lane]: hasOccupant ? Number(occupantId) : null,
              [toLane]: Number(hero.id),
            };
            if (!canAssignFlex(app.bundle, candidatePicks, enemyFlex)) continue;
          }
          const actionLabel = hasOccupant
            ? `Swap ${hero.name} (${laneLabel(lane)}) with ${occupant.name} (${laneLabel(toLane)})`
            : `Move ${hero.name} to ${laneLabel(toLane)}`;
          swapButtons.push(
            h(
              "button",
              {
                type: "button",
                class: "slot-swap-btn",
                dataset: { action: "move-pick", side, from: lane, to: toLane },
                title: actionLabel,
                "aria-label": actionLabel,
              },
              // Phones show only the first letter of the lane.
              `\u21c4 ${laneShortLabel(toLane).slice(0, 1)}`,
              h("span", { class: "swap-rest", text: laneShortLabel(toLane).slice(1) })
            )
          );
        }
      }
      if (offLane) swapButtons.unshift(h("span", { class: "off-lane-note", text: "off-lane" }));
      if (swapButtons.length > 0) {
        row.classList.add("has-swap");
        row.appendChild(h("span", { class: "slot-swap-group" }, ...swapButtons));
      }
      row.appendChild(
        h("button", {
          type: "button",
          class: "slot-remove",
          dataset: { action: "remove-pick", side, lane },
          "aria-label": `Remove ${hero.name} from ${laneLabel(lane)}`,
          text: "×",
        })
      );
    } else {
      row.appendChild(
        h(
          "button",
          {
            type: "button",
            class: "pick-slot empty",
            dataset: { action: "pick-slot", side, lane },
            "aria-label": `${laneLabel(lane)}: add a hero to ${
              side === "our" ? "your" : "the enemy"
            } team`,
          },
          h("span", { class: "pick-placeholder", text: "+ Add" })
        )
      );
    }
    rows.push(row);
  }
  container.replaceChildren(...rows);
}

function renderBans(side) {
  const container = $(side === "our" ? "our-bans" : "enemy-bans");
  const field = side === "our" ? "ourBans" : "enemyBans";
  const bans = app.draft[field];
  const nodes = [];
  const duplicates = new Set(duplicateBanIds(app.draft));
  for (const rawId of bans) {
    const id = Number(rawId);
    const hero = app.heroById.get(id);
    const name = hero?.name ?? `Hero ${id}`;
    const duplicate = duplicates.has(id);
    const wrap = h("span", { class: "ban-chip-wrap" });
    wrap.appendChild(
      h(
        "button",
        {
          type: "button",
          class: `ban-chip${duplicate ? " duplicate" : ""}`,
          dataset: { action: "ban-chip", side, heroId: String(id) },
          title: name,
          "aria-label": duplicate
            ? `${name} banned by both teams — wasted ban. View ban details`
            : `View ${name} ban details`,
        },
        portraitEl(hero ?? { name, portrait: "" }, "small"),
        h("span", { class: `ban-name${name.length > 8 ? " long" : ""}`, text: name })
      )
    );
    wrap.appendChild(
      h("button", {
        type: "button",
        class: "ban-remove",
        dataset: { action: "remove-ban", side, heroId: String(id) },
        "aria-label": `Remove ${name} from ${side === "our" ? "your" : "enemy"} bans`,
        text: "×",
      })
    );
    nodes.push(wrap);
  }
  // Where bans are only portraits, the first free slot is the one that shows.
  for (let i = bans.length; i < banLimit(app.draft.rankTier); i += 1) {
    nodes.push(
      h(
        "button",
        {
          type: "button",
          class: "btn-add-ban",
          dataset: { action: "add-ban", side },
          "aria-label": `Add a ban for ${side === "our" ? "your" : "the enemy"} team`,
        },
        "+",
        h("span", { class: "add-rest", text: " Add" })
      )
    );
  }
  container.replaceChildren(...nodes);
}

function renderEnemyFlex() {
  const container = $("enemy-flex");
  if (!container) return;
  const flex = (app.draft.enemyFlex ?? []).map(Number).filter(Number.isFinite);
  const picks = app.draft.enemyPicks ?? {};
  const filledCount = app.bundle.lanes.filter(
    (lane) => picks[lane] !== null && picks[lane] !== undefined
  ).length;
  const nodes = [];

  for (const id of flex) {
    const hero = app.heroById.get(id);
    const name = hero?.name ?? `Hero ${id}`;
    const remainingFlex = flex.filter((other) => other !== id);
    const assignButtons = [];
    for (const lane of app.bundle.lanes) {
      if (picks[lane] !== null && picks[lane] !== undefined) continue;
      if (!(hero?.lanes ?? []).includes(lane)) continue;
      if (!canAssignFlex(app.bundle, { ...picks, [lane]: id }, remainingFlex)) continue;
      assignButtons.push(
        h("button", {
          type: "button",
          class: "flex-assign-btn",
          dataset: { action: "assign-enemy-flex", heroId: String(id), lane },
          title: `Assign ${name} to ${laneLabel(lane)}`,
          "aria-label": `Assign ${name} to ${laneLabel(lane)}`,
          text: laneShortLabel(lane),
        })
      );
    }
    nodes.push(
      h(
        "span",
        { class: "flex-chip" },
        h(
          "button",
          {
            type: "button",
            class: "flex-chip-hero",
            dataset: { action: "flex-chip", heroId: String(id) },
            title: `View ${name} details`,
            "aria-label": `View ${name} details`,
          },
          portraitEl(hero ?? { name, portrait: "" }, "tiny"),
          h("span", { class: "flex-chip-name", text: name })
        ),
        assignButtons.length > 0
          ? h("span", { class: "flex-assign-group" }, ...assignButtons)
          : null,
        h("button", {
          type: "button",
          class: "flex-remove",
          dataset: { action: "remove-enemy-flex", heroId: String(id) },
          "aria-label": `Remove ${name} from enemy flex`,
          text: "×",
        })
      )
    );
  }

  container.replaceChildren(...nodes);
  $("enemy-flex-row").hidden = nodes.length === 0;
  const add =
    filledCount + flex.length < app.bundle.lanes.length
      ? h("button", {
          type: "button",
          class: "btn-add-flex",
          dataset: { action: "add-enemy-flex" },
          title: "Add an enemy pick whose lane you don't know yet",
          "aria-label": "Add an enemy flex pick with lane TBD",
          text: "+ Flex",
        })
      : null;
  $("enemy-flex-add").replaceChildren(...[add].filter(Boolean));
}

function renderBoard() {
  const enemySide = app.draft.ourSide === "blue" ? "red" : "blue";
  $("our-side-label").textContent = `${capitalize(app.draft.ourSide)} side`;
  $("enemy-side-label").textContent = `${capitalize(enemySide)} side`;
  document.body.dataset.side = app.draft.ourSide;

  const inBans = app.draft.tab === "ban";
  const board = $("board");
  board.dataset.stage = inBans ? "ban" : "pick";
  // In Bans the picks at the end of each row only matter once there are some.
  const anyLanePick = app.bundle.lanes.some(
    (lane) => app.draft.ourPicks[lane] !== null || app.draft.enemyPicks[lane] !== null
  );
  board.classList.toggle("no-aside", inBans && !anyLanePick);
  // Five columns at every rank. Bans over the limit, logged before a change of rank, keep their number.
  const slots = Math.max(banLimit(app.draft.rankTier), app.draft.ourBans.length, app.draft.enemyBans.length);
  $("board-head").replaceChildren(
    h("span", { text: inBans ? "Bans" : "" }),
    ...(inBans ? [1, 2, 3, 4, 5].map((n) => (n <= slots ? n : "")) : app.bundle.lanes.map(laneLabel)).map((text) => h("span", { text })),
    h("span", { class: "aside-label", text: inBans ? "Picks" : "Bans" })
  );

  renderPicks("our");
  renderPicks("enemy");
  renderEnemyFlex();
  renderBans("our");
  renderBans("enemy");

  const duplicateNote = $("duplicate-ban-note");
  if (duplicateNote) {
    const names = duplicateBanIds(app.draft).map((id) => heroName(id));
    if (names.length > 0) {
      duplicateNote.textContent = `Wasted bans: ${names.join(", ")} (banned by both teams)`;
      duplicateNote.classList.remove("hidden");
    } else {
      duplicateNote.textContent = "";
      duplicateNote.classList.add("hidden");
    }
  }
}

/* Recommendations and model details */

function heroName(heroId) {
  return app.heroById.get(Number(heroId))?.name ?? `Hero ${heroId}`;
}

function reconcileSelection() {
  if (!app.draft) return;
  const recs = app.recs;
  const current = app.draft.selected;
  if (recs.mode === "strategy") {
    const keep = current && app.heroById.has(Number(current.heroId)) ? current : null;
    app.draft = { ...app.draft, selected: keep };
    return;
  }
  let next = null;
  if (current && !recs.error && current.tab === recs.mode) {
    const existing = (recs.members ?? recs.rows).find((row) =>
      recs.mode === "pick"
        ? Number(row.heroId) === Number(current.heroId) && row.lane === current.lane
        : Number(row.heroId) === Number(current.heroId)
    );
    if (existing) next = current;
  }
  if (!next && (recs.members ?? recs.rows).length > 0) {
    const first = (recs.members ?? recs.rows)[0];
    next = {
      heroId: first.heroId,
      lane: recs.mode === "pick" ? first.lane : null,
      tab: recs.mode,
    };
  }
  app.draft = { ...app.draft, selected: next };
}

function computeRecommendations() {
  const tab = app.draft.tab;
  const lens = activeLensKey();
  const rankTier = activeRankTier();
  try {
    if (tab === "strategy") {
      const picksResult = recommendPicks(app.bundle, app.draft, {
        k: 12,
        laneFocus: "all",
        lens,
        rankTier,
      });
      const rankedPickRows = rankPickRows(app.bundle, picksResult.rows, app.pool, {
        preferPool: app.draft.preferPool,
        poolOnly: false,
        lens: activeLensKey(),
      });
      const banRecs = recommendBans(app.bundle, app.draft, { k: 12, lens, rankTier });
      const read = buildStrategyRead(app.bundle, app.draft, {
        pool: app.pool,
        rankedPickRows,
        banRecs,
      });
      app.recs = {
        mode: "strategy",
        rows: [],
        rawRows: picksResult.rows,
        baseline: null,
        available: true,
        reason: null,
        error: null,
        strategy: {
          read,
          pickRows: rankedPickRows,
          rawPickRows: picksResult.rows,
          banRecs,
        },
      };
      reconcileSelection();
      return;
    }
    if (tab === "pick") {
      const plan = partyPlan(app.draft);
      if (plan.kind === "choose" || plan.kind === "group") {
        const groups = plan.kind === "group" ? recommendGroups(app.bundle, app.draft, plan.lanes, { lens, rankTier, pool: app.pool }) : [];
        app.recs = {
          mode: "pick",
          party: plan,
          groups,
          members: groups.flatMap(({ picks }) => Object.entries(picks).map(([lane, heroId]) => ({ lane, heroId }))),
          rows: [],
          rawRows: [],
          baseline: null,
          available: true,
          reason: null,
          error: null,
          strategy: null,
        };
        reconcileSelection();
        return;
      }
      const solo = plan.kind === "solo";
      const laneFocus = solo ? app.draft.laneFocus : plan.lanes[0] ?? "all";
      // The hero pool is yours, so it says nothing about a friend's or a teammate's lane.
      const yours = solo || laneFocus === app.draft.laneFocus;
      const result = recommendPicks(app.bundle, app.draft, { k: 12, laneFocus, lens, rankTier });
      const rows = rankPickRows(app.bundle, result.rows, app.pool, {
        preferPool: yours && app.draft.preferPool,
        poolOnly: yours && app.draft.poolOnly,
        lens: activeLensKey(),
      });
      app.recs = {
        party: solo ? null : { ...plan, yours },
        mode: "pick",
        rows,
        rawRows: result.rows,
        baseline: result.baseline,
        available: true,
        reason: null,
        error: null,
        strategy: null,
      };
    } else {
      const result = recommendBans(app.bundle, app.draft, { k: 12, lens, rankTier });
      app.recs = {
        mode: "ban",
        rows: result.rows ?? [],
        rawRows: result.rows ?? [],
        baseline: result.baseline ?? null,
        available: result.available !== false,
        reason: result.reason ?? null,
        error: null,
        strategy: null,
      };
    }
  } catch (error) {
    app.recs = {
      mode: tab,
      rows: [],
      rawRows: [],
      baseline: null,
      available: false,
      reason: null,
      error: error instanceof Error ? error.message : String(error),
      strategy: null,
    };
  }
  reconcileSelection();
}

function isRowSelected(mode, row) {
  const selected = app.draft.selected;
  if (!selected || selected.tab !== mode) return false;
  if (Number(selected.heroId) !== Number(row.heroId)) return false;
  return mode === "pick" ? selected.lane === row.lane : true;
}

function recommendationHead(mode) {
  const titles =
    mode === "pick"
      ? ["Hero", "Win chance", "Their best answer", "Why"]
      : ["Hero", "Points denied", "Their best pick left", "Why"];
  return h(
    "div",
    { class: "rec-head-row", "aria-hidden": "true" },
    ...titles.map((text) => h("span", { text }))
  );
}

/** Why a hero is suggested; for a hero already on the board (no row), how it does in your rank. */
function suggestionReason(mode, row, hero) {
  const lens = activeLensKey();
  const rankTier = lens === "pro" ? DEFAULT_RANK_TIER : activeRankTier();
  const tierLabel = rankTierLabel(rankTier);
  const stats = heroRankStats(hero, rankTier);
  if (!row) {
    return { text: `Wins ${formatPercent(stats.winRate)} of ${tierLabel} games`, title: null };
  }
  const momentum = lens === "ranked" ? heroMomentum(hero, rankTier) : null;
  const trend = (delta, least) =>
    delta !== null && delta !== undefined && Math.abs(delta) >= least ? delta : null;
  if (mode === "ban") {
    const banDeltaPp = trend(momentum?.banDeltaPp, MOMENTUM_BAN_BADGE_PP);
    return {
      text: banReason(stats, { tierLabel, banDeltaPp }),
      title: banDeltaPp !== null ? `Change ${momentumBasisLabel()}` : null,
    };
  }
  if (lens === "pro") return { text: proReason(hero.pro), title: null };
  const wrDeltaPp = trend(momentum?.wrDeltaPp, MOMENTUM_WR_BADGE_PP);
  return {
    text: pickReason(row, pickEdges(app.bundle, app.draft, hero.id, { rankTier }), {
      nameOf: heroName,
      tierLabel,
      wrDeltaPp,
    }),
    title: wrDeltaPp !== null ? `Change ${momentumBasisLabel()}` : null,
  };
}

function recommendationButton(mode, row, bestValue) {
  const isPick = mode === "pick";
  const hero = app.heroById.get(Number(row.heroId)) ?? {
    name: heroName(row.heroId),
    portrait: "",
    lanes: [],
  };
  const selected = isRowSelected(mode, row);
  const reason = suggestionReason(mode, row, hero);
  const change = openChange(app.bundle, row.heroId, activeLensKey());

  const fill = h("span", { class: "rec-bar" });
  fill.style.width = `${isPick ? pickBar(row.probability, bestValue) : banBar(row.banValuePp, bestValue)}%`;
  const reply = isPick ? row.worstReply : row.enemyBestReply;
  const replyText = !reply
    ? isPick
      ? "No enemy picks left"
      : "No legal pick"
    : isPick
      ? heroName(reply.heroId)
      : `${heroName(reply.heroId)}, at ${formatPercent(row.enemyProbabilityAfter)}`;

  return h(
    "button",
    {
      type: "button",
      class: `rec-row ${mode}${selected ? " selected" : ""}`,
      dataset: {
        action: "rec-row",
        heroId: String(row.heroId),
        lane: isPick ? row.lane ?? "" : "",
      },
      "aria-pressed": selected ? "true" : "false",
    },
    h(
      "span",
      { class: "rec-hero" },
      portraitEl(hero),
      h(
        "span",
        {},
        h("span", { class: "rec-name", text: hero.name }),
        " ",
        h("span", {
          class: "rec-lane",
          text: isPick ? laneLabel(row.lane) : (hero.lanes ?? []).map(laneLabel).join(", "),
        }),
        change ? h("span", { class: `change-tag ${change.type}`, text: change.text }) : null,
        isPick && row.poolTier
          ? h("span", {
              class: `pool-badge ${row.poolTier}`,
              title: "In your hero pool",
              text: capitalize(row.poolTier),
            })
          : null
      )
    ),
    h(
      "span",
      { class: "rec-value" },
      h("span", {
        class: "rec-prob",
        text: isPick ? formatPercent(row.probability) : banValueText(row).replace(" pp", ""),
      }),
      fill
    ),
    h("span", { class: "rec-reply", text: replyText }),
    h("span", { class: "rec-why", title: reason.title, text: reason.text })
  );
}

/** The lanes of a duo or trio, above its suggestions. A squad has all five. */
function partyLanes() {
  const { party, partyLanes: chosen, laneFocus } = app.draft;
  if (party === 1 || party === app.bundle.lanes.length) return null;
  return h(
    "div",
    { class: "party-lanes", role: "group", "aria-label": `Lanes of your ${PARTY_NAMES[party].toLowerCase()}` },
    h("span", { text: `Your ${PARTY_NAMES[party].toLowerCase()}'s lanes` }),
    h(
      "div",
      { class: "segmented" },
      ...app.bundle.lanes.map((lane) => {
        const active = chosen.includes(lane);
        return h("button", {
          type: "button",
          class: `seg-btn${active ? " active" : ""}`,
          dataset: { action: "party-lane", lane },
          "aria-pressed": active ? "true" : "false",
          title: lane === laneFocus ? "Your lane. Change it under Lane focus." : null,
          text: lane === laneFocus ? `${laneLabel(lane)} (you)` : laneLabel(lane),
        });
      })
    )
  );
}

function groupRow(group, best) {
  const members = Object.entries(group.picks);
  const fill = h("span", { class: "rec-bar" });
  fill.style.width = `${pickBar(group.probability, best)}%`;
  const lens = activeLensKey();
  const rankTier = activeRankTier();
  return h(
    "li",
    { class: `rec-row group${members.length > 3 ? " team" : ""}` },
    h(
      "span",
      { class: "group-heroes" },
      ...members.map(([lane, heroId]) => {
        const hero = app.heroById.get(heroId);
        const selected = isRowSelected("pick", { heroId, lane });
        const tier = lane === app.draft.laneFocus ? group.poolTier : null;
        return h(
          "button",
          {
            type: "button",
            class: `group-hero${selected ? " selected" : ""}`,
            dataset: { action: "rec-row", heroId: String(heroId), lane },
            "aria-pressed": selected ? "true" : "false",
          },
          portraitEl(hero, "small"),
          h(
            "span",
            {},
            h("span", { class: "rec-name", text: hero.name }),
            " ",
            h("span", { class: "rec-lane", text: laneLabel(lane) }),
            tier ? h("span", { class: `pool-badge ${tier}`, title: "In your hero pool", text: capitalize(tier) }) : null
          )
        );
      })
    ),
    h("span", { class: "rec-value" }, h("span", { class: "rec-prob", text: formatPercent(group.probability) }), fill),
    h(
      "span",
      { class: "rec-reply" },
      members.length > 3 && group.worstReply ? h("span", { class: "rec-lane", text: "Their best answer " }) : null,
      group.worstReply ? heroName(group.worstReply.heroId) : "No enemy picks left"
    ),
    h("span", {
      class: "rec-why",
      text: groupReason(app.bundle, app.draft, group.picks, { lens, rankTier, tierLabel: rankTierLabel(rankTier), nameOf: heroName }),
    })
  );
}

/** The Picks list for a party that still has two or more lanes to fill. */
function partyList() {
  const { party, groups } = app.recs;
  const note = (text) => h("p", { class: "placeholder rec-empty", text });
  if (party.kind === "choose") {
    const left = app.draft.party - app.draft.partyLanes.length;
    return note(`Choose ${left} ${app.draft.partyLanes.length > 0 ? "more " : ""}${left === 1 ? "lane" : "lanes"} to see heroes that work together.`);
  }
  if (groups.length === 0) {
    return note(
      app.draft.poolOnly ? "No hero from your pool is free for your lane. Turn off pool only to see more." : "No free heroes fit these lanes."
    );
  }
  const best = Math.max(...groups.map(({ probability }) => probability));
  return h("div", { class: "rec-list" }, party.lanes.length > 3 ? null : recommendationHead("pick"), h("ul", { class: "group-list" }, ...groups.map((group) => groupRow(group, best))));
}

const RECS_SHOWN = 12;

function recommendationList(mode, rows) {
  const shown = app.showAllRecs ? rows : rows.slice(0, RECS_SHOWN);
  const values = rows.map((row) => Number(mode === "pick" ? row.probability : row.banValuePp) || 0);
  const best = Math.max(...values);
  return h(
    "div",
    { class: "rec-list" },
    recommendationHead(mode),
    ...shown.map((row) => recommendationButton(mode, row, best)),
    shown.length < rows.length
      ? h("button", {
          type: "button",
          class: "btn rec-more",
          dataset: { action: "show-all-recs" },
          text: `Show all ${rows.length} heroes`,
        })
      : null
  );
}

// The table above the notes already says these.
const TABLE_TOPICS = new Set(["Timing", "Pick plan", "Ban plan"]);

function renderStrategy(body, read, plan) {
  const { ours, theirs } = read;
  if (ours.pickedCount === 0 && theirs.pickedCount === 0) {
    body.replaceChildren(
      h("p", { class: "placeholder rec-empty", text: "Add picks to compare the two teams." })
    );
    return;
  }
  const table = h(
    "table",
    { class: "plan-table" },
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        h("th", { scope: "col" }, h("span", { class: "sr-only", text: "Comparison" })),
        h("th", { scope: "col", text: "You" }),
        h("th", { scope: "col", text: "Them" }),
        h("th", { scope: "col", class: "plan-note-head", text: "What it means" })
      )
    ),
    h(
      "tbody",
      {},
      ...planRows(read).map((row) =>
        h(
          "tr",
          {},
          h("th", { scope: "row", text: row.label }),
          h("td", { text: row.ours }),
          h("td", { text: row.theirs }),
          h("td", { class: "plan-note", text: row.note })
        )
      )
    )
  );

  const notes = [];
  const pickRows = plan?.pickRows ?? [];
  const banRows = plan?.banRecs?.available ? plan.banRecs.rows ?? [] : [];
  if (pickRows.length > 0) {
    const names = pickRows
      .slice(0, 2)
      .map((row) => `${heroName(row.heroId)} (${laneLabel(row.lane)}, ${formatPercent(row.probability)})`);
    notes.push({ tone: "info", topic: "Pick next", text: names.join(" or ") });
  }
  if (banRows.length > 0) {
    const names = banRows.slice(0, 2).map((row) => `${heroName(row.heroId)} (denies ${banValueText(row)})`);
    notes.push({ tone: "info", topic: "Ban next", text: names.join(" or ") });
  }
  for (const item of read.bullets) {
    if (TABLE_TOPICS.has(item.topic) || (item.topic === "Pool options" && pickRows.length === 0)) continue;
    // Some notes repeat their topic in the text.
    const text = item.text.replace(new RegExp(`^${item.topic}\\s*[:\u2014]\\s*`), "");
    notes.push({ ...item, text });
  }
  if (read.enemyLine) {
    notes.push({ tone: "info", topic: "Their team", text: read.enemyLine.replace(/^Enemy: /, "") });
  }
  const list = h(
    "dl",
    { class: "plan-notes" },
    ...notes.map((item) =>
      h("div", { class: item.tone }, h("dt", { text: item.topic }), h("dd", { text: capitalize(item.text) }))
    )
  );
  const missing =
    ours.timingHeroes < ours.pickedCount || theirs.timingHeroes < theirs.pickedCount
      ? h("p", { class: "plan-coverage", text: timingCoverageText(ours, theirs) })
      : null;
  body.replaceChildren(
    h(
      "div",
      { class: "plan" },
      h("div", {}, table, missing),
      h("div", {}, h("h3", { text: "Notes" }), list)
    )
  );
}

function recommendationSub(tab) {
  if (tab === "strategy") return "A guide from past games, not a simulation of this match.";
  if (tab === "pick") {
    const party = app.recs.party;
    if (party?.kind === "choose") return "";
    const parts = [
      party?.kind === "group"
        ? "Win chance is with all of them on your team, after their best answer."
        : "Win chance is after their best answer to each pick.",
    ];
    if (party?.kind === "others") parts.unshift("Your party has picked.");
    if (party && !app.draft.partyLanes.includes(app.draft.laneFocus)) {
      if (poolTierCount(app.pool) > 0) parts.push("Set Lane focus to your lane to use your hero pool.");
      return parts.join(" ");
    }
    if (party && party.kind !== "group" && !party.yours) return parts.join(" ");
    if (app.draft.poolOnly) parts.push(party ? "Your lane shows your hero pool only." : "Showing your hero pool only.");
    if (app.draft.preferPool && poolTierCount(app.pool) > 0) {
      const bonus = (tier) => `${capitalize(tier)} +${POOL_BONUS_PP[activeLensKey()][tier].toFixed(1)}`;
      parts.push(`Your pool ranks higher (${["main", "comfort", "learning"].map(bonus).join(", ")}); the chance shown is unchanged.`);
    }
    return parts.join(" ");
  }
  const parts = [];
  const reply = app.recs.baseline?.enemyBestReply;
  if (reply) {
    parts.push(
      `Their best pick right now is ${heroName(reply.heroId)}, at ${formatPercent(app.recs.baseline.enemyProbability)}.`
    );
  }
  if ((app.draft.enemyBans ?? []).length < 3) parts.push("Both teams can ban the same hero.");
  return parts.join(" ");
}

function renderRecommendations() {
  const tab = app.draft.tab;
  for (const button of document.querySelectorAll(".tab-btn")) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  }
  const titles = { ban: "Best bans for you", pick: "Best picks for you", strategy: "You against them" };
  const party = tab === "pick" ? app.recs.party : null;
  if (party) {
    const lane = laneLabel(party.lanes[0] ?? "all");
    titles.pick = {
      choose: "Best picks for your party",
      group: `Best ${{ 2: "pairs", 3: "trios" }[party.lanes.length] ?? "teams"} for your party`,
      partner: `Best ${lane} pick for your party`,
      others: "Best picks for your other teammates",
    }[party.kind];
  }
  $("rec-title").textContent = titles[tab] ?? titles.pick;
  $("rec-sub").textContent = recommendationSub(tab);
  $("workspace").classList.toggle("no-detail", !app.draft.selected);

  const body = $("rec-body");
  const recs = app.recs;
  if (recs.error) {
    body.replaceChildren(
      h("p", {
        class: "placeholder rec-empty rec-error",
        text: `Could not compute suggestions. ${recs.error}`,
      })
    );
    return;
  }

  if (tab === "strategy") {
    const plan = recs.strategy;
    if (!plan || !plan.read) {
      body.replaceChildren(
        h("p", {
          class: "placeholder rec-empty",
          text: "Add picks to see the team comparison; timing and CC reads unlock as heroes are logged.",
        })
      );
      return;
    }
    renderStrategy(body, plan.read, plan);
    return;
  }

  if (tab === "pick") {
    const lanes = recs.party ? partyLanes() : null;
    const show = (node) => body.replaceChildren(...[lanes, node].filter(Boolean));
    if (recs.groups) {
      show(partyList());
      return;
    }
    if (recs.rows.length === 0) {
      const ourTeamFull = app.bundle.lanes.every((lane) => app.draft.ourPicks[lane] !== null);
      let emptyText = ourTeamFull ? "Your team is full. Game plan shows how to play it." : "No open lanes match this focus.";
      if (!ourTeamFull && app.draft.poolOnly) {
        emptyText =
          poolTierCount(app.pool) === 0
            ? "Your pool is empty — add heroes from Meta & pool or hero detail."
            : "No available heroes from your pool match this view.";
      }
      body.replaceChildren(
        h("p", { class: "placeholder rec-empty", text: emptyText })
      );
      return;
    }
    show(recommendationList("pick", recs.rows));
    return;
  }

  if (!recs.available || recs.rows.length === 0) {
    const text = recs.available
      ? "No legal ban targets are available."
      : app.draft.ourBans.length >= banLimit(app.draft.rankTier)
        ? "Your bans are in. Log the rest of theirs, or go to Picks."
        : recs.reason;
    body.replaceChildren(
      h("p", {
        class: "placeholder rec-empty",
        text: text ?? "Ban suggestions are unavailable for this draft.",
      })
    );
    return;
  }
  body.replaceChildren(recommendationList("ban", recs.rows));
}

function buildIcon(url, fallback = "?") {
  const wrap = h("span", { class: "build-icon", "aria-hidden": "true" });
  wrap.appendChild(h("span", { class: "build-icon-fallback", text: fallback }));
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    const img = h("img", {
      src: url,
      alt: "",
      loading: "lazy",
      decoding: "async",
      referrerpolicy: "no-referrer",
    });
    img.addEventListener("error", () => img.remove());
    wrap.appendChild(img);
  }
  return wrap;
}

function sectionHead(title, ...rest) {
  return h("div", { class: "detail-section-head" }, h("h4", { text: title }), ...rest);
}

function noteEl(text) {
  return h("p", { class: "detail-note", text });
}

function switcher(label, action, names, activeIdx) {
  return h(
    "div",
    { class: "switcher", role: "group", "aria-label": label },
    ...names.map((name, idx) =>
      h("button", {
        class: `switcher-btn${idx === activeIdx ? " active" : ""}`,
        type: "button",
        dataset: { action, index: String(idx) },
        "aria-pressed": idx === activeIdx ? "true" : "false",
        text: name,
      })
    )
  );
}

/** A closed section that shows its main figure. It stays open while you look at other heroes. */
function foldEl(key, title, figure, ...content) {
  const fold = h(
    "details",
    { class: "detail-fold" },
    h(
      "summary",
      {},
      h("span", { class: "fold-title", text: title }),
      " ",
      h("span", { class: "fold-figure", text: figure })
    ),
    h("div", { class: "fold-body" }, ...content)
  );
  fold.open = app.detailOpen.has(key);
  fold.addEventListener("toggle", () => {
    if (fold.open) app.detailOpen.add(key);
    else app.detailOpen.delete(key);
  });
  return fold;
}

function buildSection(hero, lane, variants, activeIdx, counter) {
  const card = h("section", { class: "detail-section", "aria-label": "Build" });
  const active = variants[activeIdx] ?? null;
  card.appendChild(
    sectionHead(
      lane ? `Build for ${laneLabel(lane)}` : "Build",
      variants.length > 1
        ? switcher(
            "Published builds",
            "select-build-variant",
            variants.map((variant) => variant.label),
            activeIdx
          )
        : null
    )
  );
  if (!active) {
    card.appendChild(noteEl(`No build published for ${hero.name}${lane ? ` in ${laneLabel(lane)}` : ""}.`));
  } else {
    card.appendChild(
      h(
        "div",
        { class: "build-items" },
        ...(active.items ?? []).map((item) =>
          h(
            "div",
            { class: "build-item" },
            buildIcon(item?.icon, initials(item?.name)),
            h("span", { text: item?.name ?? "Unknown item" })
          )
        )
      )
    );
  }
  if (counter) card.append(...counterLines(counter, activeIdx > 0));
  if (active) {
    const line = (label, text, more) =>
      text
        ? h(
            "div",
            {},
            h("dt", { text: label }),
            h("dd", {}, text, more ? h("span", { class: "build-attrs", text: more }) : null)
          )
        : null;
    const attrs = String(active.emblem?.attrs ?? "").trim().split(/\s*\n\s*/).join(", ");
    card.appendChild(
      h(
        "dl",
        { class: "build-lines" },
        line("Spell", active.spell?.name),
        line("Emblem", active.emblem?.name, attrs),
        line("Talents", (active.runes ?? []).map((rune) => rune?.name ?? "Talent").join(", "))
      )
    );
    card.appendChild(
      noteEl(
        `Used in ${formatPercent(active.pickRate)} of games and wins ${formatPercent(
          active.winRate
        )}. Published by Rone Arena; it does not change the win chance.`
      )
    );
  }
  return card;
}

function bucketLabel(bucket) {
  const min = Number(bucket?.min);
  const max = bucket?.max;
  return max === null || max === undefined ? `${min}+` : `${min}\u2013${max}`;
}

function timingFold(hero, lane) {
  const curve = lane ? curveForHeroLane(hero, lane) : [];
  if (curve.length === 0) return foldEl("timing", "Game length", "No data", noteEl("No games by length yet."));
  const rates = curve.map((bucket) => Number(bucket.winRate)).filter(Number.isFinite);
  const lo = Math.max(0, Math.min(...rates) - 0.02);
  const hi = Math.min(1, Math.max(...rates));
  const chart = h("div", {
    class: "timing-chart",
    role: "img",
    "aria-label": `Win rate by game length: ${curve
      .map((bucket) => `${bucketLabel(bucket)} minutes ${formatPercent(bucket.winRate)}`)
      .join(", ")}`,
  });
  for (const bucket of curve) {
    const bar = h("span", { class: "timing-bar" });
    bar.style.height = `${Math.max(3, Math.round(((Number(bucket.winRate) - lo) / (hi - lo || 0.01)) * 54))}px`;
    chart.appendChild(
      h(
        "span",
        { class: "timing-col" },
        h("span", { class: "timing-rate", text: formatPercent(bucket.winRate).replace("%", "") }),
        bar,
        h("span", { class: "timing-label", text: bucketLabel(bucket) })
      )
    );
  }
  const shape = shapeSummary(hero, lane);
  const short = (value) => (value === null ? "\u2014" : formatPercent(value));
  return foldEl(
    "timing",
    "Game length",
    `${short(shape.earlyWinRate)} early, ${short(shape.lateWinRate)} late`,
    chart,
    h("p", { text: `Early, 10 to 14 min: ${shapeText(shape.earlyWinRate, shape.earlyShapePp)}.` }),
    h("p", { text: `Late, 18 min on: ${shapeText(shape.lateWinRate, shape.lateShapePp)}.` }),
    noteEl(`Win rate in ${laneLabel(lane)} by how long the game lasted, in minutes.`)
  );
}

function poolControl(hero) {
  const current = poolTier(app.pool, hero.id) ?? null;
  const options = [
    [null, "Not in pool"],
    ["main", "Main"],
    ["comfort", "Comfort"],
    ["learning", "Learning"],
  ];
  return h(
    "section",
    { class: "detail-section detail-pool" },
    sectionHead("My pool"),
    h(
      "div",
      { class: "pool-buttons", role: "group", "aria-label": "My pool tier" },
      ...options.map(([tier, label]) =>
        h("button", {
          type: "button",
          class: `pool-btn${current === tier ? " active" : ""}`,
          dataset: { action: "set-pool-tier", heroId: String(hero.id), tier: tier ?? "" },
          "aria-pressed": current === tier ? "true" : "false",
          text: label,
        })
      )
    ),
    noteEl("Pool heroes move up your list. The win chance stays the same.")
  );
}

/** In the stacked layout the detail sits below the list, so bring it into view. */
function showDetail() {
  if (!window.matchMedia("(max-width: 960px)").matches) return;
  $("detail-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  document.querySelector(".detail-name")?.focus({ preventScroll: true });
}

function resetDetailTabs() {
  app.detailBuildIdx = 0;
  app.detailComboIdx = 0;
}

/** Where this hero stands in the draft, in a few words. */
function detailContext(hero, selected, perspective, lane, offLane) {
  const where = lane ? `, ${laneLabel(lane)}${offLane ? " (off-lane)" : ""}` : "";
  const onBoard = (picks) => Object.values(picks ?? {}).some((id) => id !== null && Number(id) === hero.id);
  if (onBoard(app.draft.ourPicks)) return `On your team${where}`;
  if (onBoard(app.draft.enemyPicks) || app.draft.enemyFlex.map(Number).includes(hero.id)) {
    return `On their team${where}`;
  }
  if (perspective === "neutral") return "Banned";
  if (selected.tab === "ban") return `Ban target, ${hero.lanes.map(laneLabel).join(" or ")}`;
  return lane ? `${laneLabel(lane)} pick${offLane ? " (off-lane)" : ""}` : "Pick target";
}

function renderDetail() {
  const body = $("detail-body");
  const selected = app.draft.selected;
  const hero = selected ? app.heroById.get(Number(selected.heroId)) : null;
  if (!hero) {
    app.detailContextKey = null;
    resetDetailTabs();
    body.replaceChildren(
      h("p", { class: "placeholder", text: "Choose a hero to see its matchups and build." })
    );
    return;
  }

  const mode = selected.tab === "ban" ? "ban" : "pick";
  const isPick = mode === "pick";
  const perspective = detailPerspective(selected, app.draft);
  const row =
    app.recs.mode === mode
      ? app.recs.rows.find(
          (candidate) =>
            Number(candidate.heroId) === Number(hero.id) && (!isPick || candidate.lane === selected.lane)
        ) ?? null
      : null;

  const fallbackLane = bestLaneForHero(app.bundle, hero.id, { rankTier: activeRankTier() });
  const placedLane = isPick ? selected.lane ?? row?.lane ?? null : null;
  // An off-lane pick has no game-length data or build for that lane, so show its usual lane's.
  const offLane = placedLane !== null && !(hero.lanes ?? []).includes(placedLane);
  const buildLane = placedLane !== null && !offLane ? placedLane : fallbackLane;
  const ctxKey = `${hero.id}:${buildLane ?? ""}`;
  if (app.detailContextKey !== ctxKey) {
    app.detailContextKey = ctxKey;
    resetDetailTabs();
    $("detail-panel").scrollTop = 0;
  }

  const nodes = [
    h(
      "div",
      { class: "detail-head" },
      portraitEl(hero),
      h(
        "div",
        { class: "detail-identity" },
        h("h3", { class: "detail-name", tabindex: "-1", text: hero.name }),
        h("p", {
          class: "detail-context",
          text: `${detailContext(hero, selected, perspective, placedLane, offLane)} \u00b7 ${hero.roles
            .map(roleLabel)
            .join(", ")}`,
        })
      ),
      h("button", {
        type: "button",
        class: "btn detail-back",
        dataset: { action: "back-to-list" },
        text: "Back to list",
      })
    ),
    ...detailSummary(mode, row, hero),
  ];
  const changed = changeNote(app.bundle, hero.id, activeLensKey());
  if (changed) nodes.push(noteEl(changed));
  if (offLane) {
    nodes.push(
      noteEl(
        `Playing off-lane in ${laneLabel(placedLane)}. The win chance counts the hero as picked; the build and game length below are for ${
          fallbackLane ? laneLabel(fallbackLane) : "their usual lane"
        }.`
      )
    );
  }

  if (app.trendLead?.heroId !== Number(hero.id)) app.trendLead = null;
  const leadTier = app.trendLead?.tier ?? null;
  const intel = heroProIntel(app.bundle, hero, app.draft, { perspective });
  if (leadTier) nodes.push(trendFold(hero, leadTier));
  nodes.push(matchupSection(hero, perspective, intel));

  const variants = resolveBuildVariants(app.bundle, buildCardFor(app.bundle, hero.id, buildLane));
  const activeIdx = Math.max(0, Math.min(app.detailBuildIdx, variants.length - 1));
  nodes.push(
    buildSection(hero, buildLane, variants, activeIdx, isPick ? counterBuildFor(hero.id, placedLane) : null),
    poolControl(hero),
    row ? chanceFold(mode, row) : null,
    skillsFold(hero),
    timingFold(hero, buildLane),
    leadTier ? null : trendFold(hero, activeLensKey() === "pro" ? DEFAULT_RANK_TIER : activeRankTier()),
    intel ? proFold(intel) : null,
    hero.rankStats ? rankFold(hero) : null
  );
  body.replaceChildren(...nodes.filter(Boolean));
}

/** The number from the list and why, in full sentences. */
function detailSummary(mode, row, hero) {
  const isPick = mode === "pick";
  const reason = suggestionReason(mode, row, hero);
  if (!row) return [h("p", { class: "detail-reason", text: `${reason.text}.` })];
  const metric = (value, label) =>
    h(
      "p",
      { class: "detail-metric" },
      h("span", { class: "detail-prob", text: value }),
      " ",
      h("span", { class: "detail-prob-label", text: label })
    );
  if (isPick) {
    return [
      metric(
        formatPercent(row.probability),
        row.worstReply
          ? `win chance after their best answer, ${heroName(row.worstReply.heroId)}`
          : "win chance; they have no picks left"
      ),
      h("p", { class: "detail-reason", title: reason.title, text: `${reason.text}.` }),
    ];
  }
  const after = row.enemyBestReply
    ? `If you ban it, their best pick is ${heroName(row.enemyBestReply.heroId)} at ${formatPercent(
        row.enemyProbabilityAfter
      )}.`
    : "If you ban it, they have no legal pick left.";
  return [
    metric(banValueText(row).replace(" pp", ""), "points denied to their best picks"),
    h("p", { class: "detail-reason", title: reason.title, text: `${reason.text}. ${after}` }),
  ];
}

function matchupSection(hero, perspective, intel) {
  if (perspective === "neutral") return null;
  const { facing, good, bad } = heroMatchups(app.bundle, app.draft, hero.id, { perspective });
  const theirs = perspective === "enemy";
  const line = (label, entries) =>
    entries.length > 0
      ? h(
          "div",
          { class: "matchup-line" },
          h("p", { class: "matchup-label", text: label }),
          h(
            "ul",
            { class: "matchup-heroes" },
            ...entries.map(({ heroId, points }) =>
              h(
                "li",
                {},
                portraitEl(app.heroById.get(heroId), "small"),
                h(
                  "span",
                  {},
                  h("span", { class: "matchup-name", text: heroName(heroId) }),
                  " ",
                  h("span", {
                    class: `matchup-points ${points >= 0.05 ? "pos" : points <= -0.05 ? "neg" : ""}`,
                    text: signedPoints(points),
                  })
                )
              )
            )
          )
        )
      : null;
  const lines = [
    line(theirs ? "Against your picks" : "Against their picks", facing),
    line(theirs ? "Your best answers" : "Watch out for", theirs ? good : bad),
    line(theirs ? "Avoid against it" : "Good against", theirs ? bad : good),
  ].filter(Boolean);
  // A pro record between two heroes already on the board.
  const alerts = (intel?.boardAlerts ?? []).map((alert) => {
    const together = alert.kind === "duo" || alert.kind === "enemy_duo";
    return h("p", {
      class: `matchup-alert ${alert.tone}`,
      text: `In pro games ${hero.name} wins ${formatPercent(alert.winRate)} ${together ? "with" : "against"} ${
        alert.name
      } (${alert.games} games).`,
    });
  });
  if (lines.length === 0 && alerts.length === 0) return null;
  return h(
    "section",
    { class: "detail-section", "aria-label": "Matchups" },
    sectionHead(
      "Matchups",
      h("span", { class: "detail-note", title: "From ranked Mythic games", text: "win-rate points for you" })
    ),
    ...lines,
    ...alerts,
    activeLensKey() === "pro" ? noteEl("From ranked games. The Pro win chance does not use them.") : null
  );
}

function chanceFold(mode, row) {
  const isPick = mode === "pick";
  const tierLabel = rankTierLabel(activeLensKey() === "pro" ? DEFAULT_RANK_TIER : activeRankTier());
  const parts = chanceParts(row.breakdown, { tierLabel });
  const notes = isPick
    ? chanceNotes(row)
    : [`Your chance is ${formatPercent(row.ourProbabilityAfter)} after this ban and their best pick left.`];
  return foldEl(
    "chance",
    "Behind the win chance",
    formatPercent(isPick ? row.probability : row.ourProbabilityAfter),
    ...notes.map((text) => h("p", { text })),
    h("p", { text: "Team against team, with typical heroes in the places still open:" }),
    parts.length === 0
      ? h("p", { text: "Nothing stands out: the two teams come out about even." })
      : h(
          "div",
          { class: "chance-parts" },
          ...parts.map((part) => {
            const bar = h("span", { class: "chance-bar" });
            bar.style.width = `${part.width}%`;
            return h(
              "div",
              { class: part.helps ? "pos" : "neg" },
              h("span", { text: part.label }),
              h("span", { class: "chance-track" }, bar),
              h("span", { class: "chance-word", text: part.helps ? "Helps" : "Hurts" })
            );
          })
        )
  );
}

function skillsFold(hero) {
  const traits = hero.traits && typeof hero.traits === "object" ? hero.traits : null;
  const profile = heroProfileSummary(hero);
  const combos = heroCombos(hero);
  const hard = Number(traits?.hardCcSkills) || 0;
  const all = Number(traits?.ccSkills) || 0;
  const facts = [];
  const fact = (label, text) => {
    if (text) facts.push(h("div", {}, h("dt", { text: label }), h("dd", { text })));
  };
  fact("Skill order", (profile?.skillOrder ?? []).join(" \u2192 "));
  fact(
    "Crowd control",
    traits
      ? `${all} ${all === 1 ? "skill" : "skills"}, ${hard} hard${
          traits.hardCcTypes?.length ? ` (${traits.hardCcTypes.join(", ")})` : ""
        }`
      : "No skill data"
  );
  fact("Known for", (traits?.speciality ?? []).join(", "));
  fact(
    "Ratings",
    (profile?.ratings ?? []).map((axis) => `${axis.label} ${axis.value}`).join(", ")
  );

  const comboIdx = Math.max(0, Math.min(app.detailComboIdx, combos.length - 1));
  const combo = combos[comboIdx];
  const legend = combo ? comboLegendEntries(combo.steps) : [];
  return foldEl(
    "skills",
    "Skills and combos",
    `${hard || "No"} hard CC ${hard === 1 ? "skill" : "skills"}`,
    h("dl", { class: "build-lines" }, ...facts),
    ...(combo
      ? [
          sectionHead(
            "Combo",
            combos.length > 1
              ? switcher(
                  "Combo phase",
                  "select-combo-tab",
                  combos.map(({ title }) => title),
                  comboIdx
                )
              : h("span", { class: "detail-note", text: combo.title })
          ),
          combo.steps.length > 0
            ? h("p", { class: "combo-steps", text: combo.steps.map((step) => step.key).join(" \u2192 ") })
            : null,
          legend.length > 0 ? noteEl(legend.join(", ")) : null,
          combo.desc ? h("p", { text: combo.desc }) : null,
        ]
      : [])
  );
}

function proFold(intel) {
  const meta = app.bundle?.meta?.proIntel ?? {};
  const table = (title, entries) =>
    entries.length > 0
      ? h(
          "table",
          { class: "detail-table" },
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              ...[title, "Wins", "Change", "Games"].map((text) => h("th", { scope: "col", text }))
            )
          ),
          h(
            "tbody",
            {},
            ...entries.map((entry) =>
              h(
                "tr",
                { class: entry.matchedOnBoard ? "on-board" : null },
                h("th", { scope: "row", text: entry.name }),
                h("td", { text: formatPercent(entry.winRate) }),
                h("td", {
                  class: entry.liftPp > 0 ? "pos" : "neg",
                  text: signedPoints(entry.liftPp),
                }),
                h("td", { text: String(entry.games) })
              )
            )
          )
        )
      : null;
  const sources = [];
  if (intel.duos.length > 0 || intel.counters.length > 0) {
    const { games, minGames } = meta.matchups ?? {};
    sources.push(
      `From ${games ? `${Number(games).toLocaleString("en")} ` : ""}pro games in 2025 and 2026; pairs with at least ${
        minGames ?? 20
      } games. Change is against the hero's usual win rate.`
    );
  }
  if (intel.lanes) sources.push("Lanes from MPL Indonesia S18 (MPLAnalisis, CC BY 4.0).");
  sources.push("None of this changes the win chance.");
  return foldEl(
    "pro",
    "Pro games",
    intel.games ? `${formatPercent(intel.winRate)} in ${intel.games.toLocaleString("en")}` : "Lanes only",
    table("Best with", intel.duos),
    table("Hardest against", intel.counters),
    intel.lanes
      ? h("p", {
          text: `Lanes: ${intel.lanes.lanes
            .map((entry) => `${laneLabel(entry.lane)} ${Math.round(entry.share * 100)}%`)
            .join(", ")} of ${intel.lanes.games} games.${intel.lanes.isFlex ? " Often flexed between lanes." : ""}`,
        })
      : null,
    noteEl(sources.join(" "))
  );
}

function svgEl(tag, attributes, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}

/** A line of weekly win rates. Only the ends carry a number; the table below it has them all. */
function trendChart(points) {
  const width = 300;
  const height = 120;
  const [left, right, top, bottom] = [30, 34, 22, 40];
  const days = points.map(({ date }) => Date.parse(date));
  const wins = points.map(({ win }) => win);
  const middle = (Math.min(...wins) + Math.max(...wins)) / 2;
  // At least 4 points high, so an ordinary week does not look like a cliff.
  const reach = Math.max(2, (Math.max(...wins) - Math.min(...wins)) / 2);
  const x = (day) => left + ((day - days[0]) / (days[days.length - 1] - days[0])) * (width - left - right);
  const y = (win) => top + ((middle + reach - win) / (2 * reach)) * (height - top - bottom);
  const text = (content, attributes) => {
    const node = svgEl("text", attributes);
    node.textContent = content;
    return node;
  };
  const chart = svgEl("svg", {
    class: "trend-chart",
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `Win rate by week: ${points.map(({ date, win }) => `${shortDay(date)} ${win.toFixed(1)}%`).join(", ")}`,
  });
  if (Math.abs(50 - middle) < reach) {
    chart.append(
      svgEl("line", { class: "trend-even", x1: left, x2: width - right, y1: y(50), y2: y(50) }),
      text("50%", { class: "trend-axis", x: width - right + 6, y: y(50) + 4 })
    );
  }
  chart.append(
    svgEl("polyline", { class: "trend-line", points: points.map(({ win }, idx) => `${x(days[idx])},${y(win)}`).join(" ") })
  );
  points.forEach(({ date, win }, idx) => {
    const cx = x(days[idx]);
    const title = svgEl("title", {});
    title.textContent = `${shortDay(date)}: ${win.toFixed(1)}%`;
    chart.append(
      svgEl(
        "g",
        {},
        title,
        svgEl("circle", { class: "trend-hit", cx, cy: y(win), r: 14 }),
        svgEl("circle", { class: "trend-dot", cx, cy: y(win), r: 5 })
      )
    );
    if (idx > 0 && idx < points.length - 1) return;
    // Above the dot, or below it where the line comes from above.
    const next = points[idx === 0 ? 1 : idx - 1].win;
    chart.append(
      text(`${win.toFixed(1)}%`, { class: "trend-value", x: cx, y: next > win ? y(win) + 19 : y(win) - 10 }),
      text(shortDay(date), { class: "trend-axis trend-date", x: cx, y: height - 1 })
    );
  });
  return chart;
}

function trendFold(hero, tier) {
  const points = weeklyTrend(app.bundle, hero, tier);
  if (!points) return null;
  const first = points[0].win;
  const last = points[points.length - 1].win;
  return foldEl(
    "trend",
    "Win rate by week",
    `${signedPoints(last - first)} since ${shortDay(points[0].date)}`,
    trendChart(points),
    plainTable(["7 days to", "Wins"], points.map(({ date, win }) => [shortDay(date), `${win.toFixed(1)}%`]).reverse()),
    noteEl(`${rankTierLabel(tier)} games.`)
  );
}

function rankFold(hero) {
  const active = activeLensKey() === "pro" ? DEFAULT_RANK_TIER : activeRankTier();
  const change = (value) => (value === null ? "\u2014" : signedPoints(value));
  return foldEl(
    "rank",
    "By rank",
    `${formatPercent(heroRankStats(hero, active).winRate)} in ${rankTierLabel(active)}`,
    h(
      "table",
      { class: "detail-table" },
      h(
        "thead",
        {},
        h("tr", {}, ...["Rank", "Wins", "Change", "Banned", "Change"].map((text) => h("th", { scope: "col", text })))
      ),
      h(
        "tbody",
        {},
        ...(app.bundle?.meta?.rankMeta?.tiers ?? RANK_TIERS).map((tier) => {
          const stats = heroRankStats(hero, tier);
          const trend = heroMomentum(hero, tier);
          return h(
            "tr",
            { class: tier === active ? "on-board" : null },
            h("th", { scope: "row", text: rankTierLabel(tier) }),
            h("td", { text: formatPercent(stats.winRate) }),
            h("td", { text: change(trend.wrDeltaPp) }),
            h("td", { text: formatPercent(stats.banRate) }),
            h("td", { text: change(trend.banDeltaPp) })
          );
        })
      )
    ),
    noteEl(`Change in points ${momentumBasisLabel()}.`)
  );
}

const THREAT_LABELS = {
  marksman: "marksman",
  twoMarksmen: "two marksmen",
  magic: "magic damage",
  sustain: "healing",
};
const THREAT_FACING = {
  marksman: "a marksman",
  twoMarksmen: "two marksmen",
  magic: "a magic-heavy team",
};
const ROLE_PLURAL_LOWER = {
  tank: "tanks",
  fighter: "fighters",
  support: "supports",
  marksman: "marksmen",
  mage: "mages",
  assassin: "assassins",
};

/**
 * Counter-build swaps for a hero on our team (locked) or a pick recommendation.
 * Enemy heroes and bundles without item data get nothing.
 */
function counterBuildFor(heroId, lane) {
  const draft = app.draft;
  const id = Number(heroId);
  const enemyIds = [...Object.values(draft.enemyPicks ?? {}), ...(draft.enemyFlex ?? [])].map(Number);
  if (enemyIds.includes(id)) return null;
  const ourLane = Object.keys(draft.ourPicks ?? {}).find((key) => Number(draft.ourPicks[key]) === id);
  const placed = ourLane ? { draft, lane: ourLane } : placeCandidate(app.bundle, draft, id, lane);
  if (!placed) return null;
  const result = teamSwaps(app.bundle, placed.draft);
  if (!result.available || result.profile.heroIds.length === 0) return null;
  const entry = result.byLane[placed.lane];
  // No item data for this hero: show nothing rather than "no swap needed".
  return entry?.advice ? { result, entry } : null;
}

function counterLines({ result, entry }, viewingAltBuild) {
  const bundle = app.bundle;
  const itemName = (id) => bundle.items?.[String(id)]?.name ?? `Item ${id}`;
  const lines = [];
  for (const swap of entry.swaps) {
    const percent = (share) => `${Math.round(share * 100)}%`;
    let evidence = "";
    if (swap.threat !== "sustain") {
      const role = ROLE_PLURAL_LOWER[swap.evidence.role] ?? `${swap.evidence.role}s`;
      evidence = `Pro ${role} facing ${THREAT_FACING[swap.threat]} build it in ${percent(
        swap.evidence.with
      )} of games, against ${percent(swap.evidence.without)} without.`;
    } else if (Number.isFinite(swap.evidence?.teamShare)) {
      evidence = `${percent(swap.evidence.teamShare)} of pro teams carry an anti-heal item.`;
    }
    lines.push(
      h(
        "div",
        { class: "build-swap" },
        h(
          "p",
          {},
          "Swap ",
          h("strong", { text: itemName(swap.out) }),
          " for ",
          h("strong", { text: itemName(swap.in) }),
          ` against ${swap.because.map(heroName).join(", ")} (${THREAT_LABELS[swap.threat]}).`
        ),
        evidence ? noteEl(evidence) : null
      )
    );
  }

  const notes = entry.notes.map((note) =>
    note.kind === "alreadyInBuild"
      ? `${itemName(note.itemId)} already covers their ${THREAT_LABELS[note.threat]}.`
      : `No slot is free to counter their ${THREAT_LABELS[note.threat]}.`
  );
  const { antiHeal } = result;
  if (antiHeal.status === "covered") {
    notes.push(
      `Anti-heal is covered by ${itemName(antiHeal.itemId)}${
        antiHeal.heroId === entry.heroId ? "" : ` on ${heroName(antiHeal.heroId)}`
      }.`
    );
  } else if (antiHeal.status === "assigned" && antiHeal.heroId !== entry.heroId) {
    notes.push(`${heroName(antiHeal.heroId)} takes anti-heal.`);
  } else if (antiHeal.status === "none") {
    notes.push("Nobody on your team usually builds anti-heal.");
  }
  // "No swaps needed" only when nothing was left uncovered (a full build is not "no need").
  if (entry.swaps.length === 0 && !entry.notes.some((note) => note.kind === "noSlot")) {
    notes.unshift("No swaps needed against their picks so far.");
  }
  if (entry.swaps.length > 0) {
    const games = Number(bundle.counterEvidence?.games) || 0;
    const { from, to } = bundle.counterEvidence?.dateRange ?? {};
    const month = (date) =>
      new Date(date).toLocaleDateString("en", { month: "short", year: "numeric", timeZone: "UTC" });
    notes.push(
      `${viewingAltBuild ? "Swaps are for Build 1. " : ""}Based on player guides and ${games} pro games${
        from && to ? `, ${month(from)} to ${month(to)}` : ""
      }.`
    );
  }
  lines.push(h("div", { class: "build-swap-notes" }, ...notes.map(noteEl)));
  return lines;
}

/** Label and value pairs, such as "Pro games: 11,296". */
function factList(facts) {
  return h(
    "dl",
    { class: "build-lines" },
    ...facts.map(([label, value]) => h("div", {}, h("dt", { text: label }), h("dd", { text: value })))
  );
}

/** A small table: the first column holds the labels, the others hold numbers. */
function plainTable(head, rows) {
  return h(
    "table",
    { class: "detail-table" },
    h("thead", {}, h("tr", {}, ...head.map((text) => h("th", { scope: "col", text })))),
    h(
      "tbody",
      {},
      ...rows.map(([label, ...cells]) =>
        h("tr", {}, h("th", { scope: "row", text: label }), ...cells.map((text) => h("td", { text })))
      )
    )
  );
}

function howBlock({ text, list, facts, table }) {
  if (list) return h("ul", { class: "plain-list" }, ...list.map((item) => h("li", { text: item })));
  if (facts) return factList(facts);
  if (table) return plainTable(table.head, table.rows);
  return h("p", { text });
}

function renderHowBody() {
  const meta = app.bundle.meta ?? {};
  const { intro, details } = howItWorks(app.bundle);
  const credits = [
    meta.attribution ?? "Data from Rone Arena API (https://arena.rone.dev). Game data \u00a9 Moonton.",
    meta.proData?.attribution ?? PRO_ATTRIBUTION,
    PRO_MIRROR_CREDIT,
    meta.proIntel?.laneSplits ? MPL_ID_S18_ATTRIBUTION : "",
    "Not affiliated with Moonton. The sounds are made for this app and are not Moonton audio.",
  ];
  $("how-body").replaceChildren(
    ...intro.flatMap(({ title, text }) => [h("h3", { text: title }), h("p", { text })]),
    h(
      "div",
      { class: "how-details" },
      ...details.map(({ key, title, figure, blocks }) => foldEl(key, title, figure, ...blocks.map(howBlock)))
    ),
    ...credits.filter(Boolean).map((text) => h("p", { class: "credits", text }))
  );
}

/* Modals */

function syncModalClass() {
  const open = anyModalOpen();
  document.body.classList.toggle("modal-open", open);
  // Keeps Tab inside the dialog.
  document.querySelector(".app-shell").inert = open;
}

function showDialog(name, focus = ".icon-btn") {
  const dialog = $(`${name}-modal`);
  dialog.classList.remove("hidden");
  syncModalClass();
  dialog.querySelector(".modal-card").lastElementChild.scrollTop = 0;
  dialog.querySelector(focus).focus();
}

/** Call after the dialog is marked as closed. Puts the focus back where it was. */
function hideDialog(name) {
  $(`${name}-modal`).classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (!target || !document.contains(target)) return;
  // A menu entry is hidden again by now, so go back to the Menu button.
  (target.getClientRects().length > 0 ? target : $("menu-btn")).focus();
}

function pickerContext() {
  const { purpose, side, lane, anyLane } = app.picker;
  const ours = side === "our";
  if (purpose === "ban") {
    const theirBans = app.draft[ours ? "enemyBans" : "ourBans"].length;
    return {
      title: ours ? "Ban for your team" : "Ban for their team",
      context: theirBans > 0 ? "Banning a hero the other team already banned wastes the ban." : "",
    };
  }
  if (purpose === "flex") {
    return {
      title: "Their pick, lane not known yet",
      context: "The app works out the most likely lane until you set it.",
    };
  }
  return {
    title: `${laneLabel(lane)} for ${ours ? "your" : "their"} team`,
    context: anyLane ? `Heroes usually played in ${laneLabel(lane)} come first.` : "",
  };
}

function renderPickerGrid() {
  const grid = $("picker-grid");
  const blocked = pickerBlockedSet();
  const query = app.picker.search.trim().toLowerCase();
  const lane = app.picker.lane;
  const poolOnly = Boolean(app.picker.poolOnly);
  const laneFiltered = app.picker.purpose === "pick" && Boolean(lane);
  const anyLane = laneFiltered && Boolean(app.picker.anyLane);
  const isOffLane = (hero) => laneFiltered && !hero.lanes.includes(lane);
  const enemyFlex = app.draft.enemyFlex ?? [];
  const enemySlotBlockedByFlex =
    app.picker.purpose === "pick" &&
    app.picker.side === "enemy" &&
    lane &&
    enemyFlex.length > 0 &&
    !canAssignFlex(app.bundle, { ...app.draft.enemyPicks, [lane]: -1 }, enemyFlex);
  const available = enemySlotBlockedByFlex
    ? []
    : orderPickerHeroes(
        app.bundle.heroes.filter((hero) => {
          if (blocked.has(Number(hero.id))) return false;
          if (poolOnly && poolTier(app.pool, hero.id) === null) return false;
          if (!anyLane && isOffLane(hero)) return false;
          if (
            app.picker.purpose === "flex" &&
            !canAssignFlex(app.bundle, app.draft.enemyPicks, [...enemyFlex, hero.id])
          ) {
            return false;
          }
          return true;
        }),
        // Fuzzy name/nickname match first, then heroes usually played in this lane, then A-Z.
        query,
        isOffLane
      );

  $("picker-count").textContent = `${available.length} hero${available.length === 1 ? "" : "es"}`;
  if (available.length === 0) {
    let text = "No hero matches your search.";
    if (enemySlotBlockedByFlex) {
      text = "One of their flex picks needs this lane. Set or remove the flex pick first.";
    } else if (poolOnly) {
      text = "No hero from your pool fits here. Turn off My pool only to see the rest.";
    } else if (laneFiltered && !anyLane) {
      text = `No match among heroes usually played in ${laneLabel(lane)}. Turn on Off-lane heroes to search them all.`;
    }
    grid.replaceChildren(h("p", { class: "placeholder hero-grid-empty", text }));
    return;
  }
  const options = available.map((hero) => {
    const tier = poolTier(app.pool, hero.id);
    const offLane = isOffLane(hero);
    const lanes = hero.lanes.map(laneLabel).join(", ");
    return h(
      "button",
      {
        type: "button",
        class: offLane ? "hero-option off-lane" : "hero-option",
        title: `${hero.name}: ${hero.roles.map(roleLabel).join(", ")}. ${lanes}`,
        dataset: { action: "choose-hero", heroId: String(hero.id) },
        "aria-label": `Choose ${hero.name}${
          app.picker.purpose === "pick" && lane ? ` for ${laneLabel(lane)}` : ""
        }${offLane ? ` (off-lane, usually ${lanes})` : ""}${tier ? `, ${capitalize(tier)} in your pool` : ""}`,
      },
      portraitEl(hero),
      h("span", { class: "hero-option-name", text: hero.name }),
      tier ? h("span", { class: `hero-option-note ${tier}`, text: capitalize(tier) }) : null,
      offLane ? h("span", { class: "hero-option-note", text: lanes }) : null
    );
  });
  grid.replaceChildren(...options);
  grid.scrollTop = 0;
}

function renderPicker() {
  if (!app.picker.open) return;
  const copy = pickerContext();
  $("picker-title").textContent = copy.title;
  $("picker-context").textContent = copy.context;
  const anyLaneField = $("picker-any-lane-field");
  if (anyLaneField) anyLaneField.hidden = !(app.picker.purpose === "pick" && app.picker.lane);
  renderPickerGrid();
}

function openPicker(purpose, side, lane = null) {
  app.lastFocus = document.activeElement;
  app.picker = { open: true, purpose, side, lane, search: "", poolOnly: false, anyLane: false };
  $("picker-search").value = "";
  const poolToggle = $("picker-pool-only");
  if (poolToggle) poolToggle.checked = false;
  const anyLaneToggle = $("picker-any-lane");
  if (anyLaneToggle) anyLaneToggle.checked = false;
  renderPicker();
  // On a touch screen the keyboard would cover half the heroes, so wait for a tap.
  const typing = window.matchMedia("(pointer: fine)").matches;
  showDialog("picker", typing ? "#picker-search" : "#picker-title");
}

function closePicker() {
  if (!app.picker.open) return;
  app.picker = { ...app.picker, open: false, search: "", poolOnly: false, anyLane: false };
  hideDialog("picker");
}

const META_SORT_LABELS = {
  presence: "Picked or banned",
  winRate: "Win rate",
  pickRate: "Picked",
  banRate: "Banned",
  wrDeltaPp: "Win rate change",
  banDeltaPp: "Ban rate change",
  proWinRate: "Pro win rate",
  proPickRate: "Pro picked",
  proBanRate: "Pro banned",
  proPresence: "Pro picked or banned",
  ccSkills: "CC skills",
  hardCcSkills: "Hard CC skills",
  earlyShapePp: "Early game",
  lateShapePp: "Late game",
};

function metaTier() {
  return hasRankMeta() ? app.meta.rankTier ?? activeRankTier() : DEFAULT_RANK_TIER;
}

/** Sorts by a column, turning the order around when it is already sorted by it. */
function sortMeta(sortKey) {
  const again = app.meta.sortKey === sortKey;
  const sortDir = again && app.meta.sortDir === "desc" ? "asc" : "desc";
  app.meta = { ...app.meta, sortKey, sortDir, group: groupForSort(sortKey) };
  syncMetaControls();
  renderMetaResults();
}

/** Brings the controls in line after a change made elsewhere, without losing the focus. */
function syncMetaControls() {
  $("meta-sort").value = app.meta.sortKey;
  const descending = app.meta.sortDir !== "asc";
  $("meta-dir").textContent = descending ? "High to low" : "Low to high";
  $("meta-results").dataset.group = app.meta.group;
  document.querySelectorAll(".meta-groups .switcher-btn").forEach((button, idx) => {
    const active = META_GROUPS[idx].key === app.meta.group;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function renderMetaBody() {
  const bundle = app.bundle;
  const select = (id, label, options, value) => {
    const node = h("select", { id, "aria-label": label }, ...options.map(([key, text]) => h("option", { value: key, text })));
    node.value = value;
    return node;
  };
  const search = h("input", {
    id: "meta-search",
    type: "search",
    placeholder: "Search by name or nickname",
    autocomplete: "off",
    "aria-label": "Search heroes",
  });
  search.value = app.meta.search;
  const tiers = bundle.meta?.rankMeta?.tiers ?? RANK_TIERS;

  $("meta-body").replaceChildren(
    h(
      "div",
      { class: "meta-controls" },
      search,
      hasRankMeta() ? select("meta-rank", "Rank", tiers.map((tier) => [tier, rankTierLabel(tier)]), metaTier()) : null,
      select("meta-lane", "Lane", [["all", "All lanes"], ...bundle.lanes.map((lane) => [lane, laneLabel(lane)])], app.meta.lane),
      select("meta-role", "Role", [["all", "All roles"], ...(bundle.roles ?? []).map((role) => [role, roleLabel(role)])], app.meta.role),
      h(
        "div",
        { class: "meta-sort" },
        h("label", { for: "meta-sort", text: "Sort by" }),
        select("meta-sort", "Sort by", META_SORT_KEYS.map((key) => [key, META_SORT_LABELS[key] ?? key]), app.meta.sortKey),
        h("button", {
          id: "meta-dir",
          type: "button",
          class: "btn",
          dataset: { action: "meta-toggle-dir" },
        })
      )
    ),
    h("div", { class: "meta-groups" }, switcher("Columns", "meta-group", META_GROUPS.map(({ label }) => label), 0)),
    h("div", { id: "meta-results" })
  );
  syncMetaControls();
  renderMetaResults();
}

/** Who to ban, pick and practise, from the rates of the chosen rank, lane and role. */
function standoutsFold(tier) {
  if (!hasRankMeta() || app.meta.search.trim()) return null;
  const found = standouts(app.bundle, { rankTier: tier, lane: app.meta.lane, role: app.meta.role, pool: app.pool });
  const rank = rankTierLabel(tier);
  const list = (items) =>
    h(
      "ul",
      { class: "standout-list" },
      ...items.map(({ hero, text }) =>
        h(
          "li",
          {},
          h(
            "button",
            { type: "button", class: "standout", dataset: { action: "standout-hero", heroId: String(hero.id) } },
            portraitEl(hero, "small"),
            h("span", {}, h("strong", { text: hero.name }), h("span", { class: "standout-why", text }))
          )
        )
      )
    );
  const card = (title, ...content) => h("section", { class: "standout-group" }, h("h3", { text: title }), ...content);
  const group = (title, { items, total }, none) =>
    card(
      title,
      items.length > 0 ? list(items) : h("p", { class: "muted", text: none }),
      total > items.length ? h("p", { class: "muted", text: `And ${total - items.length} more.` }) : null
    );
  const trendsNone = (word) =>
    found.hasTrends ? `No hero kept ${word} over the last three weeks.` : "This needs three weeks of data.";

  const { size, changed, learn } = found.pool;
  const mine =
    size === 0
      ? [h("p", { class: "muted", text: "Set your heroes in the My pool column below to see what changed for them." })]
      : [
          changed.length > 0 ? list(changed) : h("p", { class: "muted", text: "Nothing big changed for your heroes." }),
          learn.length > 0 ? h("h4", { text: "Worth learning for your lanes" }) : null,
          learn.length > 0 ? list(learn) : null,
        ];
  const [overbanned] = found.skipBans.items;
  const [strong] = found.open.items;
  const lead = overbanned ? `${overbanned.hero.name}, banned but losing` : strong ? `${strong.hero.name}, strong and open` : rank;
  return foldEl(
    "meta-standouts",
    "What stands out",
    lead,
    h(
      "div",
      { class: "standout-groups" },
      card("Your pool", ...mine),
      group("Bans you may not need", found.skipBans, "No hero is banned often while losing."),
      group("Strong and usually open", found.open, "No strong hero is usually open here."),
      group("Rising", found.rising, trendsNone("rising")),
      group("Falling", found.falling, trendsNone("falling")),
      group(`Better or worse in ${rank}`, found.rank, `No hero is 3 points better or worse in ${rank} than in the other ranks.`)
    ),
    h("p", {
      class: "muted",
      text: `${rank}, ${coverageLabel(app.bundle, "ranked")}. Rare heroes with a high win rate are often played by specialists, so expect less when you are new to them. This does not change the win chance or the suggestions.`,
    })
  );
}

/** Opens a hero from What stands out, with its weekly line first. */
function openStandout(heroId) {
  const mode = app.recs.mode === "ban" ? "ban" : "pick";
  app.trendLead = { heroId, tier: metaTier() };
  app.detailOpen.add("trend");
  closeMeta();
  app.draft = selectCandidate(app.draft, {
    heroId,
    lane: mode === "pick" ? bestLaneForHero(app.bundle, heroId, { rankTier: activeRankTier() }) : null,
    tab: mode,
  });
  renderRecommendations();
  renderDetail();
  $("detail-panel").scrollTop = 0;
  showDetail();
  document.querySelector(".detail-name")?.focus({ preventScroll: true });
}

/** Who moved most this week, closed so the table starts high on the screen. */
function metaMoversFold(tier) {
  if (!hasRankMeta()) return null;
  const { risingWr, fallingWr, risingBan } = metaMovers(app.bundle, tier, 3);
  const names = (list, key) => list.map((item) => `${item.hero.name} ${signedPoints(item[key])}`).join(", ");
  const lines = [
    ["Winning more", names(risingWr, "wrDeltaPp")],
    ["Winning less", names(fallingWr, "wrDeltaPp")],
    ["Banned more", names(risingBan.slice(0, 2), "banDeltaPp")],
  ].filter(([, text]) => text);
  if (lines.length === 0) return null;
  const lead = [names(risingWr.slice(0, 1), "wrDeltaPp"), names(fallingWr.slice(0, 1), "wrDeltaPp")];
  return foldEl(
    "meta-movers",
    "Biggest changes",
    lead.filter(Boolean).join(", "),
    factList(lines),
    h("p", {
      class: "muted",
      text: `${rankTierLabel(tier)}, ${coverageLabel(app.bundle, "ranked")}. Change in points ${momentumBasisLabel()}.`,
    })
  );
}

/** Who the last patches changed, with a link to the notes of each. */
function metaPatchesFold() {
  const patches = recentPatches(app.bundle);
  if (patches.length === 0) return null;
  return foldEl(
    "meta-patches",
    "Buffs and nerfs",
    `${patches[0].version}, ${shortDay(patches[0].date)}`,
    ...patches.flatMap((patch) => [
      h(
        "p",
        { class: "patch-head" },
        h("strong", { text: `${patch.version}, ${shortDay(patch.date)}` }),
        " ",
        h("a", { href: patch.url, target: "_blank", rel: "noopener noreferrer", text: `Notes for ${patch.version}` })
      ),
      factList(patchLines(patch, heroName)),
    ]),
    h("p", { class: "muted", text: "Each link opens the source. Wiki notes come through MLBBDex and are CC BY-SA. A small update can take a week to appear here." })
  );
}

/** The value of one column, with the weekly change or the number of games under it. */
function metaCell(hero, row, group, column) {
  const value = row[column.key];
  const missing = value === null || value === undefined || !Number.isFinite(Number(value));
  let text = "\u2014";
  let note = null;
  if (group === "style") {
    if (!missing) text = column.key.endsWith("Skills") ? String(value) : signedPoints(value);
  } else if (!missing) {
    text = formatPercent(value);
  }
  const change = column.change ? row[column.change] : null;
  if (change !== null && change !== undefined) {
    const direction = column.key === "winRate" && Math.abs(change) >= 0.05 ? (change > 0 ? " delta-pos" : " delta-neg") : "";
    note = h("span", { class: `meta-change${direction}`, text: signedPoints(change) });
  } else if (column.key === "proWinRate" && !missing) {
    const games = Number(hero.pro?.picks) || 0;
    note = h("span", { class: "meta-change", text: `${games} game${games === 1 ? "" : "s"}` });
  }
  return h("td", { class: `num in-${group}` }, text, note);
}

function metaPoolSelect(hero) {
  const tier = poolTier(app.pool, hero.id) ?? "";
  const select = h(
    "select",
    { class: `meta-pool ${tier}`, "data-pool-hero": hero.id, "aria-label": `${hero.name} in my pool` },
    ...["", "main", "comfort", "learning"].map((value) =>
      h("option", { value, text: value ? capitalize(value) : "None" })
    )
  );
  select.value = tier;
  return select;
}

function metaNotesFold(tierName) {
  const meta = app.bundle.meta ?? {};
  const pro = meta.proData ?? {};
  const snapshot = (hasRankMeta() && meta.rankMeta?.snapshotDate) || meta.snapshotDate || "\u2014";
  const bonus = (tier) => `${capitalize(tier)} ${POOL_BONUS_PP[activeLensKey()][tier].toFixed(1)}`;
  return foldEl(
    "meta-notes",
    "About these numbers",
    coverageLabel(app.bundle, "ranked"),
    h(
      "ul",
      { class: "plain-list" },
      ...[
        `Ranked: ${tierName} rates over 7 days from Rone Arena, ${snapshot}. The small number is the change in points.`,
        `Pro games: ${pro.csvGames ? `${pro.csvGames.toLocaleString("en-US")} ` : ""}MPL games from seasons 16 to 18.`,
        "CC skills can slow or stop a hero. Hard CC stops them completely, for example a stun, knock-up or freeze. Both are counted from the skill descriptions.",
        "Early and Late: win rate in games of 10 to 14 minutes and of 18 minutes or more, in points against the hero's average.",
        `My pool moves heroes up your list of picks, by these points: ${bonus("main")}, ${bonus("comfort")}, ${bonus("learning")}. The win chance stays the same.`,
      ].map((text) => h("li", { text }))
    )
  );
}

function renderMetaResults() {
  const container = $("meta-results");
  if (!container) return;
  const bundle = app.bundle;
  const viewTier = metaTier();
  const tierName = rankTierLabel(viewTier);
  const rows = new Map(metaRows(bundle, { rankTier: viewTier }).map((row) => [Number(row.hero.id), row]));
  const { search, lane, role, sortKey, sortDir } = app.meta;
  const heroes = filterAndSortMetaHeroes(bundle, { search, lane, role, rankTier: viewTier, sortKey, sortDir });

  const sortHead = (group, column, idx) => {
    const sorted = column.key === sortKey;
    return h(
      "th",
      {
        class: `num in-${group}${idx === 0 ? " group-start" : ""}`,
        scope: "col",
        "aria-sort": sorted ? (sortDir === "asc" ? "ascending" : "descending") : null,
      },
      h("button", {
        type: "button",
        class: sorted ? `sort-btn ${sortDir}` : "sort-btn",
        dataset: { action: "meta-sort", key: column.key },
        text: column.label,
      })
    );
  };
  const table = h(
    "table",
    { class: "meta-table" },
    h(
      "thead",
      {},
      h(
        "tr",
        { class: "meta-group-row" },
        h("td"),
        ...META_GROUPS.map((group) =>
          h("th", {
            class: `in-${group.key}`,
            colspan: group.columns.length,
            scope: "colgroup",
            text: group.key === "ranked" ? `Ranked, ${tierName}` : group.label,
          })
        ),
        h("td")
      ),
      h(
        "tr",
        {},
        h("th", { scope: "col", text: `${heroes.length} hero${heroes.length === 1 ? "" : "es"}` }),
        ...META_GROUPS.flatMap((group) => group.columns.map((column, idx) => sortHead(group.key, column, idx))),
        h("th", { class: "num", scope: "col", text: "My pool" })
      )
    ),
    h(
      "tbody",
      {},
      ...heroes.map((hero) =>
        h(
          "tr",
          {},
          h(
            "th",
            { scope: "row" },
            h(
              "span",
              { class: "meta-hero" },
              portraitEl(hero, "small"),
              h(
                "span",
                {},
                h("span", { class: "meta-hero-name", text: hero.name }),
                h("span", { class: "meta-hero-lanes", text: (hero.lanes ?? []).map(laneLabel).join(", ") }),
                h("span", { class: "meta-hero-roles", text: (hero.roles ?? []).map(roleLabel).join(", ") })
              )
            )
          ),
          ...META_GROUPS.flatMap((group) =>
            group.columns.map((column) => metaCell(hero, rows.get(Number(hero.id)) ?? {}, group.key, column))
          ),
          h("td", { class: "num" }, metaPoolSelect(hero))
        )
      )
    )
  );

  container.replaceChildren(
    ...[
      standoutsFold(viewTier),
      metaMoversFold(viewTier),
      metaPatchesFold(),
      heroes.length > 0 ? table : h("p", { class: "placeholder", text: "No hero matches these filters." }),
      metaNotesFold(tierName),
      h("p", { class: "credits", text: `${bundle.meta?.proData?.attribution ?? PRO_ATTRIBUTION} ${PRO_MIRROR_CREDIT}` }),
    ].filter(Boolean)
  );
}

function openMeta() {
  app.lastFocus = document.activeElement;
  app.metaOpen = true;
  app.meta = { ...app.meta, rankTier: activeRankTier() };
  // Open on a laptop. On a small screen it would push the table a long way down.
  if (!app.standoutsSeen && !window.matchMedia("(max-width: 960px)").matches) app.detailOpen.add("meta-standouts");
  app.standoutsSeen = true;
  renderMetaBody();
  showDialog("meta");
}

function closeMeta() {
  if (!app.metaOpen) return;
  app.metaOpen = false;
  hideDialog("meta");
}

function openHow() {
  app.lastFocus = document.activeElement;
  app.howOpen = true;
  renderHowBody();
  showDialog("how");
}

function closeHow() {
  if (!app.howOpen) return;
  app.howOpen = false;
  hideDialog("how");
}

/* Updates */

const UPDATE_POLL_MS = 5 * 60 * 1000;

function openUpdates() {
  app.lastFocus = document.activeElement;
  app.updates.open = true;
  app.updates.message = "";
  renderUpdatesBody();
  showDialog("updates");
}

function closeUpdates() {
  if (!app.updates.open) return;
  app.updates.open = false;
  hideDialog("updates");
}

function pendingReload() {
  return reloadAction({
    loaded: app.updates.loaded,
    current: app.updates.commit,
    boardEmpty: !boardHasContent(),
    dialogOpen: anyModalOpen() || app.command.open,
  });
}

function boardHasContent() {
  const { ourPicks, enemyPicks, ourBans, enemyBans, enemyFlex } = app.draft;
  const picked = [...Object.values(ourPicks), ...Object.values(enemyPicks)].some((id) => id !== null && id !== undefined);
  return picked || ourBans.length + enemyBans.length + (enemyFlex ?? []).length > 0;
}

function renderUpdatesButton() {
  const button = $("updates-btn");
  const { status } = app.updates;
  button.classList.toggle("hidden", !status);
  if (!status) return;
  const reload = pendingReload() !== null;
  const news = reload || status.available;
  // A dot instead of a longer label keeps the header on one line.
  const label = reload ? "Reload to finish updating" : status.available ? "Updates: a new version is ready" : "Updates";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.classList.toggle("has-news", news);
  const menu = $("menu-btn");
  menu.classList.toggle("has-news", news);
  if (news) menu.setAttribute("aria-label", `Menu. ${label}`);
  else menu.removeAttribute("aria-label");
}

function renderUpdatesBody() {
  const { status, password, working, message } = app.updates;
  const locked = Boolean(working) || !status.passwordSet || !status.tokenSet;
  const button = (action, text, { primary = false, disabled = locked } = {}) =>
    h("button", {
      class: `btn ${primary ? "btn-primary" : ""}`,
      type: "button",
      "data-action": action,
      disabled,
      text,
    });
  const news = status.available ? changesSince(status.latest?.changes, status.current?.commit) : [];
  const checked = status.checkedAt ? `. Checked ${formatResultDate(status.checkedAt)}` : "";
  const nodes = [
    h("p", { class: "dialog-lead updates-state", role: "status", text: working || message || describeUpdate(status) }),
    h("p", { class: "muted", text: `Running: ${releaseName(status.current)}${checked}` }),
  ];
  if (news.length > 0) {
    nodes.push(h("h3", { text: "What's new" }), h("ul", { class: "plain-list" }, ...news.map((text) => h("li", { text }))));
  }
  if (!status.passwordSet) {
    nodes.push(h("p", { class: "dialog-warning", text: "Set UPDATE_PASSWORD on the server to use these controls." }));
  } else {
    const input = h("input", {
      id: "update-password",
      type: "password",
      autocomplete: "current-password",
    });
    input.value = password;
    nodes.push(h("label", { class: "updates-password" }, h("span", { text: "Update password" }), input));
  }
  const auto = h("input", { id: "update-auto", type: "checkbox", disabled: locked });
  auto.checked = status.auto;
  const actions = h("div", { class: "dialog-actions" });
  if (pendingReload() !== null) actions.appendChild(button("reload-page", "Reload now", { primary: true, disabled: false }));
  if (status.available && !status.needsPull) {
    actions.appendChild(button("install-update", "Update now", { primary: true }));
  }
  actions.appendChild(button("check-update", "Check now"));
  if (status.previous) {
    actions.appendChild(button("rollback-update", `Go back to ${releaseName(status.previous)}`));
  }
  nodes.push(
    actions,
    h("label", { class: "toggle-field" }, auto, h("span", { text: "Install new versions automatically" })),
    h("p", {
      class: "muted",
      text: "Updates do not change your draft, pool or games. An open draft is never reloaded without asking.",
    })
  );
  $("updates-body").replaceChildren(...nodes);
}

async function pollUpdates() {
  let status = null;
  let elsewhere = null;
  try {
    const response = await fetch("./api/update/status", { cache: "no-store" });
    if (response.ok) status = await response.json();
    // This address may not update the server, but the page can still follow its version.
    else if (response.status === 403) elsewhere = (await response.json()).commit;
  } catch {
    // Not running from the Docker image, or the server is briefly away.
  }
  if (!status && !elsewhere) return Boolean(app.updates.commit);
  app.updates.commit = elsewhere ?? status.current?.commit ?? "unknown";
  app.updates.loaded ??= app.updates.commit;
  app.updates.status = status;
  if (pendingReload() === "reload") {
    window.location.reload();
    return true;
  }
  renderUpdatesButton();
  return true;
}

async function startUpdates() {
  if (!(await pollUpdates())) return;
  renderHeader();
  window.setInterval(pollUpdates, UPDATE_POLL_MS);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pollUpdates();
  });
}

async function changeUpdates(action, working, body = {}) {
  app.updates.working = working;
  renderUpdatesBody();
  try {
    const response = await fetch(`./api/update/${action}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Update-Password": encodeURIComponent(app.updates.password),
      },
      body: JSON.stringify(body),
    });
    const reply = await response.json();
    if (!response.ok) throw new Error(reply.error);
    app.updates.status = reply;
    app.updates.commit = reply.current?.commit ?? "unknown";
    app.updates.message = "";
    // The user asked for this switch, and the draft is saved, so reload at once.
    if (action === "install" || action === "rollback") {
      window.location.reload();
      return;
    }
  } catch (error) {
    app.updates.message = error.message;
  }
  app.updates.working = "";
  renderUpdatesBody();
  renderUpdatesButton();
}

/* Quick entry */

function performUndo() {
  if (app.history.length === 0) return false;
  const snapshot = app.history.pop();
  app.draft = undoDraft(app.draft, snapshot, app.autoTab);
  syncSounds();
  persistDraft();
  render();
  app.sounds?.play("undo");
  return true;
}

function firstEnabledRow(rows, from = 0, step = 1) {
  for (let i = from; i >= 0 && i < rows.length; i += step) {
    if (!rows[i].disabled) return i;
  }
  return -1;
}

function setCommandStatus(text, isError = false) {
  app.command.status = text;
  app.command.statusError = isError;
}

function renderCommand() {
  const bar = $("command-bar");
  if (!bar) return;
  bar.classList.toggle("hidden", !app.command.open);
  if (!app.command.open || !app.bundle || !app.draft) return;
  const parsed = parseCommand(app.command.text);
  const rows = commandRows(app.bundle, app.draft, parsed);
  app.command.rows = rows;
  const current = app.command.highlight;
  if (current < 0 || current >= rows.length || rows[current]?.disabled) {
    app.command.highlight = firstEnabledRow(rows);
  }
  const list = $("command-results");
  if (parsed?.kind === "undo") {
    list.replaceChildren(
      h(
        "li",
        { class: "command-row highlight", role: "option", "aria-selected": "true" },
        h("span", { class: "command-row-name", text: "Undo" }),
        h("span", { class: "command-row-label", text: "Enter: undo the last change" })
      )
    );
  } else {
    list.replaceChildren(
      ...rows.map((row, index) => {
        const selected = index === app.command.highlight;
        return h(
          "li",
          {
            class: `command-row${selected ? " highlight" : ""}`,
            role: "option",
            "aria-selected": selected ? "true" : "false",
            "aria-disabled": row.disabled ? "true" : "false",
            dataset: row.disabled
              ? { heroId: String(row.hero.id) }
              : { action: "command-choose", heroId: String(row.hero.id) },
          },
          portraitEl(row.hero, "small"),
          h("span", { class: "command-row-name", text: row.hero.name }),
          h("span", { class: "command-row-label", text: row.disabled ?? row.label })
        );
      })
    );
  }
  const status = $("command-status");
  status.textContent = app.command.status;
  status.classList.toggle("error", app.command.statusError);
}

function openCommand(text = "") {
  app.command.open = true;
  app.command.text = text;
  app.command.highlight = 0;
  setCommandStatus("");
  renderCommand();
  const input = $("command-input");
  input.value = text;
  input.focus();
  input.setSelectionRange(text.length, text.length);
}

function closeCommand() {
  if (!app.command.open) return;
  app.command = { ...app.command, open: false, text: "", rows: [], highlight: 0 };
  setCommandStatus("");
  $("command-input").value = "";
  renderCommand();
  $("command-input").blur();
}

function commandConfirmation(parsed, hero, lane) {
  if (parsed.action === "ban") {
    return parsed.side === "enemy" ? `Enemy banned ${hero.name}` : `Banned ${hero.name}`;
  }
  if (parsed.action === "flex") return `${hero.name} → Enemy flex`;
  const where = laneLabel(lane);
  return parsed.side === "enemy" ? `Enemy ${hero.name} → ${where}` : `${hero.name} → ${where}`;
}

function commitCommand() {
  const parsed = parseCommand(app.command.text);
  if (!parsed) return;
  const input = $("command-input");
  if (parsed.kind === "undo") {
    const undone = performUndo();
    setCommandStatus(undone ? "Undone." : "Nothing to undo.", !undone);
    app.command.text = "";
    input.value = "";
    renderCommand();
    input.focus();
    return;
  }
  const row = app.command.rows[app.command.highlight];
  if (!row || row.disabled) return;
  try {
    const before = app.draft;
    const heroId = Number(row.hero.id);
    const { next, lane, cueAction } = applyCommand(app.bundle, before, parsed, heroId);
    const cue = soundForAction(before, cueAction, { side: parsed.side, heroId, lane });
    setCommandStatus(commandConfirmation(parsed, row.hero, lane));
    app.command.text = "";
    app.command.highlight = 0;
    input.value = "";
    commit(next, { pushHistory: true, allowAutoTab: true });
    if (cue) app.sounds?.play(cue);
  } catch (error) {
    setCommandStatus(error instanceof Error ? error.message : String(error), true);
  }
  renderCommand();
  input.focus();
}

function moveCommandHighlight(step) {
  const rows = app.command.rows;
  if (rows.length === 0) return;
  const start = app.command.highlight < 0 ? (step > 0 ? 0 : rows.length - 1) : app.command.highlight + step;
  const next = firstEnabledRow(rows, start, step);
  if (next >= 0) {
    app.command.highlight = next;
    renderCommand();
  }
}

function handleCommandKeydown(event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    moveCommandHighlight(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    commitCommand();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeCommand();
  }
}

/* Share links */

function shareLink() {
  const text = encodeBoard(app.draft, app.bundle);
  return `${window.location.origin}${window.location.pathname}#d=${encodeURIComponent(text)}`;
}

function showShareFallback(link) {
  const box = $("share-fallback");
  const input = $("share-fallback-input");
  input.value = link;
  box.classList.remove("hidden");
  input.focus();
  input.select();
}

function hideShareFallback() {
  $("share-fallback").classList.add("hidden");
}

async function copyShareLink() {
  const link = shareLink();
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
    await navigator.clipboard.writeText(link);
    hideShareFallback();
    showToast("Link copied.");
  } catch {
    showShareFallback(link);
  }
}

function loadSharedFromHash() {
  if (!app.bundle || !app.draft) return;
  const text = shareTextFromHash(window.location.hash);
  if (text === null) return;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  const decoded = decodeBoard(text, app.bundle);
  if (!decoded) {
    showToast("This draft link could not be read.");
    return;
  }
  // Undo must bring back the side and lens too, not only picks and bans.
  app.history.push(shareUndoSnapshot(app.draft));
  if (app.history.length > MAX_HISTORY) app.history.shift();
  commit(applySharedBoard(app.draft, decoded.board), { allowAutoTab: true });
  const skipped =
    decoded.dropped > 0
      ? ` ${decoded.dropped} unknown hero${decoded.dropped === 1 ? "" : "es"} skipped.`
      : "";
  showToast(`Loaded shared draft. Undo to go back.${skipped}`);
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  window.clearTimeout(app.toastTimer);
  app.toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 3500);
}

/* Events */

/** Opens the menu or the settings under the header; asking for the open one, or for null, closes it. */
function toggleTopPanel(name) {
  const shell = document.querySelector(".app-shell");
  const next = name && shell.dataset.panel !== name ? name : null;
  if (next) shell.dataset.panel = next;
  else delete shell.dataset.panel;
  $("menu-btn").setAttribute("aria-expanded", next === "menu" ? "true" : "false");
  $("settings-btn").setAttribute("aria-expanded", next === "settings" ? "true" : "false");
}

function topPanelOpen() {
  return Boolean(document.querySelector(".app-shell").dataset.panel);
}

function closeTopPanelAfter(event) {
  if (!topPanelOpen() || !(event.target instanceof Element)) return;
  if (event.target.closest("#menu-btn, #settings-btn, #settings-panel, #sound-btn")) return;
  toggleTopPanel(null);
}

function handleClick(event) {
  closeTopPanelAfter(event);
  const target = event.target instanceof Element ? event.target.closest("[data-action]") : null;
  if (!target || !app.draft) return;
  const action = target.dataset.action;

  try {
    switch (action) {
      case "toggle-menu":
      case "toggle-settings":
        toggleTopPanel(action === "toggle-menu" ? "menu" : "settings");
        break;
      case "open-how":
        openHow();
        break;
      case "open-meta":
        openMeta();
        break;
      case "standout-hero":
        openStandout(Number(target.dataset.heroId));
        break;
      case "meta-toggle-dir":
        app.meta = { ...app.meta, sortDir: app.meta.sortDir === "asc" ? "desc" : "asc" };
        syncMetaControls();
        renderMetaResults();
        break;
      case "meta-sort":
        sortMeta(target.dataset.key);
        document.querySelector(`.sort-btn[data-key="${target.dataset.key}"]`)?.focus();
        break;
      case "meta-group":
        app.meta = { ...app.meta, group: META_GROUPS[Number(target.dataset.index)].key };
        syncMetaControls();
        break;
      case "toggle-sounds": {
        const nextEnabled = !(app.draft.soundsEnabled !== false);
        const next = setPreference(app.draft, "soundsEnabled", nextEnabled);
        commit(next, { pushHistory: false, allowAutoTab: false });
        if (nextEnabled) app.sounds?.play("pick");
        break;
      }
      case "close-modal":
        if (target.dataset.modal === "picker") closePicker();
        else if (target.dataset.modal === "how") closeHow();
        else if (target.dataset.modal === "meta") closeMeta();
        else if (target.dataset.modal === "results") closeResults();
        else if (target.dataset.modal === "updates") closeUpdates();
        break;
      case "open-updates":
        openUpdates();
        break;
      case "check-update":
        changeUpdates("check", "Checking…");
        break;
      case "install-update":
        changeUpdates("install", "Downloading the new version…");
        break;
      case "rollback-update":
        changeUpdates("rollback", "Going back…");
        break;
      case "reload-page":
        window.location.reload();
        break;
      case "save-backup":
        downloadFile(createBackup(app.pool, app.results), "application/json", "draft-room-backup", "json");
        break;
      case "load-backup":
        $("backup-file").click();
        break;
      case "open-results":
        openResults();
        break;
      case "copy-link":
        copyShareLink();
        break;
      case "close-share-fallback":
        hideShareFallback();
        break;
      case "log-result": {
        if (!boardReadyToLog()) break;
        const result = target.dataset.result;
        const probability = app.prediction?.ok ? app.prediction.probability : null;
        changeResults((current) =>
          logResult(current, app.draft, {
            result,
            probability,
            lens: app.draft.modelLens,
            rankTier: activeRankTier(),
            myLane: app.draft.laneFocus,
          })
        );
        renderPredictionBar();
        break;
      }
      case "more-games": {
        const before = app.resultsShown;
        app.resultsShown += RECENT_GAMES;
        renderResultsBody();
        document.querySelectorAll(".game-list .played-select")[before]?.focus();
        break;
      }
      case "delete-result":
        changeResults((current) => removeResult(current, target.dataset.id));
        renderResultsBody();
        renderPredictionBar();
        break;
      case "edit-result":
        openGameEdit(target.dataset.id);
        break;
      case "cancel-edit":
        closeGameEdit();
        break;
      case "profile-form":
        toggleProfileForm(target.dataset.kind);
        break;
      case "copy-profile-link":
        copyProfileLink(target);
        break;
      case "close-profile-form":
        toggleProfileForm(app.profileForm.kind);
        break;
      case "sign-out":
        signOutProfile();
        break;
      case "export-results":
        exportResultsCsv();
        break;
      case "clear-results": {
        const count = app.results.entries.length;
        if (count === 0) break;
        if (!window.confirm(`Delete all ${count} logged games? This cannot be undone.`)) break;
        changeResults(() => createEmptyResults());
        renderResultsBody();
        renderPredictionBar();
        break;
      }
      case "undo":
        performUndo();
        break;
      case "open-command":
        openCommand(app.command.open ? app.command.text : "");
        break;
      case "close-command":
        closeCommand();
        break;
      case "command-choose": {
        const index = app.command.rows.findIndex(
          (row) => Number(row.hero.id) === Number(target.dataset.heroId)
        );
        if (index >= 0) {
          app.command.highlight = index;
          commitCommand();
        }
        break;
      }
      case "reset": {
        const before = app.draft;
        const cue = soundForAction(before, "reset");
        const next = resetBoard(before, app.bundle);
        app.autoTab = true;
        commit(next, { pushHistory: true, allowAutoTab: true });
        if (cue) app.sounds?.play(cue);
        break;
      }
      case "set-side":
        commit(setOurSide(app.draft, target.dataset.side), {
          pushHistory: false,
          allowAutoTab: false,
        });
        break;
      case "set-lens":
        commit(setModelLens(app.draft, target.dataset.lens), {
          pushHistory: false,
          allowAutoTab: false,
        });
        break;
      case "set-tab":
        app.autoTab = false;
        commit(setTab(app.draft, target.dataset.tab), {
          pushHistory: false,
          allowAutoTab: false,
        });
        break;
      case "pick-slot": {
        const side = target.dataset.side;
        const lane = target.dataset.lane;
        const field = side === "our" ? "ourPicks" : "enemyPicks";
        const heroId = app.draft[field][lane];
        if (heroId === null || heroId === undefined) {
          openPicker("pick", side, lane);
        } else {
          app.draft = selectCandidate(app.draft, {
            heroId: Number(heroId),
            lane,
            tab: "pick",
          });
          renderRecommendations();
          renderDetail();
          showDetail();
        }
        break;
      }
      case "remove-pick":
        commit(removePick(app.draft, target.dataset.side, target.dataset.lane), {
          pushHistory: true,
          allowAutoTab: true,
        });
        break;
      case "move-pick":
        commit(movePick(app.draft, app.bundle, target.dataset.side, target.dataset.from, target.dataset.to), {
          pushHistory: true,
          allowAutoTab: true,
        });
        break;
      case "add-enemy-flex":
        openPicker("flex", "enemy", null);
        break;
      case "flex-chip":
        app.draft = selectCandidate(app.draft, {
          heroId: Number(target.dataset.heroId),
          lane: null,
          tab: "pick",
        });
        renderRecommendations();
        renderDetail();
        showDetail();
        break;
      case "assign-enemy-flex":
        commit(
          assignEnemyFlex(app.draft, app.bundle, Number(target.dataset.heroId), target.dataset.lane),
          {
            pushHistory: true,
            allowAutoTab: true,
          }
        );
        break;
      case "remove-enemy-flex":
        commit(removeEnemyFlex(app.draft, Number(target.dataset.heroId)), {
          pushHistory: true,
          allowAutoTab: true,
        });
        break;
      case "add-ban":
        openPicker("ban", target.dataset.side, null);
        break;
      case "ban-chip":
        app.draft = selectCandidate(app.draft, {
          heroId: Number(target.dataset.heroId),
          lane: null,
          tab: "ban",
        });
        renderRecommendations();
        renderDetail();
        showDetail();
        break;
      case "select-build-variant": {
        const idx = Math.max(0, Number(target.dataset.index) || 0);
        app.detailBuildIdx = idx;
        renderDetail();
        const btn = $("detail-body")?.querySelector(
          `[data-action="select-build-variant"][data-index="${idx}"]`
        );
        if (btn && typeof btn.focus === "function") btn.focus();
        break;
      }
      case "select-combo-tab": {
        const idx = Math.max(0, Number(target.dataset.index) || 0);
        app.detailComboIdx = idx;
        renderDetail();
        const btn = $("detail-body")?.querySelector(
          `[data-action="select-combo-tab"][data-index="${idx}"]`
        );
        if (btn && typeof btn.focus === "function") btn.focus();
        break;
      }
      case "remove-ban":
        commit(removeBan(app.draft, target.dataset.side, Number(target.dataset.heroId)), {
          pushHistory: true,
          allowAutoTab: true,
        });
        break;
      case "set-pool-tier": {
        const rawTier = target.dataset.tier;
        const changed = changePoolTier(Number(target.dataset.heroId), rawTier ? rawTier : null);
        // The detail was drawn again; keep the keyboard where it was.
        if (changed) document.querySelector(`.detail-pool [data-tier="${rawTier ?? ""}"]`)?.focus();
        break;
      }
      case "back-to-list": {
        $("recommendations").scrollIntoView({ behavior: "smooth", block: "start" });
        document.querySelector(".rec-row.selected, .group-hero.selected")?.focus({ preventScroll: true });
        break;
      }
      case "show-all-recs": {
        app.showAllRecs = true;
        renderRecommendations();
        document.querySelectorAll(".rec-row")[RECS_SHOWN]?.focus();
        break;
      }
      case "party-lane":
        commit(togglePartyLane(app.draft, target.dataset.lane), { pushHistory: false, allowAutoTab: false });
        document.querySelector(`[data-action="party-lane"][data-lane="${target.dataset.lane}"]`)?.focus();
        break;
      case "rec-row": {
        if (!app.recs.mode) break;
        const lane = target.dataset.lane ? target.dataset.lane : null;
        app.draft = selectCandidate(app.draft, {
          heroId: Number(target.dataset.heroId),
          lane: app.recs.mode === "pick" ? lane : null,
          tab: app.recs.mode,
        });
        renderRecommendations();
        renderDetail();
        showDetail();
        break;
      }
      case "choose-hero": {
        if (!app.picker.open) break;
        const heroId = Number(target.dataset.heroId);
        const { purpose, side, lane } = app.picker;
        const before = app.draft;
        const next =
          purpose === "ban"
            ? addBan(before, app.bundle, side, heroId)
            : purpose === "flex"
              ? addEnemyFlex(before, app.bundle, heroId)
              : addPick(before, app.bundle, side, heroId, lane);
        const cueAction =
          purpose === "ban" ? "addBan" : purpose === "flex" ? "addEnemyFlex" : "addPick";
        const cue = soundForAction(before, cueAction, {
          side,
          heroId,
          lane,
        });
        app.picker = { ...app.picker, open: false, search: "" };
        app.lastFocus = null;
        $("picker-modal").classList.add("hidden");
        syncModalClass();
        commit(next, { pushHistory: true, allowAutoTab: true });
        if (cue) app.sounds?.play(cue);
        break;
      }
      default:
        break;
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
  }
}

function handleChange(event) {
  if (!app.draft) return;
  const target = event.target;
  if (target && target.id === "backup-file") {
    loadBackupFile(target);
    return;
  }
  if (target && target.id === "profile-choice") {
    profiles.open(target.value || null);
    openedProfile();
    $("profile-choice").focus();
    return;
  }
  if (target && target.id === "update-auto") {
    changeUpdates("auto", "Saving…", { enabled: target.checked });
    return;
  }
  if (target && target.id === "party") {
    commit(setParty(app.draft, Number(target.value)), { pushHistory: false, allowAutoTab: false });
    return;
  }
  if (target && target.id === "lane-focus") {
    try {
      commit(setLaneFocus(app.draft, target.value), {
        pushHistory: false,
        allowAutoTab: false,
      });
      saveProfilePrefs();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
      renderControls();
    }
    return;
  }
  if (target && target.id === "rank-tier") {
    try {
      commit(setRankTier(app.draft, target.value), {
        pushHistory: false,
        allowAutoTab: false,
      });
      saveProfilePrefs();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
      renderControls();
    }
    return;
  }
  if (
    target &&
    (target.id === "meta-rank" ||
      target.id === "meta-lane" ||
      target.id === "meta-role" ||
      target.id === "meta-sort")
  ) {
    const key =
      target.id === "meta-rank"
        ? "rankTier"
        : target.id === "meta-lane"
          ? "lane"
          : target.id === "meta-role"
            ? "role"
            : "sortKey";
    app.meta = { ...app.meta, [key]: target.value };
    if (key === "sortKey") app.meta.group = groupForSort(target.value);
    syncMetaControls();
    renderMetaResults();
    return;
  }
  if (target?.dataset?.played) {
    const { played } = target.dataset;
    const inList = Boolean(target.closest("#results-body"));
    changeResults((current) => setMyLane(current, played, target.value));
    renderPredictionBar();
    if (inList) renderResultsBody();
    document
      .querySelector(`${inList ? "#results-body" : ".result-log"} [data-played="${CSS.escape(played)}"]`)
      ?.focus({ preventScroll: true });
    return;
  }
  if (target?.dataset?.poolHero) {
    changePoolTier(Number(target.dataset.poolHero), target.value || null);
    target.className = `meta-pool ${target.value}`;
    // Only this section reads the pool, so the table keeps its place and focus.
    const section = document.querySelector(".standout-groups")?.closest("details");
    const updated = section ? standoutsFold(metaTier()) : null;
    if (updated) section.replaceWith(updated);
    return;
  }
  if (target && target.id === "picker-pool-only" && app.picker.open) {
    app.picker = { ...app.picker, poolOnly: Boolean(target.checked) };
    renderPickerGrid();
    return;
  }
  if (target && target.id === "picker-any-lane" && app.picker.open) {
    app.picker = { ...app.picker, anyLane: Boolean(target.checked) };
    renderPicker();
    return;
  }
  if (target && target.dataset && target.dataset.pref) {
    const key = target.dataset.pref;
    const value = Boolean(target.checked);
    try {
      let next = setPreference(app.draft, key, value);
      if (key === "prioritizeBan") {
        if (value) {
          app.autoTab = true;
          const tab = desiredTab(next, true);
          if (tab) next = setTab(next, tab);
        } else {
          app.autoTab = false;
        }
      }
      commit(next, { pushHistory: false, allowAutoTab: false });
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
      renderControls();
    }
  }
}

function handleInput(event) {
  if (event.target && event.target.id === "update-password") {
    app.updates.password = event.target.value;
    return;
  }
  if (event.target && event.target.id === "meta-search" && app.metaOpen) {
    app.meta = { ...app.meta, search: event.target.value };
    renderMetaResults();
    return;
  }
  if (event.target && event.target.id === "command-input" && app.command.open) {
    app.command.text = event.target.value;
    app.command.highlight = 0;
    if (app.command.statusError) setCommandStatus("");
    renderCommand();
    return;
  }
  if (event.target && event.target.id === "picker-search" && app.picker.open) {
    app.picker = { ...app.picker, search: event.target.value };
    renderPickerGrid();
  }
}

function anyModalOpen() {
  return (
    app.picker.open || app.metaOpen || app.howOpen || Boolean(app.resultsOpen) || app.updates.open
  );
}

function handleKeydown(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (target && target.id === "command-input") {
    handleCommandKeydown(event);
    return;
  }
  if (event.key === "Escape") {
    if (app.picker.open) closePicker();
    else if (app.metaOpen) closeMeta();
    else if (app.howOpen) closeHow();
    else if (app.resultsOpen) closeResults();
    else if (app.updates.open) closeUpdates();
    else if (app.command.open) closeCommand();
    else if (topPanelOpen()) {
      const button = $(document.querySelector(".app-shell").dataset.panel === "menu" ? "menu-btn" : "settings-btn");
      toggleTopPanel(null);
      button.focus();
    }
    return;
  }
  if (!app.draft || !app.bundle) return;
  // The bar's own input is handled above, so a key that reaches here with the bar
  // open came from elsewhere on the page: refocus the bar and keep typing into it.
  const decision = shouldOpenCommandBar({
    key: event.key,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    targetTag: target?.tagName ?? "",
    targetType: target?.getAttribute?.("type") ?? "",
    targetEditable: Boolean(target?.isContentEditable),
    modalOpen: anyModalOpen(),
    barOpen: false,
  });
  if (decision === "letter") {
    event.preventDefault();
    openCommand((app.command.open ? app.command.text : "") + event.key);
  } else if (decision === "slash") {
    event.preventDefault();
    openCommand(app.command.open ? app.command.text : "");
  } else if (decision === "undo") {
    event.preventDefault();
    performUndo();
  }
}

function attachEvents() {
  document.addEventListener("click", handleClick);
  document.addEventListener("change", handleChange);
  document.addEventListener("submit", handleSubmit);
  document.addEventListener("input", handleInput);
  document.addEventListener("keydown", handleKeydown);
  window.addEventListener("hashchange", () => {
    loadSharedFromHash();
    if (app.draft) loadProfileLink();
  });
  window.addEventListener("storage", handleStorage);
}

/* Startup */

async function init() {
  attachEvents();
  try {
    const response = await fetch("./data/draft-data.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bundle = await response.json();
    if (!bundle || !Array.isArray(bundle.heroes) || !bundle.model) {
      throw new Error("Invalid draft bundle");
    }
    app.bundle = bundle;
    app.heroById = new Map(bundle.heroes.map((hero) => [Number(hero.id), hero]));
    app.pool = loadPool();
    app.results = loadResults();
    const loaded = loadDraft();
    app.draft = loaded.restored ? loaded.draft : applyAutoTab(loaded.draft, true);
    app.autoTab = !loaded.restored;
    app.history = [];
    app.sounds = createSoundPlayer({ enabled: app.draft.soundsEnabled !== false });
    $("fatal").classList.add("hidden");
    $("main").hidden = false;
    renderResultsButton();
    render();
  } catch {
    $("main").hidden = true;
    const fatal = $("fatal");
    fatal.textContent = "Could not load draft data. Run the refresh command first.";
    fatal.classList.remove("hidden");
    return;
  }
  loadSharedFromHash();
  loadProfileLink();
  startUpdates();
  startProfiles();
}

init();
