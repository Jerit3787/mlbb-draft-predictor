# Pro Model v4 & Pro Draft Intelligence — Implementation Plan

> **For agentic workers:** Executing inline via `executing-plans` (Native mode, per user preference) on feature branch `feat/pro-model-v4`, strict TDD per task, one fresh whole-branch code review after all tasks complete, one fix pass, then ask user before merging to `main`.

**Goal:** Upgrade `Pro · MPL` to the deduplicated 2024–2026 S + A tier Liquipedia corpus (`11,296` games, `132/133` heroes) with Tier-1-scoped CV/calibration/holdout, and ship descriptive **Pro Draft Intel** (2025–2026 S+A pro duos & counters + MPL ID S18 lane splits) in Hero Detail with perspective-aware live-board alerts.

**Architecture:** Zero JS `H + 7` evaluator changes and zero new dependencies. Pipeline expands pro corpus loading (`select_pro_sa_supplement`) tagging both `tier` (`"S"`/`"A"`) and `isTier1` (`bool`), extends `train_model.py` with `aTierWeight ∈ (0.5, 1.0)` + `isTier1`-scoped OOF scoring/calibration/chronological holdout, and adds pure `pipeline/pro_intel.py` to export `meta.proIntel`, `hero.proMatchups`, and `hero.proLanes`. Frontend adds a pure `web/js/proIntel.js` module with `"ours" | "enemy" | "neutral"` perspective and wires a compact `Pro draft intel` card into `renderDetail` plus updated metrics/CC BY 4.0 attribution into `renderHowBody`.

