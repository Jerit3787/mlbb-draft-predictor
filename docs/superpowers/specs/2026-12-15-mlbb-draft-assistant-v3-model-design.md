# MLBB Draft Assistant v3 — Phase 1: Model v3 Design

Date: 2026-12-15
Status: Draft for partner approval
Builds on: `docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-v2-design.md` (v2, merged to `main`)
Roadmap position: Phase 1 of 4 (`1: Model v3` → `2: Engine` → `3: Strategy & Builds` → `4: Live-Draft UX`)

---

## 1. Intent and why

In v2, the exported draft model silently collapsed into a single-hero linear model (`modelKind = "hero_only"`, `gamma = 0.0`, all nine `otherWeights = 0.0`). As a result:

1. Recommendations in `Pick for me` and `Ban for me` ignore `allyMatrix`, `counterMatrix`, Mythic meta prior, and team composition completely — every pick/ban breakdown only has `Hero strength`.
2. Sixteen heroes that never appeared in MPL S16–S18 (such as Diggie, Floryn, Johnson, Karina, Julian, Aamon, Layla, Chang'e) receive a flat `0.0` hero weight instead of falling back to their Mythic ladder strength.
3. `META_PICK_SHRINK = 0.02` in `pipeline/config.py` and `web/js/engine.js` was calibrated as if Rone's `main_hero_appearance_rate` were per-game (~0.08 average), when in reality `sum(pickRate) == 1.0000` (per-pick-slot, median `0.0058`). That 10× mismatch shrinks a median hero's reliability to `0.22` and crushes iconic niche counters like Diggie vs Atlas (`+4.48%` raw Mythic win-rate delta) down to `+0.53%`.
4. Pro MPL match outcomes are heavily confounded by team skill (win rates across the 40 teams span 27.9% to 86.7%; pre-series Team Elo alone achieves 61.5% accuracy / `0.6581` log-loss), drowning out draft synergy and counter signal during training.

Empirical study on the 1,607 MPL games and the 133-hero Mythic dataset confirmed two facts:
- Controlling for pre-series Team Elo + 180-day recency weighting + non-linear composition features improves MPL chronological holdout (`0.6882 → 0.6874` draft-only; `0.6542` / `63.9%` with Elo) and stops `full` from losing to `hero_only` on recent data.
- Even after Elo de-confounding, 16 months of 5-stack MPL tournament play still diverges from today's 7-day Mythic ranked ladder. A single model trained strictly on MPL outcomes will always under-react to current-patch Mythic synergies and counters.

Therefore, Phase 1 upgrades the modeling layer to a **Dual-Lens Model (`Ranked Mythic` + `Pro MPL`)** alongside the `META_PICK_SHRINK` fix and de-confounded Pro training, keeping full mathematical antisymmetry, Python/JS evaluation parity, and transparent validation reporting.

---

## 2. Approaches considered

1. **Approach 1 — Dual Lens: Ranked Mythic (default) + De-confounded Pro MPL (Chosen)**
   - Ships two explicit, antisymmetric lenses using the same 10-hero board evaluator contract, switchable via a `Model lens` control (`Ranked` / `Pro`) in the draft controls bar.
   - **Ranked Mythic lens (default):** Empirical-Bayes current-patch Mythic model combining properly shrunk (`META_PICK_SHRINK = 0.002`) hero prior + `allyMatrix` (logit-scaled) + `counterMatrix` (logit-scaled) + non-linear composition guardrails (concave frontline, capped hard CC). Clearly labeled as a current-patch Mythic empirical model rather than pro-CV calibrated.
   - **Pro MPL lens:** Elo-deconfounded, recency-weighted MPL logistic model with non-linear composition features (`frontline`, `hard_cc`, `early_wr`, `late_wr`) and Mythic-prior fallback for the 16 MPL-unseen heroes. Honestly validated on 5-fold grouped-series CV and 20% chronological holdout (reporting both `Elo + Draft` and `Draft-only`).
   - *Tradeoff:* Two lenses to explain cleanly in the UI, but ranked users get immediate, genuine counter/synergy recommendations while pro statistical honesty remains intact.

2. **Approach 2 — Single Blended Model (Rejected)**
   - One model forcing minimum Mythic synergy/counter floors onto the MPL-trained model.
   - *Tradeoff:* Simpler UI, but compromises both worlds — degrades MPL CV honesty while still softening ranked Mythic counter reactions.

3. **Approach 3 — Strictly Pro-Validated Model Only (Rejected)**
   - Only include features that strictly improve grouped MPL CV.
   - *Tradeoff:* Purest pro validation, but leaves ranked Mythic drafts under-responsive to current-patch Mythic counters/synergies whenever pro and ranked metas diverge.

The partner asked us to study and pick the best approach; **Approach 1** won on empirical evidence because it directly solves the ranked synergy/counter gap without compromising pro validation rigor.

---

## 3. Goals

1. **Fix Mythic shrinkage calibration (`META_PICK_SHRINK`):** Update `META_PICK_SHRINK` from `0.02` to `0.002` across both Python (`pipeline/config.py`) and JS (`web/js/engine.js`) so per-slot pick rates (`sum == 1.0`, median `0.0058`) retain realistic reliability for hero priors, `allyMatrix`, `counterMatrix`, and static lane scores.
2. **Elo-deconfounded, recency-weighted Pro MPL model:**
   - Compute chronological, strictly pre-series Team Elo (`K = 32`, starting `1500`, frozen per `series_id` so games within a series never leak into each other).
   - Apply exponential recency weighting (`half_life` tuned/evaluated alongside uniform, e.g., `None`, `365`, `180` days relative to the latest training-fold date).
   - Fit draft features as a residual on top of an unregularized per-fold Team Elo offset (`offset = w_elo * elo_diff`); evaluate with `elo_diff = 0` at inference time for equal-skill ranked drafts.
   - Replace the 6 linear role-count features with **4 non-linear composition features** (`frontline`, `hard_cc`, `early_wr`, `late_wr`) alongside (`meta`, `ally_synergy`, `counter_edge`) — 7 total `other` features, all antisymmetric by construction.
   - Apply an explicit **unseen-hero fallback** for heroes with 0 pro picks (16 heroes in the current dataset) so they receive a scaled Mythic prior instead of `0.0`.
3. **Ranked Mythic Lens (default for ranked drafting):**
   - Purely antisymmetric empirical-Bayes model evaluated through the exact same `evaluateBoard` contract as Pro MPL, with zero training-data leakage and explicit, documented component weights producing a calibrated probability spread (~37%–62% across realistic 5v5 boards).
   - Every pick and ban recommendation genuinely reacts to ally synergy, enemy counters, hero strength, and frontline/CC balance.
4. **Lens switcher UI & honest reporting:**
   - Add `modelLens` (`"ranked" | "pro"`, default `"ranked"`) to draft state (persisted, not in Undo board snapshots).
   - Add a `Model lens: Ranked / Pro` segmented toggle in the controls bar and show the active lens clearly in the prediction bar, recommendation subheader, and `How it works` modal.
   - Update `How it works` to display both the Pro MPL validation table (including `Team Elo only`, `Elo + Draft`, `Draft-only`, baselines, and chronological holdout) and the Ranked Mythic lens formula/coverage/spread transparency section.
5. **Preserve all existing engineering invariants:**
   - Exact antisymmetry: `p(A beats B) + p(B beats A) = 1.0` for both lenses.
   - Exact Python/JS numerical parity (verified by `pipeline/tests/test_parity.py`) for both lenses.
   - No new runtime dependencies, no build step, 300 ms median benchmark budget preserved.
   - Backwards compatibility with v1/v2 saved drafts in `localStorage` and synthetic test bundles without `model.lenses`.

---

## 4. Non-goals (deferred to Phases 2–4)

- No changes to the engine lookahead shortlist algorithm, typed-array optimization, flex/unassigned picks, or guided draft order (Phase 2).
- No damage-type parsing, counter-item advisor, or multi-build switching (Phase 3).
- No keyboard command palette, fuzzy nicknames, outcome logger, or shareable URLs (Phase 4).
- No new network fetches or new Rone API rank endpoints in Phase 1; Phase 1 uses the existing cached Rone data + committed Liquipedia CSV (`npm run refresh -- --no-fetch` must fully rebuild and validate Phase 1).
- No Blue/Red side intercept in either lens; both lenses remain side-symmetric.

---

## 5. Technical specification

### 5.1 Shrinkage constant fix

- `pipeline/config.py`: `META_PICK_SHRINK = 0.002` (was `0.02`).
- `web/js/engine.js`: `export const META_PICK_SHRINK = 0.002;` (was `0.02`).
- Reliability formula stays `pickRate / (pickRate + META_PICK_SHRINK)` (0 when `pickRate <= 0`).
- Rebuilding `data/processed/meta.json` with `--no-fetch` automatically regenerates `allyMatrix` and `counterMatrix` with the corrected per-slot reliability.

### 5.2 Shared antisymmetric feature contract (v3)

Every completed 10-hero draft `(A, B)` has `H` hero indicators (`+1` on A, `-1` on B) plus `7` `OTHER_FEATURES` (replacing v2's 9 features):

| Index | Key | Definition (antisymmetric under `A ↔ B`) |
| --- | --- | --- |
| 0 | `meta` | `Σ_{i∈A} heroPrior[i] − Σ_{j∈B} heroPrior[j]` |
| 1 | `ally_synergy` | `Σ_{i<k∈A} allyMatrix[i,k] − Σ_{j<m∈B} allyMatrix[j,m]` |
| 2 | `counter_edge` | `Σ_{i∈A, j∈B} counterMatrix[i,j]` (using canonical mixed-pair loop) |
| 3 | `frontline` | `min(count_A(tank or fighter), 2) − min(count_B(tank or fighter), 2)` |
| 4 | `hard_cc` | `ln(1 + Σ_{i∈A} hardCcSkills[i]) − ln(1 + Σ_{j∈B} hardCcSkills[j])` |
| 5 | `early_wr` | `Σ_{i∈A} heroEarlyWr[i] − Σ_{j∈B} heroEarlyWr[j]` |
| 6 | `late_wr` | `Σ_{i∈A} heroLateWr[i] − Σ_{j∈B} heroLateWr[j]` |

Per-hero derived vectors exported on `model` (aligned to `heroIds`) so `web/js/model.js` needs zero curve-averaging inside the hot loop and guarantees exact Python/JS parity:
- `heroFrontline`: `0 | 1` (`1` if hero has role `"tank"` or `"fighter"`).
- `heroHardCc`: non-negative integer `hero.traits.hardCcSkills` (default `0`).
- `heroEarlyWr`: mean of `winRate` across `laneCurves` buckets with `max != null && max <= 14`, averaged equally across all eligible lanes that have early buckets (fallback `0.5` if none).
- `heroLateWr`: mean of `winRate` across `laneCurves` buckets with `min >= 18`, averaged equally across all eligible lanes that have late buckets (fallback `0.5` if none).

### 5.3 Pro MPL lens training (`pipeline/train_model.py`)

1. **Pre-series Team Elo (`compute_pre_series_elo`):**
   - Group games by `series_id`, order series deterministically by `(earliest_game_date, first_row_index, series_id)`.
   - Maintain team ratings (lowercased `blue_team` / `red_team`, default `1500.0`).
   - For all games inside a series, record `elo_diff = (elo[blue] - elo[red]) / 400.0` using the **frozen ratings prior to the series** (zero within-series leakage).
   - After recording all games in the series, update ratings sequentially over the series games with standard Elo (`K = 32.0`, `expected = 1 / (1 + 10 ** ((r_red - r_blue) / 400))`).
   - Note: Chronological Elo is computed strictly from past games prior to each series; it uses no future game outcomes. (In grouped 5-fold CV, pre-series Elo is a historical team-rating feature computed prior to each match, matching how Elo covariates are constructed in real-time sports modeling; chronological 80/20 holdout additionally verifies strict temporal separation.)

2. **Sample recency weights:**
   - For a given `half_life_days` (`None`, `365.0`, or `180.0`): compute `days_ago = max(0, (ref_date - game_date).days)` where `ref_date` is the latest date in the training set. `w_i = 1.0` if `half_life_days is None` or date missing, else `2 ** (-days_ago / half_life_days)`. Normalize weights to sum to `1.0` inside the loss function.

3. **De-confounded residual fit (`fit_model`):**
   - On each training fold, first fit unregularized scalar `w_elo = _fit_single_scalar(elo_diff[train], y[train])` (unweighted, keeping Elo calibration clean).
   - Set fixed offset `offset_train = w_elo * elo_diff[train]`.
   - Optimize draft weights `(w_hero, w_other)` with L-BFGS-B minimizing sample-weighted logistic loss of `z = offset_train + X_hero @ w_hero + X_other_scaled @ w_other` plus `0.5 * l2_hero * ||w_hero - gamma * prior||^2 + 0.5 * l2_other * ||w_other||^2`.
   - Out-of-fold vectors record BOTH `oof_elo = w_elo * elo_diff[test]` and `oof_draft_only = draft_logit` (setting `elo_diff = 0`, matching ranked/equal-skill inference).

4. **Candidate selection & calibration (residual draft temperature):**
   - Tune two variants across identical 5 grouped folds:
     - `full`: `gamma ∈ (0.0, 0.25, 0.5, 1.0)`, `l2_hero ∈ (0.3, 1.0, 3.0, 10.0)`, `l2_other ∈ (1.0, 3.0, 10.0, 30.0)`, `half_life ∈ (None, 365.0, 180.0)`.
     - `tunedHeroOnly`: `gamma ∈ (0.0, 0.25, 0.5, 1.0)`, `l2_hero ∈ (0.3, 1.0, 3.0, 10.0)`, `half_life ∈ (None, 365.0, 180.0)`.
   - Because `oof_elo` is unregularized (~scale 1) while `oof_draft_only` is L2-shrunk, score each grid point's `Elo + Draft` OOF log-loss with a **residual draft temperature** `T_elo_draft` applied only to the shrunk draft logit:
     `p_elo_plus_draft = expit(oof_elo + oof_draft_only / T_elo_draft)` (optimizing `T_elo_draft ∈ [0.05, 20.0]` on OOF NLL).
   - Also compute each grid point's standalone `Draft-only` calibrated OOF metrics using `T_draft = fit_temperature(oof_draft_only, y)` and `p_draft_only = expit(oof_draft_only / T_draft)`.
   - Select the best grid point within each variant by `Elo + Draft` OOF log-loss (tie-break by `Draft-only` OOF log-loss).
   - Apply parsimony tolerance `PARSIMONY_TOL = 0.0005` on `Elo + Draft` OOF log-loss (`select_variant`). Keep `PARSIMONY_TOL = 0.0005` strictly for scientific honesty — if `tunedHeroOnly` wins within tolerance, Pro MPL exports `modelKind = "hero_only"` with `otherWeights = 0`, and UI copy/descriptions reflect `modelKind` conditionally rather than claiming active Pro composition/synergy terms.
   - Exported Pro `temperature` is `T_draft` (fitted on `oof_draft_only`), so inference with `elo_diff = 0` is calibrated directly.
   - Chronological 80/20 holdout evaluates both views using CV-selected hyperparameters and CV temperatures: `p_chrono_elo_plus_draft = expit(w_elo_train * elo_diff[test] + z_test / T_elo_draft)` and `p_chrono_draft_only = expit(z_test / T_draft)`.
   - `metrics.calibration` (10 bins) is computed from the selected variant's **Draft-only calibrated OOF predictions** (`expit(oof_draft_only / T_draft)`), matching the `elo_diff = 0` probabilities displayed during live drafts.
   - `metrics.variants` stores both `eloPlusDraft` and `draftOnly` blocks for each variant (`full` and `tunedHeroOnly`), and `How it works` pairs `Elo + Draft` rows with `Elo + Draft` and `Draft-only` rows with `Draft-only`.

5. **Unseen-hero Mythic-prior fallback (Pro lens):**
   - Refit the selected variant on all games (with full-data Elo offset and selected `half_life`).
   - For any hero with `pro_picks == 0` in the training set (heroes that never appeared in any valid training lineup): if `gamma == 0.0` (so its fitted weight is `0.0`), set its exported Pro `heroWeight` to `fallback_scale * heroPrior[i]`, where `fallback_scale = 0.5 * (std(seen_wHero) / max(std(seen_prior), 1e-6))` (clamped to `[0.0, 1.0]`).
   - Record `unseenHeroFallbackScale` and `unseenHeroCount` in `training` metadata. Because unseen heroes never appear in any pro training or CV game, this preserves all CV metrics identically while giving the 16 unseen heroes sensible fallback weights at draft time.

### 5.4 Ranked Mythic lens specification

Constructed deterministically in `train_model.py` (exported alongside Pro lens, zero pro-game training required):
- Uses the exact same 7-feature contract (`otherNames = OTHER_FEATURES`) with `otherScales = [1, 1, 1, 1, 1, 1, 1]` and `temperature = 1.0`:
  - `heroWeights`: all `0.0` (hero strength comes directly from `meta`, avoiding double-counting and keeping breakdown attribution cleanly under `Mythic meta prior`).
  - `otherWeights`:
    - `meta`: `0.60` (shrank Mythic win-rate log-odds)
    - `ally_synergy`: `1.80` (`= 0.45 * 4.0`, converting Moonton's probability deltas to damped log-odds across the 10 ally pairs)
    - `counter_edge`: `2.20` (`= 0.55 * 4.0`, converting Moonton's probability deltas to damped log-odds across the 25 enemy pairs)
    - `frontline`: `0.06` (penalizes 0-frontline / 1-vs-2 frontline deficit)
    - `hard_cc`: `0.04` (rewards reliable hard-CC presence with diminishing returns)
    - `early_wr`: `0.0` (timing stays informative without double-counting hero win rate)
    - `late_wr`: `0.0`
- Empirical validation summary computed over all 1,607 realistic 5v5 boards and stored under `metrics.rankedLens`:
  - `kind: "empirical-bayes-mythic"`, `metaPickShrink: 0.002`, `weights` dictionary, `boardSpread: {p01, p05, p25, p50, p75, p95, p99, stdLogit}` (over all 1,607 boards), plus `proCheck: { chronologicalHoldout: {...}, allGames: {...} }` reporting **both** the latest 20% chronological MPL holdout (352 recent games, closest to the current Mythic patch) and all 1,607 historical MPL games so patch-drift behavior is completely transparent.

### 5.5 Model artifact & bundle schema (backwards-compatible)

`data/processed/model.json` (and `bundle.model` in `web/data/draft-data.json`):
- Keeps all existing top-level keys (`heroIds`, `heroPrior`, `heroWeights`, `allyMatrix`, `counterMatrix`, `otherNames`, `otherScales`, `otherWeights`, `temperature`, `training`, `metrics`), with top-level weights holding the **Pro MPL** model.
- Adds per-hero feature vectors: `heroFrontline`, `heroHardCc`, `heroEarlyWr`, `heroLateWr`.
- Adds `defaultLens: "ranked"` and `lenses`:
  ```json
  "lenses": {
    "ranked": {
      "label": "Ranked (Mythic)",
      "description": "Current-patch Mythic hero prior, ally synergy, enemy counters and frontline/CC guardrails.",
      "calibratedOn": "empirical-mythic",
      "heroWeights": [...],
      "otherWeights": [...],
      "otherScales": [...],
      "temperature": 1.0
    },
    "pro": {
      "label": "Pro (MPL)",
      "description": "Elo-deconfounded, recency-weighted MPL S16-S18 draft model with Mythic fallback for unseen heroes (conditional note on hero-only vs full depending on selected modelKind).",
      "calibratedOn": "liquipedia-mpl-s16-s18",
      "heroWeights": [...],
      "otherWeights": [...],
      "otherScales": [...],
      "temperature": 0.42
    }
  }
  ```

### 5.6 JavaScript evaluator, engine, state & UI

- **`web/js/model.js`:**
  - `evaluateBoard(bundle, teamAIds, teamBIds, { detailed = true, lens = null } = {})`:
    - If `lens` is provided and `bundle.model.lenses?.[lens]` exists, use that lens's `heroWeights`, `otherWeights`, `otherScales`, `temperature`; otherwise fall back to top-level `bundle.model` (full backwards compatibility with v1/v2 synthetic test bundles).
    - Supports both v3 `otherNames` (`frontline`, `hard_cc`, `early_wr`, `late_wr`) and legacy v2 role keys (`tank..support`) seamlessly.
    - Groups composition features (`frontline`, `hard_cc`, `early_wr`, `late_wr`, or legacy role keys) into `terms.composition` and exposes each item in `details.composition`.
- **`web/js/engine.js` & `web/js/prediction.js`:**
  - Accept optional `lens` option (`valueForUs`, `topEnemyReplies`, `recommendPicks`, `recommendBans`, `draftPrediction`), forwarding it to `evaluateBoard`.
  - When `lens` is omitted, default to `bundle.model?.defaultLens ?? null` (so bundles without `lenses` behave identically to v2, and v3 bundles default to `"ranked"`).
- **`web/js/state.js`:**
  - Bump state schema to `version: 3` adding `modelLens: "ranked"` (`"ranked" | "pro"`).
  - `deserializeDraft` migrates v1 and v2 saved drafts cleanly to v3 with `modelLens: "ranked"`.
  - `setModelLens(state, lens)` validates `"ranked" | "pro"`, clears `selected` (optional — builder's call; keeping selection if still present is nice), and does NOT push to Undo board history (consistent with v2 preference semantics).
  - `resetBoard` preserves `modelLens` just like other preferences.
- **`web/index.html`, `web/js/app.js`, `web/styles.css`:**
  - Controls bar: add a `Model lens` segmented control (`Ranked · Mythic` | `Pro · MPL`) next to `Your side`.
  - Prediction bar & recommendation subheader: show active lens badge (`Ranked · Mythic` or `Pro · MPL`) and honest framing (`Mythic empirical estimate` vs `Pro MPL calibrated estimate`).
  - `How it works` modal: show two clear subsections:
    1. **Ranked (Mythic) lens:** shrinkage `0.002`, active synergy/counter/composition weights, realistic board spread percentiles, explicit note that it is an empirical-Bayes current-patch ladder model (not fit on ranked match outcomes), and its `proCheck` metrics on both the recent 20% chronological MPL holdout and all 1,607 MPL games.
    2. **Pro (MPL) lens:** two cleanly separated metric groups in the validation table — **With Team Elo (pro likelihood)** (`Team Elo only`, `Elo + Draft (selected)`, `Elo + Draft (other tuned variant)`, `Chronological holdout (Elo + Draft)`) and **Draft-only (`elo = 0`, ranked inference)** (`Draft-only (selected)`, `Draft-only (other tuned variant)`, `Constant 50%`, `Mythic prior only`, `Fixed hero-only`, `Chronological holdout (Draft-only)`) — plus half-life, `modelKind`, unseen-hero fallback details, and Draft-only calibration bins.

---

## 6. What's left to the builder

- Exact CSS styling of the `Model lens` segmented button and active-lens pill (matching the existing `Your side` segmented control style).
- Exact copy/labels in `explain.js` for composition detail rows (`Frontline`, `Hard CC`, `Early WR`, `Late WR`).
- Whether `setModelLens` keeps or clears `selected` candidate (either is fine; recomputing recommendations immediately on toggle is required).
- Exact structure of new Python/JS unit tests (must cover: `META_PICK_SHRINK = 0.002`, pre-series Elo zero-leakage, recency weights, residual draft temperature, non-linear composition features, unseen-hero fallback, both lenses antisymmetry, Python/JS parity for BOTH `"ranked"` and `"pro"` lenses, v2→v3 state migration, and live recommendation reactivity to Mythic counters like Diggie vs Atlas).

---

## 7. Verification criteria (acceptance checks)

1. `npm run refresh -- --no-fetch` completes cleanly and writes updated `data/processed/*` and `web/data/draft-data.json`.
2. Python tests pass (`.venv\Scripts\python -m unittest discover -s pipeline\tests -v`), including exact JS/Python parity on BOTH `ranked` and `pro` lenses.
3. JS tests pass (`npm test`), including antisymmetry, state v2→v3 migration, and counter-reactivity checks (e.g., logging enemy Atlas noticeably boosts Diggie's `counter` term and recommendation rank under the `ranked` lens).
4. `npm run benchmark` stays under the 300 ms median budget on all scenarios.
5. `model_metrics.json` reports honest, non-leaking CV + chronological metrics for Pro MPL and empirical spread stats for Ranked Mythic.
