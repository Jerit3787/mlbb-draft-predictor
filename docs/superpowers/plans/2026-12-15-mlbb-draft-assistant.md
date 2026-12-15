# MLBB Draft Assistant Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local browser draft assistant for Mythic-ranked MLBB that scores picks and bans with a trained, symmetric win-probability model and bounded enemy-response lookahead, and shows reference builds for recommendations.

**Architecture:** A Python pipeline fetches and caches Rone Arena data, parses MPL pro games and Mythic stats, trains/validates a regularised logistic model, and atomically exports one JSON bundle. A dependency-free static web app loads that bundle and runs a pure-JS model evaluator, neutral draft completion, and pick/ban optimizer in the browser.

**Tech Stack:** Python 3.14 (`.venv`, numpy, scipy, requests, unittest), vanilla ES-module JavaScript with Node 24 (`node --test`, dependency-free static server), HTML/CSS.

**Spec:** `docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-design.md`

## Global Constraints

- Python environment is created with `py -m venv .venv`; all pipeline commands and npm Python scripts run through `.venv\Scripts\python.exe` (system `python` is absent and `py` has no project dependencies). Node is v24.14+, npm 11.
- Runtime pipeline dependencies are only `numpy`, `scipy`, `requests`; no pandas or web framework. Web app has no runtime dependencies and no build step.
- Rone Arena base hosts: `https://arena.rone.dev/api` and `https://arena.fastapicloud.dev/api`. Throttle sequential requests at ≥ 0.25 s spacing, cache raw responses, retry 429/5xx with backoff, respect upstream 429s.
- Required attribution, copied exactly in the UI footer and README: `Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.` Add `Not affiliated with Moonton.` Personal, non-commercial use.
- Files in `data/raw/` and `.venv/` are never committed. Generated `web/data/draft-data.json` and `data/processed/*.json` are committed so the app runs without a refresh.
- Model must satisfy `p(A beats B) == 1 - p(B beats A)` exactly (no intercept, antisymmetric features, temperature-only calibration). Never present the probability as a true win rate; UI copy uses "model estimate".
- Lane tie/completion order is `["roam", "jungle", "mid", "gold", "exp"]`. Role order is `["tank", "fighter", "assassin", "mage", "marksman", "support"]`. Other-feature order is `["meta", "ally_synergy", "counter_edge", "tank", "fighter", "assassin", "mage", "marksman", "support"]`.
- Model constants: `META_PICK_SHRINK = 0.02`, `LANE_FIT_CLAMP = 0.03`, reply shortlist `K = 12`, max 5 bans per side, 5 picks per side (one hero per lane map).
- Single refresh command `npm run refresh` / `py -m pipeline.refresh` runs fetch → build dataset → train → export; it only replaces `web/data/` when every stage succeeds.
- Optimizer targets < 300 ms per update in a desktop browser; do not use network calls at draft time.
- Exact copy for builds panel: `Reference build from Rone Arena — not produced by the draft model.`

## Review Focus

- **Partial/invalid draft states** (filled lanes, flex heroes eligible for several lanes, full enemy team, full ban slots): engine must never emit a picked/banned/duplicate hero or a filled lane, and must fail gracefully with an empty state. Pinned in Tasks 8 and 9.
- **Missing optional data** (no lane win rate, no build, unknown item/rune ID, broken portrait URL): lane fit becomes 0, missing builds are omitted, names fall back safely, images never break layout. Pinned in Tasks 3, 10, and manual smoke in Task 11.
- **Upstream failures during refresh** (429/503, timeout, partial fetch): cached data is reused, retries respect backoff, a failed run leaves the previous `web/data/` bundle untouched unless `--allow-stale`. Pinned in Tasks 2 and 6.
- **Corrupt or outdated saved draft** (bad JSON, unknown hero, duplicate picks/bans, out-of-range bans): restore sanitises to a valid draft instead of crashing. Pinned in Task 9.
- **Missing/ambiguous PH winners**: only deterministic series-inference games are kept and tagged; ambiguous games are dropped; team order in game details is respected when the order flips. Pinned in Task 4.

---

### Task 1: Repository scaffold, tooling, and static server

**Files:**
- Create: `.gitignore`, `package.json`, `pipeline/__init__.py`, `pipeline/requirements.txt`, `scripts/serve.mjs`, `web/index.html`, `web/styles.css`, `web/tests/serve.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `startServer({ root?: string, port?: number, host?: string }) -> Promise<{ server, port, url }>` in `scripts/serve.mjs`; npm scripts `dev`, `refresh`, `train`, `test`, `benchmark`; Python environment at `.venv`.

- [ ] **Step 1: Initialise git and ignore generated/raw files**

Run: `git init -b main`. Create `.gitignore` containing `.venv/`, `__pycache__/`, `*.pyc`, `data/raw/`, `.pytest_cache/`, `web/data.tmp-*`, `web/data.bak`.

- [ ] **Step 2: Write tooling files**

`package.json`:
```json
{
  "name": "mlbb-draft-assistant",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "node scripts/serve.mjs",
    "test": "node --test web/tests",
    "refresh": ".venv\\Scripts\\python -m pipeline.refresh",
    "train": ".venv\\Scripts\\python -m pipeline.train_model",
    "benchmark": "node scripts/benchmark.mjs"
  }
}
```
`pipeline/requirements.txt`: `numpy>=2.0`, `scipy>=1.13`, `requests>=2.31`. `pipeline/__init__.py` is empty.

- [ ] **Step 3: Write the failing server test**

`web/tests/serve.test.mjs` starts `startServer({ port: 0 })`, fetches `${url}/` and expects `200` with `text/html`; fetches `${url}/..%2f..%2fpackage.json` and expects status `403` or `404`; calls `server.close()` in `finally`.

- [ ] **Step 4: Run the test and see it fail**

Run: `node --test web/tests/serve.test.mjs`
Expected: FAIL because `scripts/serve.mjs` does not exist.

- [ ] **Step 5: Implement `scripts/serve.mjs` and placeholder pages**

`startServer` uses `node:http`, `node:fs/promises`, `node:path`, serves only `GET`/`HEAD`, maps `/` to `/index.html`, resolves the path under `root` (default `<repo>/web`), rejects anything whose resolved path escapes `root` with 403, sets MIME types for html/css/js/json/svg/png/webp/ico, and auto-starts on `PORT` (default 5173, host `127.0.0.1`) only when executed directly. Add minimal `web/index.html` and `web/styles.css` placeholders and make `GET /data/draft-data.json` return 404 until generated.

- [ ] **Step 6: Create the Python environment and verify the test passes**

Run:
```powershell
py -m venv .venv
.venv\Scripts\python -m pip install -r pipeline\requirements.txt
npm test
```
Expected: `.venv` created, packages installed, server test PASS.

- [ ] **Step 7: Commit**

```bash
git add .gitignore package.json pipeline scripts web docs
git commit -m "chore: scaffold project, tooling and static server"
```

---

### Task 2: Cached, throttled Rone Arena client

**Files:**
- Create: `pipeline/config.py`, `pipeline/fetch.py`, `pipeline/tests/__init__.py`, `pipeline/tests/test_fetch.py`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `config.py` constants: `ROOT`, `DATA_RAW`, `DATA_PROCESSED`, `WEB_DATA`, `BASE_URLS`, `RANK="mythic"`, `DAYS=7`, `LANES=("roam","jungle","mid","gold","exp")`, `LANE_LABELS`, `ROLES`, `OTHER_FEATURES`, `LEAGUES=("id","ph","my")`, `META_PICK_SHRINK=0.02`, `LANE_FIT_CLAMP=0.03`, `K_REPLIES=12`, `MAX_BANS=5`, `ATTRIBUTION`, `CV_FOLDS=5`, `TRAIN_SEED=17`, grids `GAMMA_GRID=(0.5,1.0,2.0)`, `L2_HERO_GRID=(1.0,3.0,10.0)`, `L2_OTHER_GRID=(3.0,10.0,30.0)`, `MIN_REQUEST_INTERVAL=0.25`.
  - `fetch.py`: `class FetchError(RuntimeError)`; `class RoneClient(base_urls=BASE_URLS, raw_dir=DATA_RAW, min_interval=MIN_REQUEST_INTERVAL, max_retries=4, session=None, sleep=time.sleep, clock=time.monotonic, backoff_base=2.0, upstream_backoff=10.0, timeout=30.0)` with `get_json(path: str, params: dict | None = None, *, cache_name: str, force: bool = False) -> dict`; helpers `build_url(base, path, params=None) -> str`, `load_raw(raw_dir, cache_name) -> dict`, `raw_exists(raw_dir, cache_name) -> bool`, `write_raw(raw_dir, cache_name, *, path, body, fetched_at) -> None`.
  - Raw file format: `{"fetchedAt": ISO-8601 UTC, "path": "...", "body": <API JSON>}` at `<raw_dir>/<cache_name>.json`, written atomically via temp file + replace.

- [ ] **Step 1: Write failing tests in `pipeline/tests/test_fetch.py`**

Use fake session objects returning queued responses (`.status_code`, `.json()`, optionally raising) and a fake clock/sleep that records requested delays. Tests:
1. `test_cache_hit_skips_http`: pre-write raw envelope; `get_json(..., cache_name="x")` returns `body` and session was never called.
2. `test_throttle_spaces_requests`: fake clock starts at 100; two uncached calls with `min_interval=0.25`; second request happens after clock advanced/slept by at least 0.25.
3. `test_retry_503_then_success`: responses [503, 200]; returns body, caches it, one sleep with backoff 2.0.
4. `test_retry_429_uses_upstream_backoff`: [429, 200]; first sleep is `upstream_backoff` (10.0).
5. `test_mirror_fallback`: first host raises `requests.ConnectionError` or returns 503; second host 200; cached path uses successful host.
6. `test_404_not_cached`: 404 raises `FetchError` and `raw_exists` is False.
7. `test_persistent_failure_raises_fetch_error`: all attempts 503 → `FetchError` with cache_name in message.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_fetch -v`
Expected: import error / tests fail.

