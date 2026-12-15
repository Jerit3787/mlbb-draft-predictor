# MLBB Draft Assistant — Design

Date: 2026-12-15
Status: Draft for partner approval

## 1. Intent and why

A live second-screen draft assistant for a Mythic-ranked Mobile Legends: Bang Bang player who drafts on a phone with a laptop open beside it. During a ranked draft they tap in the bans and picks as they lock, and the tool answers:

- **What should I pick now?** Best available heroes for any open lane (or one chosen lane), valued against the enemy's likely best reply.
- **What should I ban?** Which hero removal hurts the enemy's best available pick the most.
- **Why?** A predicted win probability, the size of the gain, the biggest contributing factors, and the build to use on the recommended hero.

It is a personal drafting aid, not a research dashboard. Builds are a useful reference panel, not an output of the prediction model.

## 2. Goals

1. Log a full ranked draft quickly by tapping heroes: bans for both sides, five picks per side, with one lane per pick.
2. Recommend picks for **any lane** (Exp, Mid, Gold, Jungle, Roam) or for a chosen lane, plus ban recommendations.
3. Base recommendations on a **trained, calibrated model** of draft strength, not only hand-written weights.
4. Value picks and bans using **bounded adversarial lookahead**: what happens after the enemy takes their best response.
5. Explain each recommendation in plain terms: estimated win probability, gain, enemy reply, and the components that moved the number.
6. Show a hero-and-lane-specific **reference build** (items, emblem, battle spell, rune names, published pick/win rate) for the selected recommendation.
7. Be honest about data limits: show the data snapshot date, model validation results, and a plain explanation of what the model does and does not know.
8. Work locally on the laptop with a single refresh command for new data; no API calls are needed during a live draft.

## 3. Non-goals

- No live integration with the game, OCR, overlay, or automatic draft detection. The user taps heroes in.
- No enforcement of a particular ranked pick/ban order or ban count. The board accepts any completed draft; ban suggestions apply to any open ban slot on the user's side.
- No prediction of which hero the enemy will actually pick, no player/team scouting, and no pick-order model: the pro data has final lineups, not pick order or bans.
- No item-build optimiser or skill-level advice. Builds are fetched reference data.
- No accounts, login, match history, or personal mastery model.
- No claim that the model's probability is the true ranked win rate. It is a model estimate.

## 4. Constraints and data reality

- **No public match-level ranked draft dataset exists.** Aggregate ranked stats cannot be trained on at the game level.
- **Ranked stats (Moonton via Rone Arena):** hero win/pick/ban rates for Mythic, hero-vs-hero counter deltas, teammate synergy deltas, roles, lanes, and per-hero/per-lane builds. These are aggregates, not game outcomes.
- **Pro games (Rone Arena esports endpoints, sourced from official MPL sites):** finished matches for MPL Indonesia, Philippines, Malaysia and Cambodia. Match details expose each game's two teams and five heroes per team; ID and MY mark each team's `winner`, while PH game details currently leave `winner` null. ID, PH and MY have match detail IDs; KH schedule entries have `match_id: null` and are only used if detail IDs become available. For PH games without winner flags, the pipeline infers a winner only when the series score makes it logically certain (every game of a sweep belongs to the series winner; the final game of a non-sweep belongs to the series winner), provided the number of listed games equals the series score total. Those rows are tagged `winner_source: "series_inference"`; ambiguous PH games are excluded. Dataset size will be recorded by the pipeline; it is expected to be several hundred games, which is small for 130+ heroes.
- Pro records have **no pick order, no bans, and no side (blue/red) labels**. The model is therefore symmetric between the two teams and does not learn side advantage.
- Moonton's pair-effect sign convention is not documented. Treating positive `increase_win_rate` as favouring the hero is an assumption; cross-validation decides whether the pair features help.
- Rone Arena allows roughly 50 requests per 10 seconds; the refresh pipeline must throttle, cache, resume, and respect upstream 429 responses. Builds endpoint requires a lane. Images are remote URLs and may not load offline; the UI must degrade gracefully.
- Personal, non-commercial use only. Visible attribution: "Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton." Not affiliated with Moonton.
- Runtime target: current desktop browser (Chrome/Edge/Firefox) on the laptop. Local Node 24 and Python 3.14 (`py`) are available.

