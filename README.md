# Draft Room · MLBB Draft Assistant

A local, second-screen draft assistant for **Mobile Legends: Bang Bang** ranked (Mythic) drafts. Log the bans and picks on your laptop as they lock in; Draft Room suggests what to pick for any open lane (or one lane), what to ban, why it recommends it, and which published build to use.

It combines a **trained, calibrated draft model** (MPL pro game lineups + current Mythic aggregate stats) with **bounded enemy-response lookahead**, running entirely in your browser after one data refresh.

> Personal, non-commercial project. Not affiliated with Moonton.
> Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.

---

## Quick start

Requirements: **Node.js 24+**, **Python 3.14** (available through `py` on Windows). No Python packages are installed globally; the project uses a local `.venv`. The web app has no npm runtime dependencies and no build step.

From the repository root in PowerShell:

```powershell
py -m venv .venv
.venv\Scripts\python -m pip install -r pipeline\requirements.txt

npm run refresh     # fetch missing Rone Arena data, build datasets, train/validate, export the web bundle
npm run dev         # serve the app at http://127.0.0.1:5173
```

Open <http://127.0.0.1:5173> in a desktop browser while MLBB is open on your phone.

`npm run refresh` is **cache-first**: it only makes HTTP requests for raw responses that are not cached yet. Repeat runs are fast but reuse existing cached responses and keep their original snapshot date. To pull fresh upstream data before a session, run `npm run refresh -- --force` (a full fetch makes ~800 requests and takes several minutes).

Optional checks:

```powershell
npm test            # JS unit tests (model, neutral completion, optimizer, state, explanations, server)
npm run benchmark   # real-bundle optimizer latency check
.venv\Scripts\python -m unittest discover -s pipeline\tests -v
```

### How to use it during a draft

1. Set **Lane focus** to `All lanes` (or a single lane such as `Gold`). **Your side** (`Blue` / `Red`) only changes which column is yours; the model is symmetric.
2. Log bans with `+ Ban` and picks by tapping a lane slot and searching for the hero. Both teams have five pick slots and five optional ban slots. The board does not enforce a pick order — tap heroes in as they lock.
3. On the **Pick for me** tab, read the top cards: `Model estimate`, swing versus the neutral-completion baseline, the opponent's worst reply, and the main reason. Focused lanes skip the all-lanes filter.
4. On **Ban for me**, each row shows how much the ban denies from the enemy's best available pick, your estimate after the ban plus their reply, and who their best remaining pick would be.
5. Select a row to see its component breakdown and the published reference build for that hero/lane. Selecting a filled slot or ban chip shows that hero's details/build without replacing the current recommendation list.
6. `Undo` steps back through board changes (50 states, in memory). `Reset` clears the board and is itself undoable. The board and preferences persist in `localStorage` under `mlbb-draft-assistant:v1`; malformed or stale saved drafts are sanitised on load.
7. **How it works** shows the snapshot, counts, validation metrics, calibration, selected settings, and limitations.

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Serves `web/` on `127.0.0.1:5173` (set `PORT` to change). |
| `npm run refresh` | Runs `.venv\Scripts\python -m pipeline.refresh`: fetch (cache-first; only missing raw responses) → build datasets → train/validate → export bundle. Replaces `web/data/` only if every stage succeeds. The snapshot date is the fetch date of the oldest raw response used. |
| `npm run refresh -- --no-fetch` | Rebuild/train/export from cached raw data only. |
| `npm run refresh -- --no-train` | Reuse the existing processed model artifact (still re-exports the bundle). |
| `npm run refresh -- --allow-stale` | On failure, keep the previous bundle and exit 0 with the error printed. |
| `npm run refresh -- --force` | Ignore cached raw responses and refetch everything. |
| `npm run train` | Re-run only training/validation on existing `data/processed/` inputs. |
| `npm test` | Node's built-in test runner over `web/tests/*.test.mjs`. |
| `npm run benchmark` | Times optimizer calls on the real bundle and checks the 300 ms median budget. |

`py` is only used to create the virtual environment. `npm run refresh` / `npm run train` invoke `.venv\Scripts\python` because system `py` does not have the project dependencies.

---

## Data

