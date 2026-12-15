# Rank-Aware Meta & Momentum Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add selectable 5-tier ranked meta (`Epic`, `Legend`, `Mythic`, `Honor`, `Glory`) and weekly/window meta momentum (`Δ WR`, `Δ Ban`) across the pipeline, fast draft engine, state/sharing/results, and browser UI.

**Architecture:** Read committed `data/external/rone_weekly_meta/*.json` snapshots during `build_all` to export optional `meta.rankMeta`, per-hero `rankStats` and `momentum`, and per-tier `model.rankPriors` (pinning `mythic` to `rank_mythic` / `model.heroPrior`). Compile `rankPriors` into `Float64Array` vectors in `web/js/model.js` and lazy per-tier lane tables in `web/js/engine.js` so switching rank tiers runs at zero latency cost while keeping `Pro · MPL` untouched.

**Tech Stack:** Python 3.14 (`.venv\Scripts\python`, `unittest`, `numpy`), Node.js 24+ (`node:test`), vanilla ES modules, static HTML/CSS (zero new dependencies, no build step).

**Spec:** `docs/superpowers/specs/2026-12-16-rank-aware-meta-momentum-design.md`

## Global Constraints

- Zero new npm or Python runtime dependencies; no frontend build step.
- Exact antisymmetry (`p(A, B) + p(B, A) = 1.0`) and Python↔JS numerical parity (`places=9`) across all 5 rank tiers (`epic`, `legend`, `mythic`, `honor`, `glory`) plus `pro`.
- `rankTier === "mythic"` must produce bit-for-bit identical hero rates, priors, logits, and recommendations to v3.4.
- `Pro · MPL` must ignore `rankTier` completely (always uses Mythic `heroPrior`, never distorted by `rankTier`).
- All 5 optimizer benchmark medians (`npm run benchmark`) must remain `< 300 ms` (target `≤ 60 ms` on empty-board Strategy).
- `npm run refresh -- --no-fetch` and GitHub Actions CI must succeed from committed `data/external/rone_weekly_meta/` with zero network calls; legacy bundles without `rankMeta`/`rankStats`/`rankPriors` must still work cleanly.
- Keep exact Rone Arena and Liquipedia CC BY-SA 3.0 attribution strings untouched.

## Review Focus

1. **Two weekly snapshots with a hero or tier window absent in `prev_7`:** `load_rank_meta` must keep bundle-level `mode: "weekly"` and emit `null` deltas for the missing hero/tier — never silently falling back to `7d vs 30d` under a weekly label. *(Pinned in Task 1.)*
2. **`Pro · MPL` lens invariance under `rankTier` changes:** calling `evaluateBoard`, `evaluateIndicesFast`, `valueForUs`, `recommendPicks`, `recommendBans`, and `draftPrediction` with `lens: "pro"` and `rankTier: "glory"` vs `"epic"` must return identical logits/probabilities/orderings. *(Pinned in Task 2.)*
3. **Share link backward compatibility & corrupt 9th section handling:** 8-section v1 links decode with `rankTier: "mythic"`; 9-section links with an unknown tier (`"bronze"`) return `null`; sharing a non-Mythic board and pressing Undo restores the previous `rankTier`. *(Pinned in Task 3.)*
4. **`resultsToCsv` positional compatibility & Pro logging:** `resultsToCsv` preserves all 17 existing snake_case columns and appends `rank_tier` as column 18; `logResult` stores `rankTier: null` for `lens: "pro"` even if a non-null `rankTier` is passed. *(Pinned in Task 3.)*
5. **Legacy bundle graceful fallback in UI & `meta.js`:** when `bundle.meta.rankMeta`, `hero.rankStats`, `hero.momentum`, or `model.rankPriors` are absent, `metaRowForHero` falls back to `hero.winRate`/`pickRate`/`banRate` with `null` deltas, and the UI hides `#rank-tier` without throwing. *(Pinned in Tasks 2, 4, 5.)*

---

### File Structure