- [ ] **Step 3: Implement `config.py` and `fetch.py`**

`get_json` resolves cache first unless `force`; otherwise loops `max_retries + 1` attempts cycling hosts, calls throttle before each request, parses 200 JSON, writes raw envelope, returns body. 429 sleeps `upstream_backoff * 2**round`; 5xx / connection errors sleep `backoff_base * 2**round`; other 4xx raise immediately. Use `requests.Session` lazily when none injected.

- [ ] **Step 4: Run tests until green**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_fetch -v`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/config.py pipeline/fetch.py pipeline/tests
git commit -m "feat: add cached throttled Rone Arena client"
```

---

### Task 3: Fantasy data parsers (heroes, lane fit, pair matrices, builds)

**Files:**
- Create: `pipeline/fantasy.py`, `pipeline/tests/fixtures.py`, `pipeline/tests/test_fantasy.py`

**Interfaces:**
- Consumes: raw API JSON bodies shaped like the real Rone Arena responses.
- Produces:
  - `fixtures.write_raw(raw_dir, cache_name, body)` helper (writes via `fetch.write_raw` with fixed timestamp).
  - `parse_heroes(heroes_body, positions_body, rank_body, lane_timelines, lane_bodies=None) -> list[dict]`: returns heroes sorted by `id` with keys `id, name, roles, lanes, laneWinRates, portrait, winRate, pickRate, banRate`. `lane_timelines` maps `(hero_id, lane) -> timeline_body`.
  - `parse_pair_matrices(hero_ids, heroes, teammates_bodies, counters_bodies) -> tuple[list[list[float]], list[list[float]]]` returning `(allyMatrix, counterMatrix)`.
  - `parse_builds(heroes, builds_bodies, equipment_body, spells_body, emblems_body) -> dict[str, dict]` keyed by `str(hero_id)` then lane with `{items, emblem, spell, runes, pickRate, winRate}`.
  - `hero_reliability(pick_rate: float) -> float = pick_rate / (pick_rate + META_PICK_SHRINK)`.

- [ ] **Step 1: Write parser tests first**

Fixtures mirror real shapes: positions records under `data.records[].data` with `hero_id`, `hero.data.name`, `hero.data.sortid[].data.sort_title`, `hero.data.roadsort[].data.road_sort_title`; `/heroes` records with `data.hero.data.name/head`; rank records with `data.main_heroid`, `main_hero_win_rate`, `main_hero_appearance_rate`, `main_hero_ban_rate`; timeline record `data.total_win_rate`; teammates/counters records with `data.sub_hero[].{heroid,increase_win_rate}`; builds record `data.build[]` with `build_pick_rate`, `build_win_rate`, `equipid`, `new_rune_skill`, `emblem.data.{emblemname, attriicon, emblemattr.emblemattr}`, `battleskill.data.{battleskillid, data.__data.{skillname, skillicon}}`; equipment records `data.{equipid, equipname, equipicon}`; spells; emblems records `data.{giftid, emblemskill.{skillname, skillicon}}`.
Tests:
1. `test_parse_heroes_merges_sources`: merges name/portrait, roles/lanes, base rates, lane win rates; unknown roles/lanes ignored; hero missing timeline has `laneWinRates == {}`; sorted by ID.
2. `test_parse_heroes_uses_lane_body_fallback`: hero with empty roadsort in positions gets lanes from `lane_bodies` (`roadsort[].data.road_sort_title`).
3. `test_pair_matrices_symmetry_and_reliability`: 3 heroes; ally matrix symmetric, diagonal 0, equal to symmetrised delta × `sqrt(rel_i*rel_j)`; counter matrix antisymmetric with `(c(i,j)-c(j,i))/2 * sqrt(rel_i*rel_j)`; missing result entry is 0; unknown target IDs ignored.
4. `test_parse_builds_picks_highest_pick_rate_and_maps_names`: two builds (pick rates 0.03, 0.15) → higher pick rate chosen even when second in API order; items/emblem/spell/runes names resolved; rune IDs map via emblem `giftid`; unknown item/rune fall back to `Item {id}` / `Talent {id}`; unknown spell falls back to build's skill name or `Spell {id}`; empty `build` list omits the hero/lane; only lanes present in bodies are exported.
5. `test_parse_builds_missing_icon_is_empty_string`: missing image fields become `""`.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_fantasy -v`

- [ ] **Step 3: Implement `pipeline/fantasy.py`**

Rules: normalise roles/lanes with `strip().lower()`; lane aliases map `"exp lane"→"exp"`, `"gold lane"→"gold"`, `"mid lane"→"mid"`, `"jungler"/"jungle"→"jungle"`, `"roamer"/"roam"→"roam"`; default rates `0.0`; win-rate/value fields coerced with `float()` and invalid values skipped. Pair matrices are aligned to the sorted `hero_ids` list; build the ID→row map once. Team/pair reliability uses each hero's parsed `pickRate`. Builds item order follows `equipid`; pick top build by `(build_pick_rate, build_win_rate)` descending, stable on ties.

- [ ] **Step 4: Run tests until green**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_fantasy -v`

- [ ] **Step 5: Commit**

```bash
git add pipeline/fantasy.py pipeline/tests/fixtures.py pipeline/tests/test_fantasy.py
git commit -m "feat: parse hero, meta, pair and build data"
```

