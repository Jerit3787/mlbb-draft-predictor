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
  tabOrder,
  stateHasAnyPick,
  applyAutoTab,
  undoDraft,
  restoreDraftFromStorage,
  boardSnapshot,
  serializeDraft,
} from "./state.js";
import { dataAge } from "./dataAge.js";
import { changesSince, describeUpdate, releaseName, reloadAction } from "./updates.js";
import { createBackup, loadBackup } from "./backup.js";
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
  banPriorityTier,
  timingCoverageText,
  buildStrategyRead,
  damageMixText,
} from "./strategy.js";
import { enemyProfileText, placeCandidate, teamSwaps } from "./counterbuild.js";
import {
  META_SORT_KEYS,
  MOMENTUM_WR_BADGE_PP,
  MOMENTUM_BAN_BADGE_PP,
  heroRankStats,
  heroMomentum,
  metaRows,
  filterAndSortMetaHeroes,
  metaMovers,
} from "./meta.js";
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
  logResult,
  latestEntryFor,
  removeResult,
  summarizeResults,
  resultsToCsv,
  deserializeResults,
  updateStoredResults,
} from "./results.js";
import { recommendPicks, recommendBans } from "./engine.js";
import {
  formatPercent,
  formatPp,
  describeBreakdown,
  explanationSummary,
  buildCardFor,
  blindSafetyInfo,
} from "./explain.js";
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

const app = {
  bundle: null,
  heroById: new Map(),
  draft: null,
  history: [],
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
  },
  howOpen: false,
  resultsOpen: false,
  // Set only when the server can update itself (the Docker image).
  updates: { open: false, status: null, loaded: null, password: "", working: "", message: "" },
  results: createEmptyResults(),
  command: { open: false, text: "", highlight: 0, rows: [], status: "", statusError: false },
  toastTimer: null,
  detailContextKey: null,
  detailBuildIdx: 0,
  detailComboIdx: 0,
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

function loadPool() {
  try {
    return deserializePool(window.localStorage.getItem(POOL_STORAGE_KEY), app.bundle);
  } catch {
    return createEmptyPool();
  }
}

function persistPool() {
  try {
    window.localStorage.setItem(POOL_STORAGE_KEY, serializePool(app.pool));
  } catch {
    // Ignore quota/security errors: the pool still works for this session.
  }
}

function loadResults() {
  try {
    return deserializeResults(window.localStorage.getItem(RESULTS_STORAGE_KEY));
  } catch {
    return createEmptyResults();
  }
}

function changeResults(mutate) {
  let storage = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  app.results = storage ? updateStoredResults(storage, mutate, app.results) : mutate(app.results);
}

function handleStorage(event) {
  if (event.key !== RESULTS_STORAGE_KEY) return;
  app.results = loadResults();
  renderPredictionBar();
  if (app.resultsOpen) renderResultsBody();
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
      { preferPool: app.draft.preferPool, poolOnly: false }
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
  const rows = rankPickRows(app.bundle, app.recs.rawRows ?? [], app.pool, {
    preferPool: app.draft.preferPool,
    poolOnly: app.draft.poolOnly,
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

function momentumBasisLabel() {
  return app.bundle?.meta?.rankMeta?.momentumBasis?.label ?? "7d vs 30d";
}

function activeLensKey() {
  return app.draft?.modelLens === "pro" ? "pro" : "ranked";
}

function activeLensLabel(lens = activeLensKey(), rankTier = activeRankTier()) {
  if (lens === "pro") return "Pro · MPL";
  return `Ranked · ${rankTierLabel(rankTier)}`;
}

function predictionNode(prediction, variant = "bar") {
  if (!prediction) return null;
  const lens = prediction.lens === "pro" ? "pro" : activeLensKey();
  const tier = hasRankMeta() ? prediction.rankTier ?? activeRankTier() : DEFAULT_RANK_TIER;
  const lensText = activeLensLabel(lens, tier);
  const wrap = h("div", {
    class: `prediction-inner ${variant} ${prediction.ok ? prediction.verdict : "error"}`,
  });
  wrap.appendChild(
    h("span", { class: "prediction-eyebrow", text: `Draft prediction · ${lensText}` })
  );
  if (!prediction.ok) {
    wrap.appendChild(
      h("span", {
        class: "prediction-wait",
        text: `Prediction unavailable: ${prediction.error ?? "unable to evaluate this board."}`,
      })
    );
    return wrap;
  }
  if (prediction.verdict === "none") {
    wrap.appendChild(
      h("span", {
        class: "prediction-wait",
        text: "Add picks or bans to see a WIN/LOSE call.",
      })
    );
    return wrap;
  }
  wrap.appendChild(
    h("span", {
      class: `prediction-verdict ${prediction.verdict}`,
      text: prediction.verdictLabel,
    })
  );
  wrap.appendChild(
    h("span", { class: "prediction-prob", text: formatPercent(prediction.probability) })
  );
  wrap.appendChild(
    h("span", {
      class: "prediction-detail",
      text: `estimated win chance \u00b7 ${formatSignedPp(prediction.marginPp)} vs even`,
    })
  );
  const context = prediction.complete
    ? `Completed draft \u00b7 ${prediction.ourPicks}/5 vs ${prediction.enemyPicks}/5 picks`
    : `Partial draft \u00b7 ${prediction.ourPicks}/5 vs ${prediction.enemyPicks}/5 picks, rest neutral`;
  wrap.appendChild(
    h("span", {
      class: "prediction-context",
      text: `${prediction.strength} \u00b7 ${context}`,
    })
  );
  wrap.appendChild(
    h("span", {
      class: "prediction-disclaimer",
      text:
        lens === "pro"
          ? "Pro MPL calibrated draft estimate (equal-skill teams), not a guarantee."
          : `Current-patch ${rankTierLabel(tier)} empirical estimate, not a guarantee.`,
    })
  );
  return wrap;
}

function renderPredictionBar() {
  const bar = $("prediction-bar");
  if (!bar) return;
  const node = predictionNode(app.prediction, "bar");
  bar.replaceChildren(
    node ??
      h("div", { class: "prediction-inner bar none" }, h("span", {
        class: "prediction-wait",
        text: "Add picks or bans to see a WIN/LOSE call.",
      })),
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
      class: `btn btn-ghost result-btn ${result}`,
      type: "button",
      "data-action": "log-result",
      "data-result": result,
      "aria-pressed": logged?.result === result ? "true" : "false",
      text,
    });
  return h(
    "div",
    { class: "result-log" },
    h("span", { class: "result-log-label", text: logged ? "Logged:" : "Result:" }),
    button("won", "Won"),
    button("lost", "Lost")
  );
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
      h("p", {
        class: "placeholder",
        text: "No games logged yet. When both teams have 5 picks, tap Won or Lost under the board.",
      })
    );
    body.appendChild(backupNode());
    return;
  }
  const children = [];
  children.push(
    h("p", {
      class: "results-record",
      text: `${summary.games} game${summary.games === 1 ? "" : "s"} \u00b7 ${summary.wins} won \u00b7 ${summary.losses} lost`,
    })
  );
  children.push(
    h("p", {
      class: "results-calls",
      text:
        summary.callRate === null
          ? "No calls yet."
          : `App's call: right ${summary.callsRight} of ${summary.called} (${Math.round(summary.callRate * 100)}%)`,
    })
  );
  if (!summary.enoughGames) {
    children.push(
      h("p", {
        class: "results-warning",
        text: `Too few games to judge the app yet (${summary.games} of ${MIN_GAMES_TO_JUDGE}).`,
      })
    );
  }
  const pct = (value) => (value === null ? "\u2014" : `${Math.round(value * 100)}%`);
  children.push(
    h(
      "table",
      { class: "results-table" },
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { text: "Estimate" }),
          h("th", { text: "Games" }),
          h("th", { text: "Avg estimate" }),
          h("th", { text: "Won" })
        )
      ),
      h(
        "tbody",
        {},
        ...summary.bands.map((band) =>
          h(
            "tr",
            {},
            h("td", { text: band.label }),
            h("td", { text: String(band.games) }),
            h("td", { text: pct(band.avgEstimate) }),
            h("td", { text: pct(band.winRate) })
          )
        )
      )
    )
  );
  const recent = [...app.results.entries].slice(-20).reverse();
  children.push(h("h3", { text: "Last games" }));
  children.push(
    h(
      "table",
      { class: "results-table results-games" },
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { text: "When" }),
          h("th", { text: "Your team" }),
          h("th", { text: "Enemy" }),
          h("th", { text: "Estimate" }),
          h("th", { text: "Result" }),
          h("th", { text: "" })
        )
      ),
      h(
        "tbody",
        {},
        ...recent.map((entry) =>
          h(
            "tr",
            {},
            h("td", { text: formatResultDate(entry.at) }),
            h("td", { text: teamNames(entry.ourPicks) }),
            h("td", { text: teamNames(entry.enemyPicks) }),
            h("td", { text: pct(entry.probability) }),
            h("td", { class: `result-cell ${entry.result}`, text: entry.result === "won" ? "Won" : "Lost" }),
            h(
              "td",
              {},
              h("button", {
                class: "icon-btn",
                type: "button",
                "data-action": "delete-result",
                "data-id": entry.id,
                "aria-label": "Delete this game",
                text: "\u00d7",
              })
            )
          )
        )
      )
    )
  );
  children.push(
    h(
      "div",
      { class: "results-actions" },
      h("button", {
        class: "btn btn-ghost",
        type: "button",
        "data-action": "export-results",
        text: "Export CSV",
      }),
      h("button", {
        class: "btn btn-ghost",
        type: "button",
        "data-action": "clear-results",
        text: "Clear all",
      })
    )
  );
  children.push(backupNode());
  body.replaceChildren(...children);
}