- Modify: `pipeline/config.py` — add `RANK_TIERS`, `RANK_TIER_LABELS`, `DEFAULT_RANK_TIER`, `WEEKLY_META_DIR`.
- Modify: `pipeline/meta_weekly.py` — export `load_rank_meta(snapshot_dir, heroes)` computing per-tier `rankStats`, `momentum`, and `rankMeta` metadata.
- Modify: `pipeline/build_dataset.py` — call `load_rank_meta`, attach `rankStats` & `momentum` to heroes when present, record `rankMeta` in `dataset_summary.json`.
- Modify: `pipeline/train_model.py` — compute `compute_rank_priors(heroes, hero_ids)` (using exact `META_PICK_SHRINK = 0.002` formula, pinning `mythic` to `heroPrior`) and write optional `rankPriors` to `model.json`.
- Modify: `pipeline/export_app.py` — forward optional `meta.rankMeta` from `dataset_summary.json`.
- Modify: `web/js/model.js` — compile `model.rankPriors` into `Float64Array` map, honor `{ lens, rankTier }` in `evaluateBoard` and `evaluateIndicesFast`.
- Modify: `web/js/engine.js` — lazy per-tier lane tables (`getTierView`), thread `rankTier` through `staticLaneScore`, `neutralComplete`, `valueForUs`, `resolveEnemyFlex`, `topEnemyReplies`, `recommendPicks`, `recommendBans`.
- Modify: `web/js/prediction.js`, `web/js/strategy.js` — forward `rankTier` in `draftPrediction` and `bestLaneForHero`.
- Modify: `web/js/state.js` — bump `DRAFT_VERSION = 5`, add `RANK_TIERS`, `DEFAULT_RANK_TIER`, `setRankTier`, v1–v4→v5 migration, preserve `rankTier` on Undo/Reset (restore on share-undo snapshots).
- Modify: `web/js/share.js` — optional 9th section for non-Mythic `rankTier`, include `rankTier` in `shareUndoSnapshot` and `applySharedBoard`.
- Modify: `web/js/results.js` — store `rankTier` (`null` on Pro), append `rank_tier` column 18 in `resultsToCsv`.
- Modify: `web/js/meta.js` — `MOMENTUM_WR_BADGE_PP = 0.75`, `MOMENTUM_BAN_BADGE_PP = 3.0`, `wrDeltaPp` / `banDeltaPp` sort keys, `rankTier` option in `metaRowForHero` / `metaRows` / `filterAndSortMetaHeroes`, `metaMovers(bundle, rankTier, limit)`.
- Modify: `web/index.html`, `web/styles.css`, `web/js/app.js` — `#rank-tier` control, patch header chip, Ban threat tier & momentum tags, Primary Pick trend chips, `Meta & pool` `#meta-rank` selector + Movers strip + `Δ WR` / `Δ Ban` columns, Hero detail rank summary, `How it works` note.
- Modify: `pipeline/tests/test_parity.py`, `docs/usage.md`, `docs/model.md`, `docs/features.md`, `CHANGELOG.md`.

---

### Task 1: Pipeline Rank-Tier Meta, Momentum Loader & `model.rankPriors`

**Files:**
- Modify: `pipeline/config.py:11-25`
- Modify: `pipeline/meta_weekly.py` (append `load_rank_meta`)
- Modify: `pipeline/build_dataset.py:84-285`
- Modify: `pipeline/train_model.py` (`compute_rank_priors`, `train_and_validate`)
- Modify: `pipeline/export_app.py:40-56`
- Test: `pipeline/tests/test_meta_weekly.py`, `pipeline/tests/test_build_dataset.py`, `pipeline/tests/test_model.py`, `pipeline/tests/test_export_refresh.py`

**Interfaces:**
- Consumes: `data/external/rone_weekly_meta/*.json` (`rankSnapshots["<tier>_<days>"].heroes`), `config.META_PICK_SHRINK = 0.002`.
- Produces:
  - `config.RANK_TIERS = ("epic", "legend", "mythic", "honor", "glory")`, `config.RANK_TIER_LABELS`, `config.DEFAULT_RANK_TIER = "mythic"`, `config.WEEKLY_META_DIR = EXTERNAL_DIR / "rone_weekly_meta"`.
  - `load_rank_meta(snapshot_dir: Path, heroes: list[dict]) -> dict | None` returning `{"rankMeta": {...}, "rankStatsByHero": {id: {tier: {winRate, pickRate, banRate}}}, "momentumByHero": {id: {tier: {wrDeltaPp, banDeltaPp, pickDeltaPp}}}}`.
  - `compute_rank_priors(heroes: list[dict], hero_ids: list[int], mythic_prior: list[float]) -> dict[str, list[float]] | None` (written as `model["rankPriors"]` when heroes carry `rankStats`, with `rankPriors["mythic"] == mythic_prior`).
  - `bundle["meta"]["rankMeta"]` forwarded by `export_app.build_bundle`.

