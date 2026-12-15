# Model

Draft Room scores a completed 10-hero draft with one of two **antisymmetric** logistic models ("lenses"), chosen with the **Model lens** control. The browser only evaluates the model; training happens in the Python pipeline.

| Lens | What it is | Trained on |
| --- | --- | --- |
| `Ranked` (default; `Epic` / `Legend` / `Mythic` / `Honor` / `Glory`) | Empirical-Bayes current-patch model: per-tier 7-day hero priors + Mythic ally synergy, enemy counters, frontline and hard-CC guardrails | Not fit on game outcomes (none are public); built from Rone Arena 7-day rank snapshots (`data/external/rone_weekly_meta/`) + Mythic academy pairs |
| `Pro · MPL` | Recency-capable, Team-Elo de-confounded logistic model | **4,336 Liquipedia pro games / 1,681 series**, 2024-03-08 → 2026-11-15 (MPL S16–S18 CSV + MPL regional seasons, MSC and M-series main-stage supplement) |

## Features

Every draft `(A, B)` uses the same `H + 7` feature contract, each feature negating when teams swap:

1. **Hero strength** — one weight per hero (`+1` on A, `−1` on B).
2. **Mythic meta prior** — shrunk Mythic win-rate log-odds, `win_logit × pickRate / (pickRate + 0.002)`. `0.002` matches Rone's per-slot pick rates (they sum to 1.0).
3. **Ally synergy** — reliability-weighted teammate deltas within A minus within B.
4. **Counter edge** — `Σ 0.5 × (c(a,b) − c(b,a)) × sqrt(rel_a × rel_b)` from Mythic counter deltas.
5. **Composition** — concave frontline (`min(tanks + fighters, 2)`), diminishing hard CC (`ln(1 + hardCcSkills)`), early/late game-length win rates.

There is no intercept, so `p(A beats B) + p(B beats A) = 1` exactly, and Python/JS logits match to 9 decimals across all 5 rank tiers and `Pro · MPL` (`pipeline/tests/test_parity.py`).

**Rank-tier priors (`model.rankPriors`):** Each tier (`epic`, `legend`, `mythic`, `honor`, `glory`) has its own shrunk prior vector using the same `META_PICK_SHRINK = 0.002` formula (`rankPriors.mythic` is pinned to `model.heroPrior`). Under `Ranked`, selecting a tier swaps the `meta` prior and neutral-completion lane scores while ally synergy, enemy counters, and lane timelines stay Mythic-wide (Rone only publishes academy pairs for Mythic). Under `Pro · MPL`, `rankTier` is ignored so pro calibration stays exact.

**Ranked lens weights:** meta `0.6`, ally synergy `×1.80`, counter `×2.20`, frontline `+0.06`, hard CC `+0.04`, temperature `1.0`.

## Pro lens training

- **Team-strength de-confounding.** Pre-series Team Elo (`K = 32`, start 1500, frozen per series so Bo3/Bo5 games don't leak) is an unregularised offset during training. At draft time `elo_diff = 0`, so the lens estimates draft value between equal teams.
- **Tuning.** L2-regularised logistic loss (`L-BFGS-B`); grid over recency half-life (`None / 365 / 180` days), `gamma`, `L2 hero`, `L2 other`; `full` vs `hero_only` variants on 5 folds grouped by series. Parsimony keeps `hero_only` when within `0.0005` log loss of `full`.
- **Calibration.** Grid choice uses residual-calibrated Elo + Draft out-of-fold log loss; the exported temperature is fit on Draft-only out-of-fold logits.
- **Unseen heroes.** Heroes with no pro picks get `scale × heroPrior` instead of `0`.
- **Selected (current snapshot):** `full`, `gamma 0.0`, `L2 hero 0.3`, `L2 other 3.0`, no half-life, `T_draft 0.202`, `T_elo_draft 0.186`; 129 of 133 heroes picked at least once, 4 unseen heroes with fallback scale `0.056`.

## Metrics (snapshot 2026-12-15, 4,336 games)

| Check | Log loss | Brier | Accuracy | Games |
| --- | ---: | ---: | ---: | ---: |
| Team Elo only | 0.6590 | 0.2335 | 60.7% | 4,336 |
| **Elo + Draft CV** | **0.6513** | **0.2299** | **61.5%** | 4,336 |
| Chronological holdout — Elo + Draft (3,459 train) | 0.6437 | 0.2265 | 63.3% | 877 |
| **Draft-only CV (`elo = 0`)** | **0.6861** | **0.2465** | **54.5%** | 4,336 |
| Chronological holdout — Draft-only | 0.6904 | 0.2486 | 54.0% | 877 |
| Hero strength only | 0.6883 | 0.2476 | 54.5% | 4,336 |
| Mythic prior only | 0.6932 | 0.2500 | 49.6% | 4,336 |
| Constant 50% | 0.6931 | 0.2500 | 52.2% | 4,336 |

**Ranked lens, cross-checked on pro outcomes:** latest 877-game holdout log loss **0.6860**, Brier 0.2464, accuracy **55.0%**; all 4,336 games 0.6966 / 0.2517 / 50.5% (older patches hurt a current-patch model). Spread across real boards: 41.5%–58.2% (5th–95th percentile).

> [!NOTE]
> Draft alone explains only a small slice of pro results (≈54–55% accuracy versus 52% for always picking Blue). Team strength dominates. Treat every probability as a draft-strength estimate, not a match forecast.

A larger historical experiment (16,591 games, 2017–2026) is recorded in `data/processed/model_historical_experiment.json` and run with `npm run data:train-history`; it is evidence for future work, not the shipped model.

## Artifacts

`data/processed/model.json` + `model_metrics.json`, merged into `web/data/draft-data.json` as `model` (`model.lenses.{ranked, pro}`, `model.metrics`).

## What the model is not

- Not trained on ranked game outcomes; pro play differs from ranked.
- Not a pick-order, ban-aware, player-skill or Blue/Red side model. Bans are not inputs and side is context only.
- CC/hard-CC counts and early/late curves are heuristics from skill text and win-rate-by-game-length buckets, not a combat simulation or causal power spike.
- Every probability is an estimate, not a guaranteed win.