function backupNode() {
  return h(
    "section",
    {},
    h("h3", { text: "Move to another browser" }),
    h("p", {
      class: "muted",
      text: "Your hero pool and games are stored only in this browser. Save them to a file, then load it in the other browser. Loading adds to what is there.",
    }),
    h(
      "div",
      { class: "results-actions" },
      h("button", { class: "btn btn-ghost", type: "button", "data-action": "save-backup", text: "Save backup" }),
      h("button", { class: "btn btn-ghost", type: "button", "data-action": "load-backup", text: "Load backup" }),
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
  app.lastFocus = document.activeElement;
  app.resultsOpen = true;
  renderResultsBody();
  $("results-modal").classList.remove("hidden");
  syncModalClass();
  const closeBtn = $("results-modal").querySelector(".icon-btn");
  if (closeBtn) closeBtn.focus();
}

function closeResults() {
  if (!app.resultsOpen) return;
  app.resultsOpen = false;
  $("results-modal").classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (target && typeof target.focus === "function" && document.contains(target)) {
    target.focus();
  }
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

function renderHeader() {
  const meta = app.bundle.meta ?? {};
  const patch = meta.rankMeta?.latestVersion ? ` · Patch ${meta.rankMeta.latestVersion}` : "";
  const chipScope = activeLensKey() === "pro" ? "Pro · MPL" : rankTierLabel(activeRankTier());
  const age = dataAge(meta.snapshotDate);
  const chip = $("meta-chip");
  chip.textContent = `${chipScope}${patch} · ${age.label}${
    age.stale ? (app.updates.status ? " · see Updates" : " · run git pull") : ""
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
    soundBtn.classList.toggle("active", soundEnabled);
  }
  syncSounds();
  $("undo-btn").disabled = app.history.length === 0;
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

function laneBadge(lane) {
  return h("span", { class: "lane-badge", text: laneLabel(lane) });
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
    if (hero) {
      row.appendChild(
        h(
          "button",
          {
            type: "button",
            class: "pick-slot filled",
            dataset: { action: "pick-slot", side, lane },
            "aria-label": `${laneLabel(lane)}: ${hero.name}. View hero details.`,
          },
          laneBadge(lane),
          portraitEl(hero),
          h(
            "span",
            { class: "pick-info" },
            h("span", {
              class: `pick-name${hero.name.length > 11 ? " long" : ""}`,
              text: hero.name,
            }),
            h("span", {
              class: "pick-meta",
              text: `${hero.roles.map(roleLabel).join(" · ") || "Flex"}${
                (hero.lanes ?? []).includes(lane) ? "" : " · Off-lane"
              }`,
            })
          )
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
      if (swapButtons.length > 0) {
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
          laneBadge(lane),
          h("span", { class: "pick-placeholder", text: "+ Add pick" })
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
        h("span", { class: "ban-name", text: name }),
        duplicate ? h("span", { class: "ban-dup-badge", text: "WASTED" }) : null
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
  for (let i = bans.length; i < 5; i += 1) {
    nodes.push(h("span", { class: "ban-slot empty", "aria-hidden": "true" }));
  }
  if (bans.length < 5) {
    nodes.push(
      h("button", {
        type: "button",
        class: "btn-add-ban",
        dataset: { action: "add-ban", side },
        "aria-label": `Add a ban for ${side === "our" ? "your" : "the enemy"} team`,
        text: "+ Ban",
      })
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

  if (filledCount + flex.length < app.bundle.lanes.length) {
    nodes.push(
      h("button", {
        type: "button",
        class: "btn-add-flex",
        dataset: { action: "add-enemy-flex" },
        "aria-label": "Add an enemy flex pick with lane TBD",
        text: "+ Flex",
      })
    );
  }
  container.replaceChildren(...nodes);
}

function renderBoard() {
  const ourSide = app.draft.ourSide;
  const enemySideName = ourSide === "blue" ? "Red" : "Blue";
  const ourLabel = $("our-side-label");
  ourLabel.textContent = `${capitalize(ourSide)} side`;
  ourLabel.classList.remove("enemy");
  const enemyLabel = $("enemy-side-label");
  enemyLabel.textContent = `${enemySideName} side`;
  enemyLabel.classList.add("enemy");

  $("our-panel").style.order = ourSide === "blue" ? "1" : "2";
  $("enemy-panel").style.order = ourSide === "blue" ? "2" : "1";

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
    const existing = recs.rows.find((row) =>
      recs.mode === "pick"
        ? Number(row.heroId) === Number(current.heroId) && row.lane === current.lane
        : Number(row.heroId) === Number(current.heroId)
    );
    if (existing) next = current;
  }
  if (!next && recs.rows.length > 0) {
    const first = recs.rows[0];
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
      const result = recommendPicks(app.bundle, app.draft, {
        k: 12,
        laneFocus: app.draft.laneFocus,
        lens,
        rankTier,
      });
      const rows = rankPickRows(app.bundle, result.rows, app.pool, {
        preferPool: app.draft.preferPool,
        poolOnly: app.draft.poolOnly,
      });
      app.recs = {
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

function swingChip(swingPp) {
  const cls = swingPp >= 0.05 ? "pos" : swingPp <= -0.05 ? "neg" : "neutral";
  return h("span", {
    class: `rec-swing ${cls}`,
    text: formatPp(swingPp),
    title: "Swing versus the neutral-completion baseline",
  });
}

function isRowSelected(mode, row) {
  const selected = app.draft.selected;
  if (!selected || selected.tab !== mode) return false;
  if (Number(selected.heroId) !== Number(row.heroId)) return false;
  return mode === "pick" ? selected.lane === row.lane : true;
}

function recommendationButton(mode, row, rank) {
  const hero = app.heroById.get(Number(row.heroId)) ?? {
    name: heroName(row.heroId),
    portrait: "",
    roles: [],
  };
  const primary = rank <= 3;
  const selected = isRowSelected(mode, row);
  const lens = activeLensKey();
  const rankTier = activeRankTier();
  const blindInfo = mode === "pick" && primary ? blindSafetyInfo(row) : null;
  const momentum = lens === "ranked" ? heroMomentum(hero, rankTier) : null;
  const pickTrendBadge =
    mode === "pick" &&
    primary &&
    momentum &&
    momentum.wrDeltaPp !== null &&
    Math.abs(momentum.wrDeltaPp) >= MOMENTUM_WR_BADGE_PP
      ? h("span", {
          class: `trend-badge ${momentum.wrDeltaPp > 0 ? "up" : "down"}`,
          title: `${rankTierLabel(rankTier)} win-rate trend (${momentumBasisLabel()})`,
          text: `${momentum.wrDeltaPp > 0 ? "\u25b2" : "\u25bc"} ${
            momentum.wrDeltaPp > 0 ? "+" : ""
          }${momentum.wrDeltaPp.toFixed(1)} pp`,
        })
      : null;
  const priorityTier = mode === "ban" ? banPriorityTier(rank) : null;
  const priorityClass =
    priorityTier === "Top priority"
      ? "top"
      : priorityTier === "High priority"
        ? "high"
        : "situational";
  const button = h("button", {
    type: "button",
    class: `rec-row ${primary ? "primary" : "compact"} ${mode} ${selected ? "selected" : ""}`.trim(),
    dataset: {
      action: "rec-row",
      heroId: String(row.heroId),
      lane: mode === "pick" ? row.lane ?? "" : "",
    },
    "aria-pressed": selected ? "true" : "false",
  });
  button.appendChild(h("span", { class: "rec-rank", text: `#${rank}` }));
  button.appendChild(portraitEl(hero, primary ? "" : "tiny"));

  const main = h("span", { class: "rec-main" });
  const titleLine = h(
    "span",
    { class: "rec-title-line" },
    h("span", { class: "rec-name", text: hero.name }),
    mode === "pick"
      ? h("span", { class: "lane-badge", text: laneLabel(row.lane) })
      : h("span", { class: "lane-badge ban-badge", text: "Ban" }),
    mode === "pick" && row.poolTier
      ? h("span", {
          class: `pool-badge ${row.poolTier}`,
          text: poolBadge(row.poolTier) ?? row.poolTier.toUpperCase(),
        })
      : null,
    blindInfo && (blindInfo.level === "safe" || blindInfo.level === "risky")
      ? h("span", {
          class: `blind-badge ${blindInfo.level}`,
          title: `Worst-reply drop: \u2212${Number(row.counterDropPp).toFixed(1)} pp`,
          text: blindInfo.label,
        })
      : null,
    pickTrendBadge,
    mode === "ban" && priorityTier
      ? h("span", { class: `priority-badge ${priorityClass}`, text: priorityTier })
      : null
  );
  main.appendChild(titleLine);

  let metric;
  if (mode === "pick") {
    const replyCopy = row.worstReply
      ? `Worst reply: ${heroName(row.worstReply.heroId)} — edge falls to ${formatPercent(row.probability)}`
      : "No enemy picks left";
    main.appendChild(h("span", { class: "rec-reply", text: replyCopy }));
    const explainTier = lens === "pro" ? DEFAULT_RANK_TIER : rankTier;
    main.appendChild(
      h("span", {
        class: "rec-reason",
        text: `Why: ${explanationSummary(app.bundle, row.breakdown, { rankTier: explainTier })}`,
      })
    );
    metric = h(
      "span",
      { class: "rec-metric" },
      h("span", { class: "rec-prob", text: formatPercent(row.probability) }),
      h("span", { class: "rec-prob-label", text: "Model estimate" }),
      swingChip(row.swingPp)
    );
  } else {
    const replyName = row.enemyBestReply
      ? heroName(row.enemyBestReply.heroId)
      : "no legal pick";
    main.appendChild(
      h("span", {
        class: "rec-reply",
        text: `After ban: ${formatPercent(
          row.ourProbabilityAfter
        )} \u00b7 enemy's best left: ${replyName} (${formatPercent(row.enemyProbabilityAfter)})`,
      })
    );
    const threatTier = lens === "pro" ? DEFAULT_RANK_TIER : rankTier;
    const threatStats = heroRankStats(hero, threatTier);
    const banDelta = lens === "ranked" ? momentum?.banDeltaPp ?? null : null;
    const banTrendText =
      banDelta !== null && Math.abs(banDelta) >= MOMENTUM_BAN_BADGE_PP
        ? ` \u00b7 ${banDelta > 0 ? "\u25b2 +" : "\u25bc "}${banDelta.toFixed(1)} pp ban`
        : "";
    const reasons = h("span", { class: "rec-reasons" });
    main.appendChild(reasons);
    reasons.appendChild(
      h("span", {
        class: "rec-reason ban-threat",
        title: banTrendText ? `Ban trend (${momentumBasisLabel()})` : "",
        text: `${rankTierLabel(threatTier)} ban ${formatPercent(
          threatStats.banRate
        )} \u00b7 pick ${formatPercent(threatStats.pickRate)}${banTrendText}`,
      })
    );
    reasons.appendChild(
      h("span", {
        class: "rec-reason",
        text: `Why: ${explanationSummary(app.bundle, row.breakdown, { rankTier: threatTier })}`,
      })
    );
    metric = h(
      "span",
      { class: "rec-metric" },
      h("span", { class: "rec-prob", text: banValueText(row) }),
      h("span", { class: "rec-prob-label", text: "Denied edge" })
    );
  }
  button.appendChild(main);
  button.appendChild(metric);
  return button;
}

function banNotesNodes() {
  const nodes = [];
  const dupNames = duplicateBanIds(app.draft).map((id) => heroName(id));
  if (dupNames.length > 0) {
    nodes.push(
      h("p", {
        class: "ban-wasted-note",
        text: `Wasted bans: ${dupNames.join(", ")} (banned by both teams)`,
      })
    );
  }
  if ((app.draft.enemyBans ?? []).length < 3) {
    nodes.push(
      h("p", {
        class: "ban-wave-note",
        text: "Blind bans: both teams can ban the same hero.",
      })
    );
  }
  return nodes;
}

const ROLE_PLURALS = {
  tank: "Tanks",
  fighter: "Fighters",
  assassin: "Assassins",
  mage: "Mages",
  marksman: "Marksmen",
  support: "Supports",
};

function signedInt(value) {
  return value > 0 ? `+${value}` : String(value);
}

function renderStrategy(body, read, plan) {
  const { ours, theirs, diff } = read;
  const nodes = [];
  nodes.push(
    h("div", {
      class: "strategy-head",
      text: `Draft read \u00b7 based on ${ours.pickedCount}/5 picks each`,
    })
  );
  const predictionCard = predictionNode(app.prediction, "card");
  if (predictionCard) nodes.push(predictionCard);
  nodes.push(
    h("p", {
      class: "strategy-coverage muted",
      text: timingCoverageText(ours, theirs),
    })
  );
  if (read.enemyLine) nodes.push(h("p", { class: "strategy-enemy-line", text: read.enemyLine }));
  if (ours.pickedCount === 0 && theirs.pickedCount === 0) {
    nodes.push(
      h("p", {
        class: "placeholder strategy-empty",
        text: "Add picks to see the team comparison; timing and CC reads unlock as heroes are logged.",
      })
    );
  }
  const table = h("table", { class: "strategy-table" });
  table.appendChild(
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        h("th", { text: "Metric" }),
        h("th", { class: "num", text: "Your team" }),
        h("th", { class: "num", text: "Enemy" }),
        h("th", { class: "num", text: "Diff" })
      )
    )
  );
  const pctCell = (value) =>
    value === null || value === undefined ? "\u2014" : formatPercent(value);
  const ppCell = (value) =>
    value === null || value === undefined ? "\u2014" : formatSignedPp(value);
  const rows = [
    ["Picks", String(ours.pickedCount), String(theirs.pickedCount), signedInt(diff.pickedCount)],
    ...Object.entries(ROLE_PLURALS).map(([role, label]) => [
      label,
      String(ours.roleCounts[role] ?? 0),
      String(theirs.roleCounts[role] ?? 0),
      signedInt(diff.roleCounts[role] ?? 0),
    ]),
    ["Frontline", String(ours.frontline), String(theirs.frontline), signedInt(diff.frontline)],
    ["Damage mix", damageMixText(ours.damageMix), damageMixText(theirs.damageMix), ""],
    ["CC skills", String(ours.ccSkills), String(theirs.ccSkills), signedInt(diff.ccSkills)],
    [
      "Hard CC skills",
      String(ours.hardCcSkills),
      String(theirs.hardCcSkills),
      signedInt(diff.hardCcSkills),
    ],
    [
      "Early win% (10\u201314 min)",
      pctCell(ours.earlyWinRate),
      pctCell(theirs.earlyWinRate),
      ppCell(diff.earlyWinRatePp),
    ],
    [
      "Late win% (18+ min)",
      pctCell(ours.lateWinRate),
      pctCell(theirs.lateWinRate),
      ppCell(diff.lateWinRatePp),
    ],
  ];
  const tbody = h("tbody", {});
  for (const [label, yourValue, enemyValue, diffValue] of rows) {
    tbody.appendChild(
      h(
        "tr",
        {},
        h("td", { text: label }),
        tableCell(yourValue, "num"),
        tableCell(enemyValue, "num"),
        tableCell(diffValue, "num")
      )
    );
  }
  table.appendChild(tbody);
  nodes.push(h("div", { class: "strategy-table-wrap" }, table));

  const bulletList = h("ul", { class: "strategy-bullets" });
  for (const item of read.bullets) {
    const icon = item.tone === "good" ? "+" : item.tone === "warn" ? "!" : "i";
    bulletList.appendChild(
      h(
        "li",
        { class: `strategy-bullet ${item.tone}` },
        h("span", { class: "strategy-icon", "aria-hidden": "true", text: icon }),
        h(
          "span",
          { class: "strategy-text" },
          h("strong", { class: "strategy-topic", text: item.topic }),
          ` ${item.text}`
        )
      )
    );
  }
  nodes.push(bulletList);

  const pickRows = plan?.pickRows ?? [];
  const banRows = plan?.banRecs?.available ? plan.banRecs.rows ?? [] : [];
  const plans = h("div", { class: "strategy-plans" });
  if (pickRows.length > 0) {
    plans.appendChild(h("span", { class: "strategy-plan-label", text: "Pick plan" }));
    for (const row of pickRows.slice(0, 2)) {
      const hero = app.heroById.get(Number(row.heroId));
      const lane = app.bundle.laneLabels?.[row.lane] ?? capitalize(row.lane);
      plans.appendChild(
        h(
          "span",
          { class: "plan-chip pick" },
          h("strong", { text: hero?.name ?? `Hero ${row.heroId}` }),
          ` \u00b7 ${lane} \u00b7 ${formatPercent(row.probability)}`,
          row.poolTier
            ? h("span", {
                class: `pool-badge ${row.poolTier}`,
                text: poolBadge(row.poolTier) ?? row.poolTier.toUpperCase(),
              })
            : null
        )
      );
    }
  }
  if (banRows.length > 0) {
    plans.appendChild(h("span", { class: "strategy-plan-label", text: "Ban plan" }));
    for (const row of banRows.slice(0, 2)) {
      const hero = app.heroById.get(Number(row.heroId));
      plans.appendChild(
        h(
          "span",
          { class: "plan-chip ban" },
          h("strong", { text: hero?.name ?? `Hero ${row.heroId}` }),
          ` \u00b7 denies ${banValueText(row)}`
        )
      );
    }
  }
  if (plans.childNodes.length > 0) nodes.push(plans);
  body.replaceChildren(...nodes);
}

function renderRecommendations() {
  const tab = app.draft.tab;
  for (const button of document.querySelectorAll(".tab-btn")) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  }
  const lensName = activeLensLabel();
  let sub = "";
  if (tab === "pick") {
    sub =
      app.draft.laneFocus === "all"
        ? `${lensName} · worst-case enemy reply`
        : `${lensName} · ${laneLabel(app.draft.laneFocus)} focus · worst-case enemy reply`;
    if (app.draft.preferPool && poolTierCount(app.pool) > 0) {
      sub += ` · Pool preference on (ranking only; estimate unchanged): Main +${POOL_BONUS_PP.main.toFixed(
        1
      )}, Comfort +${POOL_BONUS_PP.comfort.toFixed(1)}, Learning +${POOL_BONUS_PP.learning.toFixed(1)} pp`;
    }
    if (app.draft.poolOnly) sub += " · Pool only";
  } else if (tab === "strategy") {
    sub = `Heuristic team read (${lensName} plans) · not a match simulation`;
  } else {
    sub = `${lensName} · reduction in enemy threat pool`;
  }
  $("rec-sub").textContent = sub;

  const body = $("rec-body");
  const recs = app.recs;
  if (recs.error) {
    body.replaceChildren(
      h("p", {
        class: "placeholder rec-empty rec-error",
        text: `Could not compute recommendations. ${recs.error}`,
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
    if (recs.rows.length === 0) {
      const ourTeamFull = app.bundle.lanes.every((lane) => app.draft.ourPicks[lane] !== null);
      let emptyText = ourTeamFull ? "Draft is complete." : "No open lanes match this focus.";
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
    const list = h("div", { class: "rec-list" });
    recs.rows.forEach((row, index) => {
      list.appendChild(recommendationButton("pick", row, index + 1));
    });
    body.replaceChildren(list);
    return;
  }

  if (!recs.available) {
    body.replaceChildren(
      ...banNotesNodes(),
      h("p", {
        class: "placeholder rec-empty",
        text: recs.reason ?? "Ban recommendations are unavailable for this draft.",
      })
    );
    return;
  }

  const notes = h("div", { class: "ban-notes" }, ...banNotesNodes());
  const nodes = [notes];
  if (recs.baseline) {
    const reply = recs.baseline.enemyBestReply;
    const replyName = reply ? heroName(reply.heroId) : "—";
    notes.appendChild(
      h(
        "div",
        { class: "ban-baseline" },
        h("span", {
          text: `Enemy's best pick now: ${replyName} (${formatPercent(
            recs.baseline.enemyProbability
          )})`,
        }),
        h("span", {
          class: "muted",
          text: `Our estimate: ${formatPercent(recs.baseline.ourProbability)}`,
        })
      )
    );
  }
  if (recs.rows.length === 0) {
    nodes.push(h("p", { class: "placeholder rec-empty", text: "No legal ban targets are available." }));
    body.replaceChildren(...nodes);
    return;
  }
  const list = h("div", { class: "rec-list" });
  recs.rows.forEach((row, index) => {
    list.appendChild(recommendationButton("ban", row, index + 1));
  });
  nodes.push(list);
  body.replaceChildren(...nodes);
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

function buildSection(hero, lane, build, { variants: preResolved = null, activeIdx: preIdx = null } = {}) {
  const card = h("section", { class: "build-card", "aria-label": "Reference build" });
  const variants = preResolved ?? resolveBuildVariants(app.bundle, build);
  const activeIdx =
    preIdx !== null
      ? preIdx
      : variants.length > 0
        ? Math.min(Math.max(0, app.detailBuildIdx), variants.length - 1)
        : 0;
  const activeBuild = variants[activeIdx] ?? null;

  const switcher =
    variants.length > 1
      ? h(
          "div",
          { class: "build-switcher", role: "group", "aria-label": "Published build variants" },
          ...variants.map((variant, idx) =>
            h("button", {
              class: `build-tab-btn${idx === activeIdx ? " active" : ""}`,
              type: "button",
              "data-action": "select-build-variant",
              "data-index": String(idx),
              "aria-pressed": idx === activeIdx ? "true" : "false",
              text: variant.label,
            })
          )
        )
      : null;

  card.appendChild(
    h(
      "div",
      { class: "build-head" },
      h("span", { class: "build-eyebrow", text: "Reference build" }),
      lane ? h("span", { class: "build-lane", text: laneLabel(lane) }) : null,
      switcher
    )
  );
  card.appendChild(
    h("p", {
      class: "build-source",
      text: "Reference builds from Rone Arena — not produced by the draft model.",
    })
  );

  if (!activeBuild) {
    const laneText = lane ? ` in ${laneLabel(lane)}` : "";
    card.appendChild(
      h("p", { class: "build-empty", text: `No lane build published for ${hero.name}${laneText}.` })
    );
    return card;
  }

  const itemsLabel = h("span", { class: "build-section-label", text: "Items" });
  const items = h("div", { class: "build-items" });
  const rawItems = Array.isArray(activeBuild.items) ? activeBuild.items : [];
  if (rawItems.length === 0) {
    items.appendChild(h("span", { class: "build-empty", text: "No items listed." }));
  } else {
    for (const item of rawItems) {
      items.appendChild(
        h(
          "div",
          { class: "build-item" },
          buildIcon(item?.icon, "?"),
          h("span", { class: "build-strong", text: item?.name ?? "Unknown item" })
        )
      );
    }
  }
  card.appendChild(itemsLabel);
  card.appendChild(items);

  const emblem = activeBuild.emblem ?? {};
  const emblemRow = h(
    "div",
    { class: "build-row" },
    buildIcon(emblem.icon, initials(emblem.name || "E")),
    h(
      "div",
      { class: "build-row-text" },
      h("span", { class: "build-strong", text: emblem.name || "Emblem not listed" }),
      emblem.attrs ? h("span", { class: "build-attrs", text: emblem.attrs }) : null
    )
  );
  card.appendChild(emblemRow);

  const spell = activeBuild.spell ?? {};
  card.appendChild(
    h(
      "div",
      { class: "build-row" },
      buildIcon(spell.icon, initials(spell.name || "S")),
      h(
        "div",
        { class: "build-row-text" },
        h("span", { class: "build-section-label", text: "Battle spell" }),
        h("span", { class: "build-strong", text: spell.name || "Spell not listed" })
      )
    )
  );

  const runes = Array.isArray(activeBuild.runes) ? activeBuild.runes : [];
  if (runes.length > 0) {
    const runeWrap = h("div", { class: "build-runes" });
    for (const rune of runes) {
      runeWrap.appendChild(h("span", { class: "rune-chip", text: rune?.name ?? "Talent" }));
    }
    card.appendChild(
      h(
        "div",
        { class: "build-runes-wrap" },
        h("span", { class: "build-section-label", text: "Talents" }),
        runeWrap
      )
    );
  }

  card.appendChild(
    h("p", {
      class: "build-rates",
      text: `Published pick rate ${formatPercent(activeBuild.pickRate)} · win rate ${formatPercent(
        activeBuild.winRate
      )}`,
    })
  );
  return card;
}

function formatSignedPp(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "\u2014";
  const number = Number(value);
  const rounded = Math.abs(number) < 1e-9 ? 0 : number;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)} pp`;
}

function bucketLabel(bucket) {
  const min = Number(bucket?.min);
  const max = bucket?.max;
  return max === null || max === undefined ? `${min}+` : `${min}\u2013${max}`;
}

function traitsBlock(hero) {
  const traits = hero.traits && typeof hero.traits === "object" ? hero.traits : null;
  const cc = Number(traits?.ccSkills) || 0;
  const hard = Number(traits?.hardCcSkills) || 0;
  const wrap = h("section", { class: "detail-traits", "aria-label": "Skills and crowd control" });
  wrap.appendChild(h("p", { class: "detail-section-title", text: "Skills & crowd control" }));
  const chips = h("div", { class: "traits-row" });
  chips.appendChild(h("span", { class: "trait-chip", text: `CC skills ${cc}` }));
  chips.appendChild(
    h("span", { class: `trait-chip${hard > 0 ? " hard" : ""}`, text: `Hard CC ${hard}` })
  );
  if (!traits) chips.appendChild(h("span", { class: "trait-muted", text: "No skill data" }));
  wrap.appendChild(chips);
  const detailBits = [];
  if (Array.isArray(traits?.hardCcTypes) && traits.hardCcTypes.length > 0) {
    detailBits.push(
      h("span", { class: "trait-detail", text: `Hard CC types: ${traits.hardCcTypes.join(", ")}` })
    );
  }
  if (Array.isArray(traits?.speciality) && traits.speciality.length > 0) {
    detailBits.push(
      h("span", { class: "trait-detail", text: `Speciality: ${traits.speciality.join(", ")}` })
    );
  }
  if (detailBits.length > 0) wrap.appendChild(h("div", { class: "traits-detail-row" }, ...detailBits));
  return wrap;
}

function timingBlock(hero, lane) {
  const wrap = h("section", {
    class: "detail-timing",
    "aria-label": "Historical win rate by game length",
  });
  const curve = lane ? curveForHeroLane(hero, lane) : [];
  const shape = lane
    ? shapeSummary(hero, lane)
    : { earlyWinRate: null, lateWinRate: null, earlyShapePp: null, lateShapePp: null };
  wrap.appendChild(
    h("p", {
      class: "detail-section-title",
      text: `Historical win rate by game length${lane ? ` \u00b7 ${laneLabel(lane)}` : ""}`,
    })
  );
  if (!curve || curve.length === 0) {
    wrap.appendChild(h("p", { class: "placeholder", text: "No timing data" }));
    return wrap;
  }
  const rates = curve.map((bucket) => Number(bucket.winRate)).filter(Number.isFinite);
  const minRate = rates.length ? Math.min(...rates) : 0;
  const maxRate = rates.length ? Math.max(...rates) : 1;
  const pad = maxRate - minRate < 0.005 ? 0.02 : 0;
  const lo = Math.max(0, minRate - pad);
  const hi = Math.min(1, maxRate + pad);
  const span = hi - lo || 0.01;
  const chart = h("div", {
    class: "timing-chart",
    role: "img",
    "aria-label": `Historical win rate by game length for ${hero.name}${
      lane ? ` in ${laneLabel(lane)}` : ""
    }`,
  });
  for (const bucket of curve) {
    const rate = Number(bucket?.winRate);
    const pctValue = Number.isFinite(rate) ? (rate * 100).toFixed(1) : "\u2014";
    const col = h("div", {
      class: "timing-bar-col",
      title: `${bucketLabel(bucket)} min: ${pctValue}%`,
    });
    const track = h("div", { class: "timing-bar-track" });
    const fill = h("div", { class: "timing-bar-fill" });
    fill.style.height = Number.isFinite(rate)
      ? `${Math.max(6, Math.min(100, ((rate - lo) / span) * 100))}%`
      : "0%";
    track.appendChild(fill);
    col.appendChild(track);
    col.appendChild(h("span", { class: "timing-bar-label", text: bucketLabel(bucket) }));
    chart.appendChild(col);
  }
  wrap.appendChild(chart);
  const badges = h("div", { class: "timing-badges" });
  const earlyText =
    shape.earlyWinRate !== null && shape.earlyWinRate !== undefined
      ? `${(shape.earlyWinRate * 100).toFixed(1)}% (shape ${formatSignedPp(shape.earlyShapePp)})`
      : "\u2014";
  const lateText =
    shape.lateWinRate !== null && shape.lateWinRate !== undefined
      ? `${(shape.lateWinRate * 100).toFixed(1)}% (shape ${formatSignedPp(shape.lateShapePp)})`
      : "\u2014";
  badges.appendChild(
    h("span", { class: "timing-badge", text: `Early (10\u201314): ${earlyText}` })
  );
  badges.appendChild(h("span", { class: "timing-badge", text: `Late (18+): ${lateText}` }));
  wrap.appendChild(badges);
  wrap.appendChild(
    h("p", {
      class: "timing-note",
      text: "Historical win rate by game length, not a causal power-spike simulation.",
    })
  );
  return wrap;
}

function poolControl(hero) {
  const current = poolTier(app.pool, hero.id);
  const wrap = h("div", { class: "detail-pool" });
  wrap.appendChild(h("p", { class: "detail-section-title", text: "My pool" }));
  const buttons = h("div", {
    class: "pool-buttons",
    role: "group",
    "aria-label": "My pool tier",
  });
  const options = [
    { value: null, label: "Not in pool" },
    { value: "main", label: "Main" },
    { value: "comfort", label: "Comfort" },
    { value: "learning", label: "Learning" },
  ];
  for (const option of options) {
    const active = (current ?? null) === option.value;
    buttons.appendChild(
      h("button", {
        type: "button",
        class: `pool-btn${active ? " active" : ""}`,
        dataset: {
          action: "set-pool-tier",
          heroId: String(hero.id),
          tier: option.value ?? "",
        },
        "aria-pressed": active ? "true" : "false",
        text: option.label,
      })
    );
  }
  wrap.appendChild(buttons);
  wrap.appendChild(
    h("p", {
      class: "detail-pool-note",
      text: "Pool tiers change pick ordering only; model estimates stay unchanged.",
    })
  );
  return wrap;
}

function renderDetail() {
  const body = $("detail-body");
  const selected = app.draft.selected;
  if (!selected) {
    app.detailContextKey = null;
    app.detailBuildIdx = 0;
    app.detailComboIdx = 0;
    body.replaceChildren(
      h("p", {
        class: "placeholder",
        text: "Select a recommendation to see why and which build to use.",
      })
    );
    return;
  }
  const hero = app.heroById.get(Number(selected.heroId));
  if (!hero) {
    app.detailContextKey = null;
    app.detailBuildIdx = 0;
    app.detailComboIdx = 0;
    body.replaceChildren(h("p", { class: "placeholder", text: "Select a recommendation." }));
    return;
  }

  const mode = selected.tab === "ban" ? "ban" : "pick";
  const isPick = mode === "pick";
  const recs = app.recs;
  const row =
    recs.mode === mode
      ? recs.rows.find(
          (candidate) =>
            Number(candidate.heroId) === Number(hero.id) &&
            (isPick ? candidate.lane === selected.lane : true)
        ) ?? null
      : null;

  const rankTier = activeRankTier();
  const fallbackLane = bestLaneForHero(app.bundle, hero.id, { rankTier });
  const placedLane = isPick ? selected.lane ?? row?.lane ?? null : null;
  // An off-lane pick has no timing curve or build for that lane, so show its usual lane's.
  const offLane = placedLane !== null && !(hero.lanes ?? []).includes(placedLane);
  const buildLane = placedLane !== null && !offLane ? placedLane : fallbackLane;
  const ctxKey = `${hero.id}:${buildLane ?? ""}`;
  if (app.detailContextKey !== ctxKey) {
    app.detailContextKey = ctxKey;
    app.detailBuildIdx = 0;
    app.detailComboIdx = 0;
  }
  const build = buildCardFor(app.bundle, hero.id, buildLane);
  const contextLabel = isPick
    ? selected.lane
      ? `${laneLabel(selected.lane)} pick${offLane ? " (off-lane)" : ""}`
      : "Pick target"
    : "Ban target";

  const nodes = [];
  nodes.push(
    h(
      "div",
      { class: "detail-head" },
      portraitEl(hero),
      h(
        "div",
        { class: "detail-identity" },
        h("p", { class: "eyebrow", text: "Hero detail" }),
        h("h3", { class: "detail-name", text: hero.name }),
        h(
          "div",
          { class: "detail-tags" },
          h("span", { class: "context-chip", text: contextLabel }),
          h("span", {
            class: "muted",
            text: `${hero.roles.map(roleLabel).join(" / ")} · ${hero.lanes
              .map(laneLabel)
              .join(" / ")}`,
          })
        )
      )
    )
  );

  if (row && isPick) {
    nodes.push(
      h(
        "div",
        { class: "detail-metric" },
        h("span", { class: "detail-prob", text: formatPercent(row.probability) }),
        h("span", { class: "detail-prob-label", text: "Model estimate" }),
        swingChip(row.swingPp)
      )
    );
    const blindInfo = blindSafetyInfo(row);
    if (blindInfo) {
      nodes.push(
        h("p", {
          class: `detail-note detail-blind ${blindInfo.level}`,
          text: `Counter drop: \u2212${Number(row.counterDropPp).toFixed(1)} pp (${blindInfo.label})`,
        })
      );
    }
    nodes.push(
      h("p", {
        class: "detail-note",
        text: row.worstReply
          ? `Worst reply: ${heroName(row.worstReply.heroId)}. The estimate is after that reply and neutrally filling the rest of the draft.`
          : "No enemy picks left; the estimate is after neutrally filling the rest of the draft.",
      })
    );
  } else if (row && mode === "ban") {
    nodes.push(
      h(
        "div",
        { class: "detail-metric" },
        h("span", { class: "detail-prob", text: formatPercent(row.ourProbabilityAfter) }),
        h("span", { class: "detail-prob-label", text: "Our estimate after ban + enemy reply" })
      )
    );
    const replyText = row.enemyBestReply
      ? `Their best remaining pick is ${heroName(row.enemyBestReply.heroId)} (${formatPercent(
          row.enemyProbabilityAfter
        )} enemy win estimate).`
      : "No legal enemy pick remains.";
    nodes.push(
      h("p", {
        class: "detail-note",
        text: `Denies ${banValueText(row)} of enemy threat-pool value. ${replyText}`,
      })
    );
  } else {
    nodes.push(
      h("p", {
        class: "detail-note",
        text: "Board selection — showing hero details and a reference build. Select a recommendation row to see its model estimate and breakdown.",
      })
    );
  }

  if (hero.rankStats && typeof hero.rankStats === "object") {
    const detailTier = activeLensKey() === "pro" ? DEFAULT_RANK_TIER : rankTier;
    const stats = heroRankStats(hero, detailTier);
    const mom = heroMomentum(hero, detailTier);
    const momBits = [];
    if (mom.wrDeltaPp !== null) {
      momBits.push(`${mom.wrDeltaPp >= 0 ? "+" : ""}${mom.wrDeltaPp.toFixed(1)} pp WR`);
    }
    if (mom.banDeltaPp !== null) {
      momBits.push(`${mom.banDeltaPp >= 0 ? "+" : ""}${mom.banDeltaPp.toFixed(1)} pp ban`);
    }
    const allTiersTip = (app.bundle?.meta?.rankMeta?.tiers ?? RANK_TIERS)
      .map((t) => {
        const s = heroRankStats(hero, t);
        return `${rankTierLabel(t)}: ${formatPercent(s.winRate)} WR, ${formatPercent(s.banRate)} ban`;
      })
      .join(" | ");
    nodes.push(
      h("p", {
        class: "detail-rank-line",
        title: allTiersTip,
        text: `${rankTierLabel(detailTier)}: ${formatPercent(stats.winRate)} WR \u00b7 ${formatPercent(
          stats.banRate
        )} ban${momBits.length ? ` (${momBits.join(", ")} \u00b7 ${momentumBasisLabel()})` : ""}`,
      })
    );
  }

  if (offLane) {
    nodes.push(
      h("p", {
        class: "detail-note",
        text: `${hero.name} is playing off-lane in ${laneLabel(placedLane)}. The win estimate counts the hero as picked; timing and build below use their usual ${
          fallbackLane ? laneLabel(fallbackLane) : "lane"
        } data.`,
      })
    );
  }
  nodes.push(poolControl(hero));
  nodes.push(traitsBlock(hero));
  const profileEl = profileBlock(hero);
  if (profileEl) nodes.push(profileEl);
  nodes.push(timingBlock(hero, buildLane));
  const proIntelEl = proIntelBlock(hero, selected);
  if (proIntelEl) nodes.push(proIntelEl);
  const combosEl = combosBlock(hero);
  if (combosEl) nodes.push(combosEl);

  if (row) {
    nodes.push(h("p", { class: "detail-section-title", text: "Why (worst-case reply board)" }));
    const explainTier = activeLensKey() === "pro" ? DEFAULT_RANK_TIER : rankTier;
    const described = describeBreakdown(app.bundle, row.breakdown, {
      maxPerSide: 4,
      rankTier: explainTier,
    });
    const entries = [...described.positives, ...described.negatives];
    if (entries.length === 0) {
      nodes.push(
        h("p", {
          class: "placeholder",
          text: "Balanced draft — no component moves the estimate by 0.005 or more.",
        })
      );
    } else {
      const maxAbs = Math.max(...entries.map((entry) => Math.abs(entry.contribution)), 1e-9);
      const list = h("div", { class: "breakdown" });
      for (const entry of entries) {
        const positive = entry.contribution > 0;
        const track = h("span", { class: "breakdown-bar" });
        const fill = h("span", { class: `breakdown-fill ${positive ? "pos" : "neg"}` });
        fill.style.width = `${Math.max(4, Math.round((Math.abs(entry.contribution) / maxAbs) * 100))}%`;
        track.appendChild(fill);
        list.appendChild(
          h(
            "div",
            { class: "breakdown-row" },
            h("span", { class: "breakdown-label", text: entry.label }),
            track,
            h("span", {
              class: `breakdown-value ${positive ? "pos-text" : "neg-text"}`,
              text: `${positive ? "+" : ""}${entry.contribution.toFixed(2)}`,
            })
          )
        );
      }
      nodes.push(list);
    }
  }

  const buildVariants = resolveBuildVariants(app.bundle, build);
  const activeBuildIdx =
    buildVariants.length > 0
      ? Math.min(Math.max(0, app.detailBuildIdx), buildVariants.length - 1)
      : 0;
  nodes.push(
    buildSection(hero, buildLane ?? (isPick ? selected.lane ?? null : null), build, {
      variants: buildVariants,
      activeIdx: activeBuildIdx,
    })
  );
  if (isPick) {
    const counter = counterBuildFor(hero.id, placedLane);
    if (counter) {
      nodes.push(counterBuildSection(hero, counter, { viewingAltBuild: activeBuildIdx > 0 }));
    }
  }
  body.replaceChildren(...nodes);
}

function profileBlock(hero) {
  const summary = heroProfileSummary(hero);
  if (!summary) return null;
  const card = h("section", { class: "profile-card", "aria-label": "Hero combat profile" });
  if (summary.ratings.length > 0) {
    const meters = h("div", { class: "profile-meters" });
    for (const axis of summary.ratings) {
      const fill = h("span", { class: `profile-bar-fill ${axis.key}` });
      fill.style.width = `${axis.value}%`;
      meters.appendChild(
        h(
          "div",
          { class: "profile-meter" },
          h("span", { class: "profile-meter-label", text: axis.label }),
          h("span", { class: "profile-bar" }, fill),
          h("span", { class: "profile-meter-val", text: String(axis.value) })
        )
      );
    }
    card.appendChild(meters);
  }
  if (summary.skillOrder.length > 0) {
    card.appendChild(
      h(
        "p",
        { class: "profile-skill-order" },
        h("span", { class: "profile-order-label", text: "Skill max:" }),
        h("span", { class: "profile-order-chain", text: summary.skillOrder.join(" \u2192 ") })
      )
    );
  }
  return card;
}

function combosBlock(hero) {
  const combos = heroCombos(hero);
  if (combos.length === 0) return null;
  const activeIdx = Math.min(Math.max(0, app.detailComboIdx), combos.length - 1);
  const active = combos[activeIdx];
  const card = h("section", { class: "combo-card", "aria-label": "Skill combos" });
  const tabs =
    combos.length > 1
      ? h(
          "div",
          { class: "combo-tabs", role: "group", "aria-label": "Combo phase" },
          ...combos.map((combo, idx) =>
            h("button", {
              class: `combo-tab-btn${idx === activeIdx ? " active" : ""}`,
              type: "button",
              "data-action": "select-combo-tab",
              "data-index": String(idx),
              "aria-pressed": idx === activeIdx ? "true" : "false",
              text: combo.title,
            })
          )
        )
      : h("span", { class: "combo-phase-label", text: active.title });

  card.appendChild(
    h(
      "div",
      { class: "combo-head" },
      h("span", { class: "combo-eyebrow", text: "Skill combos" }),
      tabs
    )
  );

  if (active.steps.length > 0) {
    const chain = h("div", { class: "combo-steps" });
    active.steps.forEach((step, idx) => {
      if (idx > 0) chain.appendChild(h("span", { class: "combo-arrow", text: "\u2192" }));
      const keyLower = step.key.toLowerCase();
      const tone =
        keyLower === "ult" ? " ult" : keyLower === "ba" ? " ba" : keyLower === "pass" ? " pass" : "";
      chain.appendChild(
        h("span", {
          class: `combo-pill${tone}`,
          title: step.name,
          text: step.key,
        })
      );
    });
    card.appendChild(chain);
    const legend = comboLegendEntries(active.steps);
    if (legend.length > 0) {
      card.appendChild(h("p", { class: "combo-legend", text: legend.join(" \u00b7 ") }));
    }
  }
  if (active.desc) {
    card.appendChild(h("p", { class: "combo-desc", text: active.desc }));
  }
  return card;
}

function proIntelBlock(hero, selected) {
  const perspective = detailPerspective(selected, app.draft);
  const intel = heroProIntel(app.bundle, hero, app.draft, { perspective });
  if (!intel) return null;

  const formatSignedPp = (pp) => {
    const val = Number(pp) || 0;
    const sign = val > 0 ? "+" : val < 0 ? "\u2212" : "";
    return `${sign}${Math.abs(val).toFixed(1)} pp`;
  };

  const card = h("section", { class: "pro-intel-card", "aria-label": "Pro draft intel" });
  const head = h(
    "div",
    { class: "pro-intel-head" },
    h("span", { class: "pro-intel-eyebrow", text: "Pro draft intel" }),
    intel.lanes?.isFlex ? h("span", { class: "pro-flex-badge", text: "Pro flex" }) : null
  );
  card.appendChild(head);

  if (intel.boardAlerts.length > 0) {
    card.appendChild(
      h(
        "div",
        { class: "pro-intel-alerts" },
        ...intel.boardAlerts.map((alert) =>
          h("span", {
            class: `pro-intel-alert ${alert.tone}`,
            text: `${alert.label}: ${alert.name} (${formatPercent(alert.winRate)}, ${alert.games}g)`,
          })
        )
      )
    );
  }

  const duoMatchTone = intel.perspective === "enemy" ? "bad" : "good";
  const counterMatchTone = intel.perspective === "enemy" ? "good" : "bad";

  if (intel.duos.length > 0) {
    card.appendChild(
      h(
        "div",
        { class: "pro-intel-row" },
        h("span", { class: "pro-intel-label", text: "Best pro duos" }),
        h(
          "div",
          { class: "pro-intel-chips" },
          ...intel.duos.map((entry) =>
            h("span", {
              class: `pro-intel-chip duo${entry.matchedOnBoard ? ` matched ${duoMatchTone}` : ""}`,
              text: `${entry.name} ${formatPercent(entry.winRate)} (${formatSignedPp(entry.liftPp)}, ${entry.games}g)`,
            })
          )
        )
      )
    );
  }

  if (intel.counters.length > 0) {
    card.appendChild(
      h(
        "div",
        { class: "pro-intel-row" },
        h("span", { class: "pro-intel-label", text: "Toughest pro opps" }),
        h(
          "div",
          { class: "pro-intel-chips" },
          ...intel.counters.map((entry) =>
            h("span", {
              class: `pro-intel-chip counter${entry.matchedOnBoard ? ` matched ${counterMatchTone}` : ""}`,
              text: `vs ${entry.name} ${formatPercent(entry.winRate)} (${formatSignedPp(entry.liftPp)}, ${entry.games}g)`,
            })
          )
        )
      )
    );
  }

  if (intel.lanes) {
    const splits = intel.lanes.lanes
      .map((entry) => `${laneLabel(entry.lane)} ${Math.round(entry.share * 100)}%`)
      .join(" \u00b7 ");
    card.appendChild(
      h("p", {
        class: "pro-intel-lanes",
        text: `MPL ID S18 lanes (${intel.lanes.games}g): ${splits}`,
      })
    );
  }

  const proIntelMeta = app.bundle?.meta?.proIntel ?? {};
  const parts = [];
  if (intel.duos.length > 0 || intel.counters.length > 0) {
    const m = proIntelMeta.matchups ?? {};
    const sampleGames = Number.isFinite(Number(m.games)) ? `${Number(m.games).toLocaleString()}g, ` : "";
    const minG = Number.isFinite(Number(m.minGames)) ? Number(m.minGames) : 20;
    parts.push(`2025\u20132026 S+A pro sample (${sampleGames}n \u2265 ${minG})`);
  }
  if (intel.lanes) {
    const ls = proIntelMeta.laneSplits ?? {};
    const lsGames = Number.isFinite(Number(ls.games)) ? `${Number(ls.games)}g, ` : "";
    parts.push(`MPL ID S18 lane splits (${lsGames}CC BY 4.0)`);
  }
  card.appendChild(
    h("p", {
      class: "pro-intel-note",
      text: `${parts.join("; ")}. Descriptive only \u2014 does not alter model estimates.`,
    })
  );
  return card;
}

const THREAT_LABELS = {
  marksman: "marksman",
  twoMarksmen: "two marksmen",
  magic: "magic damage",
  sustain: "sustain",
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
  if (!result.available) return null;
  const entry = result.byLane[placed.lane];
  // No item data for this hero: show nothing rather than "no swap needed".
  return entry?.advice ? { result, entry } : null;
}

function counterBuildSection(hero, { result, entry }, { viewingAltBuild = false } = {}) {
  const bundle = app.bundle;
  const itemName = (id) => bundle.items?.[String(id)]?.name ?? `Item ${id}`;
  const heroName = (id) => app.heroById.get(Number(id))?.name ?? `Hero ${id}`;
  const card = h("section", { class: "build-card counter-block", "aria-label": "Swaps vs this enemy" });
  const profileText = enemyProfileText(bundle, result.profile, { names: false });
  const headerSub = [profileText, viewingAltBuild ? "based on Build 1" : ""]
    .filter(Boolean)
    .join(" \u00b7 ");
  card.appendChild(
    h(
      "div",
      { class: "build-head" },
      h("span", { class: "build-eyebrow", text: "vs this enemy" }),
      headerSub ? h("span", { class: "counter-profile", text: `(${headerSub})` }) : null
    )
  );

  for (const swap of entry.swaps) {
    const evidence =
      swap.threat === "sustain"
        ? Number.isFinite(swap.evidence?.teamShare)
          ? `${Math.round(swap.evidence.teamShare * 100)}% of pro teams carry an anti-heal item.`
          : ""
        : `Pro ${ROLE_PLURAL_LOWER[swap.evidence.role] ?? `${swap.evidence.role}s`} facing ${
            THREAT_FACING[swap.threat]
          } build it ${Math.round(swap.evidence.with * 100)}% of games (${Math.round(
            swap.evidence.without * 100
          )}% without).`;
    card.appendChild(
      h(
        "div",
        { class: "counter-swap" },
        h(
          "p",
          { class: "counter-swap-line" },
          h("span", { class: "build-strong", text: `Swap ${itemName(swap.out)} \u2192 ${itemName(swap.in)}` }),
          h("span", {
            class: "counter-reason muted",
            text: `${THREAT_LABELS[swap.threat]}: ${swap.because.map(heroName).join(", ")}`,
          })
        ),
        evidence ? h("p", { class: "counter-evidence", text: evidence }) : null
      )
    );
  }

  for (const note of entry.notes) {
    const text =
      note.kind === "alreadyInBuild"
        ? `Already in build: ${itemName(note.itemId)} (${THREAT_LABELS[note.threat]}).`
        : `No slot free for ${THREAT_LABELS[note.threat]} (core items 2\u20133 already counter other threats).`;
    card.appendChild(h("p", { class: "counter-note", text }));
  }

  const antiHeal = result.antiHeal;
  if (antiHeal.status === "covered") {
    const who = antiHeal.heroId === entry.heroId ? "this hero" : heroName(antiHeal.heroId);
    card.appendChild(
      h("p", { class: "counter-note", text: `Anti-heal: covered by ${itemName(antiHeal.itemId)} (${who}).` })
    );
  } else if (antiHeal.status === "assigned") {
    card.appendChild(h("p", { class: "counter-note", text: `Anti-heal: ${heroName(antiHeal.heroId)} takes it.` }));
  } else if (antiHeal.status === "none") {
    card.appendChild(
      h("p", { class: "counter-note", text: "Anti-heal: no one on your team usually builds it." })
    );
  }

  // "No swap needed" only when nothing was left uncovered (a full build is not "no need").
  if (entry.swaps.length === 0 && !entry.notes.some((note) => note.kind === "noSlot")) {
    const open = Math.max(0, 5 - result.profile.heroIds.length);
    card.appendChild(
      h("p", {
        class: "build-empty",
        text: `No swap needed against this enemy yet${open > 0 ? ` \u00b7 ${open} enemy ${open === 1 ? "pick" : "picks"} still open` : ""}`,
      })
    );
  }
  const games = Number(bundle.counterEvidence?.games) || 0;
  const range = bundle.counterEvidence?.dateRange;
  card.appendChild(
    h("p", {
      class: "build-source",
      text: `From Rone item data, player guides and ${games} pro games${
        range?.from && range?.to ? ` (${range.from} to ${range.to})` : ""
      }. Suggestions, not a win promise.`,
    })
  );
  return card;
}

function metricCell(value, digits = 4) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : "—";
}

function accuracyCell(value) {
  const number = Number(value);
  return Number.isFinite(number) ? formatPercent(number) : "—";
}

function tableCell(text, className = "") {
  return h("td", { class: className, text });
}

function renderHowBody() {
  const bundle = app.bundle;
  const meta = bundle.meta ?? {};
  const model = bundle.model ?? {};
  const metrics = model.metrics ?? {};
  const training = model.training ?? {};
  const selected = metrics.selected ?? {};
  const proData = meta.proData ?? {};
  const nodes = [];

  const fetchedAt = meta.dataFetchedAt ?? {};
  const fetchedCopy =
    fetchedAt.oldest && fetchedAt.latest
      ? fetchedAt.oldest === fetchedAt.latest
        ? `, data fetched ${fetchedAt.latest}`
        : `, data fetched ${fetchedAt.oldest} \u2192 ${fetchedAt.latest}`
      : "";
  const seasons = Object.keys(proData.seasons ?? {})
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const seasonRange = seasons.length
    ? `S${seasons[0]}\u2013S${seasons[seasons.length - 1]}`
    : "S16\u2013S18";
  const leagueCopy = Object.entries(proData.leagues ?? {})
    .map(([league, count]) => `${league} ${count}`)
    .join(" \u00b7 ");
  const seasonCopy = Object.entries(proData.seasons ?? {})
    .map(([season, count]) => `S${season} ${count}`)
    .join(" \u00b7 ");
  const dateRange = proData.dateRange ?? {};
  const skippedReasons = Object.entries(proData.skippedReasons ?? {})
    .map(([reason, count]) => `${reason.replace(/_/g, " ")} ${count}`)
    .join(", ");
  const unresolvedBans = Array.isArray(proData.unresolvedBanNames)
    ? proData.unresolvedBanNames
    : [];
  const unresolvedBanCopy = unresolvedBans.length
    ? `; unresolved ban name${unresolvedBans.length > 1 ? "s" : ""} omitted from ban counts: ${unresolvedBans.join(", ")}`
    : "";
  const blueWinRate = Number.isFinite(Number(proData.blueWinRate))
    ? formatPercent(Number(proData.blueWinRate))
    : "\u2014";
  const csvSha = String(proData.csvSha256 ?? "");
  const csvShaCopy = csvSha ? `${csvSha.slice(0, 12)}\u2026` : "\u2014";
  const proGames = proData.games ?? meta.proGameCount ?? metrics.nGames ?? "\u2014";
  const proSeries = proData.series ?? meta.proSeriesCount ?? metrics.nSeries ?? "\u2014";
  const hasTierBreakdown =
    Number.isFinite(Number(proData.sTierGames)) && Number.isFinite(Number(proData.aTierGames));
  const tierCopy = hasTierBreakdown
    ? ` (${proData.sTierGames} S-tier incl. ${proData.tier1Games ?? proData.sTierGames} Tier-1 MPL/MSC/M-Series, ${proData.aTierGames} A-tier)`
    : "";

  nodes.push(
    h("p", {
      text: `Draft Room combines Rone Arena live data with Liquipedia pro draft outcomes. Rone Arena supplies the current Mythic aggregate rates, hero skills/tags, lane win-rate timelines, pair effects and reference builds (generated ${meta.generatedAt ?? "\u2014"}, mythic snapshot ${meta.snapshotDate ?? "\u2014"}${fetchedCopy}). Pro training data comes from Liquipedia 2024\u20132026 S-tier and A-tier tournaments (MPL ${seasonRange}, MSC, M-series and regional leagues): ${proGames} valid games in ${proSeries} series${tierCopy} (${proData.skippedRows ?? "\u2014"} invalid base CSV rows skipped${skippedReasons ? `: ${skippedReasons}` : ""}${unresolvedBanCopy}). Dates ${dateRange.oldest ?? "\u2014"} \u2192 ${dateRange.latest ?? "\u2014"}; leagues ${leagueCopy || "\u2014"}; MPL seasons ${seasonCopy || "\u2014"}; Blue side won ${blueWinRate} of games (context only \u2014 side is not a model input). The snapshot date is the fetch date of the oldest cached Rone response used; a cached rebuild does not advance it.`,
    })
  );

  const coverage = metrics.heroCoverage ?? {};
  const stats = [
    ["Heroes", String(meta.heroCount ?? bundle.heroes.length)],
    ["Pro games", String(proGames)],
    ["Pro series", String(proSeries)],
    ["Pro leagues / seasons", `${leagueCopy || "\u2014"} / ${seasonCopy || "\u2014"}`],
    ["Rone snapshot", String(meta.snapshotDate ?? "\u2014")],
    [
      "Hero coverage",
      `${coverage.heroesWithAnyPick ?? "\u2014"} / ${coverage.totalHeroes ?? meta.heroCount ?? "\u2014"} seen in training`,
    ],
  ];
  nodes.push(
    h(
      "div",
      { class: "how-meta-grid" },
      ...stats.map(([label, value]) =>
        h(
          "div",
          { class: "how-stat" },
          h("span", { class: "how-stat-label", text: label }),
          h("span", { class: "how-stat-value", text: value })
        )
      )
    )
  );

  const rankedMeta = metrics.rankedLens ?? null;
  if (rankedMeta) {
    nodes.push(h("h3", { text: "Ranked (Mythic) lens — current-patch empirical model" }));
    const spread = rankedMeta.boardSpread ?? {};
    const weights = rankedMeta.weights ?? {};
    nodes.push(
      h("p", {
        text: `Default lens for ranked drafting. Combines current-patch Mythic hero win-rate priors, 100%-dense ally synergy and enemy counter matrices (per-slot reliability shrinkage ${
          rankedMeta.metaPickShrink ?? 0.002
        }), and non-linear frontline/hard-CC guardrails: meta ${weights.meta ?? 0.6}, ally ${
          weights.ally_synergy ?? 1.8
        }, counter ${weights.counter_edge ?? 2.2}, frontline ${weights.frontline ?? 0.06}, hard CC ${
          weights.hard_cc ?? 0.04
        }. This is an empirical-Bayes current-patch ladder model (not fit on ranked game outcomes). Across the ${
          metrics.nGames ?? proGames
        } historical 5v5 boards its estimates span ${formatPercent(spread.p05 ?? 0.41)}–${formatPercent(
          spread.p95 ?? 0.58
        )} (5th–95th percentile; 1st–99th ${formatPercent(spread.p01 ?? 0.37)}–${formatPercent(
          spread.p99 ?? 0.62
        )}).`,
      })
    );
    const proCheck = rankedMeta.proCheck ?? {};
    const checkRows = [];
    if (proCheck.chronologicalHoldout) {
      checkRows.push([
        `Ranked lens on latest MPL holdout (${proCheck.chronologicalHoldout.n ?? "\u2014"} recent games)`,
        proCheck.chronologicalHoldout.logLoss,
        proCheck.chronologicalHoldout.brier,
        proCheck.chronologicalHoldout.accuracy,
        proCheck.chronologicalHoldout.n,
      ]);
    }
    if (proCheck.allGames) {
      checkRows.push([
        "Ranked lens on all pro training games (includes older patches)",
        proCheck.allGames.logLoss,
        proCheck.allGames.brier,
        proCheck.allGames.accuracy,
        proCheck.allGames.n,
      ]);
    }
    if (checkRows.length > 0) {
      const rTable = h("table", { class: "how-table" });
      rTable.appendChild(
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { text: "Cross-check on MPL games" }),
            h("th", { class: "num", text: "Log loss" }),
            h("th", { class: "num", text: "Brier" }),
            h("th", { class: "num", text: "Accuracy" }),
            h("th", { class: "num", text: "Games" })
          )
        )
      );
      const rBody = h("tbody", {});
      for (const [label, ll, br, acc, n] of checkRows) {
        rBody.appendChild(
          h(
            "tr",
            {},
            h("td", { text: label }),
            tableCell(metricCell(ll), "num"),
            tableCell(metricCell(br), "num"),
            tableCell(accuracyCell(acc), "num"),
            tableCell(Number.isFinite(Number(n)) ? String(Number(n)) : "\u2014", "num")
          )
        );
      }
      rTable.appendChild(rBody);
      nodes.push(h("div", { class: "how-table-wrap" }, rTable));
    }
  }

  const cvScopeLabel =
    metrics.cvEvalScope === "tier1" ? " — Tier-1 MPL/MSC/M-Series evaluation" : "";
  nodes.push(h("h3", { text: `Pro (MPL) lens — validation (grouped by series${cvScopeLabel})` }));
  const baselines = metrics.baselines ?? {};
  const variants = metrics.variants ?? {};
  const cv = metrics.cv ?? {};
  const cvElo = metrics.cvEloPlusDraft ?? null;
  const chrono = metrics.chronological ?? {};
  const chronoElo = chrono.eloPlusDraft ?? null;
  const chronoDraft = chrono.draftOnly ?? chrono;
  const modelKind = metrics.modelKind ?? selected.kind ?? training.modelKind ?? "\u2014";
  const otherVariantKey = modelKind === "hero_only" ? "full" : "tunedHeroOnly";
  const otherVariantLabel =
    modelKind === "hero_only" ? "Tuned full model (not selected)" : "Tuned hero-only model (not selected)";
  const otherVariantBlock = variants[otherVariantKey] ?? {};
  const otherVariantElo = otherVariantBlock.eloPlusDraft ?? null;
  const otherVariantDraft = otherVariantBlock.draftOnly ?? otherVariantBlock;

  const makeValidationTable = (heading, tableRows) => {
    const tbl = h("table", { class: "how-table" });
    tbl.appendChild(
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { text: heading }),
          h("th", { class: "num", text: "Log loss" }),
          h("th", { class: "num", text: "Brier" }),
          h("th", { class: "num", text: "Accuracy" }),
          h("th", { class: "num", text: "Games" })
        )
      )
    );
    const body = h("tbody", {});
    for (const [label, logLoss, brier, accuracy, games] of tableRows) {
      body.appendChild(
        h(
          "tr",
          {},
          h("td", { text: label }),
          tableCell(metricCell(logLoss), "num"),
          tableCell(metricCell(brier), "num"),
          tableCell(accuracyCell(accuracy), "num"),
          tableCell(Number.isFinite(Number(games)) ? String(Number(games)) : "\u2014", "num")
        )
      );
    }
    tbl.appendChild(body);
    return h("div", { class: "how-table-wrap" }, tbl);
  };

  if (cvElo && baselines.eloOnly) {
    const eloRows = [
      [
        "Team Elo only (pre-series baseline)",
        baselines.eloOnly.logLoss,
        baselines.eloOnly.brier,
        baselines.eloOnly.accuracy,
        baselines.eloOnly.n,
      ],
      [
        "Elo + Draft (selected, residual-calibrated)",
        cvElo.logLoss,
        cvElo.brier,
        cvElo.accuracy,
        cvElo.n,
      ],
      [
        `Elo + Draft — ${otherVariantLabel}`,
        otherVariantElo?.logLoss,
        otherVariantElo?.brier,
        otherVariantElo?.accuracy,
        otherVariantElo?.n,
      ],
      [
        `Chronological holdout — Elo + Draft (${chrono.nTrain ?? "\u2014"} train)`,
        chronoElo?.logLoss,
        chronoElo?.brier,
        chronoElo?.accuracy,
        chrono.nTest,
      ],
    ];
    nodes.push(makeValidationTable("With Team Elo (pro de-confounding likelihood)", eloRows));
  }

  const draftRows = [
    ["Draft-only CV (selected, elo = 0)", cv.logLoss, cv.brier, cv.accuracy, cv.n],
    [
      `Draft-only CV — ${otherVariantLabel}`,
      otherVariantDraft.logLoss,
      otherVariantDraft.brier,
      otherVariantDraft.accuracy,
      otherVariantDraft.n,
    ],
    [
      "Constant 50% probability",
      baselines.constant50?.logLoss,
      baselines.constant50?.brier,
      baselines.constant50?.accuracy,
      baselines.constant50?.n,
    ],
    [
      "Mythic prior only",
      baselines.metaOnly?.logLoss,
      baselines.metaOnly?.brier,
      baselines.metaOnly?.accuracy,
      baselines.metaOnly?.n,
    ],
    [
      "Hero strength only (fixed v1 baseline)",
      baselines.heroOnly?.logLoss,
      baselines.heroOnly?.brier,
      baselines.heroOnly?.accuracy,
      baselines.heroOnly?.n,
    ],
    [
      `Chronological holdout — Draft-only (${chrono.nTrain ?? "\u2014"} train)`,
      chronoDraft?.logLoss,
      chronoDraft?.brier,
      chronoDraft?.accuracy,
      chrono.nTest,
    ],
  ];
  nodes.push(makeValidationTable("Draft-only (elo = 0, equal-skill inference)", draftRows));

  const fallbackInfo = metrics.unseenHeroFallback ?? {};
  nodes.push(
    h("p", {
      class: "how-callout",
      text: `Pro MPL training controls for pre-series Team Elo (K=${
        training.eloK ?? 32
      }) so draft weights are de-confounded from team skill, then sets Elo diff = 0 for equal-skill drafting. Grouped CV selected ${modelKind} (half-life ${
        selected.halfLifeDays ?? "uniform"
      } days; Elo+Draft CV ${metricCell(cvElo?.logLoss)} vs ${metricCell(
        baselines.eloOnly?.logLoss
      )} Elo-only; Draft-only chronological holdout ${metricCell(
        chronoDraft?.logLoss
      )} vs 0.6931 constant). ${fallbackInfo.count ?? 0} MPL-unseen heroes fall back to scaled Mythic prior (scale ${metricCell(
        fallbackInfo.scale ?? 0,
        3
      )}). Treat every probability as a model estimate, not a guaranteed win rate.`,
    })
  );

  const calibration = Array.isArray(metrics.calibration) ? metrics.calibration : [];
  nodes.push(h("h3", { text: "Calibration (Pro MPL draft-only out-of-fold, elo = 0)" }));
  if (calibration.length === 0) {
    nodes.push(h("p", { class: "placeholder", text: "No calibration bins available." }));
  } else {
    const calTable = h("table", { class: "how-table" });
    calTable.appendChild(
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", { text: "Estimated range" }),
          h("th", { class: "num", text: "Games" }),
          h("th", { class: "num", text: "Mean estimate" }),
          h("th", { class: "num", text: "Observed win rate" })
        )
      )
    );
    const calBody = h("tbody", {});
    for (const bin of calibration) {
      calBody.appendChild(
        h(
          "tr",
          {},
          h("td", {
            text: `${formatPercent(bin.lo)} \u2013 ${formatPercent(bin.hi)}`,
          }),
          tableCell(String(bin.n), "num"),
          tableCell(accuracyCell(bin.predicted), "num"),
          tableCell(accuracyCell(bin.observed), "num")
        )
      );
    }
    calTable.appendChild(calBody);
    nodes.push(h("div", { class: "how-table-wrap" }, calTable));
    nodes.push(
      h("p", {
        class: "muted",
        text: "Bins group out-of-fold predictions by estimated probability; observed is the actual win rate within each bin.",
      })
    );
  }

  nodes.push(h("h3", { text: "Pro (MPL) model settings" }));
  const fittingCopy =
    modelKind === "hero_only"
      ? "hero weights are fitted from Liquipedia pro games while ally synergy, counter and composition terms are zeroed because the tuned hero-only variant won grouped CV selection"
      : "ally synergy, counter matchups and composition terms are fitted from Liquipedia pro games";
  nodes.push(
    h("p", {
      text: `Symmetric logistic model with pre-series Team Elo de-confounding (K=${
        training.eloK ?? 32
      }, elo_diff = 0 at draft inference): hero weights shrink toward a scaled Mythic win-rate prior; ${fittingCopy}. Grid points and variant choice use residual-calibrated Elo + Draft out-of-fold log loss (T_elo_draft ${metricCell(
        metrics.eloDraftTemperature,
        3
      )}); live probabilities use Draft-only temperature ${metricCell(
        metrics.temperature ?? model.temperature,
        3
      )}. Selected variant ${modelKind}; half-life ${
        selected.halfLifeDays ?? training.halfLifeDays ?? "uniform"
      } days, A-tier weight ${
        selected.aTierWeight ?? training.aTierWeight ?? 1
      }, gamma ${selected.gamma ?? training.gamma ?? "\u2014"}, L2 hero ${
        selected.l2Hero ?? training.l2Hero ?? "\u2014"
      }, L2 other ${selected.l2Other ?? training.l2Other ?? "\u2014"}; ${
        training.folds ?? "\u2014"
      } grouped folds by series, seed ${training.seed ?? "\u2014"}, trained on ${
        training.nGames ?? metrics.nGames ?? "\u2014"
      } games from ${training.nSeries ?? metrics.nSeries ?? "\u2014"} series (data source ${
        training.dataSource ?? "\u2014"
      }; CSV SHA-256 ${csvShaCopy}).`,
    })
  );

  nodes.push(h("h3", { text: "What this model can and cannot know" }));
  const limits = [
    "Training outcomes are 2024\u20132026 Liquipedia S-tier and A-tier pro games, not your ranked games (evaluated on Tier-1 MPL/MSC/M-Series series; 13 invalid base CSV rows are skipped and one unresolved ban name val is omitted from ban counts). Hero pro pick and ban rates in Meta & pool still describe MPL S16\u2013S18 only.",
    "Pro draft intel in Hero detail shows empirical-Bayes shrunk 2025\u20132026 S+A pro duos and toughest opponents (n \u2265 20) plus MPL Indonesia S18 lane splits (n \u2265 5, derived from slot-role order 1=Exp to 5=Gold, not chronological pick order). It is descriptive evidence only and never modifies model probabilities.",
    `Pro records contain final five-hero lineups and per-side bans, not chronological pick order; bans are not model inputs. The model learns hero and composition value and treats both teams symmetrically (no Blue/Red side intercept; the ${blueWinRate} Blue win rate in this sample is context only).`,
    "Unknown future picks are filled by a deterministic neutral-completion heuristic, not a forecast of what either team will actually take.",
    "Pick and ban values use one adversarial reply from a lens- and counter-aware shortlist and then neutral completion; bans score weighted denial across the enemy's top threat pool, and unplaced Enemy Flex picks are resolved jointly into open lanes. This is not a full draft simulator.",
    "The WIN/LOSE draft prediction is a threshold call on the calibrated model estimate for your side: partial boards are filled by neutral completion and averaged over both starting orders; 50% is even, above is WIN and below is LOSE. It is an estimate, not a guarantee.",
    "CC and hard-CC counts are derived from Moonton skill tags/descriptions with a curated keyword table; they are analysis heuristics, not frame-perfect combat simulation. Early/late timing compares historical win rate by game length, not a causal power spike.",
    "Pool tiers (Main +2.0, Comfort +1.0, Learning +0.5 pp) and Prefer my pool change pick ordering only; the displayed calibrated estimate never changes. Pool-only filtering and lane focus apply to Pick for me only; Draft strategy always covers all lanes.",
    "Ranked bans are blind, so the same hero can be banned by both teams; duplicate bans consume one slot per side, are marked wasted, and remove the hero once.",
    "Reference builds (up to 3 published builds per hero-lane), combat ratings, skill max priority, and official skill combos come from Rone Arena reference data, not the draft model. Sound cues are original synthesized Web Audio tones, not Moonton audio.",
    "In Ranked mode, the selected Rank tier swaps hero priors and neutral-completion lane scores using Rone's 7-day bracket stats (Epic through Glory); teammate synergy, counter matchups, and lane timelines remain Mythic-wide because Rone publishes academy pairs for Mythic only. Pro · MPL ignores Rank tier. Momentum badges compare 7-day rates against the previous weekly snapshot when available, or against the 30-day window otherwise.",
    "Every probability shown is a model estimate of draft strength, not a guarantee or an official win rate.",
  ];
  nodes.push(h("ul", { class: "how-list" }, ...limits.map((text) => h("li", { text }))));

  const roneAttribution =
    meta.attribution ??
    "Data from Rone Arena API (https://arena.rone.dev). Game data \u00a9 Moonton.";
  const proAttribution = proData.attribution ?? PRO_ATTRIBUTION;
  nodes.push(
    h(
      "div",
      { class: "how-attribution" },
      h("p", { text: roneAttribution }),
      h("p", { text: proAttribution }),
      h("p", { text: PRO_MIRROR_CREDIT }),
      meta.proIntel?.laneSplits ? h("p", { text: MPL_ID_S18_ATTRIBUTION }) : null,
      h("p", { text: "Not affiliated with Moonton." }),
      h("p", {
        class: "muted",
        text: "Sound cues are original synthesized Web Audio tones, not Moonton audio.",
      })
    )
  );

  $("how-body").replaceChildren(...nodes);
}

/* Modals */

function syncModalClass() {
  document.body.classList.toggle(
    "modal-open",
    app.picker.open || app.howOpen || app.metaOpen || app.resultsOpen || app.updates.open
  );
}

function pickerContext() {
  const { purpose, side, lane } = app.picker;
  const team = side === "our" ? "Your team" : "Enemy team";
  if (purpose === "ban") {
    return {
      eyebrow: team,
      title: "Ban a hero",
      context: `Choose any available hero to ban for ${
        side === "our" ? "your" : "the enemy"
      } team. A hero already banned by the other team can be banned again and is marked as wasted.`,
    };
  }
  if (purpose === "flex") {
    return {
      eyebrow: "Enemy team · Flex",
      title: "Add enemy flex pick",
      context:
        "Choose a hero whose lane is not confirmed yet. The engine assigns unplaced Enemy Flex heroes into open enemy lanes automatically until you lock their lane.",
    };
  }
  return {
    eyebrow: `${team} · ${laneLabel(lane)}`,
    title: "Choose a hero",
    context: app.picker.anyLane
      ? `${laneLabel(lane)} pick: heroes usually played here come first; off-lane heroes are marked. Off-meta lanes are logged as picked.`
      : `${laneLabel(lane)} pick: heroes usually played in this lane. Turn on Off-lane heroes to log an off-meta pick.`,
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

  $("picker-count").textContent = `${available.length} available`;
  if (available.length === 0) {
    grid.replaceChildren(
      h("p", {
        class: "placeholder hero-grid-empty",
        text: enemySlotBlockedByFlex
          ? "Assign or remove an Enemy Flex pick first — this lane is needed for existing flex picks."
          : laneFiltered && !anyLane
            ? "No available heroes usually played in this lane match. Turn on Off-lane heroes to pick from every hero."
            : poolOnly
              ? "No available heroes from your pool match this search."
              : "No available heroes match your search.",
      })
    );
    return;
  }
  const options = available.map((hero) => {
    const tier = poolTier(app.pool, hero.id);
    const offLane = isOffLane(hero);
    return h(
      "button",
      {
        type: "button",
        class: offLane ? "hero-option off-lane" : "hero-option",
        dataset: { action: "choose-hero", heroId: String(hero.id) },
        "aria-label": `Choose ${hero.name}${
          app.picker.purpose === "pick" && lane ? ` for ${laneLabel(lane)}` : ""
        }${offLane ? " (off-lane)" : ""}`,
      },
      portraitEl(hero),
      h(
        "span",
        { class: "hero-option-text" },
        h(
          "span",
          { class: "hero-option-titlerow" },
          h("span", { class: "hero-option-name", text: hero.name }),
          tier ? h("span", { class: `pool-badge ${tier}`, text: poolBadge(tier) }) : null,
          offLane ? h("span", { class: "off-lane-badge", text: "Off-lane" }) : null
        ),
        h("span", {
          class: "hero-option-meta",
          text: `${hero.roles.map(roleLabel).join(" / ")} · ${hero.lanes
            .map(laneLabel)
            .join(" / ")}`,
        })
      )
    );
  });
  grid.replaceChildren(...options);
}

function renderPicker() {
  if (!app.picker.open) return;
  const copy = pickerContext();
  $("picker-eyebrow").textContent = copy.eyebrow;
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
  $("picker-modal").classList.remove("hidden");
  syncModalClass();
  renderPicker();
  requestAnimationFrame(() => $("picker-search").focus());
}

function closePicker() {
  if (!app.picker.open) return;
  app.picker = { ...app.picker, open: false, search: "", poolOnly: false, anyLane: false };
  $("picker-modal").classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (target && typeof target.focus === "function" && document.contains(target)) {
    target.focus();
  }
}

const META_SORT_LABELS = {
  presence: "Ranked presence (pick + ban)",
  winRate: "Ranked win rate",
  pickRate: "Ranked pick rate",
  banRate: "Ranked ban rate",
  wrDeltaPp: "\u0394 WR (pp)",
  banDeltaPp: "\u0394 Ban (pp)",
  proWinRate: "Pro win rate",
  proPickRate: "Pro pick rate",
  proBanRate: "Pro ban rate",
  proPresence: "Pro presence",
  ccSkills: "CC skills",
  hardCcSkills: "Hard CC",
  earlyShapePp: "Early shape (pp)",
  lateShapePp: "Late shape (pp)",
};

function metaShapeValue(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "\u2014";
  const number = Number(value);
  const rounded = Math.abs(number) < 1e-9 ? 0 : number;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)}`;
}

function metaShapeText(row) {
  const early = row?.earlyShapePp;
  const late = row?.lateShapePp;
  if (
    (early === null || early === undefined) &&
    (late === null || late === undefined)
  ) {
    return "\u2014";
  }
  return `${metaShapeValue(early)} / ${metaShapeValue(late)} pp`;
}

function renderMetaBody() {
  const body = $("meta-body");
  if (!body) return;
  const bundle = app.bundle;
  const controls = h("div", { class: "meta-controls" });

  const search = h("input", {
    id: "meta-search",
    type: "search",
    placeholder: "Search heroes\u2026",
    autocomplete: "off",
    "aria-label": "Search heroes",
  });
  search.value = app.meta.search;
  controls.appendChild(
    h(
      "label",
      { class: "meta-control meta-search-field" },
      h("span", { class: "meta-control-label", text: "Search" }),
      search
    )
  );

  if (hasRankMeta()) {
    const rankSelect = h("select", { id: "meta-rank", "aria-label": "Rank tier" });
    const tiers = bundle.meta?.rankMeta?.tiers ?? RANK_TIERS;
    for (const tier of tiers) {
      rankSelect.appendChild(h("option", { value: tier, text: rankTierLabel(tier) }));
    }
    rankSelect.value = app.meta.rankTier ?? activeRankTier();
    controls.appendChild(
      h(
        "label",
        { class: "meta-control" },
        h("span", { class: "meta-control-label", text: "Rank" }),
        rankSelect
      )
    );
  }

  const laneSelect = h("select", { id: "meta-lane", "aria-label": "Filter by lane" });
  laneSelect.appendChild(h("option", { value: "all", text: "All lanes" }));
  for (const lane of bundle.lanes) {
    laneSelect.appendChild(h("option", { value: lane, text: laneLabel(lane) }));
  }
  laneSelect.value = app.meta.lane;
  controls.appendChild(
    h(
      "label",
      { class: "meta-control" },
      h("span", { class: "meta-control-label", text: "Lane" }),
      laneSelect
    )
  );

  const roleSelect = h("select", { id: "meta-role", "aria-label": "Filter by role" });
  roleSelect.appendChild(h("option", { value: "all", text: "All roles" }));
  for (const role of bundle.roles ?? []) {
    roleSelect.appendChild(h("option", { value: role, text: roleLabel(role) }));
  }
  roleSelect.value = app.meta.role;
  controls.appendChild(
    h(
      "label",
      { class: "meta-control" },
      h("span", { class: "meta-control-label", text: "Role" }),
      roleSelect
    )
  );

  const sortSelect = h("select", { id: "meta-sort", "aria-label": "Sort heroes" });
  for (const key of META_SORT_KEYS) {
    sortSelect.appendChild(
      h("option", { value: key, text: META_SORT_LABELS[key] ?? key })
    );
  }
  sortSelect.value = app.meta.sortKey;
  const dirButton = h("button", {
    id: "meta-dir",
    type: "button",
    class: "btn btn-ghost meta-dir-btn",
    dataset: { action: "meta-toggle-dir" },
    "aria-label": "Toggle sort direction",
    text: app.meta.sortDir === "asc" ? "Asc \u2191" : "Desc \u2193",
  });
  controls.appendChild(
    h(
      "div",
      { class: "meta-control meta-sort-field" },
      h("span", { class: "meta-control-label", text: "Sort" }),
      h("div", { class: "meta-sort-row" }, sortSelect, dirButton)
    )
  );

  body.replaceChildren(controls, h("div", { id: "meta-results" }));
  renderMetaResults();
}

function formatDeltaCell(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return tableCell("\u2014", "num");
  }
  const n = Number(value);
  const rounded = Math.abs(n) < 0.05 ? 0 : n;
  const text = `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} pp`;
  const cls = rounded > 0 ? "num delta-pos" : rounded < 0 ? "num delta-neg" : "num";
  return tableCell(text, cls);
}

function renderMetaResults() {
  const container = $("meta-results");
  if (!container) return;
  const bundle = app.bundle;
  const viewTier = hasRankMeta() ? app.meta.rankTier ?? activeRankTier() : DEFAULT_RANK_TIER;
  const tierName = rankTierLabel(viewTier);
  const metricsById = new Map(
    metaRows(bundle, { rankTier: viewTier }).map((row) => [Number(row.hero.id), row])
  );
  const heroes = filterAndSortMetaHeroes(bundle, {
    search: app.meta.search,
    lane: app.meta.lane,
    role: app.meta.role,
    rankTier: viewTier,
    sortKey: app.meta.sortKey,
    sortDir: app.meta.sortDir,
  });

  const topNodes = [];
  if (hasRankMeta()) {
    const movers = metaMovers(bundle, viewTier, 3);
    if (
      movers.risingWr.length > 0 ||
      movers.fallingWr.length > 0 ||
      movers.risingBan.length > 0
    ) {
      const patch = bundle.meta?.rankMeta?.latestVersion
        ? ` \u00b7 Patch ${bundle.meta.rankMeta.latestVersion}`
        : "";
      const strip = h(
        "div",
        { class: "meta-movers", "aria-label": `${tierName} meta movers` },
        h("span", {
          class: "meta-movers-head",
          text: `${tierName} movers${patch} \u00b7 ${momentumBasisLabel()}`,
        })
      );
      if (movers.risingWr.length > 0) {
        strip.appendChild(
          h(
            "span",
            { class: "meta-movers-group" },
            h("span", { class: "meta-movers-label", text: "Rising WR:" }),
            ...movers.risingWr.map((m) =>
              h(
                "span",
                { class: "mover-chip up" },
                m.hero.name,
                h("strong", { text: `+${m.wrDeltaPp.toFixed(1)}` })
              )
            )
          )
        );
      }
      if (movers.fallingWr.length > 0) {
        strip.appendChild(
          h(
            "span",
            { class: "meta-movers-group" },
            h("span", { class: "meta-movers-label", text: "Falling WR:" }),
            ...movers.fallingWr.map((m) =>
              h(
                "span",
                { class: "mover-chip down" },
                m.hero.name,
                h("strong", { text: `${m.wrDeltaPp.toFixed(1)}` })
              )
            )
          )
        );
      }
      if (movers.risingBan.length > 0) {
        strip.appendChild(
          h(
            "span",
            { class: "meta-movers-group" },
            h("span", { class: "meta-movers-label", text: "Ban surge:" }),
            ...movers.risingBan.slice(0, 2).map((m) =>
              h(
                "span",
                { class: "mover-chip up" },
                m.hero.name,
                h("strong", { text: `+${m.banDeltaPp.toFixed(1)}` })
              )
            )
          )
        );
      }
      topNodes.push(strip);
    }
  }

  const summary = h("p", {
    class: "meta-summary muted",
    text: `${heroes.length} of ${bundle.heroes.length} heroes${
      hasRankMeta() ? ` \u00b7 Viewing ${tierName}` : ""
    }`,
  });
  topNodes.push(summary);
  if (heroes.length === 0) {
    container.replaceChildren(
      ...topNodes,
      h("p", { class: "placeholder", text: "No heroes match these filters." })
    );
    return;
  }

  const table = h("table", { class: "meta-table" });
  const headers = [
    ["Hero", ""],
    ["Lanes", ""],
    ["Roles", ""],
    [`${tierName} WR`, "num"],
    [`${tierName} Pick`, "num"],
    [`${tierName} Ban`, "num"],
    ["\u0394 WR", "num"],
    ["\u0394 Ban", "num"],
    ["Pro WR (picks)", "num"],
    ["Pro Pick", "num"],
    ["Pro Ban", "num"],
    ["Pro Presence", "num"],
    ["CC / Hard CC", "num"],
    ["Early / Late shape", "num"],
    ["Pool", ""],
  ];
  table.appendChild(
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        ...headers.map(([label, className]) => h("th", { class: className, text: label }))
      )
    )
  );
  const tbody = h("tbody", {});
  for (const hero of heroes) {
    const row = metricsById.get(Number(hero.id)) ?? {};
    const pro = hero.pro && typeof hero.pro === "object" ? hero.pro : {};
    const proPicks = Number(pro.picks) || 0;
    const proWinRate =
      proPicks > 0 && row.proWinRate !== null && row.proWinRate !== undefined
        ? `${formatPercent(pro.winRate)} (${proPicks})`
        : "\u2014";
    const currentTier = poolTier(app.pool, hero.id);
    const poolButtons = h("div", {
      class: "pool-buttons meta-pool-buttons",
      role: "group",
      "aria-label": `Pool tier for ${hero.name}`,
    });
    const tierOptions = [
      { value: null, label: "Not in pool" },
      { value: "main", label: "Main" },
      { value: "comfort", label: "Comfort" },
      { value: "learning", label: "Learning" },
    ];
    for (const option of tierOptions) {
      const active = (currentTier ?? null) === option.value;
      poolButtons.appendChild(
        h("button", {
          type: "button",
          class: `pool-btn${active ? " active" : ""}`,
          dataset: {
            action: "set-pool-tier",
            heroId: String(hero.id),
            tier: option.value ?? "",
          },
          "aria-pressed": active ? "true" : "false",
          text: option.label,
        })
      );
    }
    tbody.appendChild(
      h(
        "tr",
        {},
        h(
          "td",
          {},
          h(
            "span",
            { class: "meta-hero-cell" },
            portraitEl(hero, "tiny"),
            h("span", { class: "meta-hero-name", text: hero.name })
          )
        ),
        h("td", { text: (hero.lanes ?? []).map(laneLabel).join(", ") || "\u2014" }),
        h("td", { text: (hero.roles ?? []).map(roleLabel).join(", ") || "\u2014" }),
        tableCell(formatPercent(row.winRate ?? 0), "num"),
        tableCell(formatPercent(row.pickRate ?? 0), "num"),
        tableCell(formatPercent(row.banRate ?? 0), "num"),
        formatDeltaCell(row.wrDeltaPp),
        formatDeltaCell(row.banDeltaPp),
        tableCell(proWinRate, "num"),
        tableCell(formatPercent(pro.pickRate ?? 0), "num"),
        tableCell(formatPercent(pro.banRate ?? 0), "num"),
        tableCell(formatPercent(pro.presence ?? 0), "num"),
        tableCell(
          `${Number(hero.traits?.ccSkills) || 0} / ${Number(hero.traits?.hardCcSkills) || 0}`,
          "num"
        ),
        tableCell(metaShapeText(row), "num"),
        h("td", {}, poolButtons)
      )
    );
  }
  table.appendChild(tbody);

  const meta = bundle.meta ?? {};
  const proData = meta.proData ?? {};
  const notes = h(
    "div",
    { class: "meta-notes" },
    h("p", {
      text: hasRankMeta()
        ? `${tierName} snapshot ${meta.rankMeta?.snapshotDate ?? meta.snapshotDate ?? "\u2014"} \u00b7 7-day ${tierName.toLowerCase()} aggregate rates from Rone Arena.`
        : `Mythic snapshot ${meta.snapshotDate ?? "\u2014"} \u00b7 ${meta.rank ?? "mythic"} aggregate rates from Rone Arena.`,
    }),
    h("p", {
      text: `Pro stats from Liquipedia MPL S16\u2013S18: ${proData.games ?? meta.proGameCount ?? "\u2014"} valid games, ${
        proData.series ?? meta.proSeriesCount ?? "\u2014"
      } series, ${proData.skippedRows ?? "\u2014"} skipped rows (${proData.license ?? "CC BY-SA 3.0"}).`,
    }),
    h("p", {
      text: "CC = skills tagged CC; hard CC = CC-tagged skills with hard-CC wording (stun, airborne, knockback, pull, taunt, fear, charm, petrify, freeze, immobilize, suppress, sleep), derived from Moonton skill tags/descriptions.",
    }),
    h("p", {
      text: "Timing shape compares historical win rate by game length with the hero's best-lane total (early: 10\u201312 and 12\u201314 min mean; late: 18\u201320 and 20+ min mean); historical association, not a causal power spike.",
    }),
    h("p", {
      text: `Pool tiers affect pick ranking only: Main +${POOL_BONUS_PP.main.toFixed(
        1
      )}, Comfort +${POOL_BONUS_PP.comfort.toFixed(1)}, Learning +${POOL_BONUS_PP.learning.toFixed(
        1
      )} pp; model estimates never change.`,
    }),
    h("p", {
      class: "meta-attribution",
      text: `${proData.attribution ?? PRO_ATTRIBUTION} ${PRO_MIRROR_CREDIT}`,
    })
  );
  container.replaceChildren(...topNodes, h("div", { class: "meta-table-wrap" }, table), notes);
}

