import {
  createEmptyDraft,
  addPick,
  addBan,
  removePick,
  removeBan,
  setLaneFocus,
  setTab,
  setOurSide,
  selectCandidate,
  resetBoard,
  serializeDraft,
  deserializeDraft,
} from "./state.js";

const STORAGE_KEY = "mlbb-draft-assistant:v1";
const MAX_HISTORY = 50;

const app = {
  bundle: null,
  heroById: new Map(),
  draft: null,
  history: [],
  picker: { open: false, purpose: "pick", side: "our", lane: null, search: "" },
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
    if (saved) return deserializeDraft(saved, app.bundle);
  } catch {
    // Storage can be unavailable (private mode, file origins); fall back to an empty draft.
  }
  return createEmptyDraft(app.bundle);
}

function persistDraft() {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeDraft(app.draft));
  } catch {
    // Ignore quota/security errors: the draft still works for this session.
  }
}

function commit(next, { pushHistory = true } = {}) {
  if (!next) return;
  if (pushHistory) {
    app.history.push(app.draft);
    if (app.history.length > MAX_HISTORY) app.history.shift();
  }
  app.draft = next;
  persistDraft();
  render();
}

/* Rendering */

function render() {
  if (!app.bundle || !app.draft) return;
  renderHeader();
  renderControls();
  renderBoard();
  renderRecommendations();
  renderDetail();
}

function renderHeader() {
  const meta = app.bundle.meta ?? {};
  $("meta-chip").textContent = `Mythic · snapshot ${meta.snapshotDate ?? "—"}`;
  $("attribution").textContent =
    meta.attribution ??
    "Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.";
  $("undo-btn").disabled = app.history.length === 0;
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
  for (const rawId of bans) {
    const id = Number(rawId);
    const hero = app.heroById.get(id);
    const name = hero?.name ?? `Hero ${id}`;
    const wrap = h("span", { class: "ban-chip-wrap" });
    wrap.appendChild(
      h(
        "button",
        {
          type: "button",
          class: "ban-chip",
          dataset: { action: "ban-chip", side, heroId: String(id) },
          title: name,
          "aria-label": `View ${name} ban details`,
        },
        portraitEl(hero ?? { name, portrait: "" }, "small"),
        h("span", { class: "ban-name", text: name })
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
}

// Task 9 placeholder hooks; Task 10 replaces these with recommendation/detail/build rendering.
function renderRecommendations() {
  const tab = app.draft.tab;
  for (const button of document.querySelectorAll(".tab-btn")) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  }
  $("rec-sub").textContent =
    tab === "pick" ? "Model estimate · bounded enemy reply" : "Model estimate · enemy's best remaining pick";
  $("rec-body").replaceChildren(
    h("p", {
      class: "placeholder",
      text:
        tab === "pick"
          ? "Pick suggestions are being prepared."
          : "Ban suggestions are being prepared.",
    })
  );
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
  body.replaceChildren(
    h("p", {
      class: "placeholder",
      text: hero
        ? `${hero.name} selected. Score breakdown and reference build will appear here.`
        : "Select a recommendation.",
    })
  );
}

// Task 10 replaces this with the full Model & data content.
function renderHowBody() {
  $("how-body").replaceChildren(
    h("p", { class: "placeholder", text: "Model and data notes are being prepared." })
  );
}

/* Modals */

function syncModalClass() {
  document.body.classList.toggle("modal-open", app.picker.open || app.howOpen);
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
      case "close-modal":
        if (target.dataset.modal === "picker") closePicker();
        else if (target.dataset.modal === "how") closeHow();
        break;
      case "undo": {
        if (app.history.length === 0) break;
        app.draft = app.history.pop();
        persistDraft();
        render();
        break;
      }
      case "reset": {
        const next = resetBoard(app.draft, app.bundle);
        commit(next, { pushHistory: true });
        break;
      }
      case "set-side":
        commit(setOurSide(app.draft, target.dataset.side), { pushHistory: false });
        break;
      case "set-tab":
        commit(setTab(app.draft, target.dataset.tab), { pushHistory: false });
        break;
      case "pick-slot": {
        const side = target.dataset.side;
        const lane = target.dataset.lane;
        const field = side === "our" ? "ourPicks" : "enemyPicks";
        const heroId = app.draft[field][lane];
        if (heroId === null || heroId === undefined) {
          openPicker("pick", side, lane);
        } else {
          commit(
            selectCandidate(app.draft, { heroId: Number(heroId), lane, tab: "pick" }),
            { pushHistory: false }
          );
        }
        break;
      }
      case "remove-pick":
        commit(removePick(app.draft, target.dataset.side, target.dataset.lane));
        break;
      case "add-ban":
        openPicker("ban", target.dataset.side, null);
        break;
      case "ban-chip":
        commit(
          selectCandidate(app.draft, {
            heroId: Number(target.dataset.heroId),
            lane: null,
            tab: "ban",
          }),
          { pushHistory: false }
        );
        break;
      case "remove-ban":
        commit(removeBan(app.draft, target.dataset.side, Number(target.dataset.heroId)));
        break;
      case "choose-hero": {
        if (!app.picker.open) break;
        const heroId = Number(target.dataset.heroId);
        const { purpose, side, lane } = app.picker;
        const next =
          purpose === "ban"
            ? addBan(app.draft, app.bundle, side, heroId)
            : addPick(app.draft, app.bundle, side, heroId, lane);
        app.picker = { ...app.picker, open: false, search: "" };
        app.lastFocus = null;
        $("picker-modal").classList.add("hidden");
        syncModalClass();
        commit(next, { pushHistory: true });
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
  if (event.target && event.target.id === "lane-focus") {
    try {
      commit(setLaneFocus(app.draft, event.target.value), { pushHistory: false });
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
    app.draft = loadDraft();
    app.history = [];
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
