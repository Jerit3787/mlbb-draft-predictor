# MLBB Draft Assistant v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Draft Room v2: 1,607-game Liquipedia pro training data, hero CC/timing insights, duplicate-ban handling, ban priority, hero-pool ranking, Meta & pool view, Draft strategy tab, and original synthesized sound cues.

**Architecture:** Python pipeline swaps Rone esports for a vendored Liquipedia MPL CSV, adds Rone hero-detail skill parsing and game-length curves, and exports a v2 bundle. Pure ES modules (`pool.js`, `strategy.js`, `meta.js`, `sounds.js`, updated `state.js`) hold all new logic and are wired into the existing dependency-free static app.

**Tech Stack:** Python 3.14 (`.venv`, numpy, scipy, requests, unittest), vanilla ES modules + Node 24 (`node --test`, dependency-free static server), Web Audio API, HTML/CSS.

**Spec:** `docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v2-design.md`

## Global Constraints

- Branch: `feat/v2-draft-intelligence` (already created from `main`). Use `C:\Program Files\Git\bin\bash.exe` if a POSIX shell is needed for superpowers helper scripts.
- No new runtime npm or Python dependencies; web app still has no build step. Python commands use `.venv\Scripts\python.exe`.
- Exact attribution strings:
  - `Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.`
  - `Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.`
  - `CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).`
  - `Not affiliated with Moonton.`
  - Sound note: `Sound cues are original synthesized Web Audio tones, not Moonton audio.`
- Vendored CSV `data/external/liquipedia_mpl_drafts.csv` is pinned; `data/external/SOURCES.md` records URL, retrieved date, SHA-256, license, attribution. Raw Rone cache stays under git-ignored `data/raw/`.
- Rone esports ingestion is removed from v2 refresh/training; Liquipedia games are the only pro outcome training source. Rone remains for hero/meta/pairs/lane curves/skills/builds.
- Model core stays symmetric (no Blue/Red intercept); `OTHER_FEATURES` and JS `model.js` feature contract stay unchanged. Variant selection uses grouped-CV calibrated log loss; tolerance `0.0005` prefers `tunedHeroOnly`.
- Metrics JSON keys: `{nGames, nSeries, modelKind, cv, variants:{full, tunedHeroOnly}, baselines:{constant50, metaOnly, heroOnly}, chronological, calibration, selected:{kind, gamma, l2Hero, l2Other}, temperature, heroCoverage, blueWinRate}`. `baselines.heroOnly` is always the fixed v1 baseline (`gamma=0`, `l2_hero=3.0`).
- Pool tiers: `main`, `comfort`, `learning`; ranking bonuses `+2.0`, `+1.0`, `+0.5` pp, ranking-only; displayed model probability never changes. Pool storage key `mlbb-draft-assistant:pool:v1`.
- Draft state version `2`; prefs `preferPool:true, poolOnly:false, prioritizeBan:true, soundsEnabled:true`; tabs `pick|ban|strategy`. v1 drafts migrate.
- Duplicate bans across teams are allowed and count one slot per side; duplicate within one side is rejected; picked heroes cannot be banned; bans block picks.
- Timing: early buckets `max<=14` (10–12, 12–14), late buckets `min>=18` (18–20, 20+); `TIMING_EDGE_PP = 0.75`. CC is gated by Moonton `CC` skill tag; hard CC requires a keyword match from `HARD_CC_PATTERNS`.
- Undo stores board snapshots only (`ourPicks, enemyPicks, ourBans, enemyBans`); preferences, pool, and tab are never reverted by Undo; tab recomputes on Undo only when `autoTab && prioritizeBan`.
- Strategy tab ignores `laneFocus` and `poolOnly`; its plan uses all lanes and `preferPool` ranking with `poolOnly:false`.
- Ban priority display tiers: ranks 1–3 `Top priority`, 4–6 `High priority`, 7+ `Situational`.
- Sounds: originals synthesized via Web Audio, names `pick, enemyPick, ban, duplicateBan, undo, reset`; no external audio files; default on.
- Optimizer medians stay under 300 ms on the real bundle. Existing v1 behaviors not changed by the spec remain.

## Review Focus

- **Duplicate bans across teams**: allowing same hero in both ban lists must consume one slot per side, block picks once, survive serialization/migration, flag both chips as wasted, never be suggested by recommendations, and not crash engine sets. Pinned in Tasks 5, 7, 9, 11.
- **Model variant/metrics consistency**: when `tunedHeroOnly` wins, `baselines.heroOnly` still holds the fixed baseline, `variants` holds both tuned candidates, `selected.kind` matches, artifact has zero other-weights/unit scales, and Python/JS logits still agree. Pinned in Tasks 3, 4, 12.
- **Missing/odd hero and pro data**: missing skills/tags/curve buckets, unknown ban name (`val`), invalid CSV rows, unseen pro heroes, and null timing/pro metrics must render `—` or omit gracefully, never NaN/crash. Pinned in Tasks 1, 2, 6, 7, 9, 11.
- **State migration, prefs, undo and filters**: v1 saved drafts must upgrade cleanly; Undo never reverts prefs/pool/tab; pool-only empty states are explicit; Strategy ignores laneFocus/poolOnly; auto-tab only acts when enabled. Pinned in Tasks 5, 6, 7, 9, 10, 11.
- **Audio availability**: missing `AudioContext`, suspended contexts, and thrown audio errors must be silent no-ops; mute preference persists; no external audio requests occur. Pinned in Task 8 and Task 12 smoke.

---

### Task 1: Vendored Liquipedia dataset, shared hero names, and parser

**Files:**
- Create: `data/external/liquipedia_mpl_drafts.csv` (download from pinned URL), `data/external/SOURCES.md`, `pipeline/names.py`, `pipeline/liquipedia.py`, `pipeline/tests/test_liquipedia.py`
- Modify: `pipeline/config.py` (source URL, license/attribution constants, external paths), `pipeline/train_model.py` and `pipeline/build_dataset.py` (import `normalize_name` from `pipeline.names`; keep `normalize_name` re-exported from `train_model.py` and `_normalize_name = normalize_name` in `build_dataset.py` so existing tests keep working)

**Interfaces:**
- Consumes: hero list `[{"id","name",...}]`, CSV rows from Liquipedia mirror.
- Produces:
  - `names.normalize_name(name) -> str` (lowercase alnum + `HERO_NAME_ALIASES`; same behavior as v1, tests keep importing from `pipeline.train_model`).
  - `liquipedia.parse_liquipedia_date(raw: str) -> str` (`YYYY-MM-DD`; tolerant of ISO dates like `"2025-06-29 - 12:30"` / `"2026-09-11"`, full/abbreviated months like `"August 22, 2025 - 17:00"` / `"Sep 11, 2026 - 17:00"`, spaces before the comma `"August 23 , 2026 - 17:00"`, missing space after the comma `"September 6,2026 - 17:00"`; unparseable → stripped prefix ≤10 chars).
  - `liquipedia.load_liquipedia_games(csv_path, heroes) -> {"games": list[dict], "summary": dict}`. Game row keys: `game_id, source, league, season, page, date, game_number, blue_team, red_team, blue_heroes, red_heroes, blue_bans, red_bans, blue_win, duration_seconds, series_id`.
  - `liquipedia.compute_pro_hero_stats(games, heroes) -> dict[str, dict]` keyed by string hero ID with `{picks, wins, winRate|null, pickRate, bans, banRate, presence}`.
  - `config`: `LIQUIPEDIA_CSV_URL`, `PRO_DATA_LICENSE="CC BY-SA 3.0"`, `PRO_DATA_ATTRIBUTION`, `PRO_DATA_MIRROR_CREDIT`, `EXTERNAL_DIR`, `LIQUIPEDIA_CSV`, `CSV_RETRIEVED_AT="2026-12-15"`.