function openMeta() {
  app.lastFocus = document.activeElement;
  app.metaOpen = true;
  app.meta = { ...app.meta, rankTier: activeRankTier() };
  renderMetaBody();
  $("meta-modal").classList.remove("hidden");
  syncModalClass();
  const closeBtn = $("meta-modal").querySelector(".icon-btn");
  if (closeBtn) closeBtn.focus();
}

function closeMeta() {
  if (!app.metaOpen) return;
  app.metaOpen = false;
  $("meta-modal").classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (target && typeof target.focus === "function" && document.contains(target)) {
    target.focus();
  }
}

function openHow() {
  app.lastFocus = document.activeElement;
  app.howOpen = true;
  renderHowBody();
  $("how-modal").classList.remove("hidden");
  syncModalClass();
  const closeBtn = $("how-modal").querySelector(".icon-btn");
  if (closeBtn) closeBtn.focus();
}

function closeHow() {
  if (!app.howOpen) return;
  app.howOpen = false;
  $("how-modal").classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (target && typeof target.focus === "function" && document.contains(target)) {
    target.focus();
  }
}

/* Updates */

const UPDATE_POLL_MS = 5 * 60 * 1000;

function openUpdates() {
  app.lastFocus = document.activeElement;
  app.updates.open = true;
  app.updates.message = "";
  renderUpdatesBody();
  $("updates-modal").classList.remove("hidden");
  syncModalClass();
  $("updates-modal").querySelector(".icon-btn").focus();
}