All external data is fetched from the public [Rone Arena API](https://arena.rone.dev) (base hosts `https://arena.rone.dev/api` and `https://arena.fastapicloud.dev/api`), which aggregates publicly available Moonton game services and official MPL sites.

| Data | Rone Arena endpoints | Used for |
| --- | --- | --- |
| Hero list, roles, lanes, portraits | `/heroes`, `/heroes/positions`, fallback `/academy/heroes/{id}/lane` | Hero metadata, lane eligibility |
| Mythic ranked rates | `/heroes/rank?rank=mythic&days=7` | Win/pick/ban rates, shrunk hero prior |
| Teammate + counter pair deltas | `/academy/heroes/{id}/teammates`, `/academy/heroes/{id}/counters` (Mythic) | Shrunk ally synergy and enemy counter features |
| Lane-specific win rate | `/academy/heroes/{id}/win-rate/timeline?lane={lane}&rank=mythic` | Static lane fit for neutral completion |
| Recommended builds | `/academy/heroes/{id}/builds?lane={lane}&rank=mythic&size=3` | Reference builds (top build by published pick rate) |
| Equipment, spells, emblems/talents | `/academy/equipment`, `/academy/spells`, `/academy/emblems` | Resolving build item/spell/rune names and icons |
| Pro schedules, playoffs, game details | `/esports/{id,ph,my}/schedule`, `/playoffs`, `/matches/{id}` | Training outcomes (two five-hero lineups and winner per game) |

**Snapshot in this repository (2026-12-15):**

- **133 heroes**, **452 pro games** from **200 series** across MPL Indonesia (215 games), Malaysia (135) and Philippines (102).
- Winner labels: 350 from explicit team winner flags; 102 inferred from the series score in PH details (see below).
- 70 games skipped (invalid/incomplete lineups, unknown winner labels, or unresolved names); `unresolvedHeroes` is empty in the current snapshot.
- **163 hero-lane reference builds** covering all 133 heroes and every eligible lane.

**Snapshot date vs. generation time:** the `snapshotDate` shown in the header, footer, and How it works is the calendar date of the **oldest raw response used** to assemble the bundle (its `fetchedAt` timestamp). `generatedAt` is when the bundle was built. How it works also shows the oldest → latest fetch timestamps. Rebuilding from cached raw responses (a normal repeat `npm run refresh`) updates `generatedAt` but does not advance the snapshot date; use `npm run refresh -- --force` to refetch upstream data.

Parsing notes:

- **PH winner inference:** PH match details currently leave `winner` null. A PH game is kept only when the series score makes the result logically certain: every game of a sweep belongs to the series winner, and the final game of a non-sweep belongs to the series winner; the listed game count must equal the series score total. Ambiguous PH games are dropped. The `series_inference` source count is shown in the app.
- **Khmer league:** KH schedule entries have no match detail IDs (`match_id: null`), so KH is not included.
- **Hero-name alias:** pro details label the hero `Wu/Zetian` while the current hero list uses `Zetian`; a normalized alias maps it (31 games recovered).
- **Spell payloads:** Rone's current spell/build payloads keep real names/icons under nested `__data` while outer fields contain `@__data...` placeholders; the parser resolves the nested values and never displays placeholders.
- Fetching is sequential, throttled to at least 0.25 s between requests, retries 429/5xx with backoff, falls back between the two API hosts, and caches every raw response under `data/raw/` (git-ignored). A first full refresh makes ~800 requests and takes several minutes; later runs use the cache.

**Attribution and use:** show or keep these exact strings with any use: `Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.` and `Not affiliated with Moonton.` Rone Arena is free for personal, non-commercial use; check its hosted API terms before publishing, monetising, or using it commercially. Hero names, portraits, items, and game data remain Moonton's (or collaborators') property.

---

## Model

The model answers one question: **for a completed 10-hero draft (5v5), what is the estimated win probability for team A?**

### Features (all antisymmetric under swapping A and B)

1. **Hero strength** — one learned weight per hero (133 hero indicators: +1 on A, −1 on B). Weights are regularised toward the current Mythic hero prior so rare pro picks fall back to the ladder.
2. **Mythic meta prior** — sum of shrunk Mythic win-rate log-odds on A minus B. Shrinkage uses pick rate as a confidence proxy: `win_logit * pickRate / (pickRate + 0.02)`.
3. **Ally synergy** — sum of reliability-weighted teammate deltas within A minus within B. Moonton deltas are symmetrised across both heroes' lists and multiplied by `sqrt(rel_i * rel_j)`.
4. **Counter edge** — `Σ_{a∈A, b∈B} 0.5 * (c(a,b) − c(b,a)) * sqrt(rel_a * rel_b)` from Mythic counter deltas; antisymmetric by construction.
5. **Composition** — counts of Tank, Fighter, Assassin, Mage, Marksman, Support on A minus B (multi-role heroes count once per listed role).