---

### Task 4: Pro-game parser, PH winner inference, dataset assembly

**Files:**
- Create: `pipeline/pro.py`, `pipeline/build_dataset.py`, `pipeline/tests/test_pro.py`, `pipeline/tests/test_build_dataset.py`

**Interfaces:**
- Consumes: `fetch.load_raw`, `fetch.raw_exists`, `fantasy.parse_*`.
- Produces:
  - `collect_series(league, schedule_body, playoffs_body) -> list[dict]` with `{league, match_id, date, team1, team2, score1, score2, series_winner: "team1"|"team2"|None, best_of}` for finished matches with non-null `match_id`; deduped by `match_id`.
  - `parse_match_games(series, detail_body) -> list[dict]`: game rows `{game_id, league, series_id, game_number, date, team1, team2, team1_heroes, team2_heroes, winner_side, winner_source, duration_seconds, source_match_id}`. `game_id = f"{league}:{match_id}:{number}"`, `series_id = f"{league}:{match_id}"`.
  - `parse_pro_games(raw_dir) -> list[dict]`: for each league in `LEAGUES`, loads `esports_{league}_schedule` and `esports_{league}_playoffs` via `collect_series`, maps `match_id -> series` using the same slug rule as the raw cache names, loads the matching `esports_{league}_match_*.json` details, and returns valid game rows with exactly 5 unique hero names per side and a known winner, deduped/sorted.
  - `build_all(raw_dir, processed_dir) -> dict`: writes `heroes.json`, `meta.json` (`{"heroIds", "allyMatrix", "counterMatrix"}`), `builds.json`, `pro_games.json`, `dataset_summary.json`; returns summary.
  - Processed `dataset_summary.json` keys: `builtAt, heroCount, proGameCount, proSeriesCount, leagues{league: gameCount}, winnerSources{team_flag, series_inference}, skippedGames, unresolvedHeroes[list]`.

- [ ] **Step 1: Write failing pro parser tests (`test_pro.py`)**

Test cases:
1. `test_collect_series_dedupes_and_filters`: schedule + playoffs share a match; unfinished match and null `match_id` (KH-style) dropped; `series_winner` taken from `winner` field.
2. `test_team_flags_used_when_present`: detail with team1 `winner: True`, team2 `winner: False` → `winner_side == 1`, `winner_source == "team_flag"` even if detail lists teams in swapped order.
3. `test_ph_sweep_infers_all_games`: series 0-2, 2 games, both team `winner: None` → both rows have `winner_side` pointing at series winner, source `series_inference`.
4. `test_ph_decider_infers_only_last_game`: series 1-2, 3 games → game 3 known, games 1–2 dropped (winner_side None is not returned by `parse_pro_games`), and game 3 uses the detail team order (test game 3 where detail teams are reversed vs schedule).
5. `test_ph_mismatched_game_count_skips_inference`: score total 2 but 3 games → no inference (`winner_side is None` for all).
6. `test_parse_match_games_keeps_team_order_and_heroes`: detail game 2 has swapped team order; row team1/team2 and winner_side follow the detail order.
7. `test_ambiguous_winner_flags_skipped`: both teams `winner: None` for a feature-flagged league without usable series info → `None`.

- [ ] **Step 2: Write failing dataset assembly tests (`test_build_dataset.py`)**

Using `tmp_path` and fixture raw envelopes for 3–10 heroes, 2 leagues, a few matches: `build_all` writes the five processed files, summary counts match (game counts, series counts, inference counts), duplicate game rows are removed, invalid lineup (4 heroes / duplicate hero) is skipped and counted, unknown hero names are recorded in `unresolvedHeroes`. Also test `heroes.json` matches the bundle hero schema.

- [ ] **Step 3: Run tests to confirm failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_pro pipeline.tests.test_build_dataset -v`

- [ ] **Step 4: Implement `pipeline/pro.py` and `pipeline/build_dataset.py`**

`parse_match_games` rules:
- Detail teams: `game["teams"]` of length 2; names from `team.team.name`; heroes from `[p["hero"]["name"] for p in team["players"]]`.
- Winner flags: if exactly one team has `winner is True` (and no second True) use it as `team_flag` (ignore None/False on the other).
- Otherwise infer when `len(games) == score1 + score2`, schedule has a series winner, and both scheduled team short names match detail names (order may differ). If the series loser's score is 0 → every game winner is the series winner; else only the last game has winner = series winner. Convert the winning team name to `winner_side` relative to the detail team order.
- Ambiguous → `winner_side = None`; `parse_pro_games` drops rows with `None`.
- `duration_seconds`: first numeric of `duration_estimate_seconds`, parsed `mm:ss` from `duration` if present, else `None`.
`build_all` reads global raw files (`heroes`, `positions`, `rank_mythic`, `equipment`, `spells`, `emblems`), per-hero raw `hero_{id:03d}_*` using IDs from positions, optional `hero_{id:03d}_lane`, and pro raw files via `parse_pro_games`. It writes deterministic JSON (`sort_keys=True`, `indent=2`) into `processed_dir`.

- [ ] **Step 5: Run tests until green**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_pro pipeline.tests.test_build_dataset -v`

- [ ] **Step 6: Commit**

```bash
git add pipeline/pro.py pipeline/build_dataset.py pipeline/tests/test_pro.py pipeline/tests/test_build_dataset.py
git commit -m "feat: parse pro games with PH inference and assemble datasets"
```

---

### Task 5: Feature builder, symmetric model training, grouped validation, calibration

**Files:**
- Create: `pipeline/train_model.py`, `pipeline/tests/test_model.py`

**Interfaces:**
- Consumes: `data/processed/{heroes.json, meta.json, pro_games.json}`.
- Produces (all in `pipeline/train_model.py`):
  - `normalize_name(name: str) -> str` (lowercase, alphanumeric only).
  - `matchup_features(team_a_idx, team_b_idx, *, hero_count, hero_prior, ally_matrix, counter_matrix, roles_by_idx) -> np.ndarray`: returns `[hero_diff(H), other_raw(9)]`; antisymmetric under swapping A/B.
  - `build_training_data(heroes, meta, games) -> TrainingData` dict with `heroIds`, `X`, `y`, `seriesIds`, `dates`, `gameIds`, `skipped`, `unresolved`.
  - `make_group_folds(series_ids, n_folds=5, seed=17) -> np.ndarray` (fold per row, series never split, balanced by greedy game-count assignment).
  - `fit_model(X, y, hero_prior, *, hero_count, gamma, l2_hero, l2_other) -> dict` → `{wHero, wOther, scales}` (scales = per-column std of other features on training rows, floor `1e-6`; intercept absent).
  - `predict_logit(fitted, X, hero_count) -> np.ndarray`.
  - `fit_temperature(z, y) -> float` (bounded scalar minimisation in `[0.05, 20.0]`, no intercept).
  - `metrics_from_probs(y, p) -> dict` with `logLoss, brier, accuracy, n`; `calibration_bins(y, p, bins=10) -> list[dict]`.
  - `train_and_validate(processed_dir, output_dir) -> dict`: writes `model.json` and `model_metrics.json` and returns metrics.
  - CLI: `py -m pipeline.train_model` calls `train_and_validate(DATA_PROCESSED, DATA_PROCESSED)` and prints CV summary.

- [ ] **Step 1: Write feature and fold tests first (`test_model.py`)**

