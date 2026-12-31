# Model

Draft Room scores a completed 10-hero draft with one of two **antisymmetric** logistic models ("lenses"), chosen with the **Model lens** control. The browser only evaluates the model; training happens in the Python pipeline.

| Lens | What it is | Trained on |
| --- | --- | --- |
| `Ranked` (default; `Epic` / `Legend` / `Mythic` / `Honor` / `Glory`) | Empirical-Bayes current-patch model: per-tier 7-day hero priors + Mythic ally synergy, enemy counters, frontline and hard-CC guardrails | Not fit on game outcomes (none are public); built from Moonton GMS 7-day rank snapshots (`data/external/rone_weekly_meta/`) + Mythic academy pairs |
| `Pro · MPL` | Recency-weighted, Team-Elo de-confounded logistic model | **11,296 Liquipedia pro games / 4,467 series**, 2024-01-20 → 2026-12-13 (MPL S16–S18 CSV + deduplicated 2024–2026 S-tier and A-tier Liquipedia tournaments: 5,196 S-tier incl. 4,336 Tier-1 MPL/MSC/M-Series, 6,100 A-tier) |

## Features

Every draft `(A, B)` uses the same `H + 7` feature contract, each feature negating when teams swap:

1. **Hero strength** — one weight per hero (`+1` on A, `−1` on B).
2. **Mythic meta prior** — shrunk Mythic win-rate log-odds, `win_logit × pickRate / (pickRate + 0.002)`. `0.002` matches Moonton's per-slot pick rates (they sum to 1.0).
3. **Ally synergy** — reliability-weighted teammate deltas within A minus within B.
4. **Counter edge** — `Σ 0.5 × (c(a,b) − c(b,a)) × sqrt(rel_a × rel_b)` from Mythic counter deltas.
5. **Composition** — concave frontline (`min(tanks + fighters, 2)`), diminishing hard CC (`ln(1 + hardCcSkills)`), early/late game-length win rates.

There is no intercept, so `p(A beats B) + p(B beats A) = 1` exactly, and Python/JS logits match to 9 decimals across all 5 rank tiers and `Pro · MPL` (`pipeline/tests/test_parity.py`).

**Rank-tier priors (`model.rankPriors`):** Each tier (`epic`, `legend`, `mythic`, `honor`, `glory`) has its own shrunk prior vector using the same `META_PICK_SHRINK = 0.002` formula (`rankPriors.mythic` is pinned to `model.heroPrior`). Under `Ranked`, selecting a tier swaps the `meta` prior and neutral-completion lane scores while ally synergy, enemy counters, and lane timelines stay Mythic-wide (the pipeline fetches academy pairs for Mythic only). Under `Pro · MPL`, `rankTier` is ignored so pro calibration stays exact.