## 5. Approaches considered

1. **Live meta scorer only** — weighted sum of current Mythic win rates, lane fit, ally synergy, enemy counters, and team needs. Always current and easy to explain, but it is a formula, not trained, and its score is not a win probability.
2. **Trained draft model + live Mythic prior** — regularised logistic model trained on MPL game lineups, anchored by current Mythic stats. Gives a calibrated, symmetric win probability, but treats a pick on its own rather than in a contest of future picks.
3. **Draft simulator on top of the trained model** — use the model to search enemy responses when scoring picks and bans. Strategically stronger, but a full ten-pick exhaustive search is intractable in the browser and overfits a small, pick-order-free pro dataset.

**Chosen: 3 layered on 2.** A bounded minimax: every candidate action is followed by the opponent's best shortlisted response, then the rest of the draft is completed by a stated neutral policy before the model scores the resulting 10-hero board. This keeps the adversarial logic for picks and bans without pretending an exhaustive solver is statistically justified. Builds are added as a separate reference panel.

## 6. Experience

### Screen sketch

```
┌ Draft Room   Mythic · snapshot 2026-12-15 · [How it works] ┐
│ Lane focus: [All lanes ▾]      Side: [Blue | Red]           │
├──────────────────────────────┬──────────────────────────────┤
│ YOUR TEAM        bans: ● ● ● │ ENEMY            bans: ● ● ●  │
│ [Roam    ] [Jungle ] [Mid  ] │ [Exp   ] [Gold  ] [Roam  ]   │
│ [Gold    ] [Exp    ]         │ [Jungle] [Mid   ]            │
├──────────────────────────────┴──────────────────────────────┤
│ [Pick for me] [Ban for me]                                   │
│ ┌─────────────────────────────────────────────────────────┐ │
│ │ #1  Hero portrait  Name  Exp · Flex     54.8%  +1.7pp   │ │
│ │     Best if enemy replies with X (52.9%).               │ │
│ │     Why: hero strength +…, counters +…, build ▸          │ │
│ └─────────────────────────────────────────────────────────┘ │
│ ... more recommendations, grouped by open lane when needed  │
├──────────────────────────────────────────────────────────────┤
│ Hero detail: score breakdown · reference build (items,       │
│ emblem, battle spell, runes, published pick/win rate)        │
└──────────────────────────────────────────────────────────────┘
```

- **Hero picker:** searchable grid of all heroes with portraits, role and lane badges; banned/picked heroes disabled. Manual add assigns a pick to a lane (auto-chosen from lane eligibility, editable), then saves.
- **Draft board:** five lane slots per side, five optional ban slots per side. Click a filled slot to remove or change it. Undo and reset. No pick-order enforcement.
- **Recommendations:** two tabs, "Pick for me" and "Ban for me". Pick recommendations respect open lanes and the lane-focus filter. Ban recommendations work while the user has an open ban slot. Results update immediately after every board change.
- **Recommendation row:** rank, hero portrait/name, lane, estimated win probability as our side (`%`), swing versus the current neutral-completion baseline (`pp`), the opponent's worst reply, and a one-line reason. Top three are visually primary; the rest follow compactly.
- **Hero detail:** the selected candidate's model terms and the per-lane reference build. Builds are clearly labelled as published reference data.
- **How it works modal:** data snapshot and age, pro-game counts, grouped-CV metrics against baselines, why the probability is an estimate, and attribution.
- **Persistence:** current draft and preferences are kept in `localStorage`; a Reset button clears the board.

## 7. Data pipeline

Python refresh and training pipeline, run manually before drafting (`.venv\Scripts\python -m pipeline.refresh`, wrapped by `npm run refresh`). Raw responses are cached under `data/raw/`, compact processed data under `data/processed/`, and the browser bundle under `web/data/`.

### Sources