1. `test_matchup_features_antisymmetric`: random valid 5v5 lineups over 12 synthetic heroes → `matchup_features(A,B) == -matchup_features(B,A)` exactly; first H entries are +1/-1 hero indicators; ally/counter/meta/role blocks match hand-computed values on a tiny example.
2. `test_build_training_data_skips_bad_games`: game with 4 heroes, duplicate hero, unknown hero name, or missing winner is skipped; unresolved names collected; valid game maps names case/punctuation-insensitively.
3. `test_group_folds_keep_series_together_and_balanced`: 20 series with 1–3 games; every series appears in exactly one fold; all folds non-empty; max-min game count ≤ max series size; deterministic for seed.
4. `test_fit_model_learns_separable_synthetic`: 400 rows from a true θ; training log loss decreases and training accuracy > 0.8; no intercept key; `wHero` finite.
5. `test_predict_logit_antisymmetric`: swapping team features negates logit; probability via temperature sums to 1.
6. `test_temperature_positive_and_improves_or_preserves_calibration`: overconfident synthetic logits → fitted T > 1 and log loss ≤ log loss at T=1.
7. `test_metrics_and_bins`: known y/p → exact log loss, Brier, accuracy, bin counts and observed rates.
8. `test_train_and_validate_end_to_end_fixture`: 12 heroes, 60 synthetic games across 12 series, some with dates; writes `model.json` and `model_metrics.json`; metrics contain all baseline keys and chronological block; artifact arrays finite; model temperature > 0; swap symmetry holds for a sample team pair via `predict_logit`.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_model -v`

- [ ] **Step 3: Implement `pipeline/train_model.py`**

Exact feature contract (must match JS):
- Hero block: for each hero index, `+1` if in A, `-1` if in B, else 0.
- Other raw block in `OTHER_FEATURES` order: `meta = Σ_A hero_prior − Σ_B hero_prior`; `ally_synergy = pair_sum(A, allyMatrix) − pair_sum(B, allyMatrix)` where `pair_sum` sums `matrix[i][j]` over unordered pairs within the team; `counter_edge = Σ_{a∈A} Σ_{b∈B} counterMatrix[a][b]`; six role blocks = role counts A minus role counts B (a hero with several roles counts once per role).
- `z = wHero·hero_diff + Σ_k wOther[k] * other_raw[k] / scales[k]`; `p = sigmoid(z / temperature)`.
- Objective: mean logistic loss `mean(logaddexp(0,z) − y*z) + 0.5*l2_hero*Σ(wHero − gamma*hero_prior)² + 0.5*l2_other*ΣwOther²`, optimised with `scipy.optimize.minimize(..., jac=True, method="L-BFGS-B")`; analytic gradient required.
- CV: grid over `GAMMA_GRID × L2_HERO_GRID × L2_OTHER_GRID`; for each combination accumulate OOF logits over 5 grouped folds; choose min OOF log loss. Fit temperature on best OOF logits. Calibrated OOF metrics + calibration bins become primary metrics.
- Baselines on identical folds, each calibrated by a temperature fitted on its own OOF logits:
  - `constant50`: p=0.5 everywhere (T unused, metrics raw).
  - `metaOnly`: single scalar weight on raw `meta + ally_synergy + counter_edge` (minimise logistic loss via scalar optimisation, no intercept), then temperature.
  - `heroOnly`: hero indicators only, L2 logistic (`l2_hero=3.0`, `gamma=0.0`), then temperature.
- Chronological check: sort series by `(date or "", series_id)`; hold out the last `max(1, round(0.2 * n_series))` series; fit selected params on earlier series; apply CV temperature; report `{nTrain, nTest, logLoss, brier, accuracy}`.
- Final artifact `model.json`: `{heroIds, heroPrior, heroWeights, allyMatrix, counterMatrix, otherNames, otherScales, otherWeights, temperature, training:{nGames, nSeries, seed, folds, gamma, l2Hero, l2Other}}`. `model_metrics.json`: `{nGames, nSeries, cv:{logLoss,brier,accuracy,n}, baselines:{constant50:{...}, metaOnly:{...}, heroOnly:{...}}, chronological:{...}, calibration:[...], selected:{gamma,l2Hero,l2Other}, temperature, heroCoverage:{heroesWithAnyPick, totalHeroes}}`. JSON floats finite, rounded to 8 decimals where practical.
- Invalid/empty dataset raises a clear `ValueError` (no silent zero model).

- [ ] **Step 4: Run tests until green**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_model -v`

- [ ] **Step 5: Commit**

```bash
git add pipeline/train_model.py pipeline/tests/test_model.py
git commit -m "feat: train symmetric draft model with grouped validation"
```

---

### Task 6: Bundle export, orchestrating refresh, and first real data run

**Files:**
- Create: `pipeline/export_app.py`, `pipeline/refresh.py`, `pipeline/tests/test_export_refresh.py`
- Modify: `package.json` only if `.venv\\Scripts\\python` must be adjusted after testing `npm run refresh`

**Interfaces:**
- Consumes: `RoneClient`, `build_dataset.build_all`, `train_model.train_and_validate`.
- Produces:
  - `build_bundle(processed_dir) -> dict` in `export_app.py` with exact bundle schema:
    `{meta:{generatedAt, snapshotDate, source, attribution, rank, heroCount, proGameCount, proSeriesCount, leagues, winnerSources}, lanes:[...tie order], laneLabels:{...}, roles:[...], heroes:[...], model:{heroIds, heroPrior, heroWeights, allyMatrix, counterMatrix, otherNames, otherScales, otherWeights, temperature, training, metrics}, builds:{...}}`, where `model.metrics` is the parsed contents of `model_metrics.json` (the web app reads `bundle.model.metrics`).
  - `export_bundle(bundle, target_dir=WEB_DATA) -> Path` (atomic replace; leaves old dir intact on failure).
  - `fetch_all(raw_dir=DATA_RAW, client=None, force=False) -> dict` in `refresh.py`: fetches globals, per-hero data, and pro data with these raw cache names:
    - globals: `heroes`, `positions`, `rank_mythic`, `equipment`, `spells`, `emblems`
    - per hero id `{id:03d}`: `hero_{id}_teammates`, `hero_{id}_counters`, optional `hero_{id}_lane`, `hero_{id}_{lane}_timeline`, `hero_{id}_{lane}_builds`
    - pro: `esports_{league}_schedule`, `esports_{league}_playoffs`, `esports_{league}_match_{slug}` where `slug = re.sub(r"[^A-Za-z0-9]+", "_", match_id).strip("_")`
  - `run_refresh(*, skip_fetch=False, skip_train=False, allow_stale=False, force=False, fetch_fn=None, build_fn=None, train_fn=None, export_fn=None) -> int`; CLI flags `--no-fetch`, `--no-train`, `--allow-stale`, `--force`.
  - npm `refresh`/`train` scripts call `.venv\\Scripts\\python -m pipeline.refresh` / `.venv\\Scripts\\python -m pipeline.train_model` (written in Task 1).

- [ ] **Step 1: Write failing tests (`test_export_refresh.py`)**

1. `test_build_bundle_schema`: fixture processed files → bundle has all top-level keys, hero count matches, `bundle.model.otherNames` equals `OTHER_FEATURES`, `bundle.model.metrics` equals the fixture metrics, `lanes` equals tie order, `builds` preserved, attribution string present.
2. `test_export_bundle_atomic_success_and_failure`: pre-existing target with sentinel file; successful export replaces it; when serialising/writing fails midway (inject bad object or monkeypatch `os.replace`/writer), old sentinel remains and no temp dir remains.
3. `test_run_refresh_calls_stages_in_order_and_exports_once`: injected stage fakes record call order `[fetch, build, train, export]`, return code 0, export receives bundle built from processed dir.
4. `test_run_refresh_skips_fetch_and_train_flags`: `skip_fetch`, `skip_train` each suppress their stage.
5. `test_run_refresh_failure_leaves_previous_bundle_and_stale_flag`: train raises; `export_fn` never called, returns 1; with `allow_stale=True` returns 0 and error is printed/reported in result dict/log.
6. `test_fetch_all_endpoint_plan`: fake client records `(path, params, cache_name)` and returns minimal bodies; assert global calls, per-hero calls for each lane, pro schedule/playoffs/detail calls, and KH omitted.