- [ ] **Step 1: Write failing Python tests**

In `pipeline/tests/test_meta_weekly.py`, add tests:
1. `test_load_rank_meta_single_snapshot_uses_window_7d_vs_30d_and_pins_mythic`: write 1 snapshot JSON with `epic_7`, `epic_30`, `glory_7`, `glory_30`, `mythic_7`, `mythic_30`, `latestVersion: "2.1.18"`. Assert `rankMeta["momentumBasis"]["mode"] == "window"`, `label == "7d vs 30d"`, `latestVersion == "2.1.18"`; `rankStatsByHero[1]["mythic"]` equals the input hero's `winRate/pickRate/banRate` (pinned, even if snapshot `mythic_7` differs slightly); `momentumByHero[1]["glory"]["wrDeltaPp"] == round((w7 - w30) * 100, 2)`; missing hero in `glory_7` falls back to its Mythic `rankStats`.
2. `test_load_rank_meta_two_snapshots_uses_weekly_mode_and_null_for_missing_prev`: write `2026-12-08.json` (missing hero 2) and `2026-12-15.json` (has heroes 1 and 2, plus `*_30`). Assert `mode == "weekly"`, `previousDate == "2026-12-08"`, hero 1 deltas equal `(latest_7 - prev_7) * 100`, and hero 2 deltas are all `None` (NOT `7d vs 30d`).
3. `test_load_rank_meta_empty_dir_returns_none`: empty directory returns `None`.

In `pipeline/tests/test_model.py`, add `test_compute_rank_priors_matches_mythic_prior_and_formula`: assert `rankPriors["mythic"] == mythic_prior`, `rankPriors["glory"][i]` equals `logit(clamp(wr, 0.01, 0.99)) * pr / (pr + 0.002)` to `places=8`, and heroes without `rankStats` return `None`.

In `pipeline/tests/test_export_refresh.py`, assert `build_bundle` forwards `meta["rankMeta"]` when present in `dataset_summary.json` and omits/leaves empty cleanly when absent.

- [ ] **Step 2: Run targeted Python tests to verify failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_meta_weekly pipeline.tests.test_model pipeline.tests.test_export_refresh -v`
Expected: FAIL (`ImportError: cannot import name 'load_rank_meta'`, `compute_rank_priors`, etc.).

- [ ] **Step 3: Implement `config.py`, `meta_weekly.py`, `build_dataset.py`, `train_model.py`, and `export_app.py`**

- `pipeline/config.py`: add `RANK_TIERS = ("epic", "legend", "mythic", "honor", "glory")`, `RANK_TIER_LABELS = {"epic": "Epic", "legend": "Legend", "mythic": "Mythic", "honor": "Honor", "glory": "Glory"}`, `DEFAULT_RANK_TIER = "mythic"`, `WEEKLY_META_DIR = EXTERNAL_DIR / "rone_weekly_meta"`.
- `pipeline/meta_weekly.py`: implement `load_rank_meta(snapshot_dir: str | Path, heroes: list[dict]) -> dict | None` following Spec §4.1 exactly (pin `mythic` stats to `hero["winRate"]`/`pickRate`/`banRate`, round stats to 6 decimals and deltas to 2 decimals, strict `None` on missing `prev_7` in weekly mode).
- `pipeline/build_dataset.py`: accept optional `weekly_meta_dir: str | Path | None = None` on `build_all(...)` (defaulting to `config.WEEKLY_META_DIR` only when `external_csv is None`, so isolated fixture tests without weekly snapshots don't accidentally read repo data unless passed!). When `load_rank_meta` returns data, set `hero["rankStats"]` and `hero["momentum"]` and include `"rankMeta"` in `dataset_summary.json`.
- `pipeline/train_model.py`: add `compute_rank_priors(heroes, hero_ids, mythic_prior)` reusing the exact hero-prior log-odds shrinkage formula (`META_PICK_SHRINK = 0.002`), and include `"rankPriors"` in `model.json` when non-None.
- `pipeline/export_app.py`: if `summary.get("rankMeta")` is non-empty, include `"rankMeta": summary["rankMeta"]` on `bundle["meta"]`.

- [ ] **Step 4: Run full Python test suite**

Run: `.venv\Scripts\python -m unittest discover -s pipeline\tests -v`
Expected: all Python tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add pipeline/config.py pipeline/meta_weekly.py pipeline/build_dataset.py pipeline/train_model.py pipeline/export_app.py pipeline/tests/test_meta_weekly.py pipeline/tests/test_model.py pipeline/tests/test_export_refresh.py
git commit -m "feat(pipeline): export per-tier rankStats, momentum and model rankPriors"
```