function closeUpdates() {
  if (!app.updates.open) return;
  app.updates.open = false;
  $("updates-modal").classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (target && typeof target.focus === "function" && document.contains(target)) target.focus();
}

function pendingReload() {
  return reloadAction({
    loaded: app.updates.loaded,
    current: app.updates.status?.current?.commit,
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
  $("menu-btn").classList.toggle("has-news", news);
}

function renderUpdatesBody() {
  const { status, password, working, message } = app.updates;
  const locked = Boolean(working) || !status.passwordSet || !status.tokenSet;
  const button = (action, text, { primary = false, disabled = locked } = {}) =>
    h("button", {
      class: `btn ${primary ? "btn-primary" : "btn-ghost"}`,
      type: "button",
      "data-action": action,
      disabled,
      text,
    });
  const news = status.available ? changesSince(status.latest?.changes, status.current?.commit) : [];
  const checked = status.checkedAt ? ` · checked ${formatResultDate(status.checkedAt)}` : "";
  const nodes = [
    h("p", { class: "updates-state", role: "status", text: working || message || describeUpdate(status) }),
    h("p", { class: "muted", text: `Running: ${releaseName(status.current)}${checked}` }),
  ];
  if (news.length > 0) {
    nodes.push(h("h3", { text: "What's new" }), h("ul", {}, ...news.map((text) => h("li", { text }))));
  }
  if (!status.passwordSet) {
    nodes.push(h("p", { class: "results-warning", text: "Set UPDATE_PASSWORD on the server to use these controls." }));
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
  const actions = h("div", { class: "results-actions" });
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
      text: "Your draft, pool and results stay in this browser. An open draft is never reloaded without asking.",
    })
  );
  $("updates-body").replaceChildren(...nodes);
}