**Spec:** [2026-12-16-pro-model-v4-draft-intel-design.md](file:///e:/repo/mlbb-draft-predictor/docs/superpowers/specs/2026-12-16-pro-model-v4-draft-intel-design.md)

---

### Task 1: Multi-CSV 2024–2026 S + A Pro Corpus Loader

**Files:**
- Modify: `pipeline/config.py`
- Modify: `pipeline/liquipedia_scrape.py`
- Modify: `pipeline/build_dataset.py`
- Test: `pipeline/tests/test_liquipedia_scrape.py`
- Test: `pipeline/tests/test_build_dataset.py`

**Steps:**
1. **RED:** Add unit tests in `pipeline/tests/test_liquipedia_scrape.py` covering `select_pro_sa_supplement`:
   - Deterministic S-before-A deduplication (duplicate `_draft_fingerprint` kept from `"S"` batch, dropped from `"A"` batch).
   - Drops games with `date < min_date` (`"2024-01-01"`), missing/malformed dates, duplicate `(series_id, _lineups)` wiki copy-paste rows, and fingerprints already in `existing_games`.
   - Tags `"tier"` (`"S"` / `"A"`) and `"isTier1"` (`True` ONLY when `tier == "S"`, `pro_league_season(tournament)` is not `None`, and not matching `_SIDE_EVENT_PAGE_RE`; `False` for MWI/other S-tier events and all A-tier events).
   - Sets coarse `league` buckets (`"Other S-Tier"` / `"A-Tier"`) and `season = int(date[:4])` when `pro_league_season(tournament)` is `None`, while preserving parsed `(league, season)` when matched.
   - Add a test in `pipeline/tests/test_build_dataset.py` verifying `build_all` with `sa_supplement_csvs` populates `proData.csvGames`, `proData.sTierGames`, `proData.aTierGames`, `proData.tier1Games`, keeps `hero["pro"]` scoped to the base MPL CSV, and preserves legacy single-`supplement_csv` behavior.
2. Run `.venv\Scripts\python -m unittest pipeline.tests.test_liquipedia_scrape pipeline.tests.test_build_dataset` — verify new tests FAIL.
3. **GREEN:**
   - In `pipeline/config.py`: add `PRO_MIN_DATE = "2024-01-01"`, `PRO_INTEL_MIN_DATE = "2025-01-01"`, `A_TIER_WEIGHT_GRID = (0.5, 1.0)`, `MPL_ID_S18_DRAFTS_CSV = MPL_ID_S18_DIR / "mpl-drafts.csv"`, `MPL_ID_S18_ATTRIBUTION`, `PRO_SA_SUPPLEMENT_CSVS` (ordered S-tier then A-tier tuples), and update `DATA_SOURCE = "liquipedia-pro-sa-2024-2026"`.
   - In `pipeline/liquipedia_scrape.py`: add `select_pro_sa_supplement(scraped_batches, existing_games, *, min_date=config.PRO_MIN_DATE)` while keeping `select_pro_supplement` untouched.
   - In `pipeline/build_dataset.py`: tag `csv_games` with `"tier": "S"`, `"isTier1": True`; add optional `sa_supplement_csvs: list[tuple[str, str | Path]] | None = None` parameter to `build_all` (defaulting to existing committed `PRO_SA_SUPPLEMENT_CSVS` only when both `external_csv is None` and `supplement_csv is None`); keep `pro_stats = compute_pro_hero_stats(csv_games, heroes)` scoped to base CSV; record `csvGames`, `sTierGames`, `aTierGames`, `tier1Games` on `proData` and aggregate `leagues`/`seasons` cleanly.
4. Run `.venv\Scripts\python -m unittest pipeline.tests.test_liquipedia_scrape pipeline.tests.test_build_dataset` — verify all PASS.
5. Commit: `feat(pipeline): load 2024-2026 S+A pro corpus with tier and Tier-1 tags`.

---

### Task 2: Pro Model v4 `aTierWeight` Tuning & Tier-1 Scoped CV / Holdout

**Files:**
- Modify: `pipeline/train_model.py`
- Test: `pipeline/tests/test_model.py`

**Steps:**
1. **RED:** Add unit tests in `pipeline/tests/test_model.py`:
   - `build_training_data` returns aligned `"tiers"` (`list[str]`) and `"isTier1"` (`np.ndarray` bool) arrays matching filtered `valid_games` even when invalid rows are skipped.
   - `train_and_validate` with mixed `"S"` (`isTier1=True`) and `"A"` (`isTier1=False`) games:
     - Tunes `aTierWeight` from `config.A_TIER_WEIGHT_GRID` and records `selected.aTierWeight`, `training.aTierWeight`, `training.tierCounts`.
     - When `isTier1` has enough games (`>= config.TIER1_OOF_MIN_GAMES`, configurable/tested via a helper or parameter), evaluates OOF CV and fits calibration temperatures on the `isTier1` subset, sets `cvEvalScope = "tier1"`, and also populates `cvAll` / `cvAllEloPlusDraft`.
     - Chronological holdout evaluates on the latest 20% of `isTier1` series while strictly excluding any A-tier or S-tier games dated `>= cutoff_date` from training (zero date leakage), setting `chronological.evalScope = "tier1"`.
   - When no `"A"` games exist (existing fixtures), `aTierWeight` defaults to `1.0` and legacy all-game CV / chronological holdout behavior is preserved unchanged.
2. Run `.venv\Scripts\python -m unittest pipeline.tests.test_model` — verify new tests FAIL.
3. **GREEN:**
   - In `pipeline/config.py`: add `TIER1_OOF_MIN_GAMES = 500`, `TIER1_CHRONO_MIN_SERIES = 20`.
   - In `pipeline/train_model.py`:
     - Extend `build_training_data` to return `"tiers"` and `"isTier1"` from `valid_games`.
     - Add helper `compute_sample_weights(dates, tiers, half_life, a_tier_weight)` multiplying `compute_recency_weights(dates, half_life)` by `a_tier_weight` for `tier == "A"` (and `1.0` otherwise).
     - Update `_tune_variant` to accept `tiers`, `eval_mask: np.ndarray | None = None`, and 5-tuple grid `(gamma, l2_hero, l2_other, half_life, a_tier_weight)`: fit OOF temperatures and compute primary/secondary CV metrics on `eval_mask` when provided (plus secondary `allDraftMetrics` / `allEloPlusDraftMetrics` across all rows).
     - Update `train_and_validate`:
       - Use `eval_mask = is_tier1` when `int(is_tier1.sum()) >= config.TIER1_OOF_MIN_GAMES` and `int((~is_tier1).sum()) > 0`, else `None`.
       - Compute baselines (`constant50`, `metaOnly`, `heroOnly`, `eloOnly`) and calibration bins on the same `eval_mask` (when active) so baselines and CV are 100% apples-to-apples!
       - Chronological holdout: when `len(tier1_series) >= config.TIER1_CHRONO_MIN_SERIES` and non-Tier-1 games exist, split the latest 20% of `tier1_series` ordered by `(first_date, sid)`, determine `cutoff = min(first_date[s] for s in test_series)`, set `test_mask_chrono = is_tier1 & in(test_series)`, and `train_mask = (~in(test_series)) & (dates < cutoff)` (zero date leakage!). Apply `compute_sample_weights` to `train_mask` and final refit.
       - Record `aTierWeight`, `tierCounts`, `cvEvalScope`, `cvAll`/`cvAllEloPlusDraft` (when scoped), `chronological.evalScope`, and update `pro_description` to reflect 2024–2026 S + A tier training.
4. Run `.venv\Scripts\python -m unittest pipeline.tests.test_model pipeline.tests.test_parity` — verify all PASS.
5. Commit: `feat(model): add aTierWeight tuning and Tier-1 scoped CV/holdout`.

---

### Task 3: Pro Duos, Pro Counters & MPL ID S18 Lane Splits Exporter

**Files:**
- Create: `pipeline/pro_intel.py`
- Modify: `pipeline/build_dataset.py`
- Modify: `pipeline/export_app.py`
- Create: `pipeline/tests/test_pro_intel.py`
- Modify: `pipeline/tests/test_export_refresh.py`

**Steps:**
1. **RED:** Create `pipeline/tests/test_pro_intel.py` testing:
   - `compute_pro_matchups`: filters by `min_date`, enforces `min_games` floor, ranks `duos` by positive shrunk lift `(n / (n + shrink_k)) * (pairWr - baseWr)` desc and `counters` by negative shrunk lift asc (most negative first), deterministic tie-break `(n desc, heroId asc)`, caps at `top_n=3`, rounds `winRate` to 4 decimals and `liftPp` to 1 decimal, omits heroes with neither duos nor counters from `byHeroId`.
   - `load_pro_lane_splits`: maps `pick_slot` `1..5 -> exp, jungle, mid, roam, gold`, resolves aliases via `HERO_NAME_ALIASES`, counts distinct `(match_id, game_no)` games, enforces `min_games` floor, sorts lanes by `games desc` then canonical `config.LANES` order, computes `share` rounded to 3 decimals, and returns `None` when CSV path is missing.
   - Add test in `pipeline/tests/test_export_refresh.py` confirming `build_bundle` passes `meta.proIntel` through when present in `dataset_summary.json` and omits it when absent.
2. Run `.venv\Scripts\python -m unittest pipeline.tests.test_pro_intel pipeline.tests.test_export_refresh` — verify FAIL.
3. **GREEN:**
   - Implement `pipeline/pro_intel.py` (`compute_pro_matchups`, `load_pro_lane_splits`).
   - Wire into `pipeline/build_dataset.py` (`build_all` accepts optional `mpl_id_drafts_csv: str | Path | None = None`, defaulting to `config.MPL_ID_S18_DRAFTS_CSV` when `external_csv is None` and the file exists; attaches `hero["proMatchups"]` and `hero["proLanes"]` only when non-empty; saves `proIntel` summary into `dataset_summary.json`).
   - Wire `meta["proIntel"] = summary["proIntel"]` in `pipeline/export_app.py` when present.
4. Run `.venv\Scripts\python -m unittest pipeline.tests.test_pro_intel pipeline.tests.test_build_dataset pipeline.tests.test_export_refresh` — verify all PASS.
5. Commit: `feat(pipeline): export pro matchups and MPL ID S18 lane splits`.

---

### Task 4: Pure Web Pro Draft Intel Helper

**Files:**
- Create: `web/js/proIntel.js`
- Create: `web/tests/proIntel.test.mjs`

**Steps:**
1. **RED:** Create `web/tests/proIntel.test.mjs` testing `heroProIntel(bundle, hero, draft, { perspective })`:
   - Returns `null` when hero has neither `proMatchups` nor `proLanes` (legacy bundle fallback).
   - `"ours"` perspective: marks `matchedOnBoard` on `duos` matching `draft.ourPicks` (`boardAlerts` with `kind: "duo", tone: "good", label: "Pro duo on team"`) and on `counters` matching `draft.enemyPicks` **or** `draft.enemyFlex` (`kind: "counter", tone: "bad", label: "Pro counter on enemy"`).
   - `"enemy"` perspective: flips sets — marks `duos` matching `draft.enemyPicks` / `draft.enemyFlex` (`kind: "enemy_duo", tone: "bad", label: "Pro duo on enemy"`) and `counters` matching `draft.ourPicks` (`kind: "our_counter", tone: "good", label: "Countered by our team"`).
   - `"neutral"` perspective: returns enriched `duos`, `counters`, `lanes` with `matchedOnBoard: false` and `boardAlerts: []`.
   - `lanes`: computes `isFlex` (`lanes.length >= 2 && lanes[1].share >= 0.15`), handles heroes with only `proMatchups` or only `proLanes`, and resolves hero names from `bundle.heroes` (falling back safely to `Hero #<id>`).
   - Also tests helper `detailPerspective(selected, draft)` mapping Ban tab / enemy pick / enemyFlex → `"enemy"`, banned hero not picked → `"neutral"`, Pick tab / our pick / Meta selection → `"ours"`.
2. Run `node --test web/tests/proIntel.test.mjs` — verify FAIL.
3. **GREEN:** Implement `web/js/proIntel.js` exporting `heroProIntel` and `detailPerspective`.
4. Run `node --test web/tests/proIntel.test.mjs` — verify PASS.
5. Commit: `feat(web): add perspective-aware proIntel helper and tests`.

---

### Task 5: Hero Detail `Pro draft intel` Section & `How it works` Updates

**Files:**
- Modify: `web/js/app.js`
- Modify: `web/styles.css`

**Steps:**
1. Import `heroProIntel`, `detailPerspective` from `./proIntel.js` in `web/js/app.js`.
2. Add `proIntelBlock(hero, selected)` rendered cleanly inside `renderDetail` after `timingBlock(hero, buildLane)`:
   - Computes `perspective = detailPerspective(selected, app.draft)` and `intel = heroProIntel(app.bundle, hero, app.draft, { perspective })`. Returns `null` when `intel === null`.
   - Renders compact `section.pro-intel-card`:
     - Header `"Pro draft intel"` + optional `"Pro flex"` badge if `intel.lanes?.isFlex`.
     - Live-board callout chips (`intel.boardAlerts`) styled with `.pro-intel-alert.good` / `.pro-intel-alert.bad`.
     - **Best pro duos** row (compact chips `<Name> <WR%> (<+lift pp>, <n>g)`, highlighted `.matched` when `matchedOnBoard`).
     - **Toughest pro opponents** row (compact chips `vs <Name> <WR%> (<−lift pp>, <n>g)`, highlighted `.matched` when `matchedOnBoard`).
     - **MPL ID S18 lanes** line (`MPL ID S18 lanes (<n>g): Jungle 62% · Gold 38%`) when `intel.lanes` is present.
     - Subtle scope note citing `meta.proIntel` sample (`2025–2026 S+A pro sample (n ≥ 20); MPL ID S18 lane splits (CC BY 4.0). Descriptive only — does not alter model estimates.`).
3. Update `renderHowBody` in `web/js/app.js`:
   - Display S-tier + A-tier corpus breakdown (`sTierGames`, `aTierGames`, `tier1Games`) and `aTierWeight` in the Pro corpus copy & settings paragraph.
   - Note Tier-1 CV / chronological holdout evaluation scope when `metrics.cvEvalScope === "tier1"`.
   - Add a bullet in `"What this model can and cannot know"` explaining Pro Draft Intel (descriptive 2025–2026 S+A duos/counters + MPL ID S18 lane splits; does not alter win probability).
   - Add MPLAnalisis `CC BY 4.0` attribution line in `.how-attribution` (while keeping existing Rone Arena, Liquipedia CC BY-SA 3.0, and CSV mirror credits untouched!).
4. Add clean, minimal CSS rules in `web/styles.css` matching the existing dark draft-room palette (`--good`, `--bad`, `--accent`, `--border`, `--surface-2`).
5. Run `npm test` — verify all JS tests PASS (no broken imports or regressions).
6. Commit: `feat(ui): render Pro draft intel in Hero detail and update How it works`.

---

### Task 6: Real Bundle Rebuild, Empirical Gate, Full Verification & Docs

**Files:**
- Regenerated: `data/processed/*`, `web/data/draft-data.json`
- Modify: `docs/model.md`, `docs/features.md`, `docs/data-and-commands.md`, `CHANGELOG.md`

**Steps:**
1. Run `npm run refresh -- --no-fetch` (rebuilds dataset, trains Pro Model v4, exports `web/data/draft-data.json`).
2. Verify empirical & size gates directly from the generated artifacts:
   - `model_metrics.json`: Tier-1 chronological holdout beats v3 (`0.6437` Elo+Draft / `0.6904` Draft-only), `heroCoverage` ≥ 132/133, `selected.aTierWeight` & `training.tierCounts` present.
   - `web/data/draft-data.json` size delta vs `1,069,972` bytes is `< 45 KB`.
   - Spot-check `Fanny`, `Paquito`, `Zhuxin` in `draft-data.json` for `proMatchups` and `proLanes`.
   - Confirm zero `mpl_my` data in `draft-data.json`.
3. Run full verification suites:
   - `.venv\Scripts\python -m unittest discover -s pipeline/tests` (includes 5-tier + `pro` `test_parity.py` to 9 decimals)
   - `npm test`
   - `npm run benchmark` (confirm all 5 medians `< 300 ms`)
4. Update `docs/model.md`, `docs/features.md`, `docs/data-and-commands.md`, and `CHANGELOG.md` (`v3.6` — Pro Model v4 & Pro Draft Intelligence) with exact verified metrics.
5. Commit regenerated bundle + docs updates (`chore(data): rebuild bundle for Pro Model v4 and update docs`).
6. Run one fresh whole-branch code review (`research` subagent, `Model: "inherit"`), execute one TDD fix pass for any Critical/Important findings, re-verify full test + benchmark suites, delete `.superpowers/sdd/2026-12-16-pro-model-v4-draft-intel/`, and report Rulings + Deferred minors before asking to merge to `main`.