- [ ] **Step 2: Run tests to confirm failure**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_export_refresh -v`

- [ ] **Step 3: Implement `export_app.py` and `refresh.py`**

`fetch_all` endpoint parameters:
- `/heroes?size=300&order=asc`; `/heroes/positions?size=300&order=asc`; `/heroes/rank?days=7&rank=mythic&sort_field=win_rate&sort_order=desc&size=300`; `/academy/equipment?size=300`; `/academy/spells?size=100`; `/academy/emblems?size=100`.
- Per hero: `/academy/heroes/{id}/teammates?rank=mythic&size=300`; `/academy/heroes/{id}/counters?rank=mythic&size=300`; for each lane from positions (fallback `/academy/heroes/{id}/lane?size=1` when no lanes): `/academy/heroes/{id}/win-rate/timeline?lane={lane}&rank=mythic&size=1` and `/academy/heroes/{id}/builds?lane={lane}&rank=mythic&size=3`.
- Pro for `id, ph, my`: `/esports/{league}/schedule`, `/esports/{league}/playoffs`; then `/esports/{league}/matches/{match_id}` for finished matches with non-null id (deduped). If a PH detail fetch fails after retries, let the refresh fail unless cached; do not silently drop the league.
- `fetch_all` returns `{requests, cached, fetched, gamesPlanned}` summary. `run_refresh` runs fetch → `build_all(DATA_RAW, DATA_PROCESSED)` → (`skip_train` ? reuse `processed/model.json` : `train_and_validate`) → `build_bundle` → `export_bundle`; print a concise summary with counts and metric values. On exception: print error, leave existing `web/data` untouched; return 0 if `allow_stale` else 1.

- [ ] **Step 4: Run unit tests until green**

Run: `.venv\Scripts\python -m unittest pipeline.tests.test_export_refresh -v`

- [ ] **Step 5: Run the real refresh and inspect outputs**

Run: `.venv\Scripts\python -m pipeline.refresh`
Expected: exit 0 after the first full fetch (several minutes; cached afterwards). Verify:
- `data/processed/dataset_summary.json`: heroCount == 133 (or current API total), proGameCount several hundred, leagues id/my present (+ ph if inferred games exist), winnerSources counts consistent, unresolvedHeroes `[]` (investigate any unresolved names).
- `data/processed/model_metrics.json`: finite metrics, all baseline keys, `nGames == proGameCount`; test log loss better than 0.693 at least; if model worse than constant 50%, inspect features/temperature and fix before exporting.
- `web/data/draft-data.json` exists with attribution, builds for most hero-lanes, finite model arrays.
- Run `npm test` (Task 1 test only at this point).
Then commit processed data and bundle:
```bash
git add pipeline/export_app.py pipeline/refresh.py pipeline/tests/test_export_refresh.py package.json data/processed web/data
git commit -m "feat: export web bundle and add one-command refresh"
```

---

### Task 7: JS model evaluation, static lane score, neutral completion

**Files:**
- Create: `web/js/model.js`, `web/js/engine.js`, `web/tests/helpers.mjs`, `web/tests/model.test.mjs`, `web/tests/neutral.test.mjs`

**Interfaces:**
- Consumes: bundle schema from Task 6.
- Produces in `web/js/model.js`:
  - `sigmoid(x) -> number`.
  - `evaluateBoard(bundle, teamAIds, teamBIds, { detailed = true } = {}) -> { probability, logit, terms:{hero, meta, ally, counter, composition}, details? }`; `teamAIds`/`teamBIds` are arrays of 5 hero IDs. `terms` sum to `logit` before temperature. `details` = `{heroes:[{heroId, side, weight, contribution}], allyPairs:[{side, a, b, contribution}], counterPairs:[{a, b, contribution}], composition:[{role, diff, contribution}]}` with `side = 1` for A and `-1` for B; contributions sum to each term. Throws `Error` if counts ≠ 5, unknown hero, or duplicate hero within a team or across teams.
- Produces in `web/js/engine.js` (part 1):
  - `staticLaneScore(bundle, heroId, lane) -> number` (`-Infinity` if ineligible; else `heroMetaLogit[idx] + laneFit`, where `laneFit = clamp(laneWinRate - hero.winRate, -0.03, 0.03) * hero.pickRate/(hero.pickRate + 0.02)`; `0` if laneWinRate missing).
  - `neutralComplete(bundle, ourPicks, enemyPicks, bannedIds) -> { ours:{lane:heroId}, theirs:{lane:heroId} }`; `ourPicks`/`enemyPicks` are lane maps with heroId or null; `bannedIds` iterable. Implements the spec's per-side best-nomination greedy rule, conflict tie-break by lexicographically smaller sorted hero-ID list (identical → first side), tie-break score → lower hero ID → lane order. Throws `Error("Cannot complete draft")` if stuck.
  - `valueForUs(bundle, ourPicks, enemyPicks, bannedIds) -> number` via neutral completion and `evaluateBoard` (ours as A, theirs as B); detailed=false.
- `web/tests/helpers.mjs` exports `makeBundle({heroCount=14, seed=7, overrides={}})`: deterministic synthetic bundle with all required fields, 14 heroes with explicit lanes/roles/laneWinRates/stats by default, hand-set model weights/matrices, 1 build per hero lane; tests may override.

- [ ] **Step 1: Write `web/tests/helpers.mjs` and failing model tests**

`helpers.mjs` builds:
```js
model: {
  heroIds, heroPrior, heroWeights, allyMatrix, counterMatrix,
  otherNames: ["meta","ally_synergy","counter_edge","tank","fighter","assassin","mage","marksman","support"],
  otherScales, otherWeights, temperature: 1.3, training: {...}, metrics: {...}
}
```
Tests in `model.test.mjs`:
1. `evaluateBoard` returns finite probability in (0,1); `terms` components sum to `logit` within 1e-9.
2. Swapping teams gives `p(A,B) + p(B,A) === 1` within 1e-12 for several random pairs.
3. Hand-computed 10-hero synthetic board: exact expected logit/terms from small matrices and role counts (construct heroes with known roles; assert each term).
4. `detailed:false` omits `details`; detailed contributions sum to the matching terms.
5. Rejects wrong team size, unknown hero ID, duplicate hero within a team and across teams (throws).
6. Dead-feature behaviour: otherWeights all zero except meta → ally/counter/composition terms are 0.

- [ ] **Step 2: Write failing neutral-completion tests (`neutral.test.mjs`)**

1. `staticLaneScore` equals `heroPrior + clamp(laneWinRate - winRate, ±0.03) * reliability`; missing lane win rate → no laneFit; ineligible lane → `-Infinity`.
2. Empty board: both sides filled to 5; every hero unique; each hero eligible for assigned lane; matches hand-derived expected assignment for the helper's static scores.
3. Ban/pick exclusion: banned and pre-picked heroes never appear in completion.
4. Conflict rule: when both sides' best nominations are the same hero, content-lexicographically-smaller side gets it; when sets are identical, first side gets it.
5. Symmetry: for several partial boards (including empty, one-sided leads, conflicts), completion with sides swapped is the mirror of the original completion, and `valueForUs(A,B) + valueForUs(B,A) === 1` within 1e-12.
6. Tie-break: equal static scores prefer lower hero ID, then lane order `roam, jungle, mid, gold, exp`.
7. Throws `Cannot complete draft` when no available eligible hero exists for an open slot.

- [ ] **Step 3: Run tests and see them fail**

Run: `npm test`
Expected: FAIL (modules missing).

- [ ] **Step 4: Implement `web/js/model.js` and part 1 of `web/js/engine.js`**

Model evaluation: map heroId→index via `model.heroIds`; hero term = Σ weights of A − Σ weights of B; meta = Σ prior A − Σ prior B; ally = pair sums difference; counter = Σ_{a∈A,b∈B} counterMatrix[ia][ib]; composition role counts difference; other total = Σ otherWeights[k] * raw[k] / otherScales[k]; `logit = hero + otherTotal`; `probability = sigmoid(logit / temperature)`. `terms.composition` = all six role contributions combined; `terms` sums to logit. Engine's neutral completion follows the four-step rule from the spec and must not mutate inputs.

- [ ] **Step 5: Run tests until green**

Run: `npm test`
Expected: serve, model, neutral tests PASS.

- [ ] **Step 6: Commit**

```bash
git add web/js/model.js web/js/engine.js web/tests/helpers.mjs web/tests/model.test.mjs web/tests/neutral.test.mjs
git commit -m "feat: add model evaluator and symmetric neutral completion"
```

---

### Task 8: Pick and ban optimizer with bounded enemy-response lookahead

**Files:**
- Modify: `web/js/engine.js`
- Create: `web/tests/optimizer.test.mjs`

**Interfaces:**
- Consumes: Task 7 `evaluateBoard`, `neutralComplete`, `valueForUs`.
- Produces in `web/js/engine.js`:
  - `topEnemyReplies(bundle, state, k = 12) -> [{heroId, lane, quickScore}]`: legal enemy `(hero, open lane)` actions ranked by `1 - valueForUs(state after enemy pick)` descending; ties hero ID asc, lane order; returns at most `k`.
  - `recommendPicks(bundle, state, { k = 12, laneFocus = "all" } = {}) -> { baseline: number, rows: Row[] }` where `state` has `{ourPicks, enemyPicks, ourBans, enemyBans}` and each pick map is lane→heroId|null. `Row = {heroId, lane, probability, preReplyProbability, swingPp, worstReply: {heroId, lane}|null, breakdown: {hero, meta, ally, counter, composition}}`. `probability` is the worst-case (minimum) our win probability over the enemy shortlist replies after neutrally completing the board; when the enemy has no open pick slot it equals the pre-reply neutral-completion value and `worstReply = null`. One row per hero (best lane wins; ties: probability, preReply, lane order). `baseline = valueForUs(state)`; `swingPp = (probability - baseline) * 100`. Sort: probability desc, preReplyProbability desc, hero name asc, lane order. `laneFocus` restricts candidates to that lane; if the focused lane is filled in our picks, return `{baseline, rows: []}`.
  - `recommendBans(bundle, state, { k = 12 } = {}) -> { available: boolean, reason?: string, baseline?: {ourProbability, enemyBestReply, enemyProbability}, rows: BanRow[] }`. Unavailable with reason when `ourBans.length >= 5` or the enemy has no open pick lane. `BanRow = {heroId, banValuePp, ourProbabilityAfter, enemyProbabilityAfter, enemyBestReply:{heroId,lane}|null, breakdown}`. `banValuePp = (enemyBest(no ban) - enemyBest(after banning hero)) * 100`; enemy best = max over top-K enemy picks of enemy win probability after neutral completion; breakdown is from our perspective on the leaf after ban + enemy best reply + neutral completion. Sort: banValuePp desc, ourProbabilityAfter desc, hero name asc. Ban candidates are all available heroes not already picked/banned, regardless of lane fit.
- Both functions are pure (no input mutation) and synchronous.

- [ ] **Step 1: Write failing optimizer tests (`optimizer.test.mjs`)**

Use a synthetic 20–30 hero bundle from `makeBundle` (distinct static scores and weights, K small like 4 where useful):
1. `pick_rows_exclude_unavailable_and_filled_lanes`: with our picks/bans and enemy picks/bans set, no row heroId is picked/banned; no row lane is already filled by us and hero is eligible for its lane.
2. `pick_one_row_per_hero_best_lane`: flex hero eligible for two open lanes appears once, assigned to the lane giving the higher robust value (or earlier lane on tie).
3. `pick_robust_value_is_min_over_enemy_replies`: with K >= number of enemy legal actions, row.probability equals the minimum over all legal enemy replies of `valueForUs(after our pick + reply)` within 1e-12; `worstReply` points to the argmin; `preReplyProbability` equals `valueForUs` after our pick before the reply.
4. `pick_enemy_full_skips_lookahead`: enemyPicks full → `worstReply === null`, probability equals neutral-completion value.
5. `pick_lane_focus_filters_and_handles_filled_lane`: focus `gold` returns only gold-eligible candidates; if our gold is filled, rows `[]`.
6. `pick_swing_uses_current_baseline`: `swingPp === (row.probability - baseline) * 100` within 1e-9; rows sorted by probability descending.
7. `pick_does_not_mutate_state` and deterministic across two calls.
8. `ban_top_candidate_reduces_enemy_best_most`: with K covering all enemy actions, for every row `enemyProbabilityAfter === 1 - ourProbabilityAfter` and `banValuePp` equals recomputed `noBanEnemyBest - enemyBestWithBan`; rows sorted; banned/picked heroes absent; top candidate's enemy probability ≤ baseline.
9. `ban_unavailable_when_our_bans_full_or_enemy_full`: `{available:false, rows:[]}` with non-empty reason in both cases.
10. `ban_enemy_best_reply_consistency`: `row.enemyBestReply` hero is available after adding the ban, and `ourProbabilityAfter` equals `1 - (1 - valueForUs(leaf))` for that reply within shortlist approximation.
11. `optimizer_handles_all_lanes`: empty state with 20+ heroes returns rows covering open lane choices; no duplicate hero rows; every probability finite in [0,1].

- [ ] **Step 2: Run tests and see them fail**

Run: `node --test web/tests/optimizer.test.mjs`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement optimizer helpers in `web/js/engine.js`**

Internal helpers: `bannedSet(state)`, `openLanes(picks)`, `legalPickActions(bundle, picks, blocked, lanes)`, `heroAvailability(bundle, state)`, `leafBreakdown`. Shortlist ranking for the opponent must use the opponent's quick score after neutral completion; the root loop evaluates every legal candidate (no root cap), then dedupes per hero. For `recommendBans`, recompute the enemy shortlist after each added ban. All probability outputs are numbers in [0,1]; UI converts to percent/pp.

- [ ] **Step 4: Run all JS tests until green**

Run: `npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add web/js/engine.js web/tests/optimizer.test.mjs
git commit -m "feat: add pick and ban optimizer with bounded lookahead"
```

---

### Task 9: Draft state, persistence logic, app shell and draft board

**Files:**
- Create: `web/js/state.js`, `web/tests/state.test.mjs`
- Modify: `web/index.html`, `web/styles.css`, `web/js/app.js` (create)

**Interfaces:**
- Consumes: bundle schema, `staticLaneScore`, engine functions.
- Produces (`web/js/state.js`, pure ES module):
  - `createEmptyDraft(bundle) -> state` with `{version:1, ourSide:"blue", ourPicks:{lane:null,...}, enemyPicks:{...}, ourBans:[], enemyBans:[], laneFocus:"all", tab:"pick", selected:null}` (picks maps cover `bundle.lanes`).
  - `addPick(state, bundle, side, heroId, lane = null) -> newState` (`side` `"our"|"enemy"`; auto lane = highest `staticLaneScore` among open eligible lanes, tie lane order; throws `Error` with clear message for unknown/unavailable hero, no eligible open lane, filled lane, ineligible hero for chosen lane); sets `selected = null`.
  - `removePick(state, side, lane) -> newState`; `addBan(state, bundle, side, heroId) -> newState` (throws if unavailable or 5 bans); `removeBan(state, side, heroId) -> newState`.
  - `setLaneFocus`, `setTab`, `setOurSide`, `selectCandidate(state, selected)` helpers returning new state; `resetBoard(state, bundle)` clears picks/bans/selection/history but keeps `ourSide`, `laneFocus`, `tab`.
  - `serializeDraft(state) -> string` (only `{version, ourSide, ourPicks, enemyPicks, ourBans, enemyBans, laneFocus, tab}`); `deserializeDraft(json, bundle) -> state` returns a sanitised valid draft: bad/unparseable JSON → empty draft; unknown hero IDs dropped; picks in invalid lane or hero ineligible for lane dropped; duplicates removed (first valid occurrence wins, picks before bans); bans capped at 5 per side and must not duplicate picks/bans; invalid `ourSide`/`laneFocus`/`tab` reset to defaults.

- [ ] **Step 1: Write failing state tests (`state.test.mjs`)**

1. `createEmptyDraft` has all five lanes null, empty bans, tab pick, focus all.
2. `addPick` auto-assigns the highest-static-score eligible open lane; tie prefers lane order; explicit lane respected; invalid lane/ineligible hero throws.
3. Duplicate/blocked checks: hero already picked or banned on either side throws; adding to filled lane throws; removing pick frees hero and lane without mutating old state.
4. Bans: add/remove, max 5 throws on sixth, already-picked/banned throws.
5. `serialize`/`deserialize` roundtrip; corrupt JSON returns empty draft; unknown heroes, duplicate hero across pick+ban, ineligible lane hero, out-of-range bans, bad enum values are sanitised.
6. Reset keeps preferences (`ourSide`, `laneFocus`, `tab`) and clears board.
7. Every mutation returns a new object (original snapshot unchanged).

- [ ] **Step 2: Run tests to see them fail**

Run: `node --test web/tests/state.test.mjs`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `state.js`**

All functions immutable; validation errors use messages like `"Hero is already picked or banned"`, `"No open eligible lane for this hero"`, `"Your ban slots are full"` (tests assert substrings). `deserializeDraft` never throws for malformed input; it validates against `bundle.heroes` and `bundle.lanes`.

- [ ] **Step 4: Build the HTML/CSS shell and draft-board UI (`index.html`, `styles.css`, `app.js`)**

Required UI structure and copy:
- Header: product title `Draft Room`, meta chip `Mythic · snapshot {YYYY-MM-DD}`, buttons `How it works`, `Undo`, `Reset`.
- Controls: lane focus `<select>` with `All lanes` + five lane labels (`Roam, Jungle, Mid, Gold, Exp`); your-side toggle `Blue | Red` (display only).
- Board: two team panels titled `Your team` and `Enemy team`; each has five pick slots (lane label + hero portrait/name or `+ Add pick`) and a ban row of up to five small slots plus `+ Ban` when under 5. Filled pick has a remove (`×`) button; clicking an empty pick slot opens the hero picker for that lane and side; clicking a filled slot selects that hero/lane for details.
- Hero picker modal: search input (name), optional role filter not required, grid of available heroes with portrait, name, roles/lane badges; disabled/unavailable heroes omitted; `aria-label` on buttons; `Esc` and backdrop close. Opening from a pick slot fixes side and lane; from `+ Ban` chooses the side's ban list and any available hero.
- Data loading: `app.js` fetches `./data/draft-data.json` on start; on failure shows `Could not load draft data. Run the refresh command first.` in the page (no uncaught errors). Restores draft from `localStorage` key `mlbb-draft-assistant:v1` with `deserializeDraft`; saves on each state change inside try/catch. Undo stack of previous states (max 50), reset uses `resetBoard`.
- Portrait rendering: `<img loading="lazy">` with `onerror` replaced by a text-initials fallback; missing image URLs render initials directly.
- Recommendation area placeholder: `<section id="recommendations">` with tabs `Pick for me` and `Ban for me` and a note that it is computing (Task 10 fills rows). The board must re-render after every state change and recompute hook `renderRecommendations()` is called.
- Styling: dark navy/ink theme, accent teal/amber, clear selected/disabled states, system font stack, responsive stacking below 960 px, focus-visible outlines. No external CSS/JS dependencies; portrait/build image URLs come only from the bundle.

- [ ] **Step 5: Run JS tests and manual shell check**

Run: `npm test`. Then `npm run dev`, open `http://127.0.0.1:5173`, and verify the board renders with real bundle data, adding/removing picks and bans works, reload restores the draft, Reset and Undo work, and the console has no errors.

