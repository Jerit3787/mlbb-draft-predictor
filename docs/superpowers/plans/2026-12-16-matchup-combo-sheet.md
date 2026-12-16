# In-Game Matchup & Combo Sheet — Implementation Plan

> **For agentic workers:** Executing inline via `executing-plans` (Native mode, per user preference) on feature branch `feat/matchup-combo-sheet`, strict TDD per task, one fresh whole-branch code review after all tasks complete, one fix pass, then ask user before merging to `main`.

**Goal:** Turn Hero Detail into a complete loading-screen cheat sheet showing each hero's 4-axis combat profile, honest skill-max priority, official Laning/Teamfight skill combos, and a multi-build switcher (`Build 1 / Build 2 / Build 3`) over all 3 published Rone builds per hero-lane, with zero model/optimizer changes and `< 175 KB` bundle growth.

**Architecture:** Pure Python parsers in `pipeline/hero_insights.py` (`parse_hero_profile`, `parse_skill_combos`) and `pipeline/fantasy.py` (`parse_builds_with_alts`), wired into `pipeline/build_dataset.py` (using `_item_body` for `extra_hero_*_skill_combos` so `snapshotDate` stays invariant), `pipeline/export_app.py` (optional `buildCatalog`), and `pipeline/rone_expand.py` (cache-first skill-combos fetch in `fetch_item_sources`). Frontend adds pure `web/js/cheatSheet.js` (`heroProfileSummary`, `heroCombos`, `resolveBuildVariants`) and wires compact UI cards into `renderDetail` and `buildSection` in `web/js/app.js` + `web/styles.css`.

