# MLBB Draft Assistant v3 — Phase 1: Model v3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the draft model to a Dual-Lens architecture (`Ranked · Mythic` default + `Pro · MPL` Elo-deconfounded) with corrected per-slot Mythic shrinkage (`META_PICK_SHRINK = 0.002`), non-linear composition features, unseen-hero fallback, and full Python/JS parity.

**Architecture:** Fix per-slot reliability shrinkage in Python and JS, extend `pipeline/train_model.py` to export both a calibrated Elo-deconfounded Pro MPL lens (with residual draft temperature and unseen-hero Mythic fallback) and an empirical-Bayes Ranked Mythic lens under `model.lenses`, then wire `lens` evaluation through `web/js/model.js`, `engine.js`, `prediction.js`, `state.js` (v3), and `app.js` without breaking backwards compatibility with v1/v2 drafts or synthetic test bundles.

**Tech Stack:** Python 3.14 (`.venv\Scripts\python`, `numpy`, `scipy`, `unittest`), Node.js 24+ (`node --test`, ES modules), dependency-free static HTML/CSS/JS.

**Spec:** [2026-12-15-mlbb-draft-assistant-v3-model-design.md](file:///e:/repo/mlbb-draft-predictor/docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v3-model-design.md)

## Global Constraints

- Exact antisymmetry: `p(A beats B) + p(B beats A) = 1.0` and `logit(A, B) = -logit(B, A)` for both `ranked` and `pro` lenses; no Blue/Red side intercept.
- Exact Python/JS numerical parity (`places=9` in `pipeline/tests/test_parity.py`) for BOTH `ranked` and `pro` lenses.
- Zero new npm or Python runtime dependencies; no frontend build step.
- Median optimizer benchmark (`npm run benchmark`) must remain `< 300 ms` across all scenarios.
- No network fetches required: `npm run refresh -- --no-fetch` must fully rebuild `data/processed/*` and `web/data/draft-data.json`.
- Keep exact Rone Arena and Liquipedia CC BY-SA 3.0 attributions untouched.

## Review Focus

1. **Legacy/synthetic bundles lacking `model.lenses` or v3 hero vectors** (`heroFrontline`, `heroHardCc`, `heroEarlyWr`, `heroLateWr`) → `evaluateBoard` falls back cleanly to top-level `model` weights and legacy role keys (`tank..support`) with finite probabilities (pinned in Task 4).
2. **Saved v1/v2 drafts in `localStorage` or corrupt `modelLens` values** (missing, `null`, `"classic"`) → `deserializeDraft` migrates to `version: 3` with `modelLens: "ranked"` while preserving valid picks/bans (pinned in Task 5).
3. **Multi-game pro series & missing/malformed dates** → `compute_pre_series_elo` freezes Elo before each series (zero within-series leakage) and `compute_recency_weights` treats missing/invalid dates as weight `1.0` without throwing (pinned in Task 2).
4. **Degenerate unseen-hero fallback (zero seen variance or zero prior variance)** → `unseenHeroFallbackScale` clamps cleanly to `[0.0, 1.0]` with no NaN or division by zero (pinned in Task 3).
5. **Toggling `Model lens` mid-draft followed by Undo or Reset** → `modelLens` is never pushed to Undo board snapshots, never reverted by Undo, persists across Reset, and immediately recomputes recommendations & prediction bar (pinned in Task 5).

---

### Task 1: Config & Per-Slot Shrinkage Fix (`META_PICK_SHRINK = 0.002`)

**Files:**
- Modify: `pipeline/config.py:24-35,65-67,88-98`
- Modify: `web/js/engine.js:8-11`
- Test: `pipeline/tests/test_fantasy.py`
- Test: `web/tests/neutral.test.mjs`

**Interfaces:**
- Produces:
  - `pipeline/config.py`: `META_PICK_SHRINK = 0.002`, `OTHER_FEATURES = ("meta", "ally_synergy", "counter_edge", "frontline", "hard_cc", "early_wr", "late_wr")`, `ELO_K = 32.0`, `ELO_INITIAL = 1500.0`, `RECENCY_HALF_LIFE_GRID = (None, 365.0, 180.0)`, `FULL_GAMMA_GRID = (0.0, 0.25, 0.5, 1.0)`, `FULL_L2_HERO_GRID = (0.3, 1.0, 3.0, 10.0)`, `FULL_L2_OTHER_GRID = (1.0, 3.0, 10.0, 30.0)`, `HERO_ONLY_GAMMA_GRID = (0.0, 0.25, 0.5, 1.0)`, `HERO_ONLY_L2_HERO_GRID = (0.3, 1.0, 3.0, 10.0)`, `RANKED_LENS_WEIGHTS = {"meta": 0.60, "ally_synergy": 1.80, "counter_edge": 2.20, "frontline": 0.06, "hard_cc": 0.04, "early_wr": 0.0, "late_wr": 0.0}`.
  - `web/js/engine.js`: `export const META_PICK_SHRINK = 0.002;`

- [ ] **Step 1: Write failing shrinkage tests in Python and JS**

In `pipeline/tests/test_fantasy.py`, add a test asserting `config.META_PICK_SHRINK == 0.002` and checking `hero_reliability(0.0058)` is `0.0058 / (0.0058 + 0.002)` (~`0.7436`) and `hero_reliability(0.0014)` is `0.0014 / (0.0014 + 0.002)` (~`0.4118`). Update any existing assertions in `test_fantasy.py` that hardcoded `0.02`.
In `web/tests/neutral.test.mjs`, add/update the assertion verifying `META_PICK_SHRINK === 0.002` and `staticLaneScore` uses `pickRate / (pickRate + 0.002)`.

- [ ] **Step 2: Run tests to verify failure**

Run:
`.venv\Scripts\python -m unittest pipeline.tests.test_fantasy -v`
`node --test web/tests/neutral.test.mjs`
Expected: FAIL because `META_PICK_SHRINK` is still `0.02`.

- [ ] **Step 3: Update constants in `pipeline/config.py` and `web/js/engine.js`**

Update `META_PICK_SHRINK = 0.002`, `OTHER_FEATURES` (7 v3 keys), `ELO_K`, `ELO_INITIAL`, `RECENCY_HALF_LIFE_GRID`, v3 tuning grids, and `RANKED_LENS_WEIGHTS` in `pipeline/config.py`. Update `META_PICK_SHRINK = 0.002` in `web/js/engine.js`.

- [ ] **Step 4: Run tests to verify pass**

Run:
`.venv\Scripts\python -m unittest pipeline.tests.test_fantasy -v`
`node --test web/tests/neutral.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add pipeline/config.py web/js/engine.js pipeline/tests/test_fantasy.py web/tests/neutral.test.mjs
git commit -m "feat(model): calibrate META_PICK_SHRINK to 0.002 and add v3 config constants"
```

---

### Task 2: v3 Non-Linear Feature Contract, Pre-Series Elo & Recency Helpers

**Files:**
- Modify: `pipeline/train_model.py:20-202`
- Test: `pipeline/tests/test_model.py`

**Interfaces:**
- Consumes: `config.OTHER_FEATURES`, `config.ELO_K`, `config.ELO_INITIAL` (Task 1).
- Produces (in `pipeline/train_model.py`):
  - `hero_feature_vectors(heroes: list[dict], hero_ids: list[int]) -> dict[str, np.ndarray]` returning `{"frontline", "hardCc", "earlyWr", "lateWr"}` (length `H` each; `frontline` is 1.0 if `"tank"` or `"fighter"` in roles else 0.0; `hardCc` is `float(traits.hardCcSkills or 0)`; `earlyWr` / `lateWr` average bucket win rates across eligible lanes for `max <= 14` / `min >= 18`, fallback `0.5`).
  - `matchup_features(team_a_idx, team_b_idx, *, hero_count, hero_prior, ally_matrix, counter_matrix, hero_frontline, hero_hard_cc, hero_early_wr, hero_late_wr) -> np.ndarray` returning length `H + 7` antisymmetric row (`meta`, `ally_synergy`, `counter_edge`, `frontline` capped at 2, `hard_cc` via `log1p`, `early_wr`, `late_wr`).
  - `compute_pre_series_elo(games: list[dict], *, k_factor: float = config.ELO_K, initial: float = config.ELO_INITIAL) -> np.ndarray` returning `(elo_blue - elo_red) / 400.0` per game, frozen before each `series_id`, ordered by `(earliest_date, first_index, series_id)`.
  - `compute_recency_weights(dates: list[str], half_life_days: float | None) -> np.ndarray` returning positive weights (`1.0` if `half_life_days is None` or date missing/invalid, else `2 ** (-days_ago / half_life_days)` relative to max valid date in `dates`).
  - `build_training_data(heroes, meta, games)` also includes `"eloDiff"`, `"heroVectors"`, and `"heroPickCounts"` in its return dict.

- [ ] **Step 1: Write failing unit tests in `pipeline/tests/test_model.py`**

Add tests covering:
- `test_hero_feature_vectors_derives_frontline_cc_and_timing`: verifies tank/fighter frontline flag, `hardCcSkills` extraction, early/late averaging across multiple lanes, and `0.5` fallback when `laneCurves` missing.
- `test_matchup_features_v3_antisymmetric_and_nonlinear`: verifies shape `H + 7`, exact `f(A, B) == -f(B, A)` over 20 random swaps, concave frontline cap (`min(3, 2) == 2`), `math.log1p` hard-CC diff, and early/late sums.
- `test_compute_pre_series_elo_zero_within_series_leakage`: two-game Bo3 series between Team A and Team B → both games in series 1 get `elo_diff == 0.0`, and series 2 reflects both games from series 1; out-of-order input rows still process chronologically.
- `test_compute_recency_weights_decay_and_missing_dates` (Review Focus #3): verifies exact `0.5` weight at `days_ago == half_life_days`, `1.0` when `half_life_days is None`, and `1.0` fallback for empty/malformed dates.

- [ ] **Step 2: Run tests to verify failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_model.FeatureTests -v`
Expected: FAIL (`ImportError` / feature dimension mismatch).

- [ ] **Step 3: Implement helpers and updated `matchup_features` / `build_training_data` in `pipeline/train_model.py`**

Implement `hero_feature_vectors`, `compute_pre_series_elo`, `compute_recency_weights`, update `matchup_features` to produce the 7 antisymmetric v3 `OTHER_FEATURES`, and return `eloDiff`, `heroVectors`, and `heroPickCounts` from `build_training_data`. Update existing `FeatureTests` / `BuildTrainingDataTests` fixtures in `pipeline/tests/test_model.py` to match the v3 7-feature signature.

- [ ] **Step 4: Run tests to verify pass**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_model.FeatureTests pipeline.tests.test_model.BuildTrainingDataTests -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add pipeline/train_model.py pipeline/tests/test_model.py
git commit -m "feat(model): add v3 nonlinear features, pre-series Elo and recency weights"
```

---

### Task 3: De-confounded Pro MPL Training, Residual Calibration, Unseen Fallback & Ranked Lens Export

**Files:**
- Modify: `pipeline/train_model.py:222-729`
- Test: `pipeline/tests/test_model.py`

**Interfaces:**
- Consumes: `hero_feature_vectors`, `compute_pre_series_elo`, `compute_recency_weights`, `build_training_data`, `config.RANKED_LENS_WEIGHTS` (Tasks 1–2).
- Produces (in `pipeline/train_model.py`):
  - `fit_model(X, y, hero_prior, *, hero_count, gamma, l2_hero, l2_other, offset=None, sample_weight=None) -> dict` (minimizes normalized sample-weighted logistic loss with optional fixed `offset`).
  - `fit_residual_temperature(base_logit: np.ndarray, draft_logit: np.ndarray, y: np.ndarray) -> float` (optimizes `T ∈ [0.05, 20.0]` for `expit(base_logit + draft_logit / T)`).
  - `apply_unseen_hero_fallback(w_hero, hero_prior, hero_pick_counts, *, gamma) -> tuple[np.ndarray, float, int]` (when `gamma == 0.0`, sets `pick_count == 0` heroes to `fallback_scale * hero_prior[i]` with `fallback_scale = clamp(0.5 * std(seen_w) / max(std(seen_prior), 1e-6), 0.0, 1.0)`; returns `(adjusted_w, fallback_scale, unseen_count)`).
  - `build_ranked_lens(hero_count: int) -> dict` (exports `RANKED_LENS_WEIGHTS` with `heroWeights = [0]*H`, `otherScales = [1]*7`, `temperature = 1.0`).
  - `train_and_validate(processed_dir, output_dir) -> dict`:
    - Writes `model.json` with v3 top-level fields (`heroFrontline`, `heroHardCc`, `heroEarlyWr`, `heroLateWr`, `defaultLens: "ranked"`, `lenses: {"ranked": ..., "pro": ...}`, top-level Pro weights).
    - Writes `model_metrics.json` with `cv` (`Draft-only` selected), `cvEloPlusDraft` (`Elo + Draft` selected), `variants: {full: {eloPlusDraft, draftOnly}, tunedHeroOnly: {eloPlusDraft, draftOnly}}`, `baselines: {constant50, metaOnly, heroOnly, eloOnly}`, `chronological: {nTrain, nTest, eloPlusDraft, draftOnly}`, `calibration` (Draft-only OOF 10 bins), `selected: {kind, gamma, l2Hero, l2Other, halfLifeDays}`, `temperature`, `eloDraftTemperature`, `unseenHeroFallback: {scale, count}`, `rankedLens: {kind, metaPickShrink, weights, boardSpread, proCheck: {chronologicalHoldout, allGames}}`.

- [ ] **Step 1: Write failing unit tests in `pipeline/tests/test_model.py`**

Add tests covering:
- `test_fit_model_with_offset_and_sample_weight`: verifies analytic gradient matches finite differences (`< 1e-6`) with both non-zero `offset` and non-uniform `sample_weight`.
- `test_fit_residual_temperature_recovers_scale`: synthetic `base_logit + 2.5 * draft_logit` recovers `T ≈ 0.4`.
- `test_apply_unseen_hero_fallback_handles_unseen_and_zero_variance` (Review Focus #4): verifies unseen heroes get scaled `hero_prior`, seen heroes are untouched, and all-zero `prior` or zero seen variance yields `scale == 0.0` with finite outputs.
- `test_train_and_validate_exports_dual_lenses_and_v3_metrics`: end-to-end synthetic `train_and_validate` verifies `model.json` contains `defaultLens == "ranked"`, both `lenses.ranked` and `lenses.pro`, per-hero feature vectors, and `model_metrics.json` contains `baselines.eloOnly`, `cvEloPlusDraft`, `variants.{full,tunedHeroOnly}.{eloPlusDraft,draftOnly}`, `chronological.{eloPlusDraft,draftOnly}`, and `rankedLens.proCheck.{chronologicalHoldout,allGames}`.

- [ ] **Step 2: Run tests to verify failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_model -v`
Expected: FAIL (missing functions / old schema).

- [ ] **Step 3: Implement Task 3 in `pipeline/train_model.py`**

Implement `fit_model` offset/weight support, `fit_residual_temperature`, `apply_unseen_hero_fallback`, `build_ranked_lens`, updated `_oof_logits` / `_tune_variant`, and updated `train_and_validate` + CLI summary printout. Update existing v2 schema assertions in `pipeline/tests/test_model.py` and `pipeline/tests/test_export_refresh.py` to match v3.

- [ ] **Step 4: Run all Python unit tests (excluding `test_parity.py` until Task 6 rebuilds bundle)**

Run:
`.venv\Scripts\python -m unittest pipeline.tests.test_model pipeline.tests.test_build_dataset pipeline.tests.test_export_refresh pipeline.tests.test_fantasy pipeline.tests.test_hero_insights pipeline.tests.test_liquipedia pipeline.tests.test_fetch -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add pipeline/train_model.py pipeline/tests/test_model.py pipeline/tests/test_export_refresh.py
git commit -m "feat(model): train Elo-deconfounded Pro MPL lens and export Ranked Mythic lens"
```

---

### Task 4: Dual-Lens JS Evaluator, Engine & Prediction Forwarding

**Files:**
- Modify: `web/js/model.js:22-225`
- Modify: `web/js/engine.js:189-490`
- Modify: `web/js/prediction.js:51-107`
- Modify: `web/js/explain.js:7-14`
- Test: `web/tests/model.test.mjs`, `web/tests/optimizer.test.mjs`, `web/tests/prediction.test.mjs`

**Interfaces:**
- Consumes: `bundle.model.lenses`, `bundle.model.defaultLens`, `bundle.model.heroFrontline/heroHardCc/heroEarlyWr/heroLateWr` (Task 3).
- Produces:
  - `evaluateBoard(bundle, teamAIds, teamBIds, { detailed = true, lens = null } = {})` in `web/js/model.js`: resolves active lens via `lens ?? bundle.model?.defaultLens ?? null` against `bundle.model?.lenses`, falling back to top-level `bundle.model` when absent. Computes both v3 composition features (`frontline`, `hard_cc`, `early_wr`, `late_wr`) and legacy role keys (`tank..support`) based on `otherNames`, summing them into `terms.composition` and exposing per-feature contributions in `details.composition`.
  - `valueForUs(bundle, ourPicks, enemyPicks, bannedIds = [], { lens = null } = {})`, `topEnemyReplies(bundle, state, k = 12, { lens = null } = {})`, `recommendPicks(bundle, state, { k = 12, laneFocus = "all", lens = null } = {})`, `recommendBans(bundle, state, { k = 12, lens = null } = {})` in `web/js/engine.js`.
  - `draftPrediction(bundle, draft)` in `web/js/prediction.js` forwards `{ lens: draft?.modelLens ?? null }` to `valueForUs` and includes `lens` in its return object.

- [ ] **Step 1: Write failing JS tests**

In `web/tests/model.test.mjs`:
- `test("evaluateBoard supports dual lenses and v3 nonlinear composition features")`: builds a v3 synthetic bundle with `lenses.ranked` and `lenses.pro` + `heroFrontline/heroHardCc/heroEarlyWr/heroLateWr`; verifies hand-computed `terms` (`frontline` capped at 2, `Math.log1p` hard CC, early/late sums), verifies switching `{ lens: "ranked" }` vs `{ lens: "pro" }` returns distinct probabilities, and verifies exact antisymmetry `p(A,B) + p(B,A) === 1` for both lenses.
- `test("evaluateBoard falls back cleanly on legacy bundles without lenses")` (Review Focus #1): verifies existing synthetic `makeBundle()` (no `lenses`, legacy 6 roles) still produces identical finite results.

In `web/tests/optimizer.test.mjs` and `web/tests/prediction.test.mjs`:
- Add tests confirming `recommendPicks`, `recommendBans`, and `draftPrediction` respect `{ lens }` / `draft.modelLens` and switch scores when changing between `"ranked"` and `"pro"`.

- [ ] **Step 2: Run JS tests to verify failure**

Run: `node --test web/tests/model.test.mjs web/tests/optimizer.test.mjs web/tests/prediction.test.mjs`
Expected: FAIL because `lens` and v3 composition features are not implemented yet.

- [ ] **Step 3: Implement updates in `web/js/model.js`, `web/js/engine.js`, `web/js/prediction.js`, and `web/js/explain.js`**

- In `model.js`: resolve `activeLens` cleanly; derive fallback hero frontline/hardCc/earlyWr/lateWr from `bundle.heroes` if `model.heroFrontline` etc. are missing on a v3 bundle; handle v3 `otherNames` and legacy role names in `compositionContribs`.
- In `engine.js`: thread `{ lens = null }` through `completedProbability`, `valueForUs`, `leafTerms`, `topEnemyReplies`, `recommendPicks`, `enemyBestFor`, and `recommendBans`.
- In `prediction.js`: pass `{ lens: draft?.modelLens ?? null }` to `valueForUs`.

- [ ] **Step 4: Run full JS test suite**

Run: `npm test`
Expected: PASS (all existing + new tests pass).

- [ ] **Step 5: Commit**

```powershell
git add web/js/model.js web/js/engine.js web/js/prediction.js web/js/explain.js web/tests/model.test.mjs web/tests/optimizer.test.mjs web/tests/prediction.test.mjs
git commit -m "feat(web): support dual-lens v3 evaluation in model, engine and prediction"
```

---

### Task 5: Draft State v3 (`modelLens`) & Controls / How-It-Works UI

**Files:**
- Modify: `web/js/state.js:8-398`
- Modify: `web/index.html:55-90`
- Modify: `web/styles.css`
- Modify: `web/js/app.js`
- Test: `web/tests/state.test.mjs`

**Interfaces:**
- Consumes: `lens` option on `recommendPicks`, `recommendBans`, `draftPrediction` (Task 4), `bundle.model.lenses` and `bundle.model.metrics` (Task 3).
- Produces:
  - `web/js/state.js`: `DRAFT_VERSION = 3`, `MODEL_LENSES = ["ranked", "pro"]`, `DEFAULT_MODEL_LENS = "ranked"`, `setModelLens(state, lens)`.
  - `web/index.html` / `web/js/app.js`: `Model lens` segmented control (`Ranked · Mythic` / `Pro · MPL`, `data-action="set-lens"`), active lens label in prediction bar and recommendation subheader, and updated `How it works` modal displaying both Ranked Mythic transparency block and Pro MPL `With Team Elo` + `Draft-only` validation tables.

- [ ] **Step 1: Write failing state v3 tests in `web/tests/state.test.mjs`**

Add tests covering (Review Focus #2 & #5):
- `createEmptyDraft` sets `version: 3` and `modelLens: "ranked"`.
- `setModelLens(state, "pro")` updates `modelLens`, rejects invalid strings (`"classic"`, `""`), and does not mutate input.
- `deserializeDraft` migrates v1 and v2 saved JSON cleanly to `version: 3` with `modelLens: "ranked"`, preserves valid picks/bans, and sanitizes corrupt `modelLens` in v3 payloads back to `"ranked"`.
- `resetBoard` preserves `modelLens`, and `undoDraft` never reverts `modelLens` when restoring a board snapshot.

- [ ] **Step 2: Run state tests to verify failure**

Run: `node --test web/tests/state.test.mjs`
Expected: FAIL (`DRAFT_VERSION` is 2, `setModelLens` not defined).

- [ ] **Step 3: Implement state v3 in `web/js/state.js` and wire UI in `web/index.html`, `web/styles.css`, `web/js/app.js`**

- In `state.js`: bump `DRAFT_VERSION = 3`, accept versions `1`, `2`, and `3` in `deserializeDraft` and `restoreDraftFromStorage`, serialize/preserve `modelLens`, add `setModelLens`. Update any existing test assertions in `web/tests/state.test.mjs` that checked `version === 2`.
- In `web/index.html` & `web/styles.css`: add `Model lens` segmented control (`Ranked · Mythic` / `Pro · MPL`) next to `Your side` in `.controls`.
- In `web/js/app.js`:
  - Wire `case "set-lens"` in `handleClick` (`commit(setModelLens(app.draft, target.dataset.lens), { pushHistory: false, allowAutoTab: false })`).
  - Pass `{ lens: app.draft.modelLens }` to `recommendPicks` and `recommendBans` everywhere (Pick tab, Ban tab, and Strategy tab).
  - Display active lens pill/text in the prediction bar (`Ranked · Mythic empirical estimate` vs `Pro · MPL calibrated estimate`) and recommendation subheader.
  - Update `renderHowBody` to render:
    1. **Ranked (Mythic) lens** section: shrinkage `0.002`, active weights, 1,607-board probability spread (`5th–95th`, `1st–99th`), explicit empirical-Bayes disclaimer, and `proCheck` metrics (recent 20% chronological MPL holdout + all 1,607 MPL games).
    2. **Pro (MPL) lens** section: conditional description based on `modelKind`, `With Team Elo` validation rows (`Team Elo only`, `Elo + Draft (selected)`, `Elo + Draft (other tuned variant)`, `Chronological holdout`), `Draft-only (elo = 0)` validation rows (`Draft-only (selected)`, `Draft-only (other tuned variant)`, `Constant 50%`, `Mythic prior only`, `Hero strength only`, `Chronological holdout`), half-life, unseen-hero fallback details, and Draft-only calibration bins.

- [ ] **Step 4: Run JS tests**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add web/js/state.js web/index.html web/styles.css web/js/app.js web/tests/state.test.mjs
git commit -m "feat(web): add Model lens v3 state, controls toggle and How it works v3 view"
```

---

### Task 6: Real Bundle Rebuild, Dual-Lens Parity, Counter-Reactivity Verification & Docs

**Files:**
- Modify: `pipeline/tests/test_parity.py`
- Modify: `web/tests/optimizer.test.mjs` (add real-bundle Diggie-vs-Atlas counter reactivity check or dedicated test)
- Modify: `README.md`
- Regenerate: `data/processed/*`, `web/data/draft-data.json`

**Interfaces:**
- Consumes: Complete Python pipeline (Tasks 1–3) and JS evaluator/engine/UI (Tasks 4–5).

- [ ] **Step 1: Update `pipeline/tests/test_parity.py` for Dual-Lens parity**

Update `ExportedBundleParityTests` to verify exact Python vs JS logit and probability parity (`places=9`) on real exported games for **both** `lens = "ranked"` and `lens = "pro"`, and assert `bundle["model"]["defaultLens"] == "ranked"` and all 133 heroes have finite weights.

- [ ] **Step 2: Rebuild datasets, train v3 models, and export bundle (no network)**

Run: `npm run refresh -- --no-fetch`
Expected: Completes cleanly, prints v3 Pro MPL (`Elo + Draft`, `Draft-only`, `Chronological`) and Ranked Mythic metrics, atomically exports `web/data/draft-data.json`.

- [ ] **Step 3: Add a real-bundle counter-reactivity test and run full verification suite**

Add a test in `web/tests/optimizer.test.mjs` (skipped cleanly if `web/data/draft-data.json` is absent) verifying that under `lens: "ranked"`, logging enemy Atlas produces a strictly positive `counter` breakdown term for Diggie and lifts Diggie's win estimate vs an empty board.
Run all checks:
1. `.venv\Scripts\python -m unittest discover -s pipeline\tests -v` — Expected: all tests PASS (including dual-lens `test_parity.py`).
2. `npm test` — Expected: all tests PASS.
3. `npm run benchmark` — Expected: all medians `< 300 ms`.

- [ ] **Step 4: Update `README.md` with actual v3 snapshot metrics & Model Lens docs**

Document the `Model lens` toggle (`Ranked · Mythic` / `Pro · MPL`), `META_PICK_SHRINK = 0.002`, Elo-deconfounded Pro MPL metrics (actual numbers from `data/processed/model_metrics.json`), Ranked Mythic spread & `proCheck` metrics, and state v3 migration.

- [ ] **Step 5: Commit**

```powershell
git add pipeline/tests/test_parity.py web/tests/optimizer.test.mjs README.md data/processed/ web/data/draft-data.json
git commit -m "feat(model): rebuild v3 dual-lens bundle, verify parity and update docs"
```