---

### Task 2: JS Model, Engine, Prediction & Strategy Rank-Tier Support

**Files:**
- Modify: `web/js/model.js:72-350,420-560`
- Modify: `web/js/engine.js:24-210,330-460,540-920`
- Modify: `web/js/prediction.js:40-105`
- Modify: `web/js/strategy.js:50-75`
- Test: `web/tests/model.test.mjs`, `web/tests/optimizer.test.mjs`, `web/tests/prediction.test.mjs`, `web/tests/strategy.test.mjs`

**Interfaces:**
- Consumes: optional `bundle.model.rankPriors` (`Record<tier, number[]>`), optional `hero.rankStats` (`Record<tier, { winRate, pickRate, banRate }>`).
- Produces:
  - `evaluateBoard(bundle, teamAIds, teamBIds, { detailed = false, lens = null, rankTier = null } = {})`
  - `evaluateIndicesFast(bundle, teamAIdx, teamBIdx, lens = null, rankTier = null)`
  - `staticLaneScore(bundle, heroId, lane, { rankTier = null } = {})`
  - `neutralComplete(bundle, firstPicks, secondPicks, bannedIds = [], { rankTier = null } = {})`
  - `valueForUs(bundle, ourPicks, enemyPicks, bannedIds = [], { lens = null, rankTier = null } = {})`
  - `resolveEnemyFlex(..., { lens = null, rankTier = null } = {})`
  - `topEnemyReplies(bundle, state, k = 12, { lens = null, rankTier = null } = {})`
  - `recommendPicks(bundle, state, { k = 12, laneFocus = "all", lens = null, rankTier = null } = {})`
  - `recommendBans(bundle, state, { k = 12, lens = null, rankTier = null } = {})`
  - `draftPrediction(bundle, draft, { lens = null, rankTier = null } = {})` (returns `rankTier` on result)
  - `bestLaneForHero(bundle, heroId, { rankTier = null } = {})`

- [ ] **Step 1: Write failing JS tests**

- In `web/tests/model.test.mjs`: add test constructing a v3 dual-lens bundle with distinct `model.rankPriors` for `epic`, `mythic`, `glory`:
  - Assert `evaluateBoard(..., { lens: "ranked", rankTier: "glory" })` differs from `"epic"` by exact expected `metaScaleW * diff`, matches `evaluateIndicesFast(..., "ranked", "glory")` to `1e-12`, and satisfies `p(A, B) + p(B, A) === 1` (`1e-12`).
  - Assert `evaluateBoard(..., { lens: "ranked", rankTier: "mythic" })` equals `evaluateBoard(..., { lens: "ranked" })` identically.
  - Assert `evaluateBoard(..., { lens: "pro", rankTier: "glory" })` equals `evaluateBoard(..., { lens: "pro", rankTier: "epic" })` identically (and same for `evaluateIndicesFast`).
  - Assert legacy bundle without `rankPriors` accepts `rankTier: "glory"` and falls back to `heroPrior`.
- In `web/tests/optimizer.test.mjs`: add test with distinct `rankPriors` & `rankStats` for `epic` vs `glory`:
  - Assert `staticLaneScore`, `valueForUs`, `recommendPicks`, and `recommendBans` respond to `rankTier` under `lens: "ranked"`, while `lens: "pro"` returns identical outputs for `"epic"` and `"glory"`.
- In `web/tests/prediction.test.mjs`: assert `draftPrediction` forwards `draft.rankTier` (and exposes `result.rankTier`), changing probability under `ranked` and staying invariant under `pro`.
- In `web/tests/strategy.test.mjs`: assert `bestLaneForHero(bundle, heroId, { rankTier })` forwards `rankTier` to `staticLaneScore`.

- [ ] **Step 2: Run targeted JS tests to verify failure**