**Spec:** [2026-12-16-matchup-combo-sheet-design.md](file:///e:/repo/mlbb-draft-predictor/docs/superpowers/specs/2026-12-16-matchup-combo-sheet-design.md)

---

### Task 1: Hero Profile & Official Skill Combos Parsers (`pipeline/hero_insights.py`)

**Files:**
- Modify: `pipeline/hero_insights.py`
- Modify: `pipeline/tests/test_hero_insights.py`

**Steps:**
1. **RED:** Add unit tests in `pipeline/tests/test_hero_insights.py` covering:
   - `parse_hero_profile`:
     - Standard 3-active hero (`abilityshow: ["10", "70", "40", "10"]`, `recommendlevel: ["3", "1", "2", "0", "1/2"]`) → `{"ratings": [10, 70, 40, 10], "skillOrder": ["Ult", "S1", "S2"]}`.
     - 4-skill hero (`recommendlevel: ["4", "1", "2", "3"]`) → `["Ult", "S1", "S2", "S3"]`.
     - 3-leveled + 4th-special-skill hero (Pharsa/Cecilion/Beatrix/Chip: 5 entries in `heroskilllist[0]`, `recommendlevel: ["3", "2", "1"]`) → `["Ult", "S2", "S1"]` (slot 3 IS `Ult`, NOT `S3`!).
     - No-Ult heroes (Julian `["1", "3", "2"]` → `["S1", "S3", "S2"]`; Suyou `["2", "3", "1", "0", "2/1"]` → `["S2", "S3", "S1"]`; Hirara `["2", "1", "0", "0", "2/1"]` → `["S2", "S1"]`).
     - Missing/empty detail body → `None`.
   - `parse_skill_combos`:
     - Resolves exact `skillid` matches in `heroskilllist` **before** `sid % 100 == 0` (Hanzo demon-form `69100`/`69200` resolve to their real skills, NOT `BA`!).
     - Resolves Basic Attack (`sid % 100 == 0` when not in `heroskilllist`) to `["BA"]`.
     - Resolves bare-int second-phase sub-ID via `(sid // 10) * 10` (Guinevere `8025 → 8020` → `["S2", "Spatial Migration"]`).
     - Resolves 4th special skill on Pharsa (`3-2-1` with 5 skills) as `["S4", "Wings by Wings"]` and slot 3 as `["Ult", "Feathered Air Strike"]`.
     - Normalizes titles (`"LANING COMBOS"` → `"Laning"`, `"JUNGLER COMBOS"` → `"Jungler"`, `"TEAMFIGHT COMBOS"` → `"Teamfight"`), orders Laning/Jungler before Teamfight, strips HTML tags from `desc`, returns `[]` on missing/empty body.
2. Run `.venv\Scripts\python -m unittest pipeline.tests.test_hero_insights` — verify FAIL.
3. **GREEN:** Implement shared `_skill_slot_map(hero)` plus `parse_hero_profile` and `parse_skill_combos` in `pipeline/hero_insights.py`.
4. Run `.venv\Scripts\python -m unittest pipeline.tests.test_hero_insights` — verify all PASS.
5. Commit: `feat(pipeline): parse hero combat profiles, skill priority, and official combos`.

---

### Task 2: Multi-Build `alts`, Deduplicated `buildCatalog`, Dataset Wiring & Cache-First Fetch

**Files:**
- Modify: `pipeline/fantasy.py`
- Modify: `pipeline/build_dataset.py`
- Modify: `pipeline/export_app.py`
- Modify: `pipeline/rone_expand.py`
- Modify: `pipeline/tests/test_fantasy.py`
- Modify: `pipeline/tests/test_build_dataset.py`
- Modify: `pipeline/tests/test_export_refresh.py`

**Steps:**
1. **RED:** Add unit tests:
   - `pipeline/tests/test_fantasy.py`: test `parse_builds_with_alts` sorts builds by `(pickRate, winRate)` desc, deduplicates identical `(items, spell, emblem, runes)` builds, keeps build #1's exact legacy schema at top level, attaches compact `alts` (`itemIds`, `spellId`, `emblem`, `runeIds`, `pickRate`, `winRate`), emits minimal `buildCatalog` omitting `known_item_ids` and using string `runes` (`id -> name`), and omits `alts` when only 1 distinct build exists.
   - `pipeline/tests/test_build_dataset.py`: test `build_all` attaches `hero["profile"]` & `hero["combos"]`, writes `build_catalog.json` (deduplicating against `items.json`), preserves `snapshotDate` when `extra_hero_001_skill_combos` has an older `fetchedAt`, and stays clean when skill-combos files are absent.
   - `pipeline/tests/test_export_refresh.py`: test `ExportBundleTests` passes `buildCatalog` through when non-empty and omits when empty; update `FetchItemSourcesTests` to verify `extra_hero_{code}_skill_combos` is planned/fetched cache-first.
2. Run `.venv\Scripts\python -m unittest pipeline.tests.test_fantasy pipeline.tests.test_build_dataset pipeline.tests.test_export_refresh` — verify FAIL.
3. **GREEN:**
   - Implement `parse_builds_with_alts` in `pipeline/fantasy.py` (keeping `parse_builds` untouched for backward compatibility).
   - Wire `parse_hero_profile`, `parse_skill_combos` (via `_item_body`), and `parse_builds_with_alts` (called after `_build_item_data` so `known_item_ids = set(item_data["items"].keys())`) into `pipeline/build_dataset.py`, writing `build_catalog.json`.
   - Pass non-empty `buildCatalog` through in `pipeline/export_app.py`.
   - Add `/heroes/{hero_id}/skill-combos` → `extra_hero_{hero_id:03d}_skill_combos` to `fetch_item_sources` in `pipeline/rone_expand.py`.
4. Run `.venv\Scripts\python -m unittest pipeline.tests.test_fantasy pipeline.tests.test_build_dataset pipeline.tests.test_export_refresh` — verify all PASS.
5. Commit: `feat(pipeline): export multi-build alts, buildCatalog, hero profiles, and skill combos`.

---

### Task 3: Pure Web Cheat Sheet Helper (`web/js/cheatSheet.js`)

**Files:**
- Create: `web/js/cheatSheet.js`
- Create: `web/tests/cheatSheet.test.mjs`

**Steps:**
1. **RED:** Create `web/tests/cheatSheet.test.mjs` testing:
   - `heroProfileSummary(hero)`: maps compact `[durability, offense, control, difficulty]` array (and tolerates object form) into labeled `{ key, label, value }` meters + `skillOrder`; returns `null` when missing.
   - `heroCombos(hero)`: normalizes compact `["Ult", "Hidden Moonlight"]` and `["BA"]` (`{ key: "BA", name: "Basic Attack" }`) tuples as well as `{ key, name }` objects; handles `S4` cleanly; returns `[]` when missing.
   - `resolveBuildVariants(bundle, build)`: returns `[]` for null/missing build; returns `[Build 1]` for legacy single-build objects without `alts`; resolves `alts` using `bundle.items` first then `bundle.buildCatalog.items`, `buildCatalog.spells`, `buildCatalog.emblems`, and `buildCatalog.runes` (string or `{ name }`); falls back gracefully to `Item <id>` / `Spell <id>` / `Talent <id>` when catalog is missing; never mutates input `build`.
2. Run `node --test web/tests/cheatSheet.test.mjs` — verify FAIL.
3. **GREEN:** Implement `web/js/cheatSheet.js`.
4. Run `node --test web/tests/cheatSheet.test.mjs` — verify PASS.
5. Commit: `feat(web): add pure cheatSheet helper for profiles, combos, and alt builds`.

---

### Task 4: Hero Detail Cheat Sheet UI & Multi-Build Switcher (`web/js/app.js`, `web/styles.css`)

**Files:**
- Modify: `web/js/app.js`
- Modify: `web/styles.css`

**Steps:**
1. Import `{ heroProfileSummary, heroCombos, resolveBuildVariants }` from `./cheatSheet.js` in `web/js/app.js`.
2. Add lightweight UI-only view state (`app.detailHeroKey = null`, `app.detailBuildIdx = 0`, `app.detailComboIdx = 0`) reset to `0` whenever `hero.id` or `buildLane` changes.
3. Implement in `web/js/app.js`:
   - `profileBlock(hero)`: renders 4 compact horizontal stat meters (`Durability`, `Offense`, `Control`, `Difficulty`) + `Skill max: Ult → S1 → S2` strip right after `traitsBlock(hero)`. Returns `null` on legacy bundles.
   - `combosBlock(hero)`: renders tabbed `Laning` / `Teamfight` (or `Jungler` / `Teamfight`) buttons (`data-action="select-combo-tab"`, `aria-pressed`), connected hotkey pills (`Ult`, `S1`, `S2`, `S3`, `S4`, `BA`, `Pass` with skill name `title` + compact legend/sub-label), and Moonton's concise execution note. Returns `null` when hero has no combos.
   - Upgrade `buildSection(hero, lane, build)` to use `resolveBuildVariants(app.bundle, build)`:
     - When `variants.length > 1`, render `Build 1` / `Build 2` / `Build 3` switcher pills (`data-action="select-build-variant"`, `aria-pressed`) in `.build-head`, displaying the selected variant's items, emblem, spell, talents, pick rate, and win rate.
     - Wire click handlers in `app.js` event delegation (`select-build-variant`, `select-combo-tab`) to update `app.detailBuildIdx` / `app.detailComboIdx` and call `renderDetail()` directly (zero engine recomputation!).
   - When viewing `Build 2` or `Build 3` and `counterBuildSection` is rendered below, show a small note `(based on Build 1)` in the counter-build header so there is zero ambiguity.
   - Update `renderHowBody` to note that Hero detail displays official Rone Arena combat ratings, skill priority, skill combos, and up to 3 published builds per hero-lane (reference only — never alters model estimates).
4. Add clean dark-theme CSS rules in `web/styles.css` for `.profile-card`, `.profile-meters`, `.profile-skill-order`, `.combo-card`, `.combo-tabs`, `.combo-steps`, `.combo-pill` (`.ult`, `.ba`, `.pass`), `.combo-desc`, and `.build-switcher` / `.build-tab-btn`.
5. Run `npm test` — verify all JS tests PASS.
6. Commit: `feat(ui): render combat profile, skill combos, and multi-build switcher in Hero detail`.

---

### Task 5: Real Bundle Rebuild, Spot-Checks, Full Verification & Docs

**Files:**
- Regenerated: `data/processed/*`, `web/data/draft-data.json`
- Modify: `docs/features.md`, `docs/data-and-commands.md`, `CHANGELOG.md`

**Steps:**
1. Run `npm run refresh -- --no-fetch --no-train` (or full `npm run refresh -- --no-fetch` — note `--no-train` reuses our identical Pro Model v4 artifact while rebuilding `heroes.json`, `builds.json`, `build_catalog.json`, `dataset_summary.json`, and `web/data/draft-data.json` cleanly in ~3s; verify `snapshotDate` stays `2026-12-15`!).
2. Verify all gates directly from `web/data/draft-data.json`:
   - `133/133` heroes have `profile` and `combos`.
   - Spot-check **Pharsa** (`Ult` = Feathered Air Strike, `S4` = Wings by Wings, `skillOrder: ["Ult","S2","S1"]`), **Hanzo** (no false `BA` for `69100`/`69200`), **Guinevere** (`8025` resolved to `S2 · Spatial Migration`), **Julian** (`["S1","S3","S2"]`), **Suyou** (`["S2","S3","S1"]`), **Hirara** (`["S2","S1"]`), and **Miya** (3 builds with `alts` resolving cleanly).
   - `163/163` hero-lanes have multi-build `alts`, `buildCatalog` present, `snapshotDate == "2026-12-15"`, `web/data/draft-data.json` growth `< 175 KB` vs `1,115,266 B`, zero `mpl_my`.
3. Run full verification suites:
   - `.venv\Scripts\python -m unittest discover -s pipeline/tests` (includes 5-tier + `pro` 9-decimal `test_parity.py`)
   - `npm test`
   - `npm run benchmark` (all 5 medians `< 300 ms`)
4. Update `docs/features.md`, `docs/data-and-commands.md`, and `CHANGELOG.md`.
5. Commit regenerated bundle + docs updates (`chore(data): rebuild bundle with cheat sheet data and update docs`).
6. Run one fresh whole-branch code review (`research`, `Model: "inherit"`), execute one TDD fix pass for any findings, re-verify full Python + JS + benchmark suites, delete `.superpowers/sdd/2026-12-16-matchup-combo-sheet/`, and report Rulings + Deferred minors before asking to merge to `main`.