There is **no intercept**, and all features negate when teams swap, so the model always satisfies `p(A beats B) + p(B beats A) = 1`. Calibration is a single temperature (no intercept), preserving symmetry.

### Training and validation

- Target: MPL game winner (team1 = 1 vs team2 = 0). Pro records show final lineups, not pick order or bans, so the model cannot learn pick order or side advantage.
- Optimiser: L2-regularised logistic loss with L-BFGS (`scipy.optimize`), analytic gradient. Hero weights are shrunk toward `gamma × Mythic prior`; composition/pair/meta coefficients toward zero. Feature scales for non-hero terms are training-fold standard deviations. Grid over `gamma ∈ {0.5, 1, 2}`, `L2 hero ∈ {1, 3, 10}`, `L2 other ∈ {3, 10, 30}` selected by out-of-fold log loss.
- Cross-validation: **5 grouped folds by series**, with whole series kept in one fold. Out-of-fold logits are temperature-calibrated (no intercept).
- Baselines on identical folds: constant 50% probability; Mythic prior only (one fitted scalar on the combined prior, then temperature); hero indicators only (L2, then temperature).
- Secondary check: chronological holdout — earliest 80% of series train, latest 20% test (108 test games), using the CV-selected hyperparameters and CV temperature.

### Snapshot metrics (2026-12-15, 452 games / 200 series)

| Check | Log loss | Brier | Accuracy | Games |
| --- | ---: | ---: | ---: | ---: |
| **Cross-validation (calibrated)** | **0.6850** | **0.2460** | **53.3%** | 452 |
| Constant 50% probability | 0.6931 | 0.2500 | 56.0% | 452 |
| Mythic prior only | 0.6884 | 0.2476 | 54.9% | 452 |
| Hero strength only | 0.6932 | 0.2500 | 48.2% | 452 |
| Chronological holdout (344 train) | 0.6982 | 0.2524 | 54.6% | 108 |

Selected settings: `gamma = 2.0`, `L2 hero = 10.0`, `L2 other = 30.0`, temperature `0.681`, 5 folds, seed 17. `heroCoverage`: 99 of 133 heroes appeared in at least one training lineup.

Calibration bins (out-of-fold):

| Estimated range | Games | Mean estimate | Observed win rate |
| --- | ---: | ---: | ---: |
| 30–40% | 26 | 38.1% | 38.5% |
| 40–50% | 202 | 45.9% | 54.5% |
| 50–60% | 194 | 54.2% | 58.2% |
| 60–70% | 30 | 62.2% | 66.7% |

**Honest reading:** with 452 pro games and 133 heroes, the signal is small. Cross-validation log loss beats constants and the prior-only baseline, but only modestly, and the chronological holdout log loss is slightly worse than constant 50% (0.6982 vs 0.6931). Accuracy is lower than the constant baseline because the constant baseline always takes team1 (which wins 56% of listed pro games) while the symmetric model does not exploit listing order. Treat probabilities as **model estimates of draft strength**, not real win rates. The app displays these numbers, including the weaker holdout row, in **How it works**.

Model artifact: `data/processed/model.json` + `data/processed/model_metrics.json`, merged into `web/data/draft-data.json` as `model` (with `model.metrics`). The browser only evaluates the model; it never trains.

---

## Optimizer

Everything below runs synchronously in the browser on the exported bundle; no network calls happen during a draft.

### Static lane score and neutral completion

- Hero eligibility comes from Rone Arena lane data. For an eligible `(hero, lane)`:
  `staticScore = heroPrior + clamp(laneWinRate − heroWinRate, ±0.03) × pickRate/(pickRate + 0.02)`.
  Missing lane win rate contributes zero lane fit.