| Data | Rone Arena endpoint (under `/api`) | Use |
|---|---|---|
| Hero list / roles | `/heroes`, `/heroes/positions` | IDs, names, portraits, roles, lane eligibility (positions is primary; `/academy/heroes/{id}/lane` is the fallback if a hero lacks lane metadata) |
| Lane-specific win rate | `/academy/heroes/{id}/win-rate/timeline?lane={lane}&rank=mythic` | Lane fit for neutral completion (falls back to zero bonus) |
| Mythic ranked stats | `/heroes/rank?rank=mythic&days=7&sort_field=win_rate&size=200` | Base win/pick/ban rates for all heroes |
| Pair matrix: counters | `/academy/heroes/{id}/counters` | Directional enemy matchup deltas for every hero pair |
| Pair matrix: teammates | `/academy/heroes/{id}/teammates?rank=mythic` | Ally synergy deltas for every hero pair |
| Hero detail stats | `/heroes/{id}/stats?rank=mythic` | Top/bottom pair lists as a sanity check and fallback |
| Builds | `/academy/heroes/{id}/builds?lane={lane}&rank=mythic&size=3` | Top reference builds per eligible lane |
| Equipment / spells / emblems | `/academy/equipment`, `/academy/spells`, `/academy/emblems` | Map IDs in builds to names and icons |
| Pro schedules | `/esports/{id,ph,my,kh}/schedule` and `/playoffs` | Match IDs, dates, teams, scores |
| Pro game details | `/esports/{id,ph,my}/matches/{match_id}` | Winner and both five-hero lineups per game |

Fetch behaviour: sequential token-bucket throttle below the published limit, retry with exponential backoff on 429/5xx, mirror fallback, raw JSON cached so reruns are incremental. Parsers are defensive about shape variation (PH uses slug match IDs, others numeric; some records nest differently).

The processed pro dataset has one row per completed game:

```
game_id, league, series_id, game_number, date, team1, team2, team1_heroes[5], team2_heroes[5], winner_side (1=team1, 0=team2), winner_source ("team_flag"|"series_inference"), duration_seconds?, source_match_id
```

Only games with two resolvable five-hero lineups and a known winner are kept. Duplicate games across schedule/playoffs are removed by league + series + game number/source. The series record carries `score1`, `score2` and `winner` ("team1"|"team2") from the schedule for the PH inference rule.

## 8. Model

### Training rows and symmetry

Each game is represented by one row `(A=team1, B=team2, y=1 if team1 won)` with antisymmetric features; adding its mirror `(A=team2, B=team1, y=1-y)` leaves the loss unchanged. Features are antisymmetric — swapping the sides negates the feature vector — and there is no intercept, so the model always satisfies `p(A beats B) = 1 - p(B beats A)`.

Feature vector for a 10-hero pair `(A, B)`:

