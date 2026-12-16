# In-Game Matchup & Combo Sheet — Design Spec

Date: 2026-12-16
Status: Draft (awaiting approval)
Scope: Phase 5C (Approach 3 from data brainstorm)

## 1. Intent & Why

Draft Room currently helps players decide *who* to pick and ban, and shows one published build plus pro counter-item swaps. When a player picks an unfamiliar hero (or faces an unfamiliar matchup during the loading screen), they still have to leave the app to check:
- How hard the hero is to pilot and its combat stat profile (Durability / Offense / Control / Difficulty).
- Which skill to max first (`Ult → S1 → S2` vs `Ult → S2 → S1` vs 4-skill / no-Ult exceptions like Julian, Suyou, Zhask, Hirara).
- The hero's standard **Laning** and **Teamfight** skill combo sequences.
- Alternative published builds (e.g., different battle spell, emblem/talents, or core item order when Rone publishes 3 builds per hero-lane, not just #1).

Empirical recon across the repo's already-cached Rone Arena raw files revealed **100% coverage across all 133 heroes** with zero new upstream API calls or third-party license friction:
1. **`extra_hero_*_skill_combos.json` (133/133 heroes, 266 official combos):** Every single hero (including newest hero Hirara #133) has 2 official combos (`Teamfight` + `Laning` / `Jungler`) with ordered skill IDs and English execution notes. `1,060 / 1,061` steps resolve directly against `hero_*_detail.json`'s `heroskilllist` (`840` active/passive skills) or Basic Attack (`sid % 100 == 0`, `220` steps); the single remaining step (`Guinevere 8025`) is a raw integer second-phase ID of Skill 2 (`8020`, resolved deterministically via `(sid // 10) * 10`).
2. **`hero_*_detail.json` (133/133 heroes):** Already cached and read by `build_dataset.py`, containing:
   - `abilityshow`: 4 official 0–100 ratings `[durability, offense, control, difficulty]` (verified: Tigreal `[80, 10, 100, 10]`, Fanny `[60, 70, 10, 100]`, Miya `[10, 70, 40, 10]`, Estes `[70, 10, 20, 30]`).
   - `recommendlevel` / `recommendlevellabel`: official skill-leveling priority on all 133 heroes, including special cases (`4-1-2-3` for 4-skill heroes like Sun/Zhask/Lunox/Popol & Kupa/Yu Zhong/Fredrinn; `1-3-2` for Julian; `2-3-1` for Suyou; `2-1` for Hirara; `-0-1/2` level-1 unlock suffixes on 14 heroes).
3. **`hero_*_builds.json` (163/163 hero-lanes, 489 total builds):** Every hero-lane file already holds **3 published Rone builds** inside `records[0].data.build`, and all **326** secondary/tertiary builds are distinct by `(items, spell, emblem, runes)` — today `parse_builds` discards builds #2 and #3. Exporting compact ID-referenced `alts` + a deduplicated `buildCatalog` shrinks 326 alt builds from ~380 KB down to **~55 KB**.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Turn **Hero detail** into a crisp **loading-screen cheat sheet** while keeping every existing section (Estimate, Breakdown, Traits, Timing, Pro Draft Intel, Reference Build, Counter-Build Swaps) intact and scannable:
  1. **Combat profile & skill priority strip:** 4 compact bars (`Durability`, `Offense`, `Control`, `Difficulty`) + `Skill priority: Ult → S1 → S2` (honest labels for 4-skill and no-Ult heroes).
  2. **Official skill combos card:** compact tabbed (`Laning` / `Teamfight`, or `Jungler` / `Teamfight`) sequence of hotkey pills (`Ult` → `S2` → `S1` → `BA` with exact skill name on hover/title) + Moonton's concise execution note.
  3. **Multi-build switcher inside the Reference build card:** `Build 1` / `Build 2` / `Build 3` pills (shown only when `alts` exist), letting the player inspect all 3 published Rone builds (pick rate, win rate, items, emblem, talents, spell) inline without losing draft state or recomputing the optimizer.
- Keep `builds[heroId][lane]` 100% backward-compatible (build #1 retains all existing top-level keys `items`, `emblem`, `spell`, `runes`, `pickRate`, `winRate`) so `counterbuild.js`, `explain.js`, and existing tests work untouched.
- Stay completely graceful when `extra_hero_*_skill_combos.json`, `abilityshow`, `recommendlevel`, or `alts` are missing (unit-test fixtures, CI, or legacy bundles).

### Non-Goals
- Do **not** alter any model weights, features, optimizer logic, neutral completion, or counter-build swap rules (counter-build swaps continue anchoring to Build #1, the most-picked build, as before).
- Do **not** duplicate 150-character skill icon URLs into `combos` (key pills `Ult`/`S1`/`S2`/`BA` + skill name tooltips are cleaner and save ~174 KB).
- Do **not** add new npm/Python dependencies, network fetches during `refresh --no-fetch`, or AGPL-3.0 `mpl_my` data.
- Do **not** ingest `mlbb_api/hero-meta-final.json` (recon showed it only has static skill text/icons already superseded by Rone's live `hero_*_detail.json` and `extra_hero_*_skill_combos.json`).

### Anti-Goals
- Breaking `test_parity.py` (9-decimal Python↔JS parity across all 5 rank tiers + `pro`), exact antisymmetry, or benchmark medians (`< 300 ms`).
- Changing `snapshotDate` when reading `extra_hero_*_skill_combos.json` (must use `_item_body`, matching Phase 3's `extra_*` convention so cached rebuilds never shift `snapshotDate`).
- Bloating `web/data/draft-data.json` with duplicated icon URLs or redundant keys (total Approach 3 addition must stay **`< 175 KB`** uncompressed).

## 3. Approaches Considered

1. **Hero Detail Loading-Screen Cheat Sheet + Deduplicated Multi-Build Catalog (Selected).**
   - Uses 100%-coverage Rone data already cached locally (`hero_*_detail`, `extra_hero_*_skill_combos`, `hero_*_builds`), zero new dependencies, compact `buildCatalog` (~55 KB vs ~380 KB naive), key-badge combos (~95–108 KB vs ~282 KB with icon URLs), and zero impact on optimizer speed or model calibration.
2. **Inline full build objects for all 3 builds + full skill icon URLs in combos.**
   - Rejected: bloats `draft-data.json` by ~660 KB (+60%) mostly with repeated `wsrv.nl` URLs.
3. **Add a separate top-level "Cheat Sheet" tab or modal.**
   - Rejected: duplicates Hero Detail, adds navigation chrome during a timed draft, and separates combos/builds from the counter-build swaps already shown in Hero Detail.

## 4. Pipeline & Data Design

### 4.1 Hero Combat Profile & Skill Priority (`pipeline/hero_insights.py`)
Add pure function `parse_hero_profile(detail_body: Any) -> dict | None`:
- Extracts `hero_data` from `detail_body` (reusing `_hero_data` in `hero_insights.py`).
- **`ratings`:** parses `abilityshow` (4 numeric values clamped to `0..100` ints) stored as a compact 4-int array `[durability, offense, control, difficulty]` (e.g., `[80, 10, 100, 10]`). Omitted if invalid/missing.
- **`skillOrder`:** parses `recommendlevel` (list of tokens) up to the first `"0"` or non-digit token, keeping distinct positive skill numbers `1..4` in order.
  - Ultimate placement is driven strictly by `recommendlevel` (NOT raw `active_count`, because 4 heroes — **Pharsa**, **Cecilion**, **Beatrix**, **Chip** — have 4 active skills where slot 3 is their Ultimate and slot 4 is an unleveled special skill!):
    - If `4 in nums`: `{1: "S1", 2: "S2", 3: "S3", 4: "Ult"}` (covers Sun, Zhask, Lunox, Popol & Kupa, Yu Zhong, Fredrinn).
    - Else if `nums and nums[0] == 3`: `{1: "S1", 2: "S2", 3: "Ult", 4: "S4"}` (covers all 124 standard 3-active-skill Ult-first heroes PLUS Pharsa, Cecilion, Beatrix, Chip where slot 3 = `Ult` and slot 4 = `S4`).
    - Else: `{1: "S1", 2: "S2", 3: "S3", 4: "S4"}` (honest for no-traditional-Ult heroes: Julian `S1 → S3 → S2`, Suyou `S2 → S3 → S1`, Hirara `S2 → S1`).
- Returns `None` if neither `ratings` nor `skillOrder` is present; otherwise `{ "ratings": [...], "skillOrder": [...] }`.

### 4.2 Official Skill Combos (`pipeline/hero_insights.py`)
Add pure function `parse_skill_combos(combos_body: Any, detail_body: Any) -> list[dict]`:
- Builds a skill lookup from `detail_body`'s `heroskilllist` using the exact same `recommendlevel`-driven slot map from Section 4.1:
  - Iterates every skill group (primary group first); within each group, index `0` is Passive (`"Pass"`), and active indices `1..4` map via the hero's slot map (`S1`, `S2`, `S3`/`Ult`, `S4`/`Ult`).
  - Secondary-form skill groups (e.g. Hanzo demon form, Kagura/Selena/Roger/Lapu-Lapu morph skills) register their `skillid`s into the same lookup without overwriting primary IDs.
  - **Strict resolution precedence per step `sid`:**
    1. **Exact `sid` match** in `heroskilllist` FIRST (critical so Hanzo's demon-form `69100`/`69200` resolve to their real skills instead of colliding with `sid % 100 == 0`!).
    2. **Basic Attack:** `sid % 100 == 0` → `["BA"]` (expanded by JS helper to `{ key: "BA", name: "Basic Attack" }`).
    3. **Rounded base `(sid // 10) * 10` match** (catches second-phase sub-IDs like Guinevere `8025 → 8020` → `["S2", "Spatial Migration"]`).
    4. **Tens-digit fallback:** `(sid // 10) % 10` (`1..4` mapped through hero's slot map) if still unmatched.
- Iterates records in `combos_body`:
  - Normalizes combo title cleanly: `"LANING COMBOS"` / `"Laning Combos"` → `"Laning"`, `"TEAMFIGHT COMBOS"` / `"Teamfight Combos"` → `"Teamfight"`, `"JUNGLER COMBOS"` → `"Jungler"` (generic title-case fallback trimming trailing `" Combos"`).
  - Extracts ordered `steps` from `skill_id` (handling both `{ "data": { "skillid": ... } }` dicts and bare `int` IDs like Guinevere's `8025`).
  - Strips any stray HTML tags and collapses whitespace in `desc`.
  - Skips records with empty `steps` and empty `desc`.
  - Orders combos deterministically: `"Laning"` / `"Jungler"` first, then `"Teamfight"`.
- Compact JSON entry: `{ "title": "Laning", "steps": [["S2", "Arrow of Eclipse"], ["S1", "Moon Arrow"], ["BA"]], "desc": "..." }`.

### 4.3 Multi-Build `alts`, Deduplicated `buildCatalog` & Cache-First Refresh (`pipeline/fantasy.py`, `pipeline/build_dataset.py`, `pipeline/export_app.py`, `pipeline/rone_expand.py`)
- In `pipeline/fantasy.py`:
  - Keep `parse_builds(...)` returning the exact same `builds[heroId][lane]` structure for build #1 (preserving all existing callers and unit tests!), and add `parse_builds_with_alts(heroes, builds_bodies, equipment_body, spells_body, emblems_body, *, known_item_ids: set[str] | None = None, max_builds: int = 3) -> tuple[dict[str, dict], dict[str, dict]]`:
    - Sorts all entries in each `(hero_id, lane)` build body by `(pick_rate, win_rate)` descending, deduplicating by signature `(tuple(item_ids), spell_id, emblem_name, tuple(rune_ids))` and keeping up to `max_builds` (3).
    - Entry 0 stays in the exact legacy `builds[heroId][lane]` format (`items`, `emblem`, `spell`, `runes`, `pickRate`, `winRate`) — zero breaking change for `counterbuild.js` or `explain.js`!
    - Entries `1..max_builds-1` (when present) are attached as `builds[heroId][lane]["alts"]`:
      ```json
      [
        {
          "itemIds": ["3005", "3002", "3003"],
          "spellId": "20030",
          "emblem": "Marksman",
          "runeIds": ["1211", "1221", "1231"],
          "pickRate": 0.0304,
          "winRate": 0.5664
        }
      ]
      ```
    - Collects ONLY the assets referenced by `alts` into `buildCatalog`, omitting `items` already present in `known_item_ids` (i.e. `items.json`) and storing `runes` as a compact `id -> name` map (runes render as text chips with no icons):
      ```json
      {
        "items": { "3005": { "name": "Swift Boots", "icon": "..." } },
        "spells": { "20030": { "name": "Inspire", "icon": "..." } },
        "emblems": { "Marksman": { "attrs": "...", "icon": "..." } },
        "runes": { "1211": "Fatal" }
      }
      ```
- In `pipeline/build_dataset.py`:
  - Build `item_data` before `parse_builds_with_alts` (so `known_item_ids = set(item_data["items"].keys())` avoids duplicating 46/51 items already in `items.json`!). Write `builds.json` and `build_catalog.json`.
  - For each hero:
    - Attach `hero["profile"]` from `parse_hero_profile(detail_bodies.get(hero_id, {}))` when non-None.
    - Read `extra_hero_{code}_skill_combos` via `_item_body` (does NOT affect `snapshotDate`!), attach `hero["combos"]` from `parse_skill_combos(combos_body, detail_bodies.get(hero_id, {}))` when non-empty.
- In `pipeline/export_app.py`:
  - Include `"buildCatalog": _read_optional(processed / "build_catalog.json")` on the exported bundle ONLY when non-empty (so existing `ExportBundleTests.test_build_bundle_schema` stays backward-compatible on processed dirs without alt builds).
- In `pipeline/rone_expand.py`:
  - Extend `fetch_item_sources()` (invoked by live `npm run refresh`) to also fetch `/heroes/{id}/skill-combos` → `extra_hero_{code}_skill_combos` cache-first for every hero so future heroes (#134+) and fresh caches automatically get skill combos without requiring a separate `npm run data:rones` run. Update `FetchItemSourcesTests` in `pipeline/tests/test_export_refresh.py`.

## 5. Web Helpers & UI Design (`web/js/cheatSheet.js`, `web/js/app.js`, `web/styles.css`)

### 5.1 Pure JS Helper (`web/js/cheatSheet.js`)
Keep all cheat-sheet transformation logic pure and unit-tested in `web/js/cheatSheet.js`:
- `heroProfileSummary(hero)` → returns `null` if `!hero?.profile`; otherwise `{ ratings: [{ key, label, value }], skillOrder: string[] }` (mapping the 4-int `profile.ratings` array `[durability, offense, control, difficulty]` into labeled objects; also tolerates object form).
- `heroCombos(hero)` → returns `[]` if no combos; otherwise sanitized list `[{ title, steps: [{ key, name }], desc }]` (normalizing compact `["Ult", "Hidden Moonlight"]` / `["BA"]` tuples — with `["BA"]` expanded to `{ key: "BA", name: "Basic Attack" }` — and also tolerating `{ key, name }` objects).
- `resolveBuildVariants(bundle, build)` → returns `[]` if `!build`; otherwise `[primary, ...resolvedAlts]` where:
  - `primary` is `{ label: "Build 1", ...build }` (without mutating `build`).
  - Each `alt` in `build.alts` resolves items via `bundle.items[id] ?? bundle.buildCatalog?.items?.[id]`, spells via `bundle.buildCatalog?.spells?.[id]`, emblems via `bundle.buildCatalog?.emblems?.[name]`, and runes via `bundle.buildCatalog?.runes?.[id]` (supporting both string names and `{ name }` objects; falling back to `Item <id>` / `Spell <id>` / `Talent <id>` if missing) into the exact same `{ label: "Build 2", items, emblem, spell, runes, pickRate, winRate }` shape!

### 5.2 Hero Detail UI (`web/js/app.js`, `web/styles.css`)
Add three clean, compact UI upgrades inside `renderDetail` (zero impact on legacy bundles — each renders only when data is present):
1. **Combat profile & skill priority strip (`profileBlock(hero)`):**
   - Placed right after `traitsBlock(hero)` (before `timingBlock`).
   - Renders 4 slim horizontal meters (`Durability`, `Offense`, `Control`, `Difficulty` with numeric score) and a single compact line `Skill max: Ult → S1 → S2`.
2. **Official skill combos card (`combosBlock(hero)`):**
   - Placed right after `timingBlock(hero, buildLane)` (or right before `buildSection` so tactical execution sits next to the build!).
   - Tabbed pill toggle (`Laning` / `Teamfight`, or `Jungler` / `Teamfight`), remembering the active tab index in `app.detailComboIdx` (reset to `0` when switching hero).
   - Displays the hotkey sequence as crisp connected pills (`Ult` → `S2` → `S1` → `BA`; each pill has `title="${step.name}"` and a subtle sub-caption or hover label, plus `BA` styled neutrally and `Ult` highlighted in accent/gold), followed by the concise English combo note.
3. **Multi-build switcher inside `buildSection(hero, lane, build)`:**
   - Uses `resolveBuildVariants(app.bundle, build)`.
   - When `variants.length > 1`, renders compact `Build 1` / `Build 2` / `Build 3` buttons in the Reference Build card header (with `aria-pressed`, tracked in `app.detailBuildIdx` and reset to `0` when selected hero or lane changes).
   - Clicking `Build 2` / `Build 3` re-renders `renderDetail()` immediately (zero engine recomputation!) to display that variant's pick rate, win rate, core items, emblem, talents, and battle spell.
   - Counter-build swaps card below stays anchored to the primary build (`Build 1`), noting `(vs Build 1)` only if the user is viewing Build 2/3 so there is zero confusion.
4. **`How it works`:**
   - Mention that Hero detail includes official Rone Arena combat ratings, skill max priority, skill combos, and up to 3 published builds per hero-lane (reference only — never alters model estimates). Keep all existing attributions intact.

## 6. Builder-Check Decisions & Left to Implementation Plan

- **Decision (My call — from Builder Check #1):** Compact the bundle schema cleanly (`profile.ratings` as 4-int array, `combos[].steps` as `["Ult","Name"]`/`["BA"]` tuples, `buildCatalog.items` deduplicated against `bundle.items`, `buildCatalog.runes` as `id -> name` strings) so total Approach 3 bundle growth stays comfortably **`< 175 KB`** (~`155 KB` measured estimate vs ~`197 KB` verbose).
- **Decision (My call — from Builder Check #2):** Drive Ultimate slot placement strictly from `recommendlevel` (so Pharsa/Cecilion/Beatrix/Chip keep slot 3 = `Ult` and slot 4 = `S4`), and resolve exact `sid` matches in `heroskilllist` **before** checking `sid % 100 == 0` → `BA` (preventing Hanzo's demon-form `69100`/`69200` from turning into `BA`).
- **Decision (My call — from Builder Check #3):** Wire `/heroes/{id}/skill-combos` cache-first into `fetch_item_sources()` in `pipeline/rone_expand.py` so live `npm run refresh` stays self-contained for future heroes (#134+) and fresh caches.
- **Decision (My call):** Store alt builds via compact IDs (`alts`) + deduplicated `buildCatalog` (keeping build #1's exact legacy schema at top level) so `counterbuild.js` and `explain.js` stay 100% untouched.
- **Decision (My call):** Read `extra_hero_*_skill_combos.json` via `_item_body` (ignoring `fetchedAt`) so rebuilding never advances `snapshotDate`.
- **Decision (My call):** Reset `app.detailBuildIdx = 0` and `app.detailComboIdx = 0` whenever the selected hero or lane changes, and annotate counter-build swaps cleanly when viewing Build 2/3.
- **Left to the plan:** Exact TDD test fixtures, CSS tokens, and task commit breakdown.

## 7. Verification Plan

1. **Python unit tests:**
   - `parse_hero_profile`: 4-int ratings, standard `3-1-2`/`3-2-1`, `-0-1/2` suffix trimming, 4-skill heroes (`4-1-2-3` → `Ult, S1, S2, S3`), 3-leveled + 4th-special-skill heroes (Pharsa/Cecilion/Beatrix/Chip → `Ult, S2, S1` / `Ult, S1, S2` with slot 4 = `S4`), no-Ult heroes (`1-3-2` Julian, `2-3-1` Suyou, `2-1` Hirara), missing/malformed detail → `None`.
   - `parse_skill_combos`: exact `sid` match **before** `sid % 100 == 0` (Hanzo `69100`/`69200` regression test!), Basic Attack (`x00` → `["BA"]`), bare-int second-phase fallback (Guinevere `8025 → 8020`), Pharsa slot-4 special skill (`S4`), title normalization (`Laning`/`Jungler` before `Teamfight`), HTML stripping, missing file → `[]`.
   - `parse_builds_with_alts`: sorting `(pickRate, winRate)` desc, dedup identical builds, preserving build #1 legacy schema, compact `alts` + `buildCatalog` omitting `known_item_ids` and using string rune map, `fetch_item_sources` skill-combo caching, and `build_all` / `export_app` passthrough without changing `snapshotDate`.
   - Full `pipeline/tests` suite including 5-tier + `pro` `test_parity.py` (`places=9`).
2. **JS unit tests:**
   - `web/tests/cheatSheet.test.mjs`: `heroProfileSummary`, `heroCombos` (including `["BA"]` expansion and `S4`), `resolveBuildVariants` (resolving via `bundle.items` + `buildCatalog`, fallback when catalog missing, legacy single-build passthrough, empty/null inputs) + full `npm test`.
3. **Real bundle rebuild & gates:**
   - `npm run refresh -- --no-fetch`: confirm `133/133` heroes have `profile` & `combos`, spot-check Pharsa / Hanzo / Guinevere / Julian / Miya, `163/163` hero-lanes have multi-build `alts`, `snapshotDate` stays `2026-12-15`, `draft-data.json` growth `< 175 KB`, zero `mpl_my`, and `npm run benchmark` medians `< 300 ms`.