Run: `node --test web/tests/model.test.mjs web/tests/optimizer.test.mjs web/tests/prediction.test.mjs web/tests/strategy.test.mjs`
Expected: FAIL on new `rankTier` assertions.

- [ ] **Step 3: Implement `rankTier` support across `model.js`, `engine.js`, `prediction.js`, `strategy.js`**

- `web/js/model.js`: in `indexModel`, build `rankPriorsF64` (`Map<string, Float64Array>`) from `model.rankPriors` and `getHeroPriorF64(lens, rankTier)` returning `heroPriorF64` whenever `resolvedLens === "pro"` or tier missing. Thread `rankTier` through `evaluateBoard` and `evaluateIndicesFast` (both using `getHeroPriorF64`).
- `web/js/engine.js`: add lazy `getTierView(ctx, rankTier)` returning `{ staticScoresByHero, heroesByLane, laneHeroLists, laneScoreLists }` (defaulting to Mythic tables when `!rankTier || rankTier === "mythic"` or bundle lacks `rankPriors`/`rankStats`). Compute per-tier `staticScore = rankPrior + clamp(laneWinRate - hero.winRate, ±0.03) * reliability(tierPickRate)`. Under `Pro · MPL`, keep `pro` lens ordering and Mythic neutral completion unchanged (`effectiveRankTier = activeLens === "pro" ? null : (rankTier ?? state?.rankTier ?? null)`). Thread `effectiveRankTier` into `neutralCompleteIndices`, `neutralComplete`, `valueForUs`, `leafTerms`, `resolveEnemyFlex`, `topEnemyReplies`, `recommendPicks`, `recommendBans`.
- `web/js/prediction.js`: resolve `activeRankTier = rankTier ?? draft?.rankTier ?? "mythic"`, pass `{ lens: activeLens, rankTier: activeRankTier }` to `valueForUs`/`resolveEnemyFlex`, and return `rankTier: activeRankTier`.
- `web/js/strategy.js`: accept `{ rankTier = null } = {}` on `bestLaneForHero`.

- [ ] **Step 4: Run full JS test suite**

Run: `npm test`
Expected: all JS tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add web/js/model.js web/js/engine.js web/js/prediction.js web/js/strategy.js web/tests/model.test.mjs web/tests/optimizer.test.mjs web/tests/prediction.test.mjs web/tests/strategy.test.mjs
git commit -m "feat(engine): add rankTier fast-path evaluation across model, engine, prediction and strategy"
```

---

### Task 3: State v5 (`rankTier`), Share Links & Results CSV

**Files:**
- Modify: `web/js/state.js`
- Modify: `web/js/share.js`
- Modify: `web/js/results.js`
- Test: `web/tests/state.test.mjs`, `web/tests/share.test.mjs`, `web/tests/results.test.mjs`

**Interfaces:**
- Produces:
  - `state.js`: `DRAFT_VERSION = 5`, `RANK_TIERS = ["epic", "legend", "mythic", "honor", "glory"]`, `DEFAULT_RANK_TIER = "mythic"`, `setRankTier(state, tier)` (immutable, validates against `RANK_TIERS`, preserves `selected`).
  - `share.js`: `encodeBoard` omits 9th section when `rankTier === "mythic"` and appends `.<rankTier>` otherwise; `decodeBoard` accepts 5–9 sections (rejecting invalid non-empty 9th section with `null`); `applySharedBoard` restores `rankTier`; `shareUndoSnapshot` includes `rankTier`.
  - `results.js`: `logResult(results, draft, { result, probability, lens, rankTier, now, id })` stores `rankTier: lens === "pro" ? null : (rankTier ?? null)`; `resultsToCsv` appends `rank_tier` as column 18.

- [ ] **Step 1: Write failing JS tests**

- In `web/tests/state.test.mjs`:
  - Update existing `DRAFT_VERSION` / `version === 4` assertions to `5`.
  - Add `test("setRankTier, v4->v5 migration, Undo and Reset preserve rankTier")`: verify default `"mythic"`, `setRankTier(draft, "glory")`, throws on `"bronze"`, serialize/deserialize roundtrip, v1/v2/v3/v4 migration defaults to `"mythic"`, invalid stored `rankTier` sanitizes to `"mythic"`, ordinary Undo preserves `rankTier`, share snapshot with `rankTier` restores `rankTier` on `restoreBoard`, and `resetBoard` preserves `rankTier`.
- In `web/tests/share.test.mjs`:
  - Assert Mythic board encodes to exact 8-section link (`encodeBoard` has 7 dots) and decodes with `rankTier: "mythic"`.
  - Assert Glory board encodes with 9th section `.glory`, roundtrips through `decodeBoard` + `applySharedBoard`, and `shareUndoSnapshot` + `undoDraft` restores the previous `rankTier`.
  - Assert corrupt 9th section (`...bronze`) returns `null`.
- In `web/tests/results.test.mjs`:
  - Assert `logResult` stores `rankTier: "glory"` when `lens: "ranked"`, stores `rankTier: null` when `lens: "pro"` (even if `rankTier: "glory"` passed), and `resultsToCsv` header ends with `,enemy_bans,rank_tier` (column 18) with `"glory"` for ranked and `""` for pro/legacy entries.

- [ ] **Step 2: Run targeted tests to verify failure**

Run: `node --test web/tests/state.test.mjs web/tests/share.test.mjs web/tests/results.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `state.js`, `share.js`, `results.js`**