async function pollUpdates() {
  let status = null;
  try {
    const response = await fetch("./api/update/status", { cache: "no-store" });
    if (response.ok) status = await response.json();
  } catch {
    // Not running from the Docker image, or the server is briefly away.
  }
  if (!status) return Boolean(app.updates.status);
  app.updates.loaded ??= status.current?.commit ?? "unknown";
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

function handleClick(event) {
  const target = event.target instanceof Element ? event.target.closest("[data-action]") : null;
  if (!target || !app.draft) return;
  const action = target.dataset.action;

  try {
    switch (action) {
      case "toggle-menu": {
        // Narrow screens only: shows the other header buttons and the draft controls.
        const open = document.querySelector(".app-shell").classList.toggle("menu-open");
        target.setAttribute("aria-expanded", open ? "true" : "false");
        break;
      }
      case "open-how":
        openHow();
        break;
      case "open-meta":
        openMeta();
        break;
      case "meta-toggle-dir":
        app.meta = { ...app.meta, sortDir: app.meta.sortDir === "asc" ? "desc" : "asc" };
        renderMetaBody();
        requestAnimationFrame(() => {
          const dirButton = $("meta-dir");
          if (dirButton) dirButton.focus();
        });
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
          })
        );
        renderPredictionBar();
        break;
      }
      case "delete-result":
        changeResults((current) => removeResult(current, target.dataset.id));
        renderResultsBody();
        renderPredictionBar();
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
        if (changed && app.metaOpen) {
          const group =
            typeof target.closest === "function"
              ? target.closest(".meta-pool-buttons")
              : null;
          if (group) {
            const selectedTier = rawTier ?? "";
            for (const button of group.querySelectorAll('[data-action="set-pool-tier"]')) {
              const active = (button.dataset.tier ?? "") === selectedTier;
              button.classList.toggle("active", active);
              button.setAttribute("aria-pressed", active ? "true" : "false");
            }
            if (typeof target.focus === "function") target.focus();
          }
        }
        break;
      }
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
        // In the stacked layout the detail panel sits below the list; bring it into view.
        if (window.matchMedia("(max-width: 900px)").matches) {
          const detail = $("detail-panel");
          if (detail) detail.scrollIntoView({ behavior: "smooth", block: "start" });
        }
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
  if (target && target.id === "update-auto") {
    changeUpdates("auto", "Saving…", { enabled: target.checked });
    return;
  }
  if (target && target.id === "lane-focus") {
    try {
      commit(setLaneFocus(app.draft, target.value), {
        pushHistory: false,
        allowAutoTab: false,
      });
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
    renderMetaResults();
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
          const tab = desiredTab(stateHasAnyPick(next), true);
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
  document.addEventListener("input", handleInput);
  document.addEventListener("keydown", handleKeydown);
  window.addEventListener("hashchange", loadSharedFromHash);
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
    render();
  } catch {
    $("main").hidden = true;
    const fatal = $("fatal");
    fatal.textContent = "Could not load draft data. Run the refresh command first.";
    fatal.classList.remove("hidden");
    return;
  }
  loadSharedFromHash();
  startUpdates();
}

init();