- [ ] **Step 6: Commit**

```bash
git add web/js/state.js web/tests/state.test.mjs web/index.html web/styles.css web/js/app.js
git commit -m "feat: add draft state, persistence and board UI"
```

---

### Task 10: Recommendation rendering, explanations, builds panel, How-it-works

**Files:**
- Create: `web/js/explain.js`, `web/tests/explain.test.mjs`
- Modify: `web/js/app.js`, `web/index.html`, `web/styles.css`

**Interfaces:**
- Consumes: `recommendPicks`, `recommendBans`, bundle builds/heroes/model.metrics, state.
- Produces (`web/js/explain.js`):
  - `formatPercent(p: number) -> string` → one decimal, e.g. `"54.8%"` (values outside [0,1] clamped).
  - `formatPp(x: number) -> string` → signed one decimal + `" pp"`, e.g. `"+1.7 pp"`, `"-0.4 pp"`, `"0.0 pp"` (values with |x| < 0.05 → `"0.0 pp"`).
  - `describeBreakdown(bundle, breakdown, {maxPerSide = 3} = {}) -> {positives: [{label, contribution, text}], negatives: [...]}` using terms `hero → "Hero strength"`, `meta → "Mythic meta prior"`, `ally → "Ally synergy"`, `counter → "Counter matchups"`, `composition → "Team composition"`; only terms with `abs(contribution) >= 0.005`; positives sorted desc by contribution, negatives sorted asc (most negative first), each capped at `maxPerSide`; texts like `"Ally synergy (+0.21)"`.
  - `buildCardFor(bundle, heroId, lane) -> build | null`.
  - `explanationSummary(bundle, breakdown) -> string`: joins top positive and top negative (if any) with `"; "`, e.g. `"Hero strength +0.34; Counter matchups -0.12"`; returns `"Balanced draft"` when no active terms.