- **Neutral completion** fills unknown future picks with an alternating greedy draft: the side with fewer current picks moves next (the first side moves when counts are level); the moving side takes its best available eligible hero for an open lane, ties by score → lower hero ID → lane order (`Roam, Jungle, Mid, Gold, Exp`). If the moving side has no legal hero, completion throws `Cannot complete draft`.
- Because the first side moves first when counts are level, a single completion carries a small first-mover edge. `valueForUs(A, B)` therefore averages both starting orders:
  `0.5 × (p(us wins | us-first completion) + 1 − p(enemy wins | enemy-first completion))`.
  This guarantees `value(A, B) + value(B, A) = 1` for every state and makes an empty board exactly 50%.
- Component explanations average each logit term across both starting orders (negated for the opponent-first run), so the bars correspond to the averaged value rather than one arbitrary fill.

An earlier deterministic version resolved simultaneous nominations by comparing sorted hero-ID lists. In browser testing that systematically favoured the side holding lower-ID heroes (every top first pick scored below 50%). Alternating turns plus averaging both starting orders removed that bias; top picks now sit above the 50% baseline when warranted (for example Sun at 53.1%, +3.1 pp in the current snapshot).

### Pick recommendations (`Pick for me`)

For every legal `(hero, open lane)` candidate for our side (or only the focused lane):

1. Add the candidate to our side.
2. Build the opponent's reply shortlist: score the top `max(K, 12)` available heroes by static lane score per open enemy lane by their quick neutral-completion win probability, then keep the top `K` replies (`K = 12`). Ties: hero ID ascending, lane order.
3. Our candidate's value is the **minimum** win probability over those replies (their best answer), each after symmetric neutral completion. The first reply by quick score is the worst for us. If the enemy has no open pick slot, the value is simply the neutral-completion value and the worst reply is `null`.
4. Keep the best lane per hero (ties: probability, pre-reply value, lane order). Sort by probability descending, pre-reply value descending, hero name ascending, lane order. Display the top three as primary cards and the rest as compact rows. Each row shows `Model estimate`, swing versus the current neutral baseline, the worst reply, and a one-line reason summary.

All root candidates are evaluated; only the opponent's reply list is bounded. A lane can be absent from the all-lanes list when every hero eligible there is assigned to a better lane; pick that lane in **Lane focus** to see its candidates.

### Ban recommendations (`Ban for me`)

Available while our side has an open ban slot and the enemy has an open pick slot; otherwise the tab states why it is unavailable.

- Baseline: the enemy's best pick value = maximum over their shortlisted replies of `1 − valueForUs` after that reply plus neutral completion.
- For every available hero (picked/banned heroes excluded, any role/lane): add the ban to our side, recompute the enemy's best reply over an updated shortlist, and report `banValuePp = (no-ban enemy best − enemy best after ban) × 100`.
- Rows show the denied edge, our estimate after the ban and enemy reply, the enemy's best remaining pick, and a reason summary. If a ban would leave no legal enemy pick, the row reports 100% denial.

### Performance

`npm run benchmark` on the current bundle (133 heroes, 7 runs, after warm-up):

| Case | Median | Min | Max |
| --- | ---: | ---: | ---: |
| Pick — empty board (all lanes) | 162.6 ms | 151.2 ms | 212.8 ms |
| Pick — mid-draft (2v2 picks, 3v3 bans) | 44.8 ms | 43.1 ms | 47.4 ms |
| Pick — mid-draft, Mid focus | 13.1 ms | 12.3 ms | 15.2 ms |
| Ban — mid-draft (3 of 5 ban slots used) | 59.4 ms | 57.0 ms | 63.0 ms |

All medians are below the 300 ms target. Timings vary by run and machine; an earlier run measured the empty board at 184 ms.

### Reference builds

Builds come from Rone Arena's published per-hero/per-lane build data: the top build by published pick rate (win rate breaks ties), mapped to real item, emblem, battle spell, and talent names/icons. They are displayed as **reference data**, with the visible label: `Reference build from Rone Arena — not produced by the draft model.` If a lane has no published build, the UI says so and still shows the model detail. For a ban target the build shown is for the hero's highest-static-score eligible lane. The API currently returns three items per build; the app shows exactly what was returned.

---

## What this is not

- Not an official Moonton tool and not connected to the game. There is no OCR, overlay, automatic draft detection, or pick/ban order enforcement — you tap heroes in.
- Not trained on ranked game outcomes (none are public); new heroes or reworks rely on the current Mythic prior until pro data covers them.
- Not a pick-order or blue/red-side model; pro data has final lineups and no side labels.
- Not a full ten-pick game-tree solver; lookahead is one adversarial reply from a bounded shortlist, then neutral completion.
- Not a build optimiser or personal-mastery model. If a suggested hero is outside your comfort pool, use the lane focus and pinned slots to see alternatives.
- Every probability is a model estimate, not a guaranteed win.

