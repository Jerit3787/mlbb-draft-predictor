# Pro Model v4 & Pro Draft Intelligence — Design Spec

Date: 2026-12-16
Status: Draft (awaiting approval)
Scope: Phase 5B (Approach 2 from data brainstorm)

## 1. Intent & Why

The repository now holds **29,160 deduplicated pro games** across all Liquipedia S-tier (53/53) and A-tier (306/306) pages plus MPL ID S18 lane-level tables (`data/external/mpl_id_s18/mpl-drafts.csv`, CC BY 4.0). Currently, Draft Room's `Pro · MPL` lens trains on **4,336 Tier-1 games** (2024–2026) and surfaces only basic per-hero pick/ban/win rates from the 1,607-game MPL S16–S18 CSV.

Empirical recon on the **exact same 879-game Tier-1 chronological holdout** (cutoff `2026-06-10`, zero date leakage) showed three clear findings:

1. **Adding 2024–2026 S + A tier Liquipedia games (11,296 unique games) with recency decay beats Tier-1-only on every metric:**
   - **Same 879-game Tier-1 holdout (`cutoff = 2026-06-10`):** Baseline Tier-1-only (`3,455` train games, 127 heroes) scored Draft-only LL `0.6902` (`54.3%`) and Elo+Draft LL `0.6436` (`63.1%`). Adding 2024–2026 S+A (`9,077` train games, **132/133 heroes seen**) improved Draft-only LL to **`0.6875`** (`−0.0027`, or `0.6872` / `56.1%` at `hl=180`) and Elo+Draft LL to **`0.6366`** (`−0.0070`, `63.6%`).
   - **Full 4,746-game Tier-1 S-tier corpus (`cutoff = 2026-05-24`, `986` Tier-1 holdout games):** Baseline Tier-1-only (`3,735` train games) scored Elo+Draft LL `0.6439`, Draft-only LL `0.6931` (`52.5%`). Adding 2024–2026 S+A (`8,835` train games, `hl=365`, `aw=1.0`, Tier-1 OOF calibration) improved Elo+Draft LL to **`0.6407`** (`−0.0032`) and Draft-only LL to **`0.6895`** (`−0.0036`, `54.0%`, `+1.5 pp`).
   - **B/C-tier games hurt Elo+Draft** (`0.6407` vs `0.6366–0.6379` on the 879-game split) and **pre-2024 historical games hurt Draft-only** (`0.6892` CV / `0.6911` holdout in `model_historical_experiment.json`), so keeping B/C-tier and pre-2024 eras **out** of `Pro · MPL` training is empirically justified.
   - With ~11,300 games, the `full` model variant (hero + synergy + counter + composition) beats `hero_only` cleanly across every grid point.
2. **2025–2026 S+A games (`7,851` games, 132/133 heroes) provide strong Pro Duo & Pro Counter signal:**
   - **1,942 ally pairs** and **2,348 opponent pairs** have `≥ 20` pro games together/against each other (e.g., Fanny vs Badang `32.2%`, `n=90`; Harith vs Beatrix `37.1%`, `n=70`; Zhuxin vs Rafaela `31.2%`, `n=64`; Fanny + Grock `58.8%`, `n=34`).