- App rendering contract:
  - Every board/tab/focus change recomputes: tab `pick` → `recommendPicks(bundle, state, {k:12, laneFocus: state.laneFocus})`; tab `ban` → `recommendBans(bundle, state, {k:12})`.
  - Pick rows: top 3 as primary cards, remaining as compact rows. Each row shows rank, hero portrait/initials, hero name, lane label, `formatPercent(probability)` as `Model estimate`, swing chip `formatPp(swingPp)`, worst-reply copy `Worst reply: {hero} — edge falls to {formatPercent(probability)}` (or `No enemy picks left` when null), and top reason line from `explain.breakdown`. Clicking a row sets `selected = {heroId, lane, tab:"pick"}`. Empty rows show a clear message (`No open lanes match this focus.` / `Draft is complete.`).
  - Ban rows: baseline line `Enemy's best pick now: {hero} ({formatPercent(enemyProbability)} enemy win estimate)` (or unavailable message); rows show hero, `formatPp(banValuePp)` as denied edge, `Our estimate after ban: {formatPercent(ourProbabilityAfter)}`, `Enemy's best remaining pick: {hero} ({formatPercent(enemyProbabilityAfter)})`, and reason line. Clicking selects `{heroId, tab:"ban", lane:null}`. Unavailable shows `reason`.
  - After recompute, if `state.selected` still matches a visible row keep it, else auto-select first row; when no rows, clear selection. Both tabs recompute synchronously; no loading spinner needed.
  - Hero detail panel: when selected shows hero name, portrait/initials, context lane (`pick`) or `Ban target`, model probability and breakdown bars/positive & negative lists from `describeBreakdown(bundle, row.breakdown)` with a label `Why (worst-case reply board)`; builds card for hero + lane using `buildCardFor`: item icons + names in API order, emblem name + attrs icon/name, battle spell icon/name, rune names, `Published pick rate {formatPercent(pickRate)} · win rate {formatPercent(winRate)}`; if no lane build show `No lane build published for {Hero} in {Lane}.`; visible label copy required by Global Constraints. For a ban selection with no lane, show the build for the hero's highest-static-score eligible lane if available.
  - How-it-works modal (role `dialog`, close button, Esc/backdrop): snapshot date and generated timestamp, attribution lines, hero/pro game/series/league counts and winner sources, validation table of CV vs `constant50`/`metaOnly`/`heroOnly`/chronological (log loss, Brier, accuracy), calibration bins table, selected hyperparameters (gamma, L2 hero, L2 other, temperature), and the limitations text: pro games not ranked play, no pick order/bans in training, neutral completion heuristic, one-step enemy lookahead, builds are published reference data, probabilities are model estimates not guarantees.
  - Footer: exact attribution strings + snapshot date.
