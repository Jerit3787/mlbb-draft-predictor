import {
  createEmptyDraft,
  addPick,
  addBan,
  removePick,
  removeBan,
  setLaneFocus,
  setTab,
  setPreference,
  setOurSide,
  selectCandidate,
  resetBoard,
  desiredTab,
  boardSnapshot,
  restoreBoard,
  serializeDraft,
  deserializeDraft,
} from "./state.js";
import { soundForAction, createSoundPlayer } from "./sounds.js";
import { recommendPicks, recommendBans, staticLaneScore } from "./engine.js";
import {
  formatPercent,
  formatPp,
  describeBreakdown,
  explanationSummary,
  buildCardFor,
} from "./explain.js";

const STORAGE_KEY = "mlbb-draft-assistant:v1";
const MAX_HISTORY = 50;
const PRO_ATTRIBUTION =
  "Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.";
const PRO_MIRROR_CREDIT = "CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).";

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
    baseline: null,
    available: true,
    reason: null,
    error: null,
    strategy: null,
  },
  picker: { open: false, purpose: "pick", side: "our", lane: null, search: "" },
  metaOpen: false,
  meta: { search: "", lane: "all", role: "all", sortKey: "presence", sortDir: "desc" },
  howOpen: false,
  toastTimer: null,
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

function laneLabel(lane) {
  return app.bundle?.laneLabels?.[lane] ?? capitalize(lane);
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

function blockedSet() {
  const blocked = new Set();
  if (!app.draft) return blocked;
  for (const lane of app.bundle.lanes) {
    for (const field of ["ourPicks", "enemyPicks"]) {
      const value = app.draft[field]?.[lane];
      if (value !== null && value !== undefined) blocked.add(Number(value));
    }
  }
  for (const value of [...(app.draft.ourBans ?? []), ...(app.draft.enemyBans ?? [])]) {
    blocked.add(Number(value));
  }
  return blocked;
}

/* Persistence */

function loadDraft() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) {
      return { draft: deserializeDraft(saved, app.bundle), restored: true };
    }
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

function hasAnyPick(state) {
  for (const lane of Object.keys(state?.ourPicks ?? {})) {
    if (state.ourPicks[lane] !== null && state.ourPicks[lane] !== undefined) return true;
    if (state.enemyPicks?.[lane] !== null && state.enemyPicks?.[lane] !== undefined) return true;
  }
  return false;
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
  let final = next;
  if (allowAutoTab && app.autoTab && final.prioritizeBan) {
    const tab = desiredTab(hasAnyPick(final), true);
    if (tab && tab !== final.tab) final = { ...final, tab, selected: null };
  }
  app.draft = final;
  syncSounds();
  persistDraft();
  render();
}

/* Rendering */

function render() {
  if (!app.bundle || !app.draft) return;
  renderHeader();
  renderControls();
  renderBoard();
  computeRecommendations();
  renderRecommendations();
  renderDetail();
}

function renderHeader() {
  const meta = app.bundle.meta ?? {};
  $("meta-chip").textContent = `Mythic · snapshot ${meta.snapshotDate ?? "—"}`;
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
  const order = app.draft.prioritizeBan ? ["ban", "pick", "strategy"] : ["pick", "ban", "strategy"];
  for (const name of order) {
    const button = tabs.querySelector(`[data-tab="${name}"]`);
    if (button) tabs.appendChild(button);
  }
}

function renderControls() {
  const select = $("lane-focus");
  const options = [h("option", { value: "all", text: "All lanes" })];
  for (const lane of app.bundle.lanes) {
    options.push(h("option", { value: lane, text: laneLabel(lane) }));
  }
  select.replaceChildren(...options);
  select.value = app.draft.laneFocus;

  for (const button of document.querySelectorAll(".seg-btn")) {
    const active = button.dataset.side === app.draft.ourSide;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
  for (const input of document.querySelectorAll("input[data-pref]")) {
    input.checked = Boolean(app.draft[input.dataset.pref]);
  }
  renderTabOrder();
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
            h("span", { class: "pick-name", text: hero.name }),
            h("span", {
              class: "pick-meta",
              text: hero.roles.map(roleLabel).join(" · ") || "Flex",
            })
          )
        )
      );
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