- [ ] **Step 1: Vendor the CSV and write `SOURCES.md`**

Download `https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv` to `data/external/liquipedia_mpl_drafts.csv` (415,547 bytes, 1,621 lines, SHA-256 `1b926cfc2e580dbc196ed7a5691f7f3e323099042472d81073027f31718f7bdc`). Create `data/external/SOURCES.md` with: dataset title `MLBB MPL Drafts (PH, ID, MY S16-S18)`, mirror URL and repo URL, original source `Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends)`, license `CC BY-SA 3.0`, retrieved date `2026-12-15`, SHA-256, attribution strings, and known limitations (no chronological pick order, 13 invalid rows dropped, unknown ban name `val`).

- [ ] **Step 2: Write failing parser tests (`test_liquipedia.py`)**

Tests:
1. `test_parse_liquipedia_date_variants`: ISO `"2025-06-29 - 12:30"` and `"2026-09-11"` → `2025-06-29`, `2026-09-11`; `"August 22, 2025 - 17:00"` → `2025-08-22`; `"Sep 11, 2026 - 17:00"` → `2026-09-11`; `"August 23 , 2026 - 17:00"` → `2026-08-23`; `"September 6,2026 - 17:00"` → `2026-09-06`; gibberish returns a short non-empty fallback.
2. `test_validation_drops_invalid_rows_and_counts_reasons`: small CSV fixture with valid game, pick-and-ban conflict, duplicate pick within team, duplicate ban within team, empty slot, unknown picked hero, unknown ban (`val`) → only valid games kept (unknown-ban game kept with `val` omitted from bans); summary reasons counts exact; `unresolvedBanNames == ["val"]`.
3. `test_duplicate_bans_across_teams_are_valid`: same hero banned by blue and red is kept in both lists, one game.
4. `test_series_grouping_and_sides`: rows with reversed blue/red team names, same `page` + date-only + team pair → same `series_id`; different day/page splits. Date-only comparison ignores time.
5. `test_duration_and_blue_win_parsing`: `"11:10"` → 670 seconds; bad/empty → None; `blue_win` 0/1.
6. `test_compute_pro_hero_stats`: fixture games → picks/wins/winRate/pickRate/bans (deduped per game across sides)/banRate/presence; hero with 0 picks → `winRate=None`, rates 0; unseen hero present with zeros when heroes list includes it.
7. `test_real_csv_summary`: load the committed CSV with the real 133-hero list (from `data/processed/heroes.json`) → 1,620 raw rows, 1,607 valid games, 614 series, skipped 13 (`{"pick_and_ban": 8, "dup_ban_same_team": 3, "dup_pick_team": 2}`), `unresolvedBanNames == ["val"]`, leagues `{"Philippines": 515, "Indonesia": 624, "Malaysia": 468}`, seasons `{"16": 513, "17": 538, "18": 556}`, date range `2025-06-29`..`2026-11-08`, blue win rate ≈0.52458, ≥115 heroes with pro picks, CSV SHA-256 `1b926cfc...7f7bdc` matches `SOURCES.md`.

- [ ] **Step 3: Run tests and confirm failure**

Run: `.venv\Scripts\python.exe -m unittest pipeline.tests.test_liquipedia -v`
Expected: import errors / FAIL.

- [ ] **Step 4: Implement `names.py`, `liquipedia.py`, config constants**