- UI copy must not claim the probability is a real win rate; use `Model estimate` in row labels and how-it-works text.

- [ ] **Step 1: Write failing `explain.test.mjs`**

Tests for `formatPercent`, `formatPp` edge cases, `describeBreakdown` ordering/filtering/caps/empty, `explanationSummary` with balanced input and dead terms (zero contributions), and `buildCardFor` returning nested build or null.

- [ ] **Step 2: Run test and see it fail**

Run: `node --test web/tests/explain.test.mjs`

- [ ] **Step 3: Implement `explain.js` and the rendering in `app.js`/HTML/CSS**

Keep engine calls guarded with try/catch so an unexpected engine error shows a friendly inline message instead of a blank page. Use DOM APIs/textContent for hero names and build strings (no raw HTML injection from API text; rune/spell descriptions are not displayed). Add accessible labels and keyboard-focusable rows (buttons). Keep builds icons optional with initials/placeholder fallback.

- [ ] **Step 4: Run JS tests and manual feature check**

Run: `npm test`; with `npm run dev` open the app and verify with the real bundle:
- Empty draft shows pick recommendations, model estimates, worst replies, reasons.
- Selecting rows updates the hero detail and build card; build label copy is visible.
- Adding enemy picks updates recommendations and worst replies; adding our bans and switching to `Ban for me` shows ban rows and reasons.
- Filling our five bans or the enemy team shows the unavailable reason.
- Lane focus (e.g., Gold) filters to that lane; filled focus lane shows empty message.
- How-it-works modal opens/closes (button, Esc, backdrop) and shows metrics/attribution; browser console clean.

- [ ] **Step 5: Commit**

```bash
git add web/js/explain.js web/tests/explain.test.mjs web/js/app.js web/index.html web/styles.css
git commit -m "feat: render recommendations, explanations, builds and model notes"
```

---

### Task 11: Benchmark, end-to-end verification, README, final polish

**Files:**
- Create: `scripts/benchmark.mjs`, `README.md`
- Modify: any files needed for issues found (tests first, then fix)
- Test: all existing suites + manual browser smoke

**Interfaces:**
- Consumes: `web/data/draft-data.json`, all modules.
- Produces: benchmark script printing median ms for empty-board pick, mid-draft pick, lane-focused pick, and ban recommendations, plus `npm run benchmark`.

- [ ] **Step 1: Write `scripts/benchmark.mjs`**

Load `web/data/draft-data.json`, build an empty state, a realistic mid-draft state (2 picks + 2 enemy picks + 3 bans each), and a ban state; time each recommendation function for 7 runs, report median and max. Print `PASS`/`WARN` against 300 ms; exit code 1 only if any median > 300 ms. Add any needed state helpers locally (script can build lane maps directly).

- [ ] **Step 2: Run full verification**

Run:
```powershell
.venv\Scripts\python -m unittest discover -s pipeline\tests -v
npm test
npm run benchmark
.venv\Scripts\python -m pipeline.refresh
```
Expected: all Python/JS tests pass, benchmark PASS (median < 300 ms; if not, lower `K` default per spec and update tests if they relied on K), refresh exit 0 using cache and bundle unchanged/valid. If refresh reports new data diffs, re-run training/tests and commit updated bundle.

- [ ] **Step 3: Manual end-to-end browser smoke with real data**

Run `npm run dev`; open the app in the browser tooling available in the session. Verify:
1. Header shows Mythic, snapshot date, How it works, Undo/Reset.
2. Add 5 enemy picks, 2 ally picks, 3 bans each; pick and ban tabs update; recommendations do not include unavailable heroes; explanations and worst replies look sensible and do not overflow on desktop.
3. Select a flex hero recommendation → detail shows breakdown and a build; if a lane lacks a build, the fallback message appears.
4. Reload page → draft restored; corrupt localStorage value (manually via console or test fixture) → app starts with empty draft; Reset and Undo work.
5. How-it-works modal shows real metrics and attribution; footer attribution exact; no console errors or failed local requests. Remote portrait failures degrade to initials (test by blocking one image URL in devtools if available).
6. Screenshot or record observations briefly in final summary; fix any issues with failing tests first.

- [ ] **Step 4: Write `README.md`**

Include: what it is; quick start (Node 24, Python 3.14 via `py`, `py -m venv .venv`, `.venv\Scripts\python -m pip install -r pipeline\requirements.txt`, `.venv\Scripts\python -m pipeline.refresh`, `npm run dev`, `npm test`, `npm run benchmark`); what each command does; data sources table and attribution/non-commercial note; how the model works (features, symmetry, CV, calibration) with actual snapshot metrics from `model_metrics.json`; how picks/bans/neutral completion work and their limits; builds are reference data; project layout; troubleshooting (upstream 429 → rerun; `--allow-stale`; no data bundle → run refresh; Windows `py` vs `.venv`). Ensure `package.json` refresh script uses the reliable `.venv` Python path on Windows (or document clearly if `py` works in the user's environment — test the actual `npm run refresh` command once). Use exact attribution strings.

- [ ] **Step 5: Final commit and clean tree check**

Run:
```powershell
git status --short
git add -A
git commit -m "docs: add README, benchmark and final verification notes"
git status --short
```
Expected: working tree clean; `data/raw/` and `.venv/` not tracked; `web/data/draft-data.json` and processed data present.

---

## Self-Review Notes (for the implementer)

- Spec coverage: every section maps to tasks — data sources/refresh (2–6), model/validation (5), optimizer/neutral completion (7–8), UI/builds/how-it-works (9–10), tests/acceptance/README (11).
- If the real bundle has fewer than 50 pro games or training fails cross-validation, stop and report rather than lowering quality gates or fabricating data; prefer rechecking raw fetch/parse counts.
- If pro hero names do not resolve, inspect `unresolvedHeroes` in `dataset_summary.json` and add aliases in `normalize_name`/build mapping (tests first); do not silently drop many games.
- Do not add extra product scope (accounts, OCR, item optimiser, pick-order enforcement) while implementing.