- `web/js/state.js`: export `RANK_TIERS`, `DEFAULT_RANK_TIER`, `setRankTier`; bump `DRAFT_VERSION = 5`; update `createEmptyDraft`, `resetBoard`, `restoreBoard` (restore `snapshot.rankTier` only when present & valid), `restoreDraftFromStorage` / `deserializeDraft` (accept versions `1, 2, 3, 4, 5`; read `rankTier` on `version >= 5`), `serializeDraft`.
- `web/js/share.js`: update `MAX_SECTION_COUNT = 9`, encode 9th section only when `rankTier` is valid and `!== "mythic"`, decode 9th section validating against `RANK_TIERS` (empty/missing → `"mythic"`, invalid → `null`), update `applySharedBoard` and `shareUndoSnapshot`.
- `web/js/results.js`: save `rankTier: lens === "pro" ? null : (rankTier ?? null)` in `logResult` (including same-board update branch), append `"rank_tier"` / `entry.rankTier ?? ""` at column 18 of `resultsToCsv`.

- [ ] **Step 4: Run full JS test suite**

Run: `npm test`
Expected: all JS tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add web/js/state.js web/js/share.js web/js/results.js web/tests/state.test.mjs web/tests/share.test.mjs web/tests/results.test.mjs
git commit -m "feat(state): add v5 rankTier persistence, share links and results CSV column"
```

---

### Task 4: `Meta & pool` Rank-Tier Rows, Momentum Sorting & Movers Helper

**Files:**
- Modify: `web/js/meta.js`
- Test: `web/tests/meta.test.mjs`

**Interfaces:**
- Consumes: `hero.rankStats?.[rankTier]`, `hero.momentum?.[rankTier]`, `bundle.meta?.rankMeta`.
- Produces:
  - `MOMENTUM_WR_BADGE_PP = 0.75`, `MOMENTUM_BAN_BADGE_PP = 3.0`
  - `META_SORT_KEYS` extended with `"wrDeltaPp"`, `"banDeltaPp"`.
  - `heroRankStats(hero, rankTier = "mythic")` → `{ winRate, pickRate, banRate }` (falling back to top-level `hero.*`).
  - `heroMomentum(hero, rankTier = "mythic")` → `{ wrDeltaPp, banDeltaPp, pickDeltaPp }` (all `null` when missing).
  - `metaRowForHero(bundle, hero, { rankTier = "mythic" } = {})`
  - `metaRows(bundle, { rankTier = "mythic" } = {})`
  - `filterAndSortMetaHeroes(bundle, { search, lane, role, rankTier = "mythic", sortKey, sortDir } = {})`
  - `metaMovers(bundle, rankTier = "mythic", limit = 3)` → `{ risingWr, fallingWr, risingBan }` (arrays of `{ hero, wrDeltaPp, banDeltaPp }`, filtered to finite non-zero deltas, sorted deterministically by delta then hero name).

- [ ] **Step 1: Write failing JS tests in `web/tests/meta.test.mjs`**

Add tests:
1. `test("metaRows and filterAndSortMetaHeroes switch stats by rankTier and fall back cleanly on legacy bundles")`: assert Glory hero stats override Mythic rates when `rankTier: "glory"`, and a legacy hero without `rankStats`/`momentum` falls back to `hero.winRate/pickRate/banRate` and `null` deltas.
2. `test("filterAndSortMetaHeroes sorts wrDeltaPp and banDeltaPp with nulls always last")`: assert both `desc` and `asc` keep `null` deltas at the bottom.
3. `test("metaMovers returns top rising WR, falling WR and rising Ban deterministically")`: assert positive-only for `risingWr`/`risingBan`, negative-only for `fallingWr`, capped at `limit`, empty arrays when no momentum exists.

- [ ] **Step 2: Run targeted test to verify failure**

Run: `node --test web/tests/meta.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement `web/js/meta.js`**