---

## Project layout

```text
pipeline/                  Python data + model pipeline
  config.py                endpoints, constants, attribution
  fetch.py                 cached/throttled RoneClient + raw helpers
  refresh.py               one-command fetch -> build -> train -> export
  fantasy.py               hero/rank/lane/pair/build parsers
  pro.py                   MPL schedule/detail parser + PH inference
  build_dataset.py         assembles data/processed/*
  train_model.py           features, grouped CV, calibration, metrics, CLI
  export_app.py            bundle builder + atomic directory export
  tests/                   50 unittest tests (fixtures mirror real API shapes)
data/
  raw/                     git-ignored raw API cache
  processed/               committed processed datasets + model artifacts
web/
  index.html, styles.css   static UI (no framework/build step)
  js/
    model.js               pure 10-hero evaluator
    engine.js              lane scores, neutral completion, pick/ban optimizer
    explain.js             formatting + breakdown/summary/build lookup helpers
    state.js               immutable draft state + localStorage (de)serialisation
    app.js                 DOM rendering, modals, events, how-it-works content
  data/draft-data.json     generated bundle consumed by the app
  tests/                   43 node:test tests + synthetic bundle helper
scripts/
  serve.mjs                dependency-free static server
  benchmark.mjs            real-bundle performance check
docs/superpowers/          approved design spec + implementation plan
```

Refresh flow: `fetch_all` → `build_all` → `train_and_validate` → `build_bundle` → `export_bundle`. The export writes a staging directory (`web/data.tmp-*`), swaps it with the live `web/data`, and restores the previous directory if the swap fails; a fetch or training failure never leaves the app with a mismatched bundle. Raw and processed files are deterministic apart from generation timestamps.

---

## Troubleshooting

- **`Could not load draft data. Run the refresh command first.`** — `web/data/draft-data.json` is missing or invalid. Run `npm run refresh` (or check that `npm run dev` was started from the repo root).
- **First refresh takes minutes / data looks stale** — a full fetch requests ~800 endpoints sequentially to respect Rone Arena's rate limit. Raw responses are cached under `data/raw/`; reruns reuse them and skip HTTP unless `--force` is passed. If the snapshot date in the header is old, run `npm run refresh -- --force`. If the upstream returns 429 or 503, the client backs off and retries; if a run is interrupted, rerun `npm run refresh` and cached responses are reused.
- **Refresh failed mid-way / want to keep the old bundle** — `npm run refresh -- --allow-stale` keeps the previous `web/data` and reports the error. Fix connectivity/upstream and rerun.
- **`py` cannot find numpy/scipy/requests** — use `.venv\Scripts\python` directly (for example `.venv\Scripts\python -m pipeline.refresh`), or run `npm run refresh`, which uses the virtual environment.
- **Port 5173 in use** — set `PORT` in PowerShell before `npm run dev` (for example `$env:PORT=5174; npm run dev`).
- **Portraits or item icons do not load** — images are remote URLs from Rone Arena/Moonton through `wsrv.nl`; offline or blocked image hosts show initials or fallback tiles while names, builds, and recommendations keep working.
- **Slow recommendations on an older laptop** — the app recomputes synchronously on board/tab/focus changes; typical mid-draft updates are tens of milliseconds, while an empty 133-hero board is the largest case (~160–185 ms median on the test machine). `npm run benchmark` checks the 300 ms median budget.
- **Data accuracy or ladders changed** — run `npm run refresh -- --force` (then `npm test`). Unresolved pro hero names appear in `data/processed/dataset_summary.json` under `unresolvedHeroes`; add normalized aliases in `pipeline/config.py` (`HERO_NAME_ALIASES`) with a regression test.

---

## Credits

- **Data:** Rone Arena API (https://arena.rone.dev) — Moonton game data and official MPL ID/PH/MY sites. Game data © Moonton. Not affiliated with Moonton.
- **MLBB** and all hero names, images, items, and related assets are trademarks/copyright of Moonton and their respective rights holders. This project is a personal, non-commercial fan tool.