- `hero_diff[h] ∈ {-1, 0, 1}` — heroes on A minus heroes on B (one column per hero, 133+).
- `hero_meta_diff` — sum of Mythic hero strengths on A minus B, where strength is shrunk log-odds of Mythic win rate (shrunk toward 50% using pick rate as a confidence proxy).
- `ally_synergy_diff` — sum of Moonton teammate deltas within A minus within B, weighted by pair reliability (both heroes' pick rates) so rare pairs count less.
- `counter_edge` — average of `c(a,b) - c(b,a)` over all `a ∈ A, b ∈ B`, using Moonton counter deltas; antisymmetric by construction.
- `composition_diff` — counts of Tanks, Fighters, Assassins, Mages, Marksmen and Supports on A minus B.

### Objective and calibration

L2-regularised logistic loss minimised with L-BFGS (`scipy.optimize`):

- Hero weights are shrunk toward `gamma × hero_meta_strength`; `gamma` and the regularisation strength are selected by grouped cross-validation. This lets the pro data adjust the current Mythic prior rather than erase it or ignore the pro data.
- Other coefficients are shrunk toward zero. If the pair features do not generalise, their coefficients collapse and they stop influencing picks; the model does not force synergy/counter claims.
- After fitting, a single symmetric temperature is fitted on out-of-fold predictions to calibrate probabilities, preserving the symmetry property. No intercept.

The final artifact (`web/data/model.json` or bundled JS) contains hero weights, feature coefficients, temperature, feature scaling constants, snapshot metadata, and validation metrics. The browser only evaluates the model; it never trains.

### Validation and honest reporting

- 5-fold **GroupKFold by series** (not by game) so a best-of series never spans train and test.
- Baselines on the same folds: always 50%; the **meta-only baseline** (one scalar weight fitted on the training folds for the combined Mythic prior `hero_meta_diff + ally_synergy_diff + counter_edge`, with no learned hero-specific weights, pair coefficients, or composition terms); a hero-only regularised model (hero indicators only, L2, fitted on the training folds).
- Report log loss, Brier score, accuracy, and calibration bins (predicted vs observed win rate). A chronological split (earlier seasons train, latest test) is a secondary check.
- Metrics are stored with the bundle and shown in "How it works". No invented accuracy claims. Because training outcomes are pro games while use is Mythic ranked, probabilities are described as **model-estimated draft edge**, calibrated on pro play and anchored by current Mythic stats.

## 9. Optimizer

Runs in the browser on the bundle, deterministically, with no network calls.

### Inputs and legal actions

- Our picks and enemy picks, each hero assigned to one of five lanes; optional bans per side; lane-focus filter; tab (`pick` or `ban`).
- Available heroes exclude all picks and bans on both sides and any candidate already used in the hypothetical line being evaluated.
- A pick candidate is `(hero, open lane)` where the hero is lane-eligible for that lane (from Rone Arena lane data). When the same hero is eligible for several open lanes, evaluate each and show the best assignment (or all when a lane is explicitly focused).
- Picks cannot exceed five per side. Ban suggestions require an open ban slot on our side; the board's other ban slots are user-entered only.

### Static lane score and neutral completion

**Static lane score** for an eligible `(hero, lane)` is:

```
staticScore(hero, lane) = shrunkMythicLogit(hero) + laneFit(hero, lane)
```

- `shrunkMythicLogit(hero)` is the same shrunk Mythic win-rate log-odds used by the model's hero prior.
- Eligibility comes from `/heroes/positions` (with `/academy/heroes/{id}/lane` as fallback when positions lacks lane metadata). An ineligible `(hero, lane)` pair is never considered.
- `laneFit(hero, lane)` is the lane-specific win-rate difference `laneWinRate - heroMythicWinRate`, shrunk by a reliability factor and clamped to ±0.03 before being added to the log-odds. If lane-specific data is unavailable, `laneFit = 0`. It measures how much better the hero does in that lane than its overall Mythic record, nothing else.
- Ties break by hero ID ascending, then lane order `Roam, Jungle, Mid, Gold, Exp`.

**Neutral completion** is a deterministic greedy fill of all empty pick slots, label-independent and symmetric under swapping sides:

1. For each side that still has open slots, find its best nomination: the open `(lane, hero)` with the highest `staticScore` among available, eligible heroes. Per-side ties: higher score, then lower hero ID, then the lane order above. A side with no open slots has no nomination.
2. If both sides have nominations and they name the same hero, award that hero to the side whose current sorted list of hero IDs is lexicographically smaller (compare element by element, shorter list first if one is a prefix), using that side's nominated lane. If the two sorted lists are identical — only possible when both sides have the same heroes, normally both empty — award it to the first side. If only one side has a nomination, award it.
3. Otherwise award the single nomination with the higher score; ties break by lower hero ID, then lane order.
4. Assign the hero, remove it from availability, and repeat until both sides have five heroes.

The rule refers to sides only by their contents, so swapping the two sides mirrors every later step once the sides differ. At the empty board both sides are identical, so the first-side tie-break alone would hand the first side a small edge. The optimizer therefore defines the **value of a partial draft** as the average of the two mirrored completions: complete once with us first and once with the opponent first, and average `p(us wins | first completion)` with `1 - p(opponent wins | second completion)`. This guarantees `value(us, them) + value(them, us) = 1` for every state and makes an empty board worth exactly 50%. For any state with at least one pick the sides differ, the two completions are mirrors, and the average equals the single-completion value; the implementation uses the equivalent shortcut (return 50% when neither side has a pick, otherwise complete once) to keep lookahead fast. Explanations use the first completion's terms. Completion is a clearly labelled heuristic for unknown future picks, not a forecast of what either side will actually take.

### Pick recommendations (our turn)

For each legal candidate `c` on open lane `l`:

1. Add `c` to our side.
2. Generate the opponent's shortlist of legal replies: take the top `K` (default 12) candidate picks ranked by the opponent's quick single-slot gain after neutral completion, across all their open lanes. To bound cost, the candidates scored per open lane are the top `max(K, 12)` available heroes by static lane score; a sufficiently large `K` still covers every legal action (used by tests).
3. For each reply `e`, neutrally complete the draft and evaluate our model probability. The candidate's robust value is the **minimum** over replies (their best counter); record `e*` and the probability before their reply for the UI.
4. If the opponent has no picks left, the value is just the neutral-completion probability after adding `c`.

Sort candidates by robust value, then by pre-reply value, then name. Show the estimated probability, the swing versus the empty-action neutral-completion baseline, and the worst reply. All legal candidates are considered at the root; only the opponent's replies and heuristic shortlists use the cap.

### Ban recommendations (our turn)

1. Compute the opponent's best achievable win probability with the current bans: for each opponent candidate from their shortlist, neutrally complete and take the maximum of `1 - p(us)`.
2. For each legal ban candidate `b` (any available hero) and an open ban slot on our side: add `b` to our bans, recompute the opponent's best achievable win probability with the same procedure, using an updated shortlist.
3. `banValue(b)` is the reduction in the opponent's best achievable win probability. Sort descending; show the denied edge and the opponent's best remaining reply.

If the opponent has no open pick slots (their team is full), ban recommendations have no meaningful target; the tab explains this instead of guessing. All probabilities shown are the model's estimated win probability for our side, with one decimal place and a "model estimate" label.

### Explanations

For the selected recommendation, decompose the logit contribution of the final leaf board into: learned hero strength, Mythic hero prior, ally synergy, enemy counter edge, and composition. Show the top positive and negative terms in plain language plus the opponent's reply. If a component's coefficient is effectively zero, do not present it as a reason.

### Performance target

Worst-case recommendations (about 100 root candidates, `K = 12`, and ban loops) should return in under 300 ms on the target laptop after data load. If it exceeds that, lower `K` before changing the model.

## 10. Architecture and file layout

- **Pipeline:** Python 3.14 (`py`), `numpy`, `scipy`, `requests`; no pandas or web framework needed. `httpx` already exists but `requests` is fine.
- **Web app:** static single-page app, plain ES modules + CSS, no runtime framework or build step. Served locally by a small dependency-free Node static server (`npm run dev`). Optimizer/scoring modules are pure ES modules shared by the app and Node tests.
- **Tests:** Node's built-in `node --test` for engine/scoring/state logic; Python `unittest` for parsing, feature antisymmetry, split grouping, and artifact export. No browser automation dependency is required; a final interactive smoke check is done manually.

```
pipeline/
  __init__.py
  config.py            # endpoints, constants, snapshot date path handling
  fetch.py             # cached throttled Rone Arena client
  refresh.py           # CLI: fetch all source data into data/raw and compact processed files
  build_dataset.py     # parse pro games, hero map, pair matrices, builds
  train_model.py       # features, GroupKFold CV, baselines, calibration, metrics
  export_app.py        # write web/data bundle (heroes, meta, model, builds, metrics)
  tests/               # fixtures and unit tests
  requirements.txt
data/
  raw/                 # cached JSON (git-ignored if large)
  processed/           # compact datasets
web/
  index.html
  styles.css
  js/
    app.js             # UI wiring, rendering, localStorage
    engine.js          # legality, neutral completion, minimax pick/ban scoring
    model.js           # pure model evaluation + explanation breakdown
    ui.js / picks.js   # hero picker, portrait fallback, build card
  data/                # generated bundle (heroes, meta model builds metrics)
  tests/               # node:test suites for engine and model
scripts/
  serve.mjs            # static file server for web/
package.json           # scripts: dev, test, refresh, train
docs/superpowers/specs/  # this design
README.md              # setup, refresh/train, run, data credits, limitations
```

**Refresh orchestration.** Goal 8's single command is `npm run refresh` (which runs `.venv\Scripts\python -m pipeline.refresh`), and it runs fetch → build dataset → train/validate → export bundle. It writes into a staging bundle directory and replaces `web/data/` only if every stage succeeds, so a failed fetch or training run never leaves the app with mismatched data. Flags for development: `--no-fetch` (use cached raw data), `--no-train` (reuse an existing valid model artifact), and `--allow-stale` (keep the last good bundle and report the failure clearly). The individual modules remain runnable for iteration. A fetch failure without `--allow-stale` exits non-zero and leaves the previous bundle untouched.

`README.md` explains: `py -m venv .venv`, install requirements, `npm run refresh` (or `.venv\Scripts\python -m pipeline.refresh`), `npm run dev`, and `npm test`.

## 11. Acceptance checks

- Refresh produces a complete bundle from a clean cache, with the actual fetched date, hero count, pro-game count, and source breakdown recorded.
- Model artifact evaluation is exactly symmetric; swapping sides gives `1 - p`.
- Grouped CV report exists and is displayed in the app; baselines and calibration are present.
- Picks/bans: banned and picked heroes never appear; no duplicate hero on a team; lane focus works; all-lanes shows every open lane; ban recommendations require an open ban slot and account for enemy response.
- Engine tests cover legality, symmetry, ban targeting, and lane filtering; performance budget is checked.
- Build card shows real fetched items/emblem/spell/runes for the selected hero and lane, with graceful fallback and source note.
- Draft state survives a page reload and resets cleanly.
- Attribution is visible; "How it works" clearly separates measured facts, model estimates, and heuristic completion.

## 12. Risks and mitigations

- **Small pro dataset / hero coverage gaps:** strong regularisation toward Mythic hero prior; metrics report honest performance; rare heroes lean on the prior.
- **Pro-to-ranked domain shift:** anchored prior, temperature calibration, label "model estimate", visible metrics and data date.
- **Pair sign convention:** treat as an assumption; CV decides whether pair terms help; explanations hide dead terms.
- **Upstream API instability / rate limits:** caching, throttling, retries, mirror fallback, resumable refresh; the draft itself never calls the API.
- **Partial-draft ambiguity:** neutral completion is disclosed as a heuristic; leaf value is not presented as a forecast of the actual final picks.
- **Remote portraits/icons offline:** initials fallback and text-first layout; functional draft and recommendations work without images.
- **Search cost on slower machines:** candidates capped at the opponent beam, root loop bounded, target under 300 ms.

## 13. Calls made (so the partner can check them)

- Local static web app + Python pipeline; no server or accounts.
- One lane slot per hero per side, standard five lanes; bans optional, no pick-order enforcement.
- Bounded minimax (one best enemy reply + neutral completion), not exhaustive ten-pick search.
- Neutral completion uses a content-based greedy rule (exact rule in §9), and lane fit is the shrunk, clamped gap between lane-specific and overall Mythic win rate; zero if unavailable. State values average the two mirrored completions so an empty board is 50% and `value(A,B) + value(B,A) = 1` for every state.
- One command, `npm run refresh` / `.venv\Scripts\python -m pipeline.refresh`, fetches, trains, validates and atomically exports the bundle; stage flags exist for development.
- The meta-only validation baseline is one fitted scalar on the combined Mythic prior, not a hand-tuned formula.
- Model predicts a symmetric 10-hero board probability; no blue/red advantage is learned.
- Builds come from Rone Arena's per-lane recommended builds and are labelled as reference data, not model output.
- KH pro games excluded unless detail IDs appear.
- Probability shown as a model estimate calibrated on pro games, with in-app limitations and metrics.