Export `MOMENTUM_WR_BADGE_PP = 0.75`, `MOMENTUM_BAN_BADGE_PP = 3.0`, `heroRankStats`, `heroMomentum`, `metaMovers`, and update `META_SORT_KEYS`, `metaRowForHero`, `metaRows`, `filterAndSortMetaHeroes`.

- [ ] **Step 4: Run full JS test suite**

Run: `npm test`
Expected: all JS tests PASS.

- [ ] **Step 5: Commit**

```powershell
git add web/js/meta.js web/tests/meta.test.mjs
git commit -m "feat(meta): add rank-tier stats, momentum sort keys and movers helper"
```

---

### Task 5: Web UI — Rank Tier Selector, Patch Chip, Trend Badges, Movers Strip & Detail Summary

**Files:**
- Modify: `web/index.html:55-88`
- Modify: `web/styles.css`
- Modify: `web/js/app.js`

**Interfaces:**
- Consumes: `RANK_TIERS`, `DEFAULT_RANK_TIER`, `setRankTier` (`state.js`), `MOMENTUM_WR_BADGE_PP`, `MOMENTUM_BAN_BADGE_PP`, `heroRankStats`, `heroMomentum`, `metaMovers`, `metaRows`, `filterAndSortMetaHeroes` (`meta.js`), `bundle.meta.rankMeta`.
- Produces:
  - `#rank-tier` `<select>` in `.controls` (hidden when `!bundle.meta?.rankMeta`; disabled with tooltip when `modelLens === "pro"`).
  - `#meta-chip` shows `<TierLabel> · Patch <latestVersion> · snapshot <date>` in Ranked mode (or `Pro · MPL · Patch ...` in Pro mode).
  - Dynamic lens label `Ranked · <TierLabel>` in `prediction-bar` and `rec-sub`.
  - Ban tab threat line `<TierLabel> ban X% · pick Y%` + momentum badge (`▲ +X.X pp ban` / `▼ −X.X pp ban` when `|banDeltaPp| ≥ 3.0`) in Ranked mode; stays `Mythic ban ...` in Pro mode.
  - Primary Pick cards (ranks 1–3, Ranked mode only): trend badge (`▲ +X.X pp` / `▼ −X.X pp` when `|wrDeltaPp| ≥ 0.75`).
  - `Meta & pool` modal: `#meta-rank` selector (initialized to `app.draft.rankTier` on open without mutating `app.draft`), **Movers strip** (`Rising`, `Falling`, `Ban surge` + patch & momentum basis label), dynamic `<Tier> WR/Pick/Ban` headers, and sortable `Δ WR` / `Δ Ban` columns.
  - Hero detail: compact rank-summary line when `hero.rankStats` is present (showing active tier WR/ban/momentum with 5-tier hover tooltip).
  - `logResult` call passes `rankTier: app.draft.rankTier`.
  - `How it works` documents per-tier priors + Mythic-wide pair/timeline scope + momentum basis.

- [ ] **Step 1: Add `#rank-tier` control to `web/index.html` and styles to `web/styles.css`**

- In `web/index.html`: change `Ranked · Mythic` button text to `Ranked`, and add `<label class="control-field" id="rank-tier-field" for="rank-tier"><span>Rank tier</span><select id="rank-tier"></select></label>` right after the `Model lens` field.
- In `web/styles.css`: style `.trend-badge` (`.up`, `.down`), `.meta-movers` strip & `.mover-chip`, `.detail-rank-line`, and disabled `#rank-tier` state.

- [ ] **Step 2: Wire `web/js/app.js`**