3. **MPL ID S18 `pick_slot` is lane/role order, NOT chronological pick order:**
   - Recon verified `slot 1 = Exp`, `slot 2 = Jungle`, `slot 3 = Mid`, `slot 4 = Roam`, `slot 5 = Gold` across all 215 games (`2,150` picks, 64 heroes with `≥ 5` games). Rather than mislabeling it as pick order, it gives honest **Pro Lane Splits** revealing real pro flex picks (e.g., Paquito: `Jungle 62% · Gold 38%`; Cici: `Gold`; Gloo: `Roam`).

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Expand `Pro · MPL` training to the deduplicated **2024–2026 S + A tier** corpus (`~11,300` games) loaded from committed `data/external/liquipedia_*` CSVs (`--no-fetch` & CI clean), with zero changes to the JS `H + 7` evaluator contract or 9-decimal Python↔JS parity.
- Preserve an honest **Tier-1 chronological holdout benchmark** in `model_metrics.json` (and `How it works`) alongside overall CV so the model upgrade is auditable.
- Export empirical-Bayes shrunk **Pro Duos & Pro Counters** (top 3 teammates + top 3 toughest opponents per hero from 2025–2026 S+A games, `n ≥ 20`) and **MPL ID S18 Pro Lane Splits** (`n ≥ 5`, CC BY 4.0) onto each hero in `web/data/draft-data.json`.
- Display **Pro Draft Intel** in **Hero detail** (pro duos, pro counters, and MPL ID S18 lane splits when present) and surface **live board matches** (highlighting when an ally or enemy currently on the draft board appears in the selected hero's pro duos or pro counters!).
- Keep `Ranked` lens, `rankTier`, `Pro · MPL` engine latency (`< 300 ms`), and existing v1–v5 state/share/results completely backward compatible.

### Non-Goals
- Do **not** include B/C-tier or pre-2024 historical games in `Pro · MPL` training (recon showed they dilute accuracy/log-loss).
- Do **not** ingest AGPL-3.0 `mpl_my` data into the shipped app bundle.
- Do **not** change the `Ranked` lens weights or add Pro duo/counter lookup tables into the model logit (Pro Draft Intel is descriptive evidence in Hero detail / Strategy, never a hidden probability adjustment).
- Do **not** invent chronological pick-order stats from `mpl-drafts.csv` (its `pick_slot` is lane role order).

### Anti-Goals
- Breaking exact antisymmetry (`p(A, B) + p(B, A) = 1.0`), 9-decimal Python↔JS parity (`test_parity.py`), or existing `Ranked` / `rankTier` outputs.
- Bloating `web/data/draft-data.json` (total Pro Draft Intel addition must stay `< 45 KB`).
- Shipping a Pro training recipe that scores worse than current `Pro · MPL` on Tier-1 chronological holdout (`0.6437` Elo+Draft / `0.6904` Draft-only).
- Dropping or altering required Rone Arena, Liquipedia CC BY-SA 3.0, or MPLAnalisis CC BY 4.0 attributions.

## 3. Approaches Considered

1. **2024–2026 S + A tier Pro training + Pro Duos/Counters + MPL ID S18 Pro Lane Splits (Selected).**
   - Uses only clean-licensed committed CSVs (CC BY-SA 3.0 + CC BY 4.0); proven `−0.0070` LL Elo+Draft and `−0.0027` LL Draft-only holdout win; zero JS model/engine math changes; enriches Hero detail with live-board pro duo/counter callouts and real pro flex-lane splits.
2. **Pro training expansion only (no UI Pro Draft Intel).**
   - Rejected: leaves 7,851 recent pro matchup pairs and 215 MPL ID S18 lane-split games invisible to users during live drafts.
3. **Fit empirical Pro pair/counter matrices inside the logistic model (`H + 9` features) + include B/C-tier & historical 2017–2023 games.**
   - Rejected: breaks the shared `H + 7` Python/JS model contract, risks overfitting sparse pair cells across patch changes, and recon already showed B/C-tier and pre-2024 eras degrade holdout log loss.

## 4. Pipeline & Data Design

### 4.1 Expanded 2024–2026 S + A Tier Pro Corpus (`pipeline/config.py`, `pipeline/liquipedia_scrape.py`, `pipeline/build_dataset.py`)
- Define `PRO_SA_SUPPLEMENT_CSVS` in `pipeline/config.py` listing the committed S-tier and A-tier Liquipedia CSVs:
  - S-tier: `liquipedia_s_tier_2025_2026_games.csv`, `liquipedia_s_tier_remaining_games.csv`
  - A-tier: `liquipedia_a_tier_2025_2026_games.csv`, `liquipedia_a_tier_leagues_games.csv`, `liquipedia_a_tier_older_games.csv`, `liquipedia_a_tier_regional_games.csv`, `liquipedia_a_tier_remaining_games.csv`
- Define `PRO_MIN_DATE = "2024-01-01"` and `PRO_INTEL_MIN_DATE = "2025-01-01"` in `pipeline/config.py`.
- Add `select_pro_sa_supplement(scraped_batches, existing_games, *, min_date=config.PRO_MIN_DATE)` in `pipeline/liquipedia_scrape.py`:
  - Iterates deterministically over `(tier_label, source_name, games)` batches (`"S"` before `"A"`, sorted by `series_id`, `game_number`, `game_id`).
  - Drops games with `date < min_date`, missing/invalid dates, duplicate `(series_id, lineups)` copy-paste wiki rows, or duplicate canonical `_draft_fingerprint` already seen in `existing_games` or an earlier batch.
  - Tags every game with:
    - `"tier"`: `"S"` (for `liquipedia_mpl_drafts.csv` and S-tier batches) or `"A"` (for A-tier batches) — used for `aTierWeight` and corpus counts (`sTierGames`, `aTierGames`).
    - `"isTier1"`: `True` for `liquipedia_mpl_drafts.csv` and for S-tier batches where `pro_league_season(tournament)` is not `None` (MPL / MSC / M-Series — matching v3's exact Tier-1 scope), and `False` for other S-tier events (MWI, Games of the Future, regional qualifiers) and all A-tier events.
    - `"league"` / `"season"`: parsed via `pro_league_season(tournament)` when matched; otherwise coarse bucket `"Other S-Tier"` (for S-tier batches) or `"A-Tier"` (for A-tier batches) with `season = int(date[:4])`. Using coarse buckets keeps `proData.leagues` compact (~10 keys instead of ~100 raw tournament names) so `draft-data.json` and `How it works` stay concise.
  - Note: keeps existing `select_pro_supplement` intact so existing tests keep passing without breakage.
- In `pipeline/build_dataset.py`:
  - `build_all` accepts optional `sa_supplement_csvs: list[tuple[str, str | Path]] | None = None` (defaulting to existing committed `PRO_SA_SUPPLEMENT_CSVS` only when `external_csv is None` and `supplement_csv is None`, so isolated custom-CSV unit tests stay self-contained!).
  - When `supplement_csv` is explicitly passed, preserves legacy single-supplement behavior for existing tests.
  - Hero `pro` stats (`picks`, `wins`, `winRate`, `pickRate`, `bans`, `banRate`, `presence`) continue to reflect the current-season MPL S16–S18 CSV (1,607 games) so `Meta & pool` stays focused on the latest MPL cycle, while `proData` records full corpus breakdown (`csvGames`, `sTierGames`, `aTierGames`, `tier1Games`, `games`, `series`, `dateRange`).

### 4.2 Pro Model v4 Training & Validation (`pipeline/train_model.py`)
- Keep the exact `H + 7` feature contract and `train_and_validate` outputs (`model.json` & `model_metrics.json`), with three targeted improvements:
  1. **Tier-weight tuning in CV grid:** extend `train_model.py` grid to test `aTierWeight ∈ (0.5, 1.0)` (applied to games where `game.get("tier") == "A"`, while `"S"` / untagged games get weight `1.0`), multiplied with existing `compute_recency_weights(dates, half_life)`. When no game has `tier == "A"`, `aTierWeight` defaults to `(1.0,)` so synthetic fixtures pay zero extra CV cost.
  2. **Tier-1-scoped CV scoring & temperature calibration when mixed tiers exist:** when both `isTier1` (`≥ 500` games) and non-Tier-1 games exist, `_tune_variant` scores CV (`primary_loss`, `secondary_loss`, variant selection) and fits OOF temperatures (`temperature`, `eloDraftTemperature`) on the **`isTier1` OOF subset** so `aTierWeight` is genuinely judged on Tier-1 MPL/MSC/M-Series predictive quality rather than A-tier majority size (54% of rows). Record primary Tier-1 OOF metrics in `cv` / `cvEloPlusDraft` (tagged with `evalScope: "tier1"`), plus `cvAll` / `cvAllEloPlusDraft` across all S+A games as secondary diagnostics. When no mixed `isTier1` split applies (synthetic fixtures or Tier-1-only runs), keep existing all-game OOF evaluation unchanged.
  3. **Tier-1 chronological holdout:** when both `isTier1` (`≥ 20` series) and non-Tier-1 games exist, evaluate the chronological holdout on the **latest 20% of `isTier1` series** while training strictly on earlier S + A games (`date < cutoff_date`), keeping holdout metrics strictly apples-to-apples with Tier-1 MPL/MSC/M-Series play (zero date leakage). Record `selected.aTierWeight`, `training.aTierWeight`, `training.tierCounts`, and `chronologicalHoldout.evalScope = "tier1"`.
- Update `config.DATA_SOURCE = "liquipedia-pro-sa-2024-2026"`.

### 4.3 Pro Duos, Pro Counters & MPL ID S18 Lane Splits (`pipeline/pro_intel.py`)
Create a clean, focused module `pipeline/pro_intel.py` with two pure functions:

1. `compute_pro_matchups(pro_games, heroes, *, min_date="2025-01-01", min_games=20, shrink_k=25.0, top_n=3) -> dict`:
   - Filters `pro_games` to `date >= min_date`.
   - Computes per-hero base pro win rate (`heroWins / heroGames`) and every ordered ally pair `(a, b)` and opponent pair `(a, b)` win/game counts.
   - For each hero `a`:
     - **Pro Duos (`duos`):** ally heroes `b` with `n >= min_games` and positive shrunk lift `shrunkLift = (n / (n + shrink_k)) * (pairWr - baseWr) > 0`; sort by `shrunkLift` desc, then `n` desc, then `heroId` asc; keep top `top_n` (3).
     - **Pro Counters (`counters`):** opponent heroes `b` with `n >= min_games` and negative shrunk lift `shrunkLift = (n / (n + shrink_k)) * (pairWr - baseWr) < 0` (meaning `a` loses significantly more often against `b`); sort by `shrunkLift` asc (most negative first), then `n` desc, then `heroId` asc; keep top `top_n` (3).
     - Each entry is compact: `{ "heroId": int, "games": int, "winRate": round(wr, 4), "liftPp": round((pairWr - baseWr) * 100, 1) }`.
   - Returns `{ "summary": { "games", "minDate", "minGames", "shrinkK", "heroesWithDuos", "heroesWithCounters" }, "byHeroId": { hero_id: { "games", "winRate", "duos": [...], "counters": [...] } } }`.

2. `load_pro_lane_splits(drafts_csv_path, heroes, *, min_games=5) -> dict | None`:
   - Reads `data/external/mpl_id_s18/mpl-drafts.csv` (returns `None` cleanly if absent).
   - Maps `pick_slot` deterministically: `1 -> "exp"`, `2 -> "jungle"`, `3 -> "mid"`, `4 -> "roam"`, `5 -> "gold"`.
   - Resolves `hero_name` via `normalize_name` + `HERO_NAME_ALIASES`.
   - Counts per-hero lane appearances; keeps heroes with total games `>= min_games`.
   - For each hero, outputs sorted list of lanes played at least once (descending by games, tie-break canonical lane order): `{ "games": total, "lanes": [{ "lane": "jungle", "games": 60, "share": 0.619 }, ...] }`.
   - Returns `{ "summary": { "source": "MPL Indonesia S18 (id-mpl.com via MPLAnalisis)", "license": "CC BY 4.0", "games": distinct_games, "heroesCovered": count }, "byHeroId": { ... } }`.

### 4.4 Bundle Schema Additions (`web/data/draft-data.json`)
All new fields are optional so legacy bundles work unchanged:
- On `meta.proIntel`:
  ```json
  {
    "matchups": { "games": 7851, "minDate": "2025-01-01", "minGames": 20, "shrinkK": 25 },
    "laneSplits": {
      "source": "MPL Indonesia S18 (id-mpl.com via MPLAnalisis)",
      "license": "CC BY 4.0",
      "games": 215,
      "heroesCovered": 64
    }
  }
  ```
- On each `heroes[i]`:
  - `proMatchups` (optional, omitted if empty): `{ "games": 631, "winRate": 0.4374, "duos": [...], "counters": [...] }`
  - `proLanes` (optional, omitted if `< 5` games): `{ "games": 97, "lanes": [{ "lane": "jungle", "games": 60, "share": 0.619 }, { "lane": "gold", "games": 37, "share": 0.381 }] }`

Estimated bundle size increase: `133 heroes × ~6 compact pair objects` + `64 lane splits` ≈ **~32 KB** (well under the 45 KB cap).

## 5. Web Helpers & UI Design (`web/js/proIntel.js`, `web/js/app.js`, `web/styles.css`)

### 5.1 Pure JS Helper (`web/js/proIntel.js`)
Keep all pro-intel matching logic pure and unit-tested in a new small module `web/js/proIntel.js`:
- `heroProIntel(bundle, hero, draft, { perspective = "ours" } = {})` → returns `null` if hero has neither `proMatchups` nor `proLanes`; otherwise:
  - `perspective`: `"ours"` (default — Pick recommendation, hero in `ourPicks`, or Meta/pool hero), `"enemy"` (Ban recommendation or hero currently in `enemyPicks` / `enemyFlex`), or `"neutral"` (hero in `ourBans` / `enemyBans` and not picked).
  - Perspective sets:
    - `"ours"`: `allySet = ourPicks`, `oppSet = enemyPicks ∪ enemyFlex`.
    - `"enemy"`: `allySet = enemyPicks ∪ enemyFlex`, `oppSet = ourPicks`.
    - `"neutral"`: `allySet = ∅`, `oppSet = ∅` (shows raw pro duos/counters/lanes with zero board highlights/alerts).
  - `duos`: enriched list `{ heroId, name, games, winRate, liftPp, matchedOnBoard: boolean }` (true when `heroId ∈ allySet`).
  - `counters`: enriched list `{ heroId, name, games, winRate, liftPp, matchedOnBoard: boolean }` (true when `heroId ∈ oppSet`).
  - `lanes`: `{ games, lanes: [{ lane, games, share, isFlex: boolean }] }` (where `isFlex` is true when `lanes.length >= 2` and secondary lane share `≥ 0.15`).
  - `boardAlerts`: array of live-board callouts for the selected hero:
    - Under `"ours"`:
      - `{ kind: "duo", tone: "good", label: "Pro duo on team", heroId, name, games, winRate, liftPp }` when `duo.heroId ∈ ourPicks`
      - `{ kind: "counter", tone: "bad", label: "Pro counter on enemy", heroId, name, games, winRate, liftPp }` when `counter.heroId ∈ enemyPicks ∪ enemyFlex`
    - Under `"enemy"`:
      - `{ kind: "enemy_duo", tone: "bad", label: "Pro duo on enemy", heroId, name, games, winRate, liftPp }` when `duo.heroId ∈ enemyPicks ∪ enemyFlex` (warns why banning / contesting breaks their combo)
      - `{ kind: "our_counter", tone: "good", label: "Countered by our team", heroId, name, games, winRate, liftPp }` when `counter.heroId ∈ ourPicks` (shows we already hold a pro counter)
    - Under `"neutral"`: `[]`.

### 5.2 Hero Detail & `How it works` (`web/js/app.js`, `web/styles.css`)
- **Hero detail (`renderDetail`):** classify perspective (`"enemy"` for Ban recommendations or heroes in `enemyPicks`/`enemyFlex`; `"neutral"` for banned heroes not on picks; `"ours"` otherwise) and render a compact **`Pro draft intel`** section (only when `heroProIntel(...)` is non-null, placed cleanly after `timingBlock`):
  - **Live-board callout chips** at the top if `boardAlerts.length > 0` (green chip for `tone: "good"` like `Pro duo on team: Grock (58.8%, 34g)` or `Countered by our team: Badang (32.2%, 90g)`; red warning chip for `tone: "bad"` like `Pro counter on enemy: Badang (32.2%, 90g)` or `Pro duo on enemy: Grock (58.8%, 34g)`).
  - **Best pro duos (2025–2026 S+A):** compact chips `Grock 58.8% (+15.1 pp, 34g)` (highlighted when `matchedOnBoard`).
  - **Toughest pro opponents:** compact chips `vs Badang 32.2% (−11.5 pp, 90g)` (highlighted when `matchedOnBoard`).
  - **MPL ID S18 lanes** (when present): compact line `MPL ID S18 lanes (97g): Jungle 62% · Gold 38%` (with a `Pro flex` badge when `lanes.length >= 2` and secondary share `≥ 15%`).
  - Subtle scope note: `2025–2026 S+A pro sample (n ≥ 20); MPL ID S18 lane splits (CC BY 4.0). Descriptive only — does not alter model estimates.`
- **`How it works`:** update Pro dataset description to report S-tier + A-tier game/series counts, `aTierWeight`, updated Tier-1 CV & chronological holdout metrics, Pro Draft Intel sample rules, and include the MPLAnalisis `CC BY 4.0` attribution line.

## 6. Builder-Check Decisions & Left to Implementation Plan

- **Decision (My call):** Keep `hero.pro` rates in `Meta & pool` scoped to the current-season MPL S16–S18 CSV (1,607 games) so `Meta & pool` reflects the latest MPL cycle rather than averaging 2024–2026 across regional A-tier events, while `Pro · MPL` training uses 2024–2026 S+A (~11,300 games) and `proMatchups` uses 2025–2026 S+A (~7,850 games).
- **Decision (My call — from Builder Check #1):** Track both `"tier"` (`"S"` / `"A"`, for `aTierWeight` and reporting) and `"isTier1"` (`True` only for `liquipedia_mpl_drafts.csv` and S-tier MPL/MSC/M-Series rows) so the chronological holdout stays strictly apples-to-apples with Tier-1 MPL/MSC/M-Series play (excluding MWI / Games of the Future / qualifiers from the holdout test set).
- **Decision (My call — from Builder Check #2):** When mixed tiers exist (`isTier1` ≥ 500 games), score CV hyperparameter selection and fit OOF calibration temperatures on the `isTier1` OOF subset (reporting `cvAll` / `cvAllEloPlusDraft` alongside as secondary diagnostics) so `aTierWeight` is judged on Tier-1 accuracy rather than A-tier majority size.
- **Decision (My call — from Builder Check #3):** Bucket non-MPL/MSC/M-Series `league` values into `"Other S-Tier"` / `"A-Tier"` (with integer year `season`) instead of ~100 raw tournament names, keeping `proData.leagues`, `draft-data.json`, and `How it works` compact.
- **Decision (My call — from Builder Check #4):** Give `heroProIntel` an explicit `perspective: "ours" | "enemy" | "neutral"` option so Ban recommendations and enemy board picks flip perspective (`Pro duo on enemy`, `Countered by our team`), banned heroes show neutral stats with no board alerts, and our picks keep ally/enemy orientation.
- **Decision (My call):** Put pure matching/enrichment logic in a dedicated small `web/js/proIntel.js` module with full `node:test` coverage (`web/tests/proIntel.test.mjs`) rather than burying logic inline inside `app.js`.
- **Left to the plan:** Exact TDD test fixtures, CSS tokens, and task commit breakdown.

## 7. Verification Plan

1. **Python unit tests:** `select_pro_sa_supplement` (dedup, date floor, S-before-A precedence, `tier` vs `isTier1`, coarse `league` buckets, copy-paste series filter), `compute_pro_matchups` (shrunk lift ordering, `min_games` floor, exact top-3 cap), `load_pro_lane_splits` (slot 1–5 → `exp/jungle/mid/roam/gold`, alias normalization, `min_games` floor, missing file → `None`), `train_model.py` (`aTierWeight` grid, `isTier1`-scoped OOF scoring/calibration, `isTier1` chrono holdout without date leakage), `export_app.py` (`meta.proIntel`), and 5-tier + `pro` `test_parity.py` (`places=9`).
2. **JS unit tests:** `web/tests/proIntel.test.mjs` (enrichment, `"ours"` / `"enemy"` / `"neutral"` perspectives including `enemyFlex`, `isFlex` threshold, legacy bundle `null` fallback) + full `npm test`.
3. **Real bundle rebuild & empirical gate:** `npm run refresh -- --no-fetch`, confirm updated `Pro · MPL` Tier-1 chronological holdout beats v3's `0.6437` Elo+Draft / `0.6904` Draft-only (and beats Tier-1-only training on the exact same holdout split), confirm `web/data/draft-data.json` increase `< 45 KB`, and verify `npm run benchmark` medians `< 300 ms`.