Normalize hero names via lookup built from `heroes` (normalize each name, plus aliases); validation order: non-empty slots, distinct picks per side, disjoint picks, picks∩bans empty, distinct bans per side, resolve pick names (unknown → skip row reason `unresolved_pick`), resolve bans (drop unknown from that side's list, collect into `unresolvedBanNames`). `blue_heroes`/`red_heroes` stored as canonical hero names. `game_id` deterministic from league/season/page/date/game/teams. `series_id = f"{league}:{season}:{page}:{date}:{'|'.join(sorted(team_lower))}"`. `summary` keys: `rawRows, games, series, skippedRows, skippedReasons, unresolvedBanNames, unresolvedPicks, leagues, seasons, dateRange{oldest,latest}, blueWinRate, csvSha256, csvRetrievedAt`. Pro stats ban counts use game-level union of both sides' resolved bans.

- [ ] **Step 5: Run tests until green and run existing model tests still referencing `normalize_name`**

Run: `.venv\Scripts\python.exe -m unittest pipeline.tests.test_liquipedia pipeline.tests.test_model.NameAliasTests -v`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add data/external pipeline/config.py pipeline/names.py pipeline/liquipedia.py pipeline/tests/test_liquipedia.py pipeline/train_model.py pipeline/build_dataset.py
git commit -m "feat: vendor and parse Liquipedia MPL drafts dataset"
```

---

### Task 2: Rone hero insights parsers (CC traits, lane curves)

**Files:**
- Create: `pipeline/hero_insights.py`, `pipeline/tests/test_hero_insights.py`
- Modify: `pipeline/config.py` (hard-CC patterns)

**Interfaces:**
- Consumes: `/heroes/{id}` detail body shape (`data.records[0].data.hero.data` with `speciality`, `heroskilllist[].skilllist[]`), timeline body shape (`time_win_rate` list).
- Produces:
  - `config.HARD_CC_PATTERNS: dict[str, str]` mapping `stun, airborne, knockback, pull, taunt, fear, charm, petrify, freeze, immobilize, suppress, sleep` to lowercase regex strings.
  - `parse_hero_traits(detail_body) -> {"ccSkills": int, "hardCcSkills": int, "softCcSkills": int, "hardCcTypes": list[str], "ccSkillDetails": [{"name","tags","hardCcTypes"}], "speciality": list[str]}`.
  - `parse_lane_curves(timeline_body) -> [{"min": int, "max": int|null, "winRate": float}]` sorted by `min`; invalid/non-finite/out-of-[0,1] skipped; missing → `[]`.

- [ ] **Step 1: Write failing tests (`test_hero_insights.py`)**

Use realistic fixtures built from the real shapes (Akai with Headbutt `CC` + “knocks them airborne”, Heavy Spin `CC` + “knocking them back”; Miya with Arrow of Eclipse `CC` + “immobilizing”/“slows” and Hidden Moonlight tags `Conceal`, `Remove CC` with no `CC` tag; a skill with `CC` tag but no hard keyword = soft; HTML `<font>` tags stripped; missing tags/description; `speciality=["Guard","Crowd Control"]`; empty/malformed body). Curve fixture from raw timeline with buckets 10–12…20+ plus invalid/extra entries. Tests:
1. `test_akai_traits`: ccSkills 2, hardCcSkills 2, softCcSkills 0, hardCcTypes includes `airborne`, `knockback`; ccSkillDetails names Headbutt & Heavy Spin; speciality copied.
2. `test_miya_traits`: Arrow of Eclipse counted CC with `immobilize` hard type (and optional `slow` not hard); Hidden Moonlight excluded (no `CC` tag); soft-only CC skill classified soft.
3. `test_traits_handle_missing_fields`: empty `{}` / missing `heroskilllist` returns zero counts, empty lists, no exception.
4. `test_parse_lane_curves_sorted_and_sanitized`: buckets sorted by min, `max=None` preserved, bad win rates skipped, missing time_win_rate → `[]`.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python.exe -m unittest pipeline.tests.test_hero_insights -v`

- [ ] **Step 3: Implement `hero_insights.py` and patterns**

Rules from spec §5: CC-tagged = tag lowercased exactly `cc`; strip `<[^>]+>` from descriptions; hard if CC-tagged and any `HARD_CC_PATTERNS` regex matches (cache compiled patterns); dedupe/sort `hardCcTypes`; `softCcSkills = ccSkills - hardCcSkills`; `ccSkillDetails` only CC-tagged skills. Trait parse tolerates missing nested nodes and non-string fields.

- [ ] **Step 4: Run tests until green, then commit**

```bash
git add pipeline/hero_insights.py pipeline/tests/test_hero_insights.py pipeline/config.py
git commit -m "feat: parse hero CC traits and lane timing curves"
```

---

### Task 3: Model v2 training, variant selection, and metrics schema

**Files:**
- Modify: `pipeline/train_model.py`, `pipeline/tests/test_model.py`
- Modify: `pipeline/config.py` (v2 grids, `PARSIMONY_TOL=0.0005`)

**Interfaces:**
- Consumes: `heroes.json`, `meta.json`, `pro_games.json` with v2 Liquipedia fields (`blue_heroes`, `red_heroes`, `blue_win`, `series_id`, `date`, `game_id`).
- Produces:
  - `config.FULL_GAMMA_GRID=(0.5,1.0,2.0,3.0)`, `FULL_L2_HERO_GRID=(0.3,1.0,3.0,10.0)`, `FULL_L2_OTHER_GRID=(1.0,3.0,10.0,30.0)`, `HERO_ONLY_GAMMA_GRID=(0.0,0.5,1.0,2.0)`, `PARSIMONY_TOL=0.0005` (reuse/rename existing L2 grids carefully; old GAMMA_GRID etc. can be replaced).
  - `build_training_data(heroes, meta, games)`: accepts v2 game dicts; team A = blue, B = red, `y=blue_win`; skips invalid lineups, unknown hero names, invalid winner (`not in (0,1)`), duplicates; returns same keys plus `blueWinRate` optional.
  - `select_variant(full_loss: float, hero_loss: float, tol: float = PARSIMONY_TOL) -> str`: returns `"hero_only"` when `hero_loss <= full_loss + tol` (hero-only is better, or full is better by at most `tol`), else `"full"`.
  - `train_and_validate(processed_dir, output_dir) -> dict` writes new artifact/metrics schemas from spec §6.
  - Keep `matchup_features`, `fit_model`, `predict_logit`, `fit_temperature`, `metrics_from_probs`, `calibration_bins`, `make_group_folds`, `compute_hero_prior`, `roles_by_index` signatures unchanged.

- [ ] **Step 1: Update tests first (`test_model.py`)**

Update existing fixtures/tests to v2 game fields (`blue_heroes`, `red_heroes`, `blue_win`, `series_id`, `date`, `game_id`). Keep feature antisymmetry, fold, fit, temperature, metric tests. Add/replace end-to-end tests:
1. `test_build_training_data_v2_fields`: valid v2 game maps blue→A/red→B and y=blue_win; skips duplicate/incomplete/unknown names; unresolved collected; `blue_win` must be 0/1.
2. `test_select_variant_parsimony`: (full 0.6900, hero 0.6898) → hero_only; (0.6898, 0.6900) → hero_only (full better by 0.0002, within tol); (0.6890, 0.6898) → full (full better by 0.0008); boundary (full 0.6895, hero 0.6900) → hero_only (inclusive 0.0005) and (full 0.6894, hero 0.6900) → full.
3. `test_train_and_validate_end_to_end_fixture`: synthetic 12 heroes, 60 games with v2 fields/series/dates → writes `model.json`/`model_metrics.json`; metrics has exact keys `{nGames,nSeries,modelKind,cv,variants,baselines,chronological,calibration,selected,temperature,heroCoverage,blueWinRate}`; `variants` keys `{full,tunedHeroOnly}` each with `{logLoss,brier,accuracy,n}`; `baselines` keys `{constant50,metaOnly,heroOnly}`; `selected` keys `{kind,gamma,l2Hero,l2Other}` and `modelKind == selected.kind`; `nGames==60`, `nSeries==12`, `variants` n=60; chronological `nTrain+nTest==60`; `blueWinRate` matches mean labels; artifact keys unchanged plus `training.dataSource == "liquipedia-mpl-s16-s18"`, `training.modelKind == modelKind`; if `modelKind=="hero_only"` then `otherWeights` all zero and `otherScales` all 1.0; else finite scaled weights; sample swap logits negate (using exported weights/matrices/scales) within 1e-5.
4. `test_hero_only_winner_artifact_is_evaluable`: monkeypatch `pipeline.train_model.select_variant` to return `"hero_only"` during `train_and_validate` on the fixture, assert `modelKind=="hero_only"`, otherWeights all zero, otherScales all 1.0 (length 9), all metrics keys present, and `baselines.heroOnly` equals the fixed-baseline computation (not overwritten by `variants.tunedHeroOnly`).
5. Keep empty/no-valid-games and <2 series `ValueError` tests.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python.exe -m unittest pipeline.tests.test_model -v`

- [ ] **Step 3: Implement model v2 in `train_model.py`**

Helper `_tune_oof(X_variant, y, folds, prior, hero_count, grid)` → best params, OOF logits, calibrated temp/metrics. For `full`: grid × `X[:, :H+9]`; for `tunedHeroOnly`: grid × `X[:, :H]` (call `fit_model` with other_count 0, predict on hero columns). Compute calibrated OOF metrics for both (temperature fitted per variant on OOF), choose kind via `select_variant(full_cv["logLoss"], hero_cv["logLoss"])`. Chronological holdout (latest 20% series by sorted `(first_date, series_id)`) fits the selected variant with its params; applies selected temperature. Baselines on identical folds: constant50; metaOnly (single scalar on raw `meta+ally+counter`, temp fitted); fixed heroOnly (gamma=0, l2_hero=3.0, l2_other=0, temp fitted). Final fit selected variant on all rows; if hero_only: `wOther = zeros(9)`, `scales = ones(9)`; else fitted values. Rounding as v1. CLI print includes modelKind and variant CV losses.

- [ ] **Step 4: Run tests until green, then commit**

```bash
git add pipeline/train_model.py pipeline/tests/test_model.py pipeline/config.py
git commit -m "feat: train v2 model with variant selection and fixed metrics schema"
```

---

### Task 4: Pipeline v2 integration, real refresh, bundle export

**Files:**
- Modify: `pipeline/refresh.py`, `pipeline/build_dataset.py`, `pipeline/export_app.py`, `pipeline/tests/test_build_dataset.py`, `pipeline/tests/test_export_refresh.py`
- Remove: `pipeline/pro.py`, `pipeline/tests/test_pro.py` (via `git rm`)
- Generated: `data/processed/*.json`, `web/data/draft-data.json`

**Interfaces:**
- Consumes: `liquipedia.load_liquipedia_games`, `hero_insights.parse_hero_traits/parse_lane_curves`, `train_model.train_and_validate`.
- Produces:
  - `fetch_all(raw_dir, client=None, force=False)` (no esports calls): globals + per hero `teammates`, `counters`, timelines/builds per lane, **detail** `/heroes/{id}` → `hero_{id:03d}_detail`; optional lane fallback; returns `{requests, cached, fetched}` (no `gamesPlanned`).
  - `build_all(raw_dir, processed_dir, external_csv=config.LIQUIPEDIA_CSV) -> summary`: writes `heroes.json`, `meta.json`, `builds.json`, `pro_games.json`, `pro_hero_stats.json`, `dataset_summary.json`. Hero objects include `laneCurves`, `traits`, `pro`. Summary keys exact from spec §5.
  - `build_bundle(processed_dir) -> bundle`: v2 meta `{generatedAt, snapshotDate, dataFetchedAt, source, attribution, rank, heroCount, proGameCount, proSeriesCount, proData}`; heroes include extras; model includes metrics; builds/lanes/labels/roles unchanged.
  - `run_refresh` same flags; summary printing uses v2 fields; still atomic and `--allow-stale` safe.

- [ ] **Step 1: Update failing tests (`test_build_dataset.py`, `test_export_refresh.py`)**

- `test_build_dataset.py`: fixture tree plus a small fixture CSV (`league,season,page,date,game,blue_team,red_team,length,blue_win,blue_h1..,red_b1..` etc., 2 leagues, 3 valid + 1 invalid row), hero detail fixtures, timeline fixtures with `time_win_rate`; call `build_all(raw, out, external_csv=fixture_csv)`. Assert 6 processed files; summary keys exact `{builtAt, snapshotDate, dataFetchedOldest, dataFetchedLatest, heroCount, proGameCount, proSeriesCount, proData, skippedGames, unresolvedHeroes}`; proData keys exact (source/mirror/license/attribution/seasons/leagues/games/series/skippedRows/skippedReasons/unresolvedBanNames/unresolvedPicks/dateRange/blueWinRate/csvSha256/csvRetrievedAt); heroes[0] has `traits.ccSkills/hardCcSkills`, `laneCurves`, `pro.picks/bans/presence`; pro_hero_stats written; missing detail file → zero traits for that hero without failure; provenance old-fetchedAt test still passes.
- `test_export_refresh.py`: fixture summary v2 + hero extras + `pro_hero_stats`; `build_bundle` meta keys exact v2; `proData` preserved; `meta.source` Rone attribution, `proData.attribution` Liquipedia string; model.metrics embedded; schema tests. `fetch_all` fake client test: globals, hero detail call `/heroes/1` cache `hero_001_detail` for each hero, per-lane calls, **zero `/esports/` calls**, summary keys `{requests, cached, fetched}`.
- Remove tests importing `pipeline.pro`.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python.exe -m unittest pipeline.tests.test_build_dataset pipeline.tests.test_export_refresh -v`

- [ ] **Step 3: Implement pipeline changes**

`fetch.py` unchanged. `refresh.py`: drop imports of `pro.collect_series`, fetch hero detail inside hero loop before/after teammates/counters. `build_dataset.py`: `read_body` tracks raw fetchedAt as before; load hero detail bodies `hero_{id}_detail` if present; call `parse_hero_traits`/`parse_lane_curves`; load Liquipedia CSV via Task 1; call `train_model`-style canonical name mapping for pro hero stats; overlay extras onto heroes; write `pro_hero_stats.json`; build summary/proData (csvSha256 from file bytes; `csvRetrievedAt` from config; `seasons` sorted ints; `leagues` counts; `dateRange`; `blueWinRate`; skipped details from liquipedia summary; `attrribution` constants). `export_app.py`: v2 meta/proData and pass extra hero fields through unchanged (heroes.json already contains them). Remove `pro.py` and `test_pro.py`.

- [ ] **Step 4: Run unit tests, then real refresh**

Run:
```powershell
.venv\Scripts\python.exe -m unittest discover -s pipeline\tests -v
.venv\Scripts\python.exe -m pipeline.refresh
```
Expected: tests PASS; real refresh fetches 133 new hero-detail files (on top of cache; ~1 min), builds 1,607 valid games / 614 series, trains v2, exports bundle. Inspect `dataset_summary.json` (`proData.games == 1607`, `series == 614`, `skippedRows == 13`, `unresolvedBanNames == ["val"]`), `model_metrics.json` (keys exact, finite, chronological/log loss reported), `draft-data.json` (`meta.proData`, heroes have traits/laneCurves/pro, 163 builds). Confirm no raw `esports_*` calls in refreshed logs. Commit processed data and bundle.

- [ ] **Step 5: Commit**

```bash
git add pipeline data/processed web/data data/external
git commit -m "feat: build v2 datasets and bundle from Liquipedia and Rone insights"
```

---

### Task 5: State v2 — prefs, duplicate bans, strategy tab, migration, undo snapshots

**Files:**
- Modify: `web/js/state.js`, `web/tests/state.test.mjs`, `web/tests/optimizer.test.mjs` (duplicate-banned engine test)

**Interfaces:**
- Produces (`web/js/state.js`):
  - `DRAFT_VERSION = 2`, `PREFERENCES = ["preferPool","poolOnly","prioritizeBan","soundsEnabled"]`, `desiredTab(hasAnyPick: boolean, prioritizeBan: boolean) -> "pick"|"ban"|null`.
  - `createEmptyDraft(bundle)` → v2 defaults (`tab:"ban"`, prefs true/false/true/true, selected null).
  - `setTab(state, tab)` accepts `pick|ban|strategy`; `setPreference(state, key, value)` validates key+boolean.
  - `addBan` allows same hero across opposite-side ban lists; rejects duplicate within same side, picked heroes, >5 per side. `deserializeDraft` v1→v2 migration; v2 shared bans allowed, per-side dedupe/cap, picks win conflicts; unknown version → empty. `serializeDraft` writes v2 including prefs.
  - `resetBoard(state, bundle)` keeps prefs/laneFocus/ourSide, clears picks/bans/selected, sets `tab = prioritizeBan ? "ban" : "pick"`.
  - `boardSnapshot(state) -> {ourPicks, enemyPicks, ourBans, enemyBans}` (deep copies) and `restoreBoard(state, snapshot) -> newState` keeping current prefs/tab/ourSide/laneFocus, clearing selected.

- [ ] **Step 1: Update/write failing tests**

Update state tests: empty draft version 2, tab `"ban"` default, prefs defaults. Add:
1. `test_duplicate_ban_across_teams_allowed`: addBan our hero X then enemy hero X → both lists contain X; slots each 1; within-side duplicate throws `/already/`; addBan picked hero throws; addPick X after banned by both throws; removeBan enemy removes only enemy list.
2. `test_deserialize_v2_shared_bans_and_side_dedupe`: raw v2 with shared ban allowed, duplicate within ourBans dropped, bans of picked hero dropped, >5 capped each; picks handled first.
3. `test_deserialize_v1_migrates_to_v2`: v1 draft (picks/bans/tab pick/ban, invalid extras) → version 2, picks/bans preserved, new prefs defaults, tab preserved, selected null.
4. `test_preferences_and_tab`: setPreference valid updates immutably; invalid key/value throws; setTab supports strategy and clears selected; invalid tab throws; reset keeps prefs and sets tab per prioritizeBan (true→ban, false→pick).
5. `test_desiredTab_and_board_snapshots`: desiredTab cases `(false,true)->"ban"`, `(true,true)->"pick"`, `(false,false)->null`; `boardSnapshot` copies; `restoreBoard` replaces only board, keeps prefs/tab/current ourSide/laneFocus, clears selected; mutating snapshot does not affect state.
6. In `optimizer.test.mjs`: add `test_duplicate_banned_hero_counted_once`: state with `ourBans:[h]`, `enemyBans:[h]`, picks; pick/ban rows exclude h, no throw, same numeric result as a single ban of h (compare to state with ban on one side, adjusting nothing else — engine only checks blocked union).

- [ ] **Step 2: Run tests to confirm failure**

Run: `node --test web/tests/state.test.mjs web/tests/optimizer.test.mjs`

- [ ] **Step 3: Implement `state.js` changes and test engine duplicate-banned case**

No engine changes expected; if duplicate set breaks something, fix in engine without altering public contracts.

- [ ] **Step 4: Run all JS tests and commit**

```bash
git add web/js/state.js web/tests/state.test.mjs web/tests/optimizer.test.mjs
git commit -m "feat: state v2 with duplicate bans, preferences and undo snapshots"
```

---

### Task 6: Pool module and pool-aware ranking

**Files:**
- Create: `web/js/pool.js`, `web/tests/pool.test.mjs`

**Interfaces:**
- Produces:
  - `POOL_STORAGE_KEY = "mlbb-draft-assistant:pool:v1"`, `POOL_TIERS = ["main","comfort","learning"]`, `POOL_BONUS_PP = {main:2.0, comfort:1.0, learning:0.5}`.
  - `createEmptyPool() -> {version:1, tiers:{}}`; `setPoolTier(pool, heroId, tier|null)` (immutable; invalid hero/tier throws; null removes); `poolTier(pool, heroId) -> string|null`; `serializePool(pool) -> string`; `deserializePool(json, bundle) -> pool` (sanitize unknown hero IDs/tiers, corrupt/wrong version → empty, never throws).
  - `rankPickRows(bundle, rows, pool, {preferPool=true, poolOnly=false}={}) -> rankedRows` where each row is input row + `{poolTier, poolBonusPp, rankingScore}`; raw `probability`, `preReplyProbability`, `swingPp`, `breakdown`, `worstReply` unchanged.
  - `poolBadge(tier) -> "MAIN"|"COMFORT"|"LEARNING"|null` helper optional.

- [ ] **Step 1: Write failing tests (`pool.test.mjs`)**

Use `makeBundle` and synthetic engine-shaped rows with heroIds/names/probabilities. Tests:
1. `createEmptyPool` and `setPoolTier` immutability/add/update/remove; invalid tier/hero throws.
2. `deserializePool`: roundtrip; corrupt JSON/wrong version → empty; unknown hero IDs/invalid tiers dropped; non-object tiers sanitized.
3. `rankPickRows preferPool`: rows with probabilities e.g. A=46.0 (main), B=47.0 (comfort), C=47.5 (none), D=47.2 (learning) → ranking scores 48.0, 48.0, 47.5, 47.7 → sorted A (tie raw? A raw 46 < B raw 47? tie rankingScore 48.0: raw probability desc puts B before A! Design tie-break raw probability desc first, then name; assert exact), etc.; raw fields unchanged and no input mutation; empty pool/preferPool=false equals raw sort.
4. `rankPickRows poolOnly`: keeps only tiered rows, empty result when pool empty; ranking determined by preferPool flag; `poolTier` null when not in pool even if preferPool.
5. Tie-break test: equal rankingScore → higher raw probability, then hero name asc, then lane order.
6. Selection preservation is app-level; test rows with same hero/lane filtering removed when poolOnly.

- [ ] **Step 2: Run failing test, implement `pool.js`, run green**

Run: `node --test web/tests/pool.test.mjs`

- [ ] **Step 3: Commit**

```bash
git add web/js/pool.js web/tests/pool.test.mjs
git commit -m "feat: add hero pool storage and ranking-only preferences"
```

---

### Task 7: Strategy insights and Meta helpers

**Files:**
- Create: `web/js/strategy.js`, `web/js/meta.js`, `web/tests/strategy.test.mjs`, `web/tests/meta.test.mjs`

**Interfaces:**
- `strategy.js` produces:
  - `TIMING_EDGE_PP = 0.75`; `timingSummary(curve) -> {earlyWinRate:number|null, lateWinRate:number|null}`; `shapeSummary(hero, lane) -> {earlyWinRate,lateWinRate,earlyShapePp,lateShapePp,totalWinRate}` using `hero.laneWinRates[lane]`; `curveForHeroLane(hero, lane) -> array`; `bestLaneForHero(bundle, heroId) -> lane|null` (reuse staticLaneScore tie rules, or accept lane passed).
  - `teamProfile(bundle, picksMap) -> {pickedCount, roleCounts:{tank,fighter,assassin,mage,marksman,support}, frontline, ccSkills, hardCcSkills, hardCcTypes, earlyWinRate, lateWinRate, timingHeroes}`.
  - `banPriorityTier(rank: number) -> "Top priority"|"High priority"|"Situational"` (1–3 Top, 4–6 High, 7+ Situational).
  - `buildStrategyRead(bundle, draft, {pool, rankedPickRows, banRecs}) -> {ours, theirs, diff, bullets}` where each bullet `{tone:"good"|"warn"|"info", topic, text}` covering timing, CC/stun, frontline, pool options, plan, wasted bans; exact rules/thresholds from spec §10 (timing threshold 0.75 pp, CC gap ≥2, frontline gap, pool listing all open lanes sorted by bonus/probability/name, top 2 pick plan + top 2 ban plan, poolOnly/laneFocus scope note).
- `meta.js` produces:
  - `META_SORT_KEYS = ["presence","winRate","pickRate","banRate","proWinRate","proPickRate","proBanRate","proPresence","ccSkills","hardCcSkills","earlyShapePp","lateShapePp"]` (default presence).
  - `metaRows(bundle) -> row[]` with `{hero, presence, proPresence, earlyShapePp, lateShapePp, ...}` using best lane curve for shapes; missing pro winRate → null; heroes with 0 pro picks included.
  - `filterAndSortMetaHeroes(bundle, {search="", lane="all", role="all", sortKey="presence", sortDir="desc"}) -> hero[]` (case-insensitive name search, lane/role eligibility filters, numeric sort with nulls always last, ties hero name asc).

- [ ] **Step 1: Write failing tests (`strategy.test.mjs`)**

Extend `helpers.mjs` or build local fixtures adding `laneCurves`, `traits`, `pro` to heroes. Tests:
1. `timingSummary` on bucket fixture (10–12: .45, 12–14: .47, 14–16: .50, 16–18: .51, 18–20: .53, 20+: .54) → early mean .46, late .535; missing early or late bucket returns null for that field; empty curve nulls; `shapeSummary` computes (early-total)*100 with hero laneWinRates.
2. `teamProfile`: counts roles with multi-role heroes like model rule, frontline counts heroes with tank OR fighter once, CC sums traits, timing averages over heroes with curves & assigned lanes; empty picks zeros/nulls, timingHeroes 0.
3. `banPriorityTier` boundaries 1,2,3,4,6,7,10.
4. `buildStrategyRead` timing bullet: synthetic profiles ours early 52/late 49 vs theirs 49/52 → timing bullets/warn threshold both directions; close gaps → "Timing profiles are close"; CC gap enemy ≥ ours+2 → warn with counts; ours ≥ theirs+2 → good; frontline warning; pool options list open lanes with tiers (Main before Comfort, probability tie-break, none listed); no pool → info; top plan rows; wasted bans line; poolOnly/laneFocus note present when draft.poolOnly true or laneFocus != all; strategy ignores those for plan inputs (test passes rows unfiltered).
5. `buildStrategyRead` partial/empty draft handled; no NaN.

- [ ] **Step 2: Write failing tests (`meta.test.mjs`)**

Tests: `metaRows` presence=pick+ban, proPresence, shape values/null; `filterAndSortMetaHeroes`: search case-insensitive, lane filter eligibility, role filter, sort by presence default desc, sort by earlyShapePp and lateShapePp independently with descending/ascending, nulls always last, ties name asc; unseen pro hero has `proWinRate:null` and sorts last. Sort keys include all listed.

- [ ] **Step 3: Run tests to confirm failure, implement modules, run until green, commit**

Run: `node --test web/tests/strategy.test.mjs web/tests/meta.test.mjs`

```bash
git add web/js/strategy.js web/js/meta.js web/tests/strategy.test.mjs web/tests/meta.test.mjs
git commit -m "feat: add timing, team profile, strategy and meta helpers"
```

---

### Task 8: Synthesized sounds module

**Files:**
- Create: `web/js/sounds.js`, `web/tests/sounds.test.mjs`

**Interfaces:**
- Produces:
  - `SOUND_NAMES = ["pick","enemyPick","ban","duplicateBan","undo","reset"]` (set). `SOUND_GAIN = 0.12`.
  - `soundForAction(beforeState, action, payload={}) -> soundName|null`: `"addPick"` → payload.side==="our" ? "pick" : "enemyPick"; `"addBan"` → hero already in opposite-side bans ? "duplicateBan" : "ban"; `"undo"` → "undo"; `"reset"` when board had any pick/ban → "reset" else null; other actions → null.
  - `createSoundPlayer({enabled=true, AudioContextCtor=globalThis.AudioContext||globalThis.webkitAudioContext} = {}) -> {play(name), setEnabled(bool), isEnabled()}`: lazy context creation, no-throw when context missing/creation throws/play fails; disabled play no-ops; each cue schedules oscillator/gain nodes (stub-testable), no external URLs.

- [ ] **Step 1: Write failing tests (`sounds.test.mjs`)**

Stub `AudioContextCtor` with `currentTime`, `destination`, `createOscillator()`/`createGain()` returning recordable fake nodes (`type`, `frequency.value/setValueAtTime`, `gain.value/setValueAtTime/linearRampToValueAtTime/exponentialRampToValueAtTime`, `connect`, `start`, `stop`), `state:"running"`, `resume()`. Tests:
1. `soundForAction` mapping all branches (our/enemy pick, normal/duplicate ban, undo, reset with/without board, other action null).
2. Player disabled: no AudioContext constructed/no nodes; setEnabled(true) then play creates nodes; `isEnabled()` reflects.
3. Player enabled: each SOUND_NAMES triggers ≥1 oscillator start, frequency finite, stop time > start; no throw when AudioContextCtor undefined or constructor throws.
4. Duplicate/multiple plays are safe; unknown sound names no-op.

- [ ] **Step 2: Run failing test, implement `sounds.js`, run green, commit**

Run: `node --test web/tests/sounds.test.mjs`

```bash
git add web/js/sounds.js web/tests/sounds.test.mjs
git commit -m "feat: add original synthesized draft sound cues"
```

---

### Task 9: App core v2 — controls, auto-tab, undo snapshots, duplicate bans, sounds wiring

**Files:**
- Modify: `web/js/app.js`, `web/index.html`, `web/styles.css`

**Interfaces:**
- Consumes: state v2 (`desiredTab`, `setPreference`, `setTab` with strategy, `boardSnapshot`, `restoreBoard`), `sounds.js` (`soundForAction`, `createSoundPlayer`), pool module loaded in Task 10.
- Produces: working v2 shell: header buttons `Meta & pool` (placeholder modal open), sound toggle `Sounds: On/Off` (aria-pressed), `How it works`, Undo, Reset; controls checkboxes `Prioritise ban`, `Prefer my pool`, `Pool only`; tabs reorder (`Ban for me` first when `prioritizeBan` on) and three tabs with Strategy placeholder; duplicate ban chips + wasted notice; picker still working (without pool filter yet); draft load/save v2.

- [ ] **Step 1: Implement app core changes**

Details:
- `app.autoTab = true` on fresh init/reset; `app.history = []` stores `boardSnapshot` objects.
- `commit(next, {pushHistory})`: board-changing actions push current `boardSnapshot(app.draft)`; recompute tab if `app.autoTab && next.prioritizeBan` using `desiredTab(stateHasAnyPick(next), true)`; prefs/pool/sounds toggles never push history; tab clicks set `autoTab=false`; setPreference prioritizeBan: on → `autoTab=true` + apply desiredTab; off → `autoTab=false` keep tab.
- Undo: pop snapshot, `restoreBoard(current, snapshot)`, keep prefs; if `autoTab && prioritizeBan` set tab via desiredTab(restored has picks); selected cleared; persist/render. Reset pushes snapshot, calls resetBoard, autoTab=true, persist/render (and if board had data, play reset cue).
- Load draft: v2 state; `autoTab=false` (saved tab respected). On fresh empty load, `autoTab=true`.
- Header: add `Meta & pool` button (opens placeholder/real modal in Task 11), sound toggle button with `aria-pressed`; update footer secondary line to include Liquipedia attribution + mirror credit + Not affiliated + snapshot; header meta snapshot unchanged. Update How-it-works placeholder copy in Task 12; for now keep existing renderHowBody (will be updated) — if old fields (`winnerSources` etc.) missing, old renderHowBody would show blanks/old labels; update it minimally in Task 12.
- Controls: add three checkbox toggles wired to setPreference (immutable commit no history). `Pool only` and `Prefer my pool` apply later; until Task 10/11 they persist.
- Board: duplicate ban detection helper (`duplicateBanHeroes(state)` or local) marks both chips `.ban-chip.duplicate` with `WASTED` badge and aria-label; below bans or in board, when duplicates exist render `.duplicate-ban-note` `Wasted bans: {names} (banned by both teams)`. Ban chips/removes still work.
- Sounds: create `app.sounds = createSoundPlayer({enabled: draft.soundsEnabled})`; sync enabled on state changes; play via `soundForAction(before, action, payload)` after successful addPick/addBan (from picker), Undo, Reset (board non-empty); guard/ignore errors. Toggle button flips `setPreference('soundsEnabled')`, update player, if enabling play a short confirm via `sounds.play("pick")`? (Optional; use `sounds.play("pick")` after enabling in direct click handler to satisfy gesture; fine.)
- CSS for header buttons, toggle checkboxes, duplicate chips/note, 3 tabs, wasted note. Keep existing layout responsive.

- [ ] **Step 2: Verify with tests and browser smoke**

Run `npm test`; start/reload app at `127.0.0.1:5173`; verify: fresh draft opens on Ban for me with Ban first in tab order; controls toggles persist and don't add Undo history; adding enemy pick moves auto-tab to Pick for me; Undo restores board without reverting a preference toggled after the pick; banning same hero for both teams shows two chips flagged WASTED and note; sound toggle toggles aria-pressed; no console errors. (Existing tests must stay green; app DOM is not unit tested.)

- [ ] **Step 3: Commit**

```bash
git add web/js/app.js web/index.html web/styles.css
git commit -m "feat: wire v2 controls, auto-tab, duplicate bans and sound toggle"
```

---

### Task 10: Pick pool ranking, pool editing, hero detail insights

**Files:**
- Modify: `web/js/app.js`, `web/index.html`, `web/styles.css`
- Reuse: `web/js/pool.js`, `web/js/strategy.js`, `web/js/explain.js`

**Details / interface:**
- Load pool from localStorage with `deserializePool(localStorage.getItem(POOL_STORAGE_KEY), bundle)`; persist on edits (`serializePool`). Invalid storage → empty pool.
- App pick pipeline: `recommendPicks(bundle, state, {k:12, laneFocus})` → `rankPickRows(bundle, rawRows, app.pool, {preferPool: draft.preferPool, poolOnly: draft.poolOnly})`; store pooled rows (with raw estimate intact) in `app.recs`. Reconciliation uses visible rows; if a selected row disappears (poolOnly) move to first or null. Subheader when preferPool && pool has tiers: `Pool preference on (ranking only): Main +2.0, Comfort +1.0, Learning +0.5 pp`; when poolOnly on: `Pool only`; poolOnly empty message exact `Your pool is empty — add heroes from Meta & pool or hero detail.` if pool empty else `No available heroes from your pool match this view.` (and no rows). Note model estimates unchanged.
- Recommendation rows show pool badge (`MAIN/COMFORT/LEARNING`) for tiered heroes; ranking order from ranked rows. When poolOnly empty, selection cleared.
- Hero detail:
  - Pool control in `.detail-pool` with buttons `Not in pool`, `Main`, `Comfort`, `Learning` (aria-pressed on active; clicking calls setPoolTier, persists, reranks pick rows, rebuilds detail; no engine recompute). Show on any selected hero.
  - Traits block: chips `CC skills N`, `Hard CC N`, hard CC types text, speciality; if traits missing/zero show `CC skills 0 · Hard CC 0` and `No skill data` if no traits object.
  - Timing block: for lane (selected pick lane or best lane for ban/general) using `curveForHeroLane`/`shapeSummary(bundle.hero, lane)`; inline SVG/HTML bar sparkline of buckets with labels (min–max e.g. `10–12`, `20+`), bar heights normalized by min/max win rate in curve (or 0–100%); badges `Early (10–14): X% (shape ±Y pp)` / `Late (18+): Y%`; missing curve → `No timing data`.
- Picker: add `My pool only` checkbox in picker tools (transient `app.picker.poolOnly`); filter available heroes to pool tiers when checked; show pool badge in hero option meta or next to name; empty filtered message `No available heroes from your pool match this search.`; state resets on open. Picker grid still works without pool.
- CSS for pool badges, pool control, traits chips, timing chart/badges, picker filter/badge.

**Steps:**
- [ ] Write/fix helper functions in `app.js`; keep pure logic in modules (already tested in Task 6/7). Run `npm test`.
- [ ] Browser smoke: set a few heroes to Main/Comfort/Learning from detail; Pick rows reorder with unchanged model estimates and badges; subheader note; toggle Prefer my pool off returns raw order; toggle Pool only on filters rows, empty pool message appears with empty pool, filled pool shows only tiered; picker My pool only filters; detail shows traits + timing curve for Sun/Akai/Miya and build still works; ban target detail uses best lane; no console errors.
- [ ] Commit: `git add web/js/app.js web/index.html web/styles.css && git commit -m "feat: add pool-aware picks, pool editing and hero insight detail"`

---

### Task 11: Ban priority UI, Strategy tab, Meta & pool modal

**Files:**
- Modify: `web/js/app.js`, `web/index.html`, `web/styles.css`

**Details / interface:**
- **Ban tab**: rank chips `Top priority` (ranks 1–3), `High priority` (4–6), `Situational` (7+) via `banPriorityTier`; row threat context `Mythic ban {formatPercent(hero.banRate)} · pick {formatPercent(hero.pickRate)}`; blind-wave note when `enemyBans.length < 3`: `Blind ban wave: both teams can ban the same hero. If the enemy matches your ban, it is marked as wasted — the hero is still removed once.` Wasted ban banner if duplicates exist. Keep baseline line/denied edge copy; unavailable behavior unchanged. Clicking rows same selection flow.
- **Strategy tab** (`tab: "strategy"`):
  - `computeRecommendations` branch: call `recommendPicks(bundle, draft, {k:12, laneFocus:"all"})` → `rankPickRows(..., {preferPool: draft.preferPool, poolOnly:false})`; call `recommendBans(bundle, draft, {k:12})`; call `buildStrategyRead(bundle, draft, {pool: app.pool, rankedPickRows, banRecs})`; store result; no auto row selection (`selected` stays null unless user clicked a board hero; reconcile behavior: strategy mode keeps selection only if valid selected hero? Simpler: strategy tab sets recs.mode="strategy", rows=[]; `reconcileSelection` clears selection when switching into strategy via setTab; board clicks still set selected).
  - Render in `#rec-body`: header `Draft read · based on X/5 picks each`; comparison table with Your team / Enemy / Diff columns for picks, Tanks, Fighters, Assassins, Mages, Marksmen, Supports, Frontline, CC skills, Hard CC skills, Early win% (10–14 min), Late win% (18+ min) using `—` for missing; bullets with tone classes (`good`, `warn`, `info`) and topic labels; compact plan chips/lines. Empty/partial picks handled with explanatory text and no NaNs. Guard with try/catch inline error.
  - Tab order when prioritizeBan on: Ban, Pick, Draft strategy; otherwise Pick, Ban, Draft strategy. `setTab` already allows strategy.
  - Tab subheader for strategy: `Heuristic team read · not a match simulation` (or similar).
- **Meta & pool modal**: header button `Meta & pool` opens `#meta-modal` (role dialog, Esc/backdrop/close, focus management like How modal). Controls: search input, lane `<select>` (All lanes + labels), role `<select>` (All roles + config roles capitalized), sort `<select>` (Option value/label: presence `Mythic presence (pick + ban)`, winRate `Mythic win rate`, pickRate, banRate, proWinRate `Pro win rate`, proPickRate, proBanRate, proPresence `Pro presence`, ccSkills, hardCcSkills, earlyShapePp `Early shape (pp)`, lateShapePp `Late shape (pp)`), direction button/select Desc/Asc. Uses `filterAndSortMetaHeroes` from `meta.js`. Summary `N of 133 heroes`.
  - Table columns: Hero (portrait/initials + name), Lanes, Roles, Mythic WR, Pick, Ban, Pro WR (with `(n picks)` when picks>0 else `—`), Pro Pick, Pro Ban, Pro Presence, CC (`ccSkills`), Hard CC (`hardCcSkills`), Early / Late shape (`formatPp(earlyShapePp) / formatPp(lateShapePp)` or `—`), Pool buttons (`Not in pool` plus 3 tiers) wired to `setPoolTier` + persist + rerender modal & Pick rows (no engine recompute). Data-source notes line with Rone snapshot date, proData games/series/source/license, definitions of CC/timing/pool bonuses. 133 rows DOM fine; keep accessible table, scrollable body, responsive overflow.
  - CSS for modal table, filters, pool segmented buttons, strategy table/bullets/plans, ban tier/threat/blind note.
- Manual browser smoke: ban priority tiers/threat/blind note/duplicate note; Strategy tab empty/partial/full, ignores laneFocus/poolOnly, plan updates with pool; Meta modal filter/sort/search, early/late sorts, pool edits reflect in Pick tab and detail; Esc/backdrop close; console clean.

**Steps:**
- [ ] Implement and `npm test`.
- [ ] Browser smoke all items above.
- [ ] Commit: `git add web/js/app.js web/index.html web/styles.css && git commit -m "feat: add ban priority, draft strategy tab and meta pool modal"`

---

### Task 12: How-it-works v2, README, benchmark, final verification

**Files:**
- Modify: `web/js/app.js` (`renderHowBody`), `README.md`, `scripts/benchmark.mjs` (if headers/strategy metrics needed; keep budget), maybe `web/tests/serve.test.mjs` unchanged.
- Update tests as needed.

- [ ] **Step 1: Update `renderHowBody` for v2**

Replace old v1 league/winner-source copy with:
- Snapshot paragraph: generated, Rone snapshot date + fetch range (existing), plus pro data block (`Liquipedia MPL S16–S18`, `proData.games` valid, `proData.series`, skipped, leagues/seasons, date range, blue win rate, license/attribution/mirror credit, CSV SHA-256 prefix or full).
- Stats cards: Heroes, Pro games, Pro series, Pro leagues/seasons, Rone snapshot, Hero coverage.
- Validation table rows from v2 metrics: `Cross-validation (selected)` cv; `Constant 50% probability`; `Mythic prior only`; `Hero strength only` (fixed baseline); non-selected tuned variant (label `Tuned full model` or `Tuned hero-only model`); `Chronological holdout (nTrain train)`. Include log loss/Brier/accuracy/games.
- Callout uses holdout log loss vs 0.6931 and notes model kind selected; calibration table unchanged logic; Model settings line includes `modelKind`, selected gamma/L2/temperature, folds/seed, nGames/nSeries, `dataSource`.
- Limitations list update: pro games are Liquipedia MPL S16–S18 (not ranked, no chronological pick order, bans not used in model, 13 invalid rows dropped, blue/red side not modelled), neutral completion heuristic, one-step lookahead, CC/timing derived heuristics, pool ranking-only, builds reference, original synthesized sounds, probabilities estimates not guarantees.
- Attribution lines: Rone attribution, Liquipedia attribution, mirror credit, Not affiliated; sound note.
- Footer: primary Rone string, secondary line with Liquipedia attribution, mirror credit, Not affiliated, snapshot date.

- [ ] **Step 2: Update README to v2**

Include: new features; quick start (same commands; `--force` notes; no Rone esports); data sources table incl. hero detail/timeline curves and Liquipedia CSV with attribution/license/date range; v2 snapshot stats (valid games 1607, series 614, skipped 13, unresolved ban `val`, hero coverage, blue WR); model v2 variant selection/grid/metrics schema and actual final CV/holdout/calibration numbers from `model_metrics.json`; CC/timing definitions and thresholds; duplicate ban rules; pool ranking bonuses/disclaimer; ban priority/blind wave; Strategy scope; sounds; project layout; limitations; troubleshooting; credits (Rone + Liquipedia CC BY-SA 3.0 + mirror).

- [ ] **Step 3: Full verification**

Run:
```powershell
.venv\Scripts\python.exe -m unittest discover -s pipeline\tests -v
npm test
npm run benchmark
npm run refresh -- --no-fetch   # rebuild bundle from cache; must succeed and stay consistent
```
Then browser smoke on real v2 bundle: header, fresh draft opens Ban tab with order Ban/Pick/Strategy; add bans incl. duplicate across teams → WASTED flags + note, picks blocked; add picks → auto-tab switches; Undo board-only preserving toggled prefs; strategy tab comparison/bullets/plan; meta modal search/filter/sort pool edits; pool preference/poolOnly/empty states; How-it-works two-source metrics/attribution; sounds toggle no errors; corrupt localStorage again → empty v2 draft; v1 localStorage migration manually via console; no console errors/failed local requests. Record any needed fixes with tests first.

- [ ] **Step 4: Commit**

```bash
git add web/js/app.js README.md scripts/benchmark.mjs data/processed web/data
git commit -m "docs: document v2 data, model and draft features"
```

---

## Self-Review Notes

- Spec coverage: data/vendor/Liquipedia (1), insights (2), model v2 (3), pipeline/export/refresh (4), state/duplicate bans/migration/undo/auto-tab (5), pool (6), strategy/meta helpers (7), sounds (8), UI wiring (9–11), docs/verification (12). All v2 spec sections map.
- If real v2 model metrics fail quality gates or dataset counts differ from 1,607/614, re-check validation/date parsing before exporting; report actual counts, never provisional numbers.
- Preserve v1 tests where behavior is unchanged; update fixtures only for intentional schema changes (v2 games, state version, summary/meta fields).
- Keep engine/model core contracts stable; if a need arises to change them, add a ledger ruling in execution.