- Import `RANK_TIERS`, `DEFAULT_RANK_TIER`, `setRankTier` from `./state.js`, and `MOMENTUM_WR_BADGE_PP`, `MOMENTUM_BAN_BADGE_PP`, `heroRankStats`, `heroMomentum`, `metaMovers` from `./meta.js`.
- Add `rankTier` to `app.meta` (initialized to `activeRankTier()` inside `openMeta()`).
- Add helpers `activeRankTier()`, `rankTierLabel(tier)`, `momentumBasisLabel()`, `hasRankMeta()`.
- Update `renderHeader()`, `renderControls()`, `activeLensLabel()`, `recommendationButton()`, `renderDetail()`, `renderMetaBody()`, `renderMetaResults()`, `renderHowBody()`, `handleChange()` (`rank-tier` → `setRankTier`, `meta-rank` → update `app.meta.rankTier` and re-render meta results), and `log-result` handler (`rankTier: activeRankTier()`).
- Verify all `recommendPicks`, `recommendBans`, and `draftPrediction` calls pass `rankTier: activeRankTier()` (or read from `app.draft`).

- [ ] **Step 3: Syntax check and run JS tests**

Run: `node --check web/js/app.js; if ($LASTEXITCODE -eq 0) { npm test }`
Expected: syntax OK, all JS tests PASS.

- [ ] **Step 4: Commit**

```powershell
git add web/index.html web/styles.css web/js/app.js
git commit -m "feat(web): add Rank tier selector, patch chip, momentum badges and Meta movers UI"
```

---

### Task 6: Rebuild Real Bundle, Multi-Tier Parity Test, Benchmarks & Docs

**Files:**
- Modify: `pipeline/tests/test_parity.py`
- Regenerate: `data/processed/*`, `web/data/draft-data.json`
- Modify: `docs/usage.md`, `docs/model.md`, `docs/features.md`, `CHANGELOG.md`

**Interfaces:**
- Verifies full end-to-end pipeline + exported bundle + Python↔JS parity across all 5 rank tiers + `pro`.

- [ ] **Step 1: Extend `pipeline/tests/test_parity.py` to verify all 5 rank tiers + `pro`**

Update `test_python_and_js_logits_match_on_exported_bundle`:
- Assert `model.get("rankPriors")` contains all 5 tiers `{"epic", "legend", "mythic", "honor", "glory"}` and `model["rankPriors"]["mythic"] == model["heroPrior"]`.
- Assert `bundle["meta"].get("rankMeta", {}).get("latestVersion")` is non-empty.
- Run Node `evaluateBoard` and `evaluateIndicesFast` for every `rankTier` under `lens: "ranked"` plus `lens: "pro"` (checking `pro` is invariant across `"epic"` vs `"glory"`), and assert Python `predict_logit` matches JS `logit` and `probability` to `places=9` for every tier and lineup.

- [ ] **Step 2: Rebuild datasets & bundle offline (`--no-fetch`)**

Run: `npm run refresh -- --no-fetch`
Expected: succeeds with 0 network calls, prints updated bundle export confirmation, and `web/data/draft-data.json` stays `< 1.1 MB`.

- [ ] **Step 3: Run full verification suite (Python + JS + Benchmark)**

Run:
1. `.venv\Scripts\python -m unittest discover -s pipeline\tests -v`
2. `npm test`
3. `npm run benchmark`
Expected: all Python tests PASS (including 5-tier parity), all JS tests PASS, all 5 benchmark medians `< 300 ms`.

- [ ] **Step 4: Update docs and `CHANGELOG.md`**

Update [docs/usage.md](file:///e:/repo/mlbb-draft-predictor/docs/usage.md), [docs/model.md](file:///e:/repo/mlbb-draft-predictor/docs/model.md), [docs/features.md](file:///e:/repo/mlbb-draft-predictor/docs/features.md), and [CHANGELOG.md](file:///e:/repo/mlbb-draft-predictor/CHANGELOG.md) with Rank tier selector, momentum/movers, state v5, share-link 9th section, CSV `rank_tier`, and measured benchmark timings.

- [ ] **Step 5: Commit**

```powershell
git add pipeline/tests/test_parity.py data/processed web/data/draft-data.json docs/usage.md docs/model.md docs/features.md CHANGELOG.md
git commit -m "feat: rebuild bundle with rank-tier meta & momentum, verify 5-tier parity and update docs"
```