**Ranked lens weights:** meta `0.6`, ally synergy `×1.80`, counter `×2.20`, frontline `+0.06`, hard CC `+0.04`. The sum is then made `1.5` times stronger (temperature `0.667`, `RANKED_CHANCE_STRETCH`), because real games swing more than the weights say; see [First check on ranked games](#first-check-on-ranked-games). This changes the chance shown, not the order of the suggestions.

## Pro lens training

- **Team-strength de-confounding.** Pre-series Team Elo (`K = 32`, start 1500, frozen per series so Bo3/Bo5 games don't leak) is an unregularised offset during training. At draft time `elo_diff = 0`, so the lens estimates draft value between equal teams.
- **Tuning.** L2-regularised logistic loss (`L-BFGS-B`); grid over recency half-life (`365 / 180` days), A-tier sample weight (`0.5 / 1.0`), `gamma`, `L2 hero`, `L2 other`; `full` vs `hero_only` variants on 5 folds grouped by series. When mixed S+A tiers exist, CV selection, temperature calibration, baselines, and the 20% chronological holdout (with strict `date < cutoff` training split) evaluate on Tier-1 MPL/MSC/M-Series games so A-tier volume cannot bias Tier-1 calibration. Parsimony keeps `hero_only` when within `0.0005` log loss of `full`.
- **Calibration.** Grid choice uses residual-calibrated Elo + Draft out-of-fold log loss; the exported temperature is fit on Draft-only out-of-fold logits.
- **Unseen heroes.** Heroes with no pro picks get `scale × heroPrior` instead of `0`.
- **Selected (current snapshot):** `hero_only`, `half-life 365` days, `aTierWeight 1.0`, `gamma 0.0`, `L2 hero 0.3`, `T_draft 0.165`, `T_elo_draft 0.160`; 133 of 134 heroes picked at least once. Dori is newer than the training data and has a neutral weight.
- **Kept between training runs.** The daily refresh rebuilds the Ranked lens but carries the Pro weights over by hero ID, so the Pro lens changes only when you run training.

## Metrics (Pro lens trained 2026-12-15, 11,296 train games · Tier-1 MPL/MSC/M-Series evaluation)

| Check | Log loss | Brier | Accuracy | Games |
| --- | ---: | ---: | ---: | ---: |
| Team Elo only | 0.6611 | 0.2342 | 60.7% | 4,336 |
| **Elo + Draft CV (Tier-1)** | **0.6555** | **0.2316** | **61.0%** | 4,336 |
| Elo + Draft CV (all S+A) | 0.6429 | 0.2262 | 62.0% | 11,296 |
| **Chronological holdout — Elo + Draft (9,078 train, cutoff 2026-06-11)** | **0.6436** | **0.2254** | **63.6%** | 877 |
| **Draft-only CV (`elo = 0`, Tier-1)** | **0.6873** | **0.2471** | **55.4%** | 4,336 |
| Draft-only CV (`elo = 0`, all S+A) | 0.6876 | 0.2472 | 54.3% | 11,296 |
| **Chronological holdout — Draft-only (9,078 train)** | **0.6894** | **0.2481** | **54.7%** | 877 |
| Hero strength only (fixed v1 baseline) | 0.6890 | 0.2480 | 55.2% | 4,336 |
| Mythic prior only | 0.6931 | 0.2500 | 49.9% | 4,336 |
| Constant 50% | 0.6931 | 0.2500 | 52.2% | 4,336 |

**Ranked lens, cross-checked on pro outcomes (snapshot 2026-12-28; recomputed by every refresh in `model_metrics.json`):** latest 877-game Tier-1 holdout log loss **0.6874**, Brier 0.2471, accuracy **54.3%**; all 11,296 games 0.6906 / 0.2487 / 52.7%. Spread across real boards: 40.5%–59.3% (5th–95th percentile).

> [!NOTE]
> Draft alone explains only a small slice of pro results (≈54–55% accuracy versus 52% for always picking Blue). Team strength dominates. Treat every probability as a draft-strength estimate, not a match forecast.

A larger historical experiment (16,591 games, 2017–2026) is recorded in `data/processed/model_historical_experiment.json` and run with `npm run data:train-history`; it is evidence for future work, not the shipped model.

## Artifacts

`data/processed/model.json` + `model_metrics.json`, merged into `web/data/draft-data.json` as `model` (`model.lenses.{ranked, pro}`, `model.metrics`).

## First check on ranked games

`npm run check:ranked` compares the Ranked lens with the 502 streamer games in `data/external/youtube_streamer_games.csv` (14 streamers with games, 1 to 31 December 2026). With the data of 30 December, at Mythic:

| | Games | Streamer won |
|---|---|---|
| App favoured their draft | 297 | 73% |
| App did not | 205 | 48% |

It rates a won draft above a lost one by the same streamer 65% of the time (guessing: 50%; likely range 60% to 71%). This is a first sign, not proof. The games are few, span one month and several ranks, and come from strong players who won 63% of them. Lanes are not in the data, so each team gets its most usual ones. The games are not used for training.

**How strong the chances are.** Before 31 December 2026 the Ranked chances were too close to 50%: with each streamer's own skill taken out, results in these games swung 2.2 times as much as the chance shown (likely range 1.5 to 3.3), whichever large channel was left out. Ranked chances were therefore made 1.5 times stronger, the careful end of that range, so 60% became 65% and 40% became 35%. The evidence is strongest for poor drafts and weaker above 50%. On pro games the stronger Ranked chances fit slightly worse (log loss 0.694 instead of 0.691, where guessing gives 0.693); the Pro lens is the one for those games.

These 502 games set that figure, so they can no longer test it. For a fair test use newer ones: `npm run check:ranked -- --since 2027-01-01`. "Real results swing 1.0 times as much" would mean the chances are right.

## What the model is not

- Not trained on ranked game outcomes; pro play differs from ranked. See the first check below.
- Not a pick-order, ban-aware, player-skill or Blue/Red side model. Bans are not inputs and side is context only.
- CC/hard-CC counts and early/late curves are heuristics from skill text and win-rate-by-game-length buckets, not a combat simulation or causal power spike.
- Every probability is an estimate, not a guaranteed win.