function bestLaneForHero(hero) {
  let best = null;
  for (const lane of app.bundle.lanes) {
    if (!hero.lanes.includes(lane)) continue;
    const score = staticLaneScore(app.bundle, hero.id, lane);
    if (!Number.isFinite(score)) continue;
    // Lanes are visited in tie order, so equal scores keep the earlier lane.
    if (best === null || score > best.score) best = { lane, score };
  }
  return best?.lane ?? null;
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
  try {
    if (tab === "strategy") {
      app.recs = {
        mode: "strategy",
        rows: [],
        baseline: null,
        available: true,
        reason: null,
        error: null,
        strategy: null,
      };
      reconcileSelection();
      return;
    }
    if (tab === "pick") {
      const result = recommendPicks(app.bundle, app.draft, {
        k: 12,
        laneFocus: app.draft.laneFocus,
      });
      app.recs = {
        mode: "pick",
        rows: result.rows,
        baseline: result.baseline,
        available: true,
        reason: null,
        error: null,
      };
    } else {
      const result = recommendBans(app.bundle, app.draft, { k: 12 });
      app.recs = {
        mode: "ban",
        rows: result.rows ?? [],
        baseline: result.baseline ?? null,
        available: result.available !== false,
        reason: result.reason ?? null,
        error: null,
      };
    }
  } catch (error) {
    app.recs = {
      mode: tab,
      rows: [],
      baseline: null,
      available: false,
      reason: null,
      error: error instanceof Error ? error.message : String(error),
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
      : h("span", { class: "lane-badge ban-badge", text: "Ban" })
  );
  main.appendChild(titleLine);

  let metric;
  if (mode === "pick") {
    const replyCopy = row.worstReply
      ? `Worst reply: ${heroName(row.worstReply.heroId)} — edge falls to ${formatPercent(row.probability)}`
      : "No enemy picks left";
    main.appendChild(h("span", { class: "rec-reply", text: replyCopy }));
    main.appendChild(
      h("span", {
        class: "rec-reason",
        text: `Why: ${explanationSummary(app.bundle, row.breakdown)}`,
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
        text: `Our estimate after ban: ${formatPercent(row.ourProbabilityAfter)}`,
      })
    );
    main.appendChild(
      h("span", {
        class: "rec-reply",
        text: `Enemy's best remaining pick: ${replyName} (${formatPercent(
          row.enemyProbabilityAfter
        )})`,
      })
    );
    main.appendChild(
      h("span", {
        class: "rec-reason",
        text: `Why: ${explanationSummary(app.bundle, row.breakdown)}`,
      })
    );
    metric = h(
      "span",
      { class: "rec-metric" },
      h("span", { class: "rec-prob", text: formatPp(row.banValuePp) }),
      h("span", { class: "rec-prob-label", text: "Denied edge" })
    );
  }
  button.appendChild(main);
  button.appendChild(metric);
  return button;
}

function renderRecommendations() {
  const tab = app.draft.tab;
  for (const button of document.querySelectorAll(".tab-btn")) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  }
  $("rec-sub").textContent =
    tab === "pick"
      ? app.draft.laneFocus === "all"
        ? "Model estimate · worst-case enemy reply"
        : `${laneLabel(app.draft.laneFocus)} focus · model estimate · worst-case enemy reply`
      : tab === "strategy"
        ? "Heuristic team read · not a match simulation"
        : "Model estimate · reduction in the enemy's best pick";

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
    body.replaceChildren(
      h("p", {
        class: "placeholder rec-empty",
        text: "Draft strategy comparison is loading once picks are logged.",
      })
    );
    return;
  }

  if (tab === "pick") {
    if (recs.rows.length === 0) {
      const ourTeamFull = app.bundle.lanes.every((lane) => app.draft.ourPicks[lane] !== null);
      body.replaceChildren(
        h("p", {
          class: "placeholder rec-empty",
          text: ourTeamFull ? "Draft is complete." : "No open lanes match this focus.",
        })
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
      h("p", {
        class: "placeholder rec-empty",
        text: recs.reason ?? "Ban recommendations are unavailable for this draft.",
      })
    );
    return;
  }

  const nodes = [];
  if (recs.baseline) {
    const reply = recs.baseline.enemyBestReply;
    const replyName = reply ? heroName(reply.heroId) : "—";
    nodes.push(
      h(
        "div",
        { class: "ban-baseline" },
        h("span", {
          text: `Enemy's best pick now: ${replyName} (${formatPercent(
            recs.baseline.enemyProbability
          )} enemy win estimate)`,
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

function buildSection(hero, lane, build) {
  const card = h("section", { class: "build-card", "aria-label": "Reference build" });
  card.appendChild(
    h(
      "div",
      { class: "build-head" },
      h("span", { class: "build-eyebrow", text: "Reference build" }),
      lane ? h("span", { class: "build-lane", text: laneLabel(lane) }) : null
    )
  );
  card.appendChild(
    h("p", {
      class: "build-source",
      text: "Reference build from Rone Arena — not produced by the draft model.",
    })
  );

  if (!build) {
    const laneText = lane ? ` in ${laneLabel(lane)}` : "";
    card.appendChild(
      h("p", { class: "build-empty", text: `No lane build published for ${hero.name}${laneText}.` })
    );
    return card;
  }

  const itemsLabel = h("span", { class: "build-section-label", text: "Items" });
  const items = h("div", { class: "build-items" });
  const rawItems = Array.isArray(build.items) ? build.items : [];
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

  const emblem = build.emblem ?? {};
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

  const spell = build.spell ?? {};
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

  const runes = Array.isArray(build.runes) ? build.runes : [];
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
      text: `Published pick rate ${formatPercent(build.pickRate)} · win rate ${formatPercent(
        build.winRate
      )}`,
    })
  );
  return card;
}

function renderDetail() {
  const body = $("detail-body");
  const selected = app.draft.selected;
  if (!selected) {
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

  const buildLane = isPick
    ? selected.lane ?? row?.lane ?? bestLaneForHero(hero)
    : bestLaneForHero(hero);
  const build = buildCardFor(app.bundle, hero.id, buildLane);
  const contextLabel = isPick
    ? selected.lane
      ? `${laneLabel(selected.lane)} pick`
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
        text: `Denies ${formatPp(row.banValuePp)} of the enemy's best-pick value. ${replyText}`,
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

  if (row) {
    nodes.push(h("p", { class: "detail-section-title", text: "Why (worst-case reply board)" }));
    const described = describeBreakdown(app.bundle, row.breakdown, { maxPerSide: 4 });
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

  nodes.push(
    buildSection(hero, buildLane ?? (isPick ? selected.lane ?? null : null), build)
  );
  body.replaceChildren(...nodes);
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
  const nodes = [];

  const fetchedAt = meta.dataFetchedAt ?? {};
  const fetchedCopy =
    fetchedAt.oldest && fetchedAt.latest
      ? fetchedAt.oldest === fetchedAt.latest
        ? `, data fetched ${fetchedAt.latest}`
        : `, data fetched ${fetchedAt.oldest} → ${fetchedAt.latest}`
      : "";
  nodes.push(
    h("p", {
      text: `Draft Room reads a Rone Arena snapshot (generated ${meta.generatedAt ?? "—"}, snapshot ${
        meta.snapshotDate ?? "—"
      }${fetchedCopy}). The snapshot date is the fetch date of the oldest cached response used; a cached rebuild does not advance it. It estimates draft strength from professional match lineups and current Mythic aggregate statistics.`,
    })
  );

  const leagues = Object.entries(meta.leagues ?? {})
    .map(([league, count]) => `${league.toUpperCase()} ${count}`)
    .join(" · ");
  const winners = Object.entries(meta.winnerSources ?? {})
    .map(([source, count]) => `${source.replace("_", " ")} ${count}`)
    .join(" · ");
  const coverage = metrics.heroCoverage ?? {};
  const stats = [
    ["Heroes", String(meta.heroCount ?? bundle.heroes.length)],
    ["Pro games", String(meta.proGameCount ?? metrics.nGames ?? "—")],
    ["Pro series", String(meta.proSeriesCount ?? metrics.nSeries ?? "—")],
    ["Leagues", leagues || "—"],
    ["Winner labels", winners || "—"],
    [
      "Hero coverage",
      `${coverage.heroesWithAnyPick ?? "—"} / ${coverage.totalHeroes ?? meta.heroCount ?? "—"} seen in training`,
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

  nodes.push(h("h3", { text: "Validation (pro games, grouped by series)" }));
  const baselines = metrics.baselines ?? {};
  const cv = metrics.cv ?? {};
  const chrono = metrics.chronological ?? {};
  const rows = [
    ["Cross-validation", cv.logLoss, cv.brier, cv.accuracy, cv.n],
    ["Constant 50% probability", baselines.constant50?.logLoss, baselines.constant50?.brier, baselines.constant50?.accuracy, baselines.constant50?.n],
    ["Mythic prior only", baselines.metaOnly?.logLoss, baselines.metaOnly?.brier, baselines.metaOnly?.accuracy, baselines.metaOnly?.n],
    ["Hero strength only", baselines.heroOnly?.logLoss, baselines.heroOnly?.brier, baselines.heroOnly?.accuracy, baselines.heroOnly?.n],
    [
      `Chronological holdout (${chrono.nTrain ?? "—"} train)`,
      chrono.logLoss,
      chrono.brier,
      chrono.accuracy,
      chrono.nTest,
    ],
  ];
  const table = h("table", { class: "how-table" });
  table.appendChild(
    h(
      "thead",
      {},
      h(
        "tr",
        {},
        h("th", { text: "Check" }),
        h("th", { class: "num", text: "Log loss" }),
        h("th", { class: "num", text: "Brier" }),
        h("th", { class: "num", text: "Accuracy" }),
        h("th", { class: "num", text: "Games" })
      )
    )
  );
  const tbody = h("tbody", {});
  for (const [label, logLoss, brier, accuracy, games] of rows) {
    tbody.appendChild(
      h(
        "tr",
        {},
        h("td", { text: label }),
        tableCell(metricCell(logLoss), "num"),
        tableCell(metricCell(brier), "num"),
        tableCell(accuracyCell(accuracy), "num"),
        tableCell(Number.isFinite(Number(games)) ? String(Number(games)) : "—", "num")
      )
    );
  }
  table.appendChild(tbody);
  nodes.push(h("div", { class: "how-table-wrap" }, table));
  nodes.push(
    h("p", {
      class: "how-callout",
      text: `Read the holdout row too: on the latest ${chrono.nTest ?? "—"} pro games the log loss is ${metricCell(
        chrono.logLoss
      )} versus 0.6931 for always-50%. With ${metrics.nGames ?? meta.proGameCount ?? "a few hundred"} pro games and ${
        meta.heroCount ?? 133
      } heroes, edges are small. Treat every probability as a model estimate, not a guaranteed win rate.`,
    })
  );

  const calibration = Array.isArray(metrics.calibration) ? metrics.calibration : [];
  nodes.push(h("h3", { text: "Calibration (out-of-fold pro games)" }));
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
            text: `${formatPercent(bin.lo)} – ${formatPercent(bin.hi)}`,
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

  nodes.push(h("h3", { text: "Model settings" }));
  nodes.push(
    h("p", {
      text: `Symmetric logistic model: hero weights shrink toward a scaled Mythic win-rate prior; ally synergy, counter matchups and composition terms are fitted from pro games. Selected gamma ${selected.gamma ?? training.gamma ?? "—"}, L2 hero ${selected.l2Hero ?? training.l2Hero ?? "—"}, L2 other ${selected.l2Other ?? training.l2Other ?? "—"}, temperature ${metricCell(metrics.temperature ?? model.temperature, 3)}; ${training.folds ?? "—"} grouped folds, seed ${training.seed ?? "—"}, trained on ${training.nGames ?? metrics.nGames ?? "—"} games from ${training.nSeries ?? metrics.nSeries ?? "—"} series.`,
    })
  );

  nodes.push(h("h3", { text: "What this model can and cannot know" }));
  const limits = [
    "Training outcomes are MPL pro games (Indonesia, Malaysia, Philippines), not your ranked games. Philippine games without winner flags are kept only when the series score makes the winner certain.",
    "Pro records contain final five-hero lineups, not pick order or bans. The model learns hero and composition value, not draft order or blue/red side advantage, so both teams are treated symmetrically.",
    "Unknown future picks are filled by a deterministic neutral-completion heuristic, not a forecast of what either team will actually take.",
    "Pick and ban values use one adversarial reply from a bounded shortlist and then neutral completion. This is not a full draft simulator.",
    "Mythic hero rates and pair effects are aggregate statistics. Pair effects are shrunk for rarely picked pairs, and reading a positive Moonton pair delta as favourable to the hero is an assumption that validation checks.",
    "Reference builds are published Rone Arena build data, not produced by the draft model.",
    "Every probability shown is a model estimate of draft strength, not a guarantee or an official win rate.",
  ];
  nodes.push(h("ul", { class: "how-list" }, ...limits.map((text) => h("li", { text }))));

  nodes.push(
    h("p", {
      class: "how-attribution",
      text: `${meta.attribution ?? "Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton."} Not affiliated with Moonton.`,
    })
  );

  $("how-body").replaceChildren(...nodes);
}

/* Modals */

function syncModalClass() {
  document.body.classList.toggle(
    "modal-open",
    app.picker.open || app.howOpen || app.metaOpen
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
      } team.`,
    };
  }
  return {
    eyebrow: `${team} · ${laneLabel(lane)}`,
    title: "Choose a hero",
    context: `${laneLabel(lane)} pick: only available heroes eligible for this lane are shown.`,
  };
}

function renderPickerGrid() {
  const grid = $("picker-grid");
  const blocked = blockedSet();
  const query = app.picker.search.trim().toLowerCase();
  const lane = app.picker.lane;
  const available = app.bundle.heroes
    .filter((hero) => {
      if (blocked.has(Number(hero.id))) return false;
      if (app.picker.purpose === "pick" && lane && !hero.lanes.includes(lane)) return false;
      if (query && !hero.name.toLowerCase().includes(query)) return false;
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  $("picker-count").textContent = `${available.length} available`;
  if (available.length === 0) {
    grid.replaceChildren(
      h("p", { class: "placeholder hero-grid-empty", text: "No available heroes match your search." })
    );
    return;
  }
  const options = available.map((hero) =>
    h(
      "button",
      {
        type: "button",
        class: "hero-option",
        dataset: { action: "choose-hero", heroId: String(hero.id) },
        "aria-label": `Choose ${hero.name}${
          app.picker.purpose === "pick" && lane ? ` for ${laneLabel(lane)}` : ""
        }`,
      },
      portraitEl(hero),
      h(
        "span",
        { class: "hero-option-text" },
        h("span", { class: "hero-option-name", text: hero.name }),
        h("span", {
          class: "hero-option-meta",
          text: `${hero.roles.map(roleLabel).join(" / ")} · ${hero.lanes
            .map(laneLabel)
            .join(" / ")}`,
        })
      )
    )
  );
  grid.replaceChildren(...options);
}

function renderPicker() {
  if (!app.picker.open) return;
  const copy = pickerContext();
  $("picker-eyebrow").textContent = copy.eyebrow;
  $("picker-title").textContent = copy.title;
  $("picker-context").textContent = copy.context;
  renderPickerGrid();
}

function openPicker(purpose, side, lane = null) {
  app.lastFocus = document.activeElement;
  app.picker = { open: true, purpose, side, lane, search: "" };
  $("picker-search").value = "";
  $("picker-modal").classList.remove("hidden");
  syncModalClass();
  renderPicker();
  requestAnimationFrame(() => $("picker-search").focus());
}

function closePicker() {
  if (!app.picker.open) return;
  app.picker = { ...app.picker, open: false, search: "" };
  $("picker-modal").classList.add("hidden");
  syncModalClass();
  const target = app.lastFocus;
  app.lastFocus = null;
  if (target && typeof target.focus === "function" && document.contains(target)) {
    target.focus();
  }
}

function renderMetaBody() {
  const body = $("meta-body");
  if (!body) return;
  body.replaceChildren(
    h("p", {
      class: "placeholder",
      text: "Meta & pool table is loading once this step is wired.",
    })
  );
}

function openMeta() {
  app.lastFocus = document.activeElement;
  app.metaOpen = true;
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
      case "open-how":
        openHow();
        break;
      case "open-meta":
        openMeta();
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
        break;
      case "undo": {
        if (app.history.length === 0) break;
        const snapshot = app.history.pop();
        let next = restoreBoard(app.draft, snapshot);
        if (app.autoTab && next.prioritizeBan) {
          const tab = desiredTab(hasAnyPick(next), true);
          if (tab) next = { ...next, tab };
        }
        app.draft = next;
        syncSounds();
        persistDraft();
        render();
        app.sounds?.play("undo");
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
      case "remove-ban":
        commit(removeBan(app.draft, target.dataset.side, Number(target.dataset.heroId)), {
          pushHistory: true,
          allowAutoTab: true,
        });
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
            : addPick(before, app.bundle, side, heroId, lane);
        const cue = soundForAction(before, purpose === "ban" ? "addBan" : "addPick", {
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
  if (target && target.dataset && target.dataset.pref) {
    const key = target.dataset.pref;
    const value = Boolean(target.checked);
    try {
      let next = setPreference(app.draft, key, value);
      if (key === "prioritizeBan") {
        if (value) {
          app.autoTab = true;
          const tab = desiredTab(hasAnyPick(next), true);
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
  if (event.target && event.target.id === "picker-search" && app.picker.open) {
    app.picker = { ...app.picker, search: event.target.value };
    renderPickerGrid();
  }
}

function handleKeydown(event) {
  if (event.key !== "Escape") return;
  if (app.picker.open) closePicker();
  else if (app.metaOpen) closeMeta();
  else if (app.howOpen) closeHow();
}

function attachEvents() {
  document.addEventListener("click", handleClick);
  document.addEventListener("change", handleChange);
  document.addEventListener("input", handleInput);
  document.addEventListener("keydown", handleKeydown);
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
    const loaded = loadDraft();
    app.draft = loaded.draft;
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
  }
}

init();
