# Draft Room · MLBB Draft Assistant

A local, second-screen draft assistant for **Mobile Legends: Bang Bang** ranked (Mythic) drafts. Log the bans and picks on your laptop as they lock in; Draft Room suggests what to pick for any open lane (or one lane), what to ban, why it recommends it, how the draft shapes up by CC and game length, and which published build to use.

It combines a **trained, calibrated draft model** (Liquipedia MPL pro draft outcomes + current Mythic aggregate stats) with **bounded enemy-response lookahead**, running entirely in your browser after one data refresh.

Version 3 (Phase 2 — Engine Upgrade) adds:

- **Typed-array fast evaluator (`Float64Array`)**: compiles hero weights, dense `H×H` ally/counter matrices, and per-hero vectors once per bundle (`WeakMap` cached) and runs allocation-free neutral completion — cutting empty-board Strategy latency from 232.4 ms to 41.0 ms (5.7×) and mid-draft Ban latency from 51.3 ms to 1.1 ms (46×).
- **Lens-, counter- & synergy-aware reply shortlist**: ranks enemy replies by lens-specific lane priority (`pro` weights under `Pro · MPL`), plus direct counter (+6) and ally synergy (+4) expansions so niche counters (such as Diggie vs Atlas) are never pruned.
- **Multi-threat ban denial**: ranks bans by exponentially weighted denial (`decay = 0.65`, top `M = min(10, openSlots × 2)`) over the baseline enemy threat pool (collapsing to exact `max_1` at 1 open enemy slot), eliminating flat ties and negative ban artifacts.
- **Blind-pick safety (`counterDropPp`)**: badges primary Pick cards (`Safe blind` ≤ 1.0 pp, `Counterable` ≥ 2.5 pp) and reports exact worst-reply counter drop in Hero detail on counter-aware lenses (`Ranked · Mythic`).
- **Flex lane swaps & `Enemy Flex` tray (state v4)**: one-click lane moves and mutual swaps on multi-lane pick slots, plus an `Enemy Flex (lane TBD)` strip backed by exact backtracking lane assignment (`resolveEnemyFlex`) integrated across recommendations, prediction, and Strategy.

Version 3 (Phase 1 — Model v3) added:

- **Dual-lens model (`Ranked · Mythic` / `Pro · MPL`)**: switch between the default current-patch Mythic empirical model (active hero priors, ally synergies, enemy counters, and frontline/hard-CC guardrails) and the Elo-deconfounded, recency-weighted MPL S16–S18 pro model.
- **Per-slot Mythic shrinkage calibration (`META_PICK_SHRINK = 0.002`)**: aligns reliability shrinkage with Rone's per-slot appearance rates (`sum == 1.0`), restoring niche counter-picks (such as Diggie vs Atlas).
- **Pre-series Team Elo de-confounding & unseen-hero fallback**: controls for team skill during pro training (`elo_diff = 0` at draft inference) and gives the 16 MPL-unseen heroes a scaled Mythic-prior fallback instead of `0.0`.
- **State v3/v4 (`modelLens`, `enemyFlex`)**: persists the active model lens and unplaced enemy flex picks cleanly and migrates v1/v2/v3 saved drafts automatically.

Version 2 added:

- **Liquipedia MPL S16–S18 pro dataset** (1,607 valid games / 614 series; CC BY-SA 3.0) in place of Rone Arena esports ingestion.
- **Duplicate bans**: ranked bans are blind, so both teams can ban the same hero. Both ban slots are consumed, the hero is removed once, and the duplicate is marked **WASTED**.
- **Ban priority**: priority tiers, threat context (Mythic ban/pick rate), blind-ban-wave note, and a default `Prioritise ban` flow that starts on Ban and switches to Pick at the first pick.
- **My pool**: three comfort tiers (Main / Comfort / Learning) with ranking-only bonuses, optional pool-only filtering, and pool badges.
- **Meta & pool** modal: sortable/filterable table with Mythic and pro stats, CC traits, timing shape, and pool controls.
- **Draft strategy** tab: team comparison (roles, frontline, CC/hard CC, early/late win rates), deterministic advice bullets, pool availability, and compact pick/ban plans.
- **Win/lose draft prediction**: a live **WIN / LOSE / EVEN** call with strength label and win estimate in the prediction bar under the board and in the Strategy tab. Partial boards are filled by neutral completion; a completed 5v5 board equals the calibrated 10-hero model estimate.
- **Hero insights**: CC and hard-CC counts derived from Moonton skill tags/descriptions, plus historical win rate by game length for every eligible lane.
- **Original synthesized sound cues** via Web Audio with a mute toggle (no Moonton or external audio files).

> Personal, non-commercial project. Not affiliated with Moonton.
> Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.
> Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.
> CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).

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

`npm run refresh` is **cache-first**: it only makes HTTP requests for raw responses that are not cached yet. Rone Academy/live-data fetches no longer include esports requests; the pro dataset is the committed `data/external/liquipedia_mpl_drafts.csv` (see `data/external/SOURCES.md`). A first full refresh makes ~731 Rone requests (6 global calls plus teammates, counters, hero detail and lane timeline/build calls per hero; sequential and throttled). Repeat runs are fast and keep their original snapshot date. To pull fresh Rone data before a session, run `npm run refresh -- --force`.

CI: GitHub Actions runs `.github/workflows/ci.yml` on every push/PR (Python unittest suite + external source-manifest rebuild + Node test suite). The separate `Weekly meta snapshot` workflow (`.github/workflows/meta-weekly.yml`) refreshes dated meta snapshots every Monday 09:00 Asia/Kuala_Lumpur and commits changes.

Optional checks:

```powershell
npm test            # 133 JS unit tests (model, neutral completion, optimizer, prediction, state, pool, strategy, meta, sounds, explanations, server)
npm run benchmark   # real-bundle optimizer latency check (includes the empty-board strategy scenario)
.venv\Scripts\python -m unittest discover -s pipeline\tests -v   # 117 Python tests
```

### How to use it during a draft

1. **Fresh draft / controls.** `Prioritise ban` is on by default: a fresh board opens on **Ban for me**, with tabs in the order `Ban for me`, `Pick for me`, `Draft strategy`. While auto-tab is active, the first pick (either side) switches to **Pick for me**, and clearing picks returns to Ban. Clicking any tab manually stops auto-tab until **Reset** (or until you toggle `Prioritise ban` back on). **Lane focus** and **Your side** (`Blue` / `Red`) are display/filter controls; the model treats both teams symmetrically.
2. **Log bans, picks, flex swaps, and Enemy Flex.** Log bans with `+ Ban` and picks by tapping a lane slot and searching for the hero. The lane picker lists heroes usually played in that lane; turn on **Off-lane heroes** to log an off-meta pick (e.g. a tank in Mid). Off-lane picks are marked `Off-lane` on the slot, count fully in the win estimate, and show timing and build data from the hero's usual lane. Filled pick slots show compact `⇄ Lane` buttons to move a hero to one of its usual lanes (empty, or swapping with a hero usually played in the slot being left), which also moves an off-lane pick back. When the enemy drafts a flex pick whose lane isn't confirmed yet, add it via `+ Flex` in the **Flex (lane TBD)** strip; the engine resolves it into the enemy's optimal open lane automatically, and you can lock its lane in one click when confirmed. Because ranked bans are blind, the picker for a ban lets you log a hero already banned by the *other* team: both chips are marked **WASTED**, the board and Ban tab show `Wasted bans: {Hero} (banned by both teams)`, each side consumes one ban slot, and the hero is unavailable to picks once.
3. **Ban tab.** Rows are sorted by multi-threat denied edge (weighted denial across the enemy's top threat pool, collapsing to exact best-pick denial when 1 enemy slot remains) and labelled `Top priority` (ranks 1–3), `High priority` (4–6) or `Situational` (7+). Each row shows the denied edge, Mythic ban/pick rates, our estimate after the ban plus reply, the enemy's best remaining pick, and a reason summary. A blind-wave note reminds you that both teams can ban the same hero while the enemy has fewer than three bans logged.
4. **Pick tab.** Read the top cards (top three primary, then compact rows): model estimate, swing versus neutral completion, worst reply, blind-pick safety badge (`Safe blind` / `Counterable` on counter-aware lenses), and a main reason. Select a row for details (including exact `Counter drop: −X.X pp`). **Prefer my pool** is on by default: heroes in your pool get a ranking-only boost (`Main +2.0`, `Comfort +1.0`, `Learning +0.5` percentage points), shown with `MAIN` / `COMFORT` / `LEARNING` badges; the displayed model estimate itself never changes. **Pool only** filters the list to heroes in your pool; with an empty pool the tab explains how to add heroes instead of silently showing everything. The picker has a transient `My pool only` checkbox.
5. **Hero detail.** For the selected hero: model estimate/ban details, **My pool** buttons (`Not in pool` / `Main` / `Comfort` / `Learning`), CC skills / hard CC chips plus hard-CC types and speciality, a historical win-rate-by-game-length bar chart with early (10–14 min) and late (18+ min) badges and shape versus the lane total, component breakdown, and the published reference build. Hard-CC count enters the `Ranked · Mythic` lens as a small diminishing-returns guardrail (`0.04`) and is part of the shared v3 feature contract; game-length curves and speciality remain analysis heuristics in the UI.
6. **Meta & pool.** Opens from the header. Search by name, filter by lane or role, sort by Mythic/pro rates, presence, CC/hard CC, early shape or late shape (ascending/descending; missing values always last), and set pool tiers directly in the table. Includes source notes, definitions and the pool bonus legend.
7. **Win/lose draft prediction.** The prediction bar under the board (and the Strategy tab card) shows a live **WIN / LOSE / EVEN** call with your estimated win chance, margin versus even, and a strength label (`Near coin flip`, `Slight edge/deficit`, `Clear edge/deficit`, `Strong edge/Steep deficit`). A partial board is completed neutrally and averaged over both starting orders; a completed 5v5 board equals the calibrated model estimate. Empty board waits for picks or bans; it is an estimate, not a guarantee.
8. **Draft strategy tab.** Covers the whole board regardless of lane focus and pool-only filtering. It shows `Draft read · based on X/5 picks each`, the prediction card, timing coverage, a Your team / Enemy / Diff comparison table (picks, roles, frontline, CC skills, hard CC skills, early/late win rate), deterministic bullets (timing, hard CC, frontline, wasted bans, pool options, scope note, pick/ban plan), and compact plan chips. Its pick plan covers all lanes and respects `Prefer my pool` ordering; `Pool only` never empties the strategy plan. It is a heuristic team read, not a match simulation.
9. **Undo / Reset.** `Undo` (50 states, in memory) restores **board picks/bans only** from snapshots; it never reverts preferences, pool tiers, or your current tab. If auto-tab is active and `Prioritise ban` is on, Undo recomputes the tab for the restored board. `Reset` clears picks/bans and selection, keeps preferences, sets the tab according to `Prioritise ban`, re-enables auto-tab, and is itself undoable.
10. **Persistence.** Draft state and preferences persist under `localStorage` key `mlbb-draft-assistant:v1` with schema `version: 4` (v1, v2, and v3 saved drafts migrate cleanly to v4 with `modelLens: "ranked"` and `enemyFlex: []`; malformed/stale data is sanitised, unknown versions load an empty draft). Pool tiers persist separately under `mlbb-draft-assistant:pool:v1`, and logged game results under `mlbb-draft-assistant:results:v1` (newest 500 games; Reset and Undo never touch them). Preference defaults: `modelLens: "ranked"`, `preferPool: true`, `poolOnly: false`, `prioritizeBan: true`, `soundsEnabled: true`.
11. **Sounds and How it works.** Header `Sounds: On/Off` toggles original synthesized Web Audio cues (`pick`, `enemyPick`, `ban`, `duplicateBan`, `undo`, `reset`); audio context is created lazily on interaction and all audio errors are non-fatal. **How it works** shows both data sources, counts, validation metrics, calibration, model settings, limitations, attributions and the sound note.
12. **Quick entry.** Start typing anywhere on the page (or press `/`, or click `Quick entry (/)`) and a bar opens under the header with the board still visible. Hero names match by nickname (`yss`, `gwen`, `pnk`, `esme`), initials (`yz`), any word of the name, and small typos (`kagrua`); the same matching now works in the lane picker and the Meta & pool search. Up to five matches show what Enter will do; heroes that cannot take that action are greyed out with the reason. Enter logs the highlighted hero, ↑/↓ move the highlight, Esc closes. The bar stays open for the next hero and confirms each entry (`Fanny → Jungle`).

    | Type | Does |
    |---|---|
    | `fanny` / `fanny jungle` | pick for your team, best open lane / that lane |
    | `e kagura` / `e kagura mid` | enemy pick, best open lane / that lane |
    | `f chou` | enemy flex pick (lane TBD) |
    | `b lolita` / `eb lolita` | your ban / enemy ban |
    | `u` or `undo` | undo |

    Lane words: `roam`, `jungle` (`jg`, `jung`), `mid`, `gold` (`gl`), `exp` (`xp`). `Ctrl+Z` / `Cmd+Z` outside text fields also undoes.
13. **My results.** Once both teams have 5 picks (no pending Enemy Flex), the prediction bar shows `Result: Won · Lost`. Tapping one logs the game with the app's estimate at that moment; tapping the other on the same board changes it. `My results` in the header shows your record, how often the app's WIN/LOSE call was right, a table by estimate band (< 45%, 45–50%, 50–55%, ≥ 55%), the last 20 games with delete buttons, `Export CSV` and `Clear all`. Under 20 games it says the sample is too small to judge.
14. **Copy link.** Copies a link that holds the board (side, lens, picks, flex, bans; not your preferences or pool). Opening it loads that board, clears the link from the address bar and keeps your previous board one Undo away; unknown heroes are skipped with a count, and a damaged link changes nothing. The link opens only for someone running this app at the same address. If the browser blocks the clipboard, a box shows the link to copy by hand.

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Serves `web/` on `127.0.0.1:5173` (set `PORT` to change). |
| `npm run refresh` | Runs `.venv\Scripts\python -m pipeline.refresh`: fetch missing Rone live/hero responses (cache-first) → build datasets from Rone + committed Liquipedia CSV → train/validate → export bundle. Replaces `web/data/` only if every stage succeeds. The snapshot date is the fetch date of the oldest raw Rone response used. |
| `npm run refresh -- --no-fetch` | Rebuild/train/export from cached Rone raw data and the committed Liquipedia CSV. |
| `npm run refresh -- --no-train` | Reuse the existing processed model artifact (still re-exports the bundle). |
| `npm run refresh -- --allow-stale` | On failure, keep the previous bundle and exit 0 with the error printed. |
| `npm run refresh -- --force` | Ignore cached Rone responses and refetch them (the Liquipedia CSV is a committed external input, not fetched by refresh). |
| `npm run train` | Re-run only training/validation on existing `data/processed/` inputs. |
| `npm test` | Node's built-in test runner over `web/tests/*.test.mjs`. |
| `npm run benchmark` | Times optimizer calls (and the empty-board strategy path) on the real bundle and checks the 300 ms median budget. |
| `npm run data:build` | Validates the external source manifest, parses the historical Liquipedia dataset and the MPL ID S18 tables, catalogs the Rone OpenAPI surface, and writes `data/processed/external_data_summary.json` plus the historical/scraped datasets. |
| `npm run data:rones` | Fetches unused public Rone Arena hero/academy/esports endpoints into `data/raw/` (cached; no app bundle change) and writes a compact `rone_extras_summary.json`. Supports `--scope all|global|heroes|esports`, `--league id|ph|my|kh` and `--max-fetches N` for smaller cache-first batches. |
| `npm run data:meta` | Collects a fresh dated weekly meta snapshot (25 rank windows across epic/legend/mythic/honor/glory ? 1/3/7/15/30 days + patch version) into `data/external/rone_weekly_meta/`, rewrites `history.csv` and updates `data/processed/rone_weekly_meta_summary.json` with week-over-week movers. Run weekly; use `--force` to refetch the same UTC date. GitHub Actions workflow `.github/workflows/meta-weekly.yml` runs it Mondays 09:00 Asia/Kuala_Lumpur. |
| `npm run data:tournaments` | Indexes all Liquipedia S/A/B/C tournament pages through the MediaWiki API into `data/external/liquipedia_tournament_catalog.json` (does not scrape every page's drafts). |
| `npm run data:train-history` | Reproduces the combined historical+current model experiment (not the shipped app model) and writes `data/processed/model_historical_experiment.json`. |
| `npm run data:liquipedia` | Scrapes current S-Tier tournament stage wikitext through the Liquipedia MediaWiki API (serialized, ≥3 second gap) into `data/external/liquipedia_s_tier_2025_2026_games.csv`; rerun `data:build` afterwards. |

`py` is only used to create the virtual environment. `npm run refresh` / `npm run train` invoke `.venv\Scripts\python` because system `py` does not have the project dependencies.

---

## Data

The delivered app is fed by two live sources; the data-expansion layer adds the historical/pro/static datasets below:

| Data | Source / endpoint | Used for |
| --- | --- | --- |
| Hero list, roles, lanes, portraits | Rone Arena `/heroes`, `/heroes/positions`, fallback `/academy/heroes/{id}/lane` | Hero metadata, lane eligibility |
| Mythic ranked rates | Rone Arena `/heroes/rank?rank=mythic&days=7` | Win/pick/ban rates, shrunk hero prior, ban/pick threat context |
| Hero skills/tags/speciality | Rone Arena `/heroes/{id}` (cached as `hero_{id}_detail`) | CC skills, hard-CC counts/types, speciality |
| Teammate + counter pair deltas | Rone Arena `/academy/heroes/{id}/teammates`, `/counters` (Mythic) | Shrunk ally synergy and enemy counter features |
| Lane-specific win rate + timeline | Rone Arena `/academy/heroes/{id}/win-rate/timeline?lane={lane}&rank=mythic` | Static lane fit, lane total win rate, game-length `time_win_rate` curves |
| Recommended builds | Rone Arena `/academy/heroes/{id}/builds?lane={lane}&rank=mythic&size=3` | Reference builds (top build by published pick rate) |
| Equipment, spells, emblems/talents | Rone Arena `/academy/equipment`, `/academy/spells`, `/academy/emblems` | Resolving build item/spell/rune names and icons |
| Pro draft outcomes (training + pro hero stats) | Committed `data/external/liquipedia_mpl_drafts.csv` — mirror of Liquipedia MPL data (PH, ID, MY S16–S18), **CC BY-SA 3.0** | 1,607 valid games for model training and per-hero pro pick/ban/win/presence stats |

Rone esports ingestion is **retired** in v2: `pipeline/pro.py` and its tests were removed, refresh makes no `/esports/...` requests, and old raw esports cache files (if present under `data/raw/`) are ignored. Liquipedia is the sole pro outcome training source, avoiding overlap between sources.

**Liquipedia dataset:** `data/external/liquipedia_mpl_drafts.csv` (413,926 bytes, 1,620 rows; SHA-256 `0bd26396f1737c776c8a307309d85c815cae12e9aa1881ec9b098e2ad117d997`), retrieved 2026-12-15 from `https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv`, a mirror of Liquipedia Mobile Legends data (https://liquipedia.net/mobilelegends), licensed CC BY-SA 3.0. See `data/external/SOURCES.md` for provenance, license and limitations.

`pipeline/liquipedia.py` validates each row deterministically:

- Keeps a row only with exactly five non-empty distinct picks per side, picks disjoint between sides, no hero both picked and banned, and five non-empty distinct bans per side.
- **13 of 1,620 rows are skipped** (`pick_and_ban` 8, `dup_ban_same_team` 3, `dup_pick_team` 2) → **1,607 valid games / 614 series**.
- Duplicate bans **across teams** are valid (blind ranked bans) and kept.
- An unresolved ban name (`val`, one occurrence) is omitted from hero ban counts without dropping its game and listed under `proData.unresolvedBanNames`.
- Dates handle ISO prefixes, full/abbreviated months and spacing variants (`August 22, 2025 - 17:00`, `September 6,2026 - 17:00`, `August 23 , 2026 - 17:00`, `Sep 11, 2026 - 17:00`, `2025-06-29 - 12:30`) → `YYYY-MM-DD`.
- Series grouping key: league + season + page + date-only + sorted team pair; `MM:SS` durations parse to seconds.

**Snapshot in this repository (2026-12-15):**

- **133 heroes**, **1,607 valid pro games** from **614 series**.
- Leagues: Philippines 515, Indonesia 624, Malaysia 468. Seasons: S16 513, S17 538, S18 556. Date range: 2025-06-29 → 2026-11-08. Blue side win rate: **52.46%** (shown as context; not a model input).
- **117 of 133 heroes** appear in at least one valid training lineup. The other 16 have no pro picks: 15 never appear in any pick or ban, while Natalia appears only as a ban. Unseen heroes rely on the current Mythic prior for hero strength. `unresolvedBanNames: ["val"]`, `unresolvedPicks: []`, skipped rows by reason above.
- Hero enrichment: 101 heroes have at least one `CC`-tagged skill, 96 have at least one hard-CC skill, all 133 have game-length curves in their eligible lanes, and all 133 have pro stat rows (zero values for unseen heroes).
- **133 hero reference-build entries** covering **163 hero-lane builds**.

### Additional external datasets (data coverage expansion)

The app's model still trains on the current MPL S16–S18 CSV, while the following extra sources are validated, processed and kept available for analysis/model experiments. All files are hashed in `data/external/source_files.json` and documented in `data/external/SOURCES.md`.

Combined pro-draft coverage is **29,160 deduplicated games**: 13,611 historical (13,607 unique draft keys) + 4,336 current pro (1,607 base MPL S16-S18 + 2,729 S-tier supplement) + 24,995 scraped Liquipedia games across S/A/B/C batches, after canonical date+lineups+result deduplication (4,326 overlap current pro, 8,743 overlap historical, 707 duplicate/later-scraped keys). The old additive 19,778 core formula is retained as `combinedProGamesCoreFormula`. Sources remain stored separately for era evaluation.

| Dataset | Source / license | Scale / use |
| --- | --- | --- |
| Historical Liquipedia tournament games | [LiTianYeoh/MLBB_Tournament_Analysis](https://github.com/LiTianYeoh/MLBB_Tournament_Analysis), derived from Liquipedia, CC BY-SA 3.0 | 13,971 raw rows → **13,611 valid games / 178 tournaments**, 2017-09-01 → 2024-04-21; side, picks, bans, results, duration, patch, tournament tier |
| MPL Indonesia S18 relational tables | [strng-fer/MPLAnalisis](https://github.com/strng-fer/MPLAnalisis), data CC BY 4.0 from id-mpl.com | **21 tables / 12,858 rows**: 215 games, 2,150 player-game box scores, draft rows, hero matchups/synergy, head-to-head, team form, standings |
| MPL Malaysia player/match detail | [Izzat2712/mpl-my-stats](https://github.com/Izzat2712/mpl-my-stats), AGPL-3.0 repository/data | **181 series / 438 games / 4,380 player-game rows / 15 teams** for MPL MY S16?S18; bans, hero picks, K/D/A, items/emblems/runes, rosters, transfers |
| MLBB static attributes | [p3hndrx/MLBB-API](https://github.com/p3hndrx/MLBB-API), MIT | **134 heroes, 89 items, 7 emblems, 26 talents** with base stats/growth/skill metadata and item/emblem modifiers |
| Rone expanded live analytics | Rone Arena public endpoints | 133 heroes with stats/trends/relations/skill combos/compatibility/recommended; **35 global endpoints** including 25 rank snapshots (epic/legend/mythic/honor/glory ? 1/3/7/15/30 days); 4 esports leagues with **200 match details, 35 team details and 96 Cambodia player details** |
| Rone weekly meta snapshots | Rone Arena public `/heroes/rank` + `/academy/meta/version` | Dated snapshots in `data/external/rone_weekly_meta/` with **25 rank windows / 3,325 hero rows per week**, patch version list, long-format `history.csv` and week-over-week movers in `data/processed/rone_weekly_meta_summary.json`; scheduled weekly via `npm run data:meta` |
| Rone Arena OpenAPI catalog | [arena.rone.dev/api/openapi.json](https://arena.rone.dev/api/openapi.json) | **93 paths / 94 operations** (88 GET, 6 POST; 79 public GET, 12 currently consumed by the app); auth endpoints flagged |
| Liquipedia tournament index | Liquipedia MediaWiki API, CC BY-SA 3.0 | **1,504 tournament pages** (S 53, A 306, B 617, C 528) |
| Current S-Tier Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **3,509 valid games / 1,360 series / 27 tournaments**, 2024-03-08 to 2026-11-15: M6/M7, MSC 2024-2026, MPL PH/ID/MY S13?S15, MPL SG S10?S12, MPL KH S9?S11, Games of the Future, Women's Invitational/International, NACT, Copa da Freya, SILAB; pick/ban/winner per map |
| A-Tier 2025-2026 Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **1,051 valid games / 373 series / 26 tournaments**, 2025-03-04 to 2026-12-13: MCT 2026 Americas/East Asia/SEA/Laos, CBDEL 2025, ESL Snapdragon 2025 Masters, Games of the Future 2025, MLBB China Masters 2025 S1, MLBB Super Cup Invitational 2025, SIBOL/SEA Games/Asian Games/Vietnam selections; pick/ban/winner per map |
| Older A-Tier Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **4,228 valid games / 1,730 series / 32 tournaments**, 2017-09-01 to 2026-10-31: 43 selected titles (MSC 2017-2022, MLBB Continental Championships S1-S8, ONE Esports MPL Invitational 2020-2023, China Masters S2-S3, NACT 2023-2024, MPL LATAM/MENA/Indonesia S7-S12); 1,917 games overlap historical drafts; 0 skipped/unresolved |
| MPL league seasons A-Tier Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **5,778 valid games / 2,328 series / 41 tournaments**, 2018-01-13 to 2026-11-08: 42 titles attempted (MPL Indonesia S1-S6 + S16-S18, Philippines S1-S12 + S16-S18, Malaysia S7-S12 + S16-S18, Singapore S1-S9); 3,762 overlap historical, 1,593 overlap current pro, 420 unique added; 0 skipped/unresolved |
| A-Tier regional leagues/seasons scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **2,986 valid games / 1,315 series / 27 deduplicated tournaments**, 2020-07-03 to 2026-11-30: 67 titles attempted (MLBB Super League Myanmar/Thailand, Liga Latam, ML Masters, MPL Cambodia/MYSG/Myanmar/MENA, MSL, MTC Turkiye, SEA Games, MPLI 4 Nation Cup, BetBoom); 807 historical overlaps, 2,179 unique added; 1 skipped pick/ban conflict |
| Remaining A-Tier Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **819 valid games / 359 series / 31 tournaments**, 2018-07-06 to 2026-08-23 from the final 104 A-tier pages (ESL Snapdragon, MPL qualifiers, IESF/Brazil and regional pages, V-Code, Phygital Games); 92 historical + 4 current overlaps, 723 unique added; completes **306/306** A-tier titles |
| Older B/C-Tier cached scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **1,704 valid games / 812 series / 34 tournaments**, 2023-02-08 to 2025-01-05 from 115 older B/C titles (IESF 2023/2024, Liga Esports Nasional 2023/2024, MESL, ESN, Asian Esports Games, Arena Esports, etc.); 416 historical overlaps, 1,288 unique added; 0 skipped/unresolved |
| Older B/C-Tier main events scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **18 valid games / 8 series / 1 tournament** (PLN ICONNET MLBB Championship 2023, 2023-08-13 to 2023-08-26) from 12 titles; all 18 already covered by the cached B/C batch; 0 skipped/unresolved |
| Remaining B/C-Tier 2023-2024 scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **1,236 valid games / 546 series / 34 tournaments**, 2022-11-18 to 2024-12-21 from 79 remaining B/C 2023-2024 titles (MPL Cambodia 2023 Spring, MSC 2023/2024 regional, NACT 2023 Spring, Piala Presiden 2023, Saudi eLeague 2024, Vietnam MLBB Championship 2024, Syberia, T.Y Media, RedONE, etc.); 589 historical + 56 prior-scraped overlaps, 591 unique added; 0 skipped/unresolved |
| B/C-Tier 2022 scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **788 valid games / 361 series / 28 tournaments**, 2022-01-20 to 2022-12-25 from 76 remaining B/C 2022 titles (515 All Stars, IESF 2022, MPL Cambodia Spring/Autumn, MSC 2022 Mekong/Myanmar, NACT 2022, Piala Presiden, SES, Top Clans, Turkiye Sampiyonasi, etc.); 574 historical overlaps, 214 unique added; 0 skipped/unresolved |
| Remaining S-Tier Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **1,137 valid games / 449 series / 20 tournaments**, 2019-11-11 to 2026-06-14: M1-M5 World Championships, MSC/2023, M6 China, M7 Japan, MSC 2024/2025 China/Japan, women's regional pages; all **53/53** catalog S-Tier pages attempted (32 with drafts, 21 without) |
| Selected B/C-Tier 2025-2026 Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **1,469 valid games / 592 series / 34 tournaments**, 2025-01-11 to 2026-12-15: 76 selected top-level B/C-tier titles (Asian Games 2026, China Professional Invitational, IESF 2025/2026, Vietnam MLBB Championship, Saudi eLeague, Liga Esports Nasional, GMX/MLBB Campus, Varsity/University, MLBB Women's regional events, etc.); 0 skipped/unresolved |
| Remaining B/C-Tier 2025-2026 Liquipedia scrape | Liquipedia MediaWiki API, CC BY-SA 3.0 | **272 valid games / 115 series / 18 tournaments**, 2025-05-03 to 2026-12-15 from the remaining 43 B/C-tier 2025-2026 titles (ESN 2026, IESF 2025/2026 regional/women, Liga Esports Nasional 2025, MESL Mandalay, MLBB Women's/Queens Open); 0 skipped/unresolved |

Generated coverage files (see also [docs/data-coverage.md](docs/data-coverage.md)):

- `data/processed/historical_games.json` — 13,611 normalized games for historical analysis.
- `data/processed/historical_hero_stats.json` — historical pick/win/ban/presence per hero.
- `data/processed/historical_team_stats.json` - historical team games/wins/date range/tournament counts.
- `data/processed/liquipedia_scraped_games.json` / `liquipedia_scraped_hero_stats.json` / `liquipedia_scraped_summary.json` - current S-Tier scraped drafts.
- `data/processed/rone_endpoint_catalog.json` — every Rone operation with auth/used status.
- `data/processed/external_data_summary.json` — counts, source hashes, coverage and known-unavailable sources.
- `data/processed/rone_extras_summary.json` - compact summary of the expanded Rone hero/academy/esports fetch (when `npm run data:rones` has run).
- `data/processed/rone_endpoint_coverage.json` - per-operation Rone coverage classification (79 public GETs: 0 unclassified gaps; 1 upstream-offline, 2 list-mirror details, 1 utility).
- `data/processed/liquipedia_tournament_coverage.json` - per-tournament Liquipedia coverage across all 1,504 catalog pages: 748 attempted, 379 with parsed drafts, 756 remaining (S 0 / A 0 / B 404 / C 352). All S-tier and A-tier catalog pages are now attempted.
- `data/processed/liquipedia_overlap_report.json` - canonical draft-key overlap and deduplication report against historical and current pro datasets, plus per-source unique contributions.
- `data/processed/liquipedia_a_tier_games.json` / `_hero_stats.json` / `_summary.json` - A-Tier 2025-2026 scraped drafts, kept separate from the S-Tier training supplement.
- `data/external/rone_weekly_meta/` - dated weekly meta snapshots plus `history.csv`; summary in `data/processed/rone_weekly_meta_summary.json`.

**Known unavailable data:** official Moonton live telemetry/in-game match history; authenticated Rone `/api/user/*` endpoints without a bearer token; Rone `/academy/heroes/ratings/{subject}` (upstream code 10407: endpoint offline; cached index carries the error); Rone Cambodia match details (the public schedule returns `match_id: null` for all 45 matches); authenticated/paid Kaggle/Apify downloads; and a real-time professional match feed beyond public wiki pages. Liquipedia catalog pages not yet scraped (756: B 404 / C 352; S and A tiers complete) are enumerated in `data/processed/liquipedia_tournament_coverage.json`; the MediaWiki API remains available for future targeted batches.

**Snapshot date vs. generation time:** `snapshotDate` is the calendar date of the **oldest raw Rone response used** to assemble the bundle (its `fetchedAt`, including hero detail files). `generatedAt` is when the bundle was built. How it works also shows the oldest → latest fetch timestamps. Rebuilding from cached raw responses (a normal `npm run refresh -- --no-fetch`) updates `generatedAt` but does not advance the snapshot date; use `--force` to refetch Rone upstream data. The pro-data date range, CSV retrieval date and SHA-256 are shown separately under `meta.proData`.

Parsing notes:

- **Hero names:** shared normalization (`pipeline/names.py`) lowercases and strips punctuation and applies `HERO_NAME_ALIASES` (`wu zetian` → `zetian`, etc.).
- **Spell payloads:** Rone's current spell/build payloads keep real names/icons under nested `__data` while outer fields contain `@__data...` placeholders; the parser resolves the nested values and never displays placeholders.
- **Rone fetch:** sequential, throttled to at least 0.25 s between requests, retries 429/5xx with backoff, falls back between the two API hosts, and caches every raw response under `data/raw/` (git-ignored).
- **CC / hard CC:** a skill counts toward `ccSkills` when its Moonton skill tags include `CC` (the `Remove CC` tag alone does not count). A CC-tagged skill counts toward `hardCcSkills` when its description (HTML stripped, lowercased) matches a curated keyword pattern in `pipeline/config.py`: `stun`, `airborne` (knock up/airborne), `knockback` (knocking/knock back), `pull`/`drag`, `taunt`, `fear`, `charm`, `petrify`, `freeze`, `immobilize`/`root`, `suppress`, `sleep`. Negation guards avoid e.g. “interrupted by Suppression” being counted as applied suppression. `softCcSkills = ccSkills − hardCcSkills`; `hardCcTypes` is the deduped sorted list. This is a heuristic layer, not a frame-perfect combat simulator.
- **Timing curves:** each hero-lane timeline response has `time_win_rate` buckets (`10–12`, `12–14`, `14–16`, `16–18`, `18–20`, `20+`). Early = mean of buckets ending at `≤ 14` min (10–12 and 12–14); late = mean of buckets starting at `≥ 18` min (18–20 and 20+). Timing shape is the difference versus the lane's total win rate in percentage points. Labels describe historical win rate by game length, not a causal power spike or pace forecast.
- **Strategy thresholds:** `TIMING_EDGE_PP = 0.75` pp; hard-CC gap threshold ±2 skills (enemy warning / our advantage); light-CC caution when our team has `< 2` hard-CC skills across at least 3 picks; frontline warning when we trail and have fewer than 2 tanks/fighters, with an explicit no-frontline warning at 0 with at least 2 picks.

**Attribution and use:** keep these exact strings with any use:

- `Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.`
- `Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.`
- `CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).`
- `Not affiliated with Moonton.`

Rone Arena is free for personal, non-commercial use; check its hosted API terms before publishing, monetising, or using it commercially. The Liquipedia-derived dataset is CC BY-SA 3.0 and requires attribution and share-alike for derivative data; keep `data/external/SOURCES.md` with the CSV. Hero names, portraits, items and game data remain Moonton's (or collaborators') property. Sound cues are original synthesized Web Audio tones, not Moonton audio.

---

## Model

Draft Room v3 exposes **two antisymmetric model lenses** selectable from the **Model lens** control in the header bar (`Ranked · Mythic` default, or `Pro · MPL`):

1. **Ranked (Mythic) lens (default):** Empirical-Bayes current-patch Mythic draft model combining properly calibrated per-slot hero priors (`META_PICK_SHRINK = 0.002`, matching Rone's per-slot appearance rates which sum to `1.0`), 100%-dense Mythic ally synergy (`×1.80`) and enemy counter (`×2.20`) matrices, and non-linear frontline (`+0.06`) / hard-CC (`+0.04`) guardrails (`temperature = 1.0`). Clearly labeled in the UI as a current-patch Mythic empirical estimate (not fit on ranked game outcomes).
2. **Pro (MPL) lens:** Elo-deconfounded, recency-weighted logistic model trained on Liquipedia MPL S16–S18 outcomes, with a scaled Mythic-prior fallback for the 16 MPL-unseen heroes.

### Features (all antisymmetric under swapping A and B)

Every completed 10-hero draft `(A, B)` shares the same `H + 7` antisymmetric feature contract:

1. **Hero strength** — one weight per hero (133 hero indicators: `+1` on A, `−1` on B).
2. **Mythic meta prior** — sum of shrunk Mythic win-rate log-odds on A minus B: `win_logit * pickRate / (pickRate + 0.002)`.
3. **Ally synergy** — sum of reliability-weighted teammate deltas within A minus within B (`sqrt(rel_i * rel_j)`).
4. **Counter edge** — `Σ_{a∈A, b∈B} 0.5 * (c(a,b) − c(b,a)) * sqrt(rel_a * rel_b)` from Mythic counter deltas.
5. **Non-linear composition** — concave frontline (`min(tanks+fighters, 2)` diff), diminishing-returns hard CC (`ln(1 + hardCcSkills)` diff), and hero early/late game-length win-rate sums (`early_wr`, `late_wr`).

There is **no intercept**; all features negate when teams swap, so both lenses satisfy `p(A beats B) + p(B beats A) = 1`.

### Pro MPL training and variant selection

- **Team-strength de-confounding:** Chronological pre-series Team Elo (`K = 32`, starting `1500`, frozen per `series_id` so games within a Bo3/Bo5 never leak into each other) is fit as an unregularized per-fold offset during training, isolating draft value from team skill (team win rates span 28%–87%). At live draft inference time, `elo_diff = 0`.
- **Recency weighting & tuning:** Exponential date decay (`halfLifeDays ∈ {None, 365, 180}`), L2-regularized logistic loss (`L-BFGS-B`), comparing `full` (`gamma ∈ {0, 0.25, 0.5, 1}`, `L2 hero ∈ {0.3, 1, 3, 10}`, `L2 other ∈ {1, 3, 10, 30}`) against `tunedHeroOnly` on 5 grouped folds by `series_id`.
- **Residual calibration & parsimony:** `Elo + Draft` OOF log-loss applies a residual temperature only to the L2-shrunk draft logit (`expit(elo_logit + draft_logit / T_elo_draft)`); parsimony keeps `hero_only` when within `0.0005` log-loss of `full`. Exported Pro `temperature` is calibrated on standalone `Draft-only` OOF logits (`elo = 0`).
- **Unseen-hero fallback:** When `gamma = 0.0`, the 16 heroes with zero MPL picks receive `fallback_scale × heroPrior` (`scale = 0.082`) instead of `0.0`.

### Snapshot metrics (2026-12-15, 1,607 games / 614 series)

**Ranked (Mythic) lens:** empirical spread across the 1,607 historical 5v5 boards is **41.2%–57.8%** (5th–95th percentile; 1st–99th **37.2%–62.2%**). Cross-checked against MPL outcomes:
- **Latest 20% MPL chronological holdout (352 recent games):** log loss **0.6864**, Brier **0.2467**, accuracy **54.0%** (beating Pro MPL's draft-only holdout because it reflects today's patch).
- **All 1,607 MPL S16–S18 games (includes mid-2025 patches):** log loss **0.6949**, Brier **0.2509**, accuracy **50.8%**.

**Pro (MPL) lens:** selected **`hero_only`** (`gamma = 0.0`, `L2 hero = 0.3`, `halfLifeDays = 180`, `T_draft = 0.395`, `T_elo_draft = 0.365`, 16 unseen heroes with fallback scale `0.082`).

| Check | Log loss | Brier | Accuracy | Games |
| --- | ---: | ---: | ---: | ---: |
| Team Elo only (pre-series baseline) | 0.6571 | 0.2325 | 61.1% | 1,607 |
| **Elo + Draft CV — selected (hero-only)** | **0.6524** | **0.2303** | **62.2%** | 1,607 |
| Elo + Draft CV — tuned full variant (not selected) | 0.6522 | 0.2303 | 62.4% | 1,607 |
| Chronological holdout — Elo + Draft (1,255 train) | 0.6512 | 0.2294 | 63.1% | 352 |
| **Draft-only CV (`elo = 0`) — selected** | **0.6889** | **0.2479** | **53.4%** | 1,607 |
| Draft-only CV (`elo = 0`) — tuned full variant | 0.6891 | 0.2480 | 53.6% | 1,607 |
| Constant 50% probability | 0.6931 | 0.2500 | 52.5% | 1,607 |
| Mythic prior only | 0.6932 | 0.2500 | 50.9% | 1,607 |
| Hero strength only (fixed v1 baseline) | 0.6890 | 0.2479 | 52.6% | 1,607 |
| Chronological holdout — Draft-only (1,255 train) | 0.6884 | 0.2477 | 53.7% | 352 |

Model artifact: `data/processed/model.json` + `data/processed/model_metrics.json`, merged into `web/data/draft-data.json` as `model` (with `model.lenses.{ranked, pro}` and `model.metrics`). The browser only evaluates the model; it never trains.

---

## Optimizer and draft features

Everything below runs synchronously in the browser on the exported bundle; no network calls happen during a draft.

### Win/lose draft prediction

The prediction bar under the board and the Strategy tab show a live **WIN / LOSE / EVEN** call for your team:

- Probability = `valueForUs(ourPicks, enemyPicks, bans)` — any unfilled pick slots are filled by alternating neutral completion, averaged over both starting orders. An empty board waits for picks or bans.
- Completed 5v5 board equals `evaluateBoard` for your side: `p > 50% → WIN`, `p < 50% → LOSE`, exactly `50% → EVEN`.
- Strength labels are descriptive: `Near coin flip` (<1.5 pp from even), `Slight edge` / `Slight deficit` (1.5–5 pp), `Clear edge` / `Clear deficit` (5–10 pp), `Strong edge` / `Steep deficit` (10+ pp).
- It is a threshold call on the same calibrated estimate (not a separate classifier) and is shown with a disclaimer; it is not a guarantee.

### Static lane score and neutral completion

- Hero eligibility comes from Rone Arena lane data. For an eligible `(hero, lane)`:
  `staticScore = heroPrior + clamp(laneWinRate − heroWinRate, ±0.03) × pickRate/(pickRate + 0.002)`.
  Missing lane win rate contributes zero lane fit.
- **Neutral completion** fills unknown future picks with an alternating greedy draft: the side with fewer current picks moves next (the first side moves when counts are level); the moving side takes its best available eligible hero for an open lane, ties by score → lower hero ID → lane order (`Roam, Jungle, Mid, Gold, Exp`). If the moving side has no legal hero, completion throws `Cannot complete draft`.
- Because the first side moves first when counts are level, a single completion carries a small first-mover edge. `valueForUs(A, B)` averages both starting orders:
  `0.5 × (p(us wins | us-first completion) + 1 − p(enemy wins | enemy-first completion))`.
  This guarantees `value(A, B) + value(B, A) = 1` for every state and makes an empty board exactly 50%.
- Component explanations average each logit term across both starting orders (negated for the opponent-first run).
- Banned heroes are collected into a set for the engine: a hero banned by both teams appears once in the unavailable set and is counted once, while state retains both ban slots.

### Pick recommendations (`Pick for me`)

For every legal `(hero, open lane)` candidate for our side (or only the focused lane):

1. Add the candidate to our side.
2. Build the opponent's reply shortlist: combine the top `max(K, 12)` available heroes per flex-compatible open enemy lane (ordered by lens-specific lane priority — `pro` hero weights under `Pro · MPL`, static Mythic lane score under `Ranked · Mythic`) with direct counter (+6 per open lane) and ally synergy (+4 per open lane) candidates whenever the active lens has non-zero counter/synergy weights. When `enemyFlex` heroes are present, enumerate replies jointly with `resolveEnemyFlex` so flex heroes can shift lanes cleanly. Score those candidates by quick neutral-completion win probability (using the compiled `Float64Array` evaluator) and keep the top `K` replies (`K = 12`). Ties: hero ID ascending, lane order.
3. Our candidate's value is the **minimum** win probability over those replies (their best answer), each after symmetric neutral completion. The first reply by quick score is the worst for us. If the enemy has no open pick slot (including when `enemyFlex` fills all remaining slots), the value is the neutral-completion value and the worst reply is `null`.
4. Compute blind-pick safety `counterDropPp = max(0, (preReplyProbability − probability) × 100)` and `counterAware = (|counterScaleW| > 0)` for the active lens, so counter-aware lenses (`Ranked · Mythic`) can badge `Safe blind` (≤ 1.0 pp) and `Counterable` (≥ 2.5 pp) picks without false badges on hero-only lenses (`Pro · MPL`).
5. Keep the best lane per hero (ties: probability, pre-reply value, lane order). Raw sort: probability descending, pre-reply value descending, hero name ascending, lane order.
6. **Pool ranking overlay**: `rankPickRows` filters by `poolOnly` if enabled, then computes `rankingScore = probability × 100 + poolBonusPp`, where bonus is Main `+2.0`, Comfort `+1.0`, Learning `+0.5` pp only when `preferPool` is on and the hero is in the pool. Sort is ranking score descending, then raw probability descending, then hero name ascending, then lane order (with no pool bonuses active, ordering follows the raw engine order). Raw `probability`, `preReplyProbability`, and `swingPp` are never modified. With `preferPool` off or an empty pool, ordering matches the raw model ordering.
7. Display top three as primary cards and the rest as compact rows. Each row shows the unchanged `Model estimate`, swing versus the current neutral baseline, worst reply, blind-pick badge (on primary cards when counter-aware), one-line reason summary, and a pool badge when tiered.

All root candidates are evaluated; only the opponent's reply list is bounded. A lane can be absent from the all-lanes list when every hero eligible there is assigned to a better lane; pick that lane in **Lane focus** to see its candidates.

### Ban recommendations (`Ban for me`)

Available while our side has an open ban slot and the enemy has an open pick slot (`filledEnemyPicks + enemyFlex.length < 5`); otherwise the tab states why it is unavailable:

- **Baseline enemy threat pool:** compute the enemy's ranked shortlist (`topEnemyReplies`) once on the current board (deduped to each hero's best open lane). Let `openSlots = 5 − filledEnemyPicks − enemyFlex.length`, `M = openSlots === 1 ? 1 : min(10, openSlots × 2)`, and `decay = 0.65`. The baseline threat-pool score is the normalized weighted sum `Σ_{r=0..M-1} 0.65^r × p_r / Σ_{r=0..M-1} 0.65^r`, which collapses to exact best-pick (`max_1`) when 1 enemy slot remains.
- **Candidate ban evaluation (estimate):** for every available hero (picked, enemy-flex, and banned heroes excluded), filter that hero from the baseline threat pool and score the top `M` remaining replies against the baseline's fixed denominator (`banValuePp = (baselineThreat − filteredThreat) × 100`). If a ban leaves the enemy unable to complete a lane, the row reports full denial (the entire baseline threat score) with no enemy best reply.
- **Exact refinement:** the leading `k` rows (12 in the app) are then re-scored exactly: the enemy reply search is re-run with the ban in place, so remaining threats are valued on boards where the banned hero can no longer appear in neutral completion. Re-sorting repeats until the top `k` are all exact. Rows carry `exact`; estimates below the top `k` show their denied edge as `≈+x.x pp`.
- Rows show the denied edge, our estimate after the ban and enemy reply, the enemy's best remaining pick, a reason summary, a priority tier (`Top priority` ranks 1–3, `High priority` 4–6, `Situational` 7+), and threat context (`Mythic ban X% · pick Y%`).
- Blind-wave note when the enemy has fewer than 3 bans logged: `Blind ban wave: both teams can ban the same hero. If the enemy matches your ban, it is marked as wasted — the hero is still removed once.`
- Duplicate-banned heroes are excluded from recommendation rows because they are already unavailable.

### Draft strategy (`Draft strategy`)

The strategy read is a deterministic overview over the whole board; it ignores `laneFocus` and `poolOnly` (and adds a scope note when either is active). It computes `recommendPicks` across all lanes and `recommendBans`, pool-ranks the pick plan with `preferPool` only (`poolOnly: false`), then builds:

- Team profiles: picked count, role counts (multi-role heroes count once per listed role), frontline count (heroes with tank or fighter role, once), CC/hard-CC totals and hard-CC types, early/late win-rate averages over picked heroes with curves in their assigned lanes, and timing coverage.
- Bullets in fixed order: **Timing** (needs at least one pick each and early+late for both; ±0.75 pp threshold; combined when both windows lean the same way), **Hard CC** (enemy gap ≥2 warns with Purify/CC-immune suggestion; our gap ≥2 praises setup; light-CC caution below 2 hard-CC skills with ≥3 picks), **Frontline** (trail warning and explicit no-frontline warning), **Wasted bans** (duplicate bans), **Pool options** (top two available pool heroes per open lane, ordered by tier then raw probability then name; lists `none` for empty lanes; `No hero pool saved yet — add heroes in Meta & pool.` when empty), **Scope** note, **Pick plan** (top two all-lane pick rows with raw estimate and pool tier), **Ban plan** (top two ban rows with denied edge, or the unavailable reason).
- Table rows: Picks, Tanks, Fighters, Assassins, Mages, Marksmen, Supports, Frontline, CC skills, Hard CC skills, Early win% (10–14 min), Late win% (18+ min), with Your team / Enemy / Diff columns.
- Empty draft explanation: `Add picks to see the team comparison; timing and CC reads unlock as heroes are logged.`

### Meta & pool modal

- Header button `Meta & pool` opens a dialog (Esc, backdrop, or close button; focus moves to close and returns to the trigger on close).
- Filters: case-insensitive hero search, lane filter, role filter. Sorts (asc/desc toggle; missing values always last in both directions; ties by hero name ascending): Mythic presence (pick + ban, default), Mythic win/pick/ban rate, Pro win/pick/ban rate, Pro presence, CC skills, hard CC, Early shape (pp), Late shape (pp). Early and late shape are separate keys computed on each hero's highest-static-score eligible lane.
- Columns: Hero, Lanes, Roles, Mythic WR/Pick/Ban, Pro WR (picks), Pro Pick/Ban/Presence, CC / Hard CC, Early / Late shape, Pool tier buttons. Unseen pro heroes show `—` for Pro WR and 0% pro pick/ban. Row summary shows `N of 133 heroes`.
- Data never mutates the draft; pool edits persist immediately and rerank picks without retraining.

### Duplicate bans, flex state, preferences and state v4

- State version `4`: `{version, ourSide, ourPicks, enemyPicks, enemyFlex, ourBans, enemyBans, laneFocus, modelLens, tab, selected, preferPool, poolOnly, prioritizeBan, soundsEnabled}`.
- Explicit lanes are trusted: `addPick` with a lane, `movePick`, and `assignEnemyFlex` accept any lane (off-meta lanes happen in real matches), and saved off-lane picks survive reload. `addPick` without a lane picks the hero's best usual lane by static score, skips lanes unplaced Enemy Flex heroes still need, and only then falls back to another open lane. Unplaced Enemy Flex heroes are still only guessed into their usual lanes.
- `movePick(state, bundle, side, fromLane, toLane)` moves a hero into an empty lane or swaps two heroes; enemy moves also verify `canAssignFlex` against `enemyFlex`.
- `addEnemyFlex` / `removeEnemyFlex` / `assignEnemyFlex` manage unplaced enemy flex picks while enforcing exact bipartite lane-assignability (`canAssignFlex`) and total enemy picks (`filledEnemyPicks + enemyFlex.length ≤ 5`).
- `addBan` allows a hero already banned by the other team, rejects duplicate bans on the same side, heroes picked or flexed by either side, and more than 5 bans per side. `addPick` rejects heroes picked, flexed, or banned by either side (union), and picked/flexed heroes cannot be banned.
- Deserializer handles picks first (both sides, de-duplicated), then `enemyFlex` (validated against `canAssignFlex`), then our bans, then enemy bans: shared bans across sides are allowed; within-side duplicates and picked/flexed-hero bans are dropped; each side is capped at 5. v1, v2, and v3 drafts migrate cleanly to v4 (`modelLens: "ranked"`, `enemyFlex: []`); invalid `modelLens` values sanitize to `"ranked"`, and unknown/corrupt input returns an empty v4 draft.
- `desiredTab(hasAnyPick, prioritizeBan)`: `prioritizeBan ? (hasAnyPick ? "pick" : "ban") : null` (where `stateHasAnyPick` counts `ourPicks`, `enemyPicks`, and `enemyFlex`). Auto-tab starts enabled on a fresh draft/reset and stops on manual tab click or saved-draft load; toggling `Prioritise ban` on re-enables auto-tab and applies the desired tab, toggling it off leaves the current tab.
- Undo history stores board snapshots only (`ourPicks`, `enemyPicks`, `enemyFlex`, `ourBans`, `enemyBans`, max 50). Preferences (`modelLens`, `preferPool`, `poolOnly`, `prioritizeBan`, `soundsEnabled`), pool tiers, side, focus and tab are not in history and are never reverted by Undo. On Undo, selection clears; if auto-tab is active (`autoTab && prioritizeBan`) the tab is recomputed for the restored board.
- `resetBoard` keeps preferences/side/lane focus/`modelLens`, clears picks/flex/bans/selection, sets tab to `prioritizeBan ? "ban" : "pick"`, and the app re-enables auto-tab.

### Sounds

`web/js/sounds.js` synthesizes original cues with Web Audio oscillators/gain envelopes (no external audio files): `pick` (rising two-note chime for our pick), `enemyPick` (lower muted tone), `ban` (low thump + click), `duplicateBan` (two descending warning beeps), `undo` (quick descending blip), `reset` (low sweep). `soundForAction(beforeState, action, payload)` maps draft actions; app plays the cue after successful pick/ban logging, undo, and non-empty reset. Toggling sounds on plays a brief confirmation tick. AudioContext is created lazily on first play, suspended contexts are resumed safely, missing/throwing audio APIs are silent no-ops, and `soundsEnabled` persists in the draft state. `Sound cues are original synthesized Web Audio tones, not Moonton audio.`

### Performance

`npm run benchmark` on the current bundle (133 heroes, 7 runs, after warm-up):

| Case | Median | Min | Max |
| --- | ---: | ---: | ---: |
| Pick — empty board (all lanes) | 40.9 ms | 39.1 ms | 45.4 ms |
| Pick — mid-draft (2v2 picks, 3v3 bans) | 17.6 ms | 16.2 ms | 18.7 ms |
| Pick — mid-draft, Mid focus | 4.8 ms | 4.7 ms | 5.4 ms |
| Ban — mid-draft (3 of 5 ban slots used) | 1.1 ms | 1.0 ms | 3.0 ms |
| Strategy — empty board (picks + bans + read) | 41.0 ms | 39.0 ms | 41.5 ms |

All medians are well below the 300 ms target (empty-board Strategy runs in ~41 ms, ~7× inside budget). Timings vary by run and machine. Pool edits rerank pick rows only (no engine recomputation); Meta table rendering is a pure filter/sort over 133 rows.

### Reference builds

Builds come from Rone Arena's published per-hero/per-lane build data: the top build by published pick rate (win rate breaks ties), mapped to real item, emblem, battle spell, and talent names/icons. They are displayed as **reference data**, with the visible label: `Reference build from Rone Arena — not produced by the draft model.` If a lane has no published build, the UI says so and still shows the model detail. For a ban target the build shown is for the hero's highest-static-score eligible lane. The API currently returns three items per build; the app shows exactly what was returned.

### Counter-build swaps

For every hero on your team (locked picks, and pick suggestions as if placed), the hero panel shows a **vs this enemy** block under the reference build: up to two core-item swaps against the enemy picks so far, Enemy Flex heroes included. The Strategy tab adds an enemy summary line (e.g. `Enemy: 3 magic · 2 physical · 1 marksman · sustain (Estes)`), a **Damage mix** row and a **Build swaps** bullet.

- **Data.** Items and their counter tags come from Rone's item catalogue (stats and passive text, never names): anti-heal (Lifebane), magic defence, anti-attack-speed and anti-crit. Which items a hero actually builds comes from player guides (newest game version) plus that hero's final items in **522 pro games** (MPL ID/PH/MY, 14 Aug – 8 Nov 2026, from Rone's esports feed). Each hero's damage type (physical / magic / mixed) and heal/shield tags come from its skill text and official skill tags.
- **Evidence rule.** A threat gets a swap for a role only when pros of that role build the counter at least **5 pp more often** when the threat is present, over at least **30 games**. Only heroes whose main role is marksman count as enemy marksmen (Roger, Edith or Yi Sun-shin do not). Today that covers marksmen (tanks, supports, fighters build Chastise Pauldron) and magic-heavy teams (tanks, fighters; a weak +7 pp). Blade Armor against two marksmen (tanks +17 pp) has only 21 games so far, below the 30-game bar, so it is not shown until more games arrive; the rule is recomputed on every refresh. Burst, tanky and physical-heavy enemies get no swaps: pros do not change items against them. Every swap shows its numbers, e.g. `Pro tanks facing a marksman build it 59% of games (33% without).`
- **Rules.** At most 2 swaps per hero; core item 1 is never swapped; one core item per present threat is kept (`Already in build`), so a second item countering the same threat can be swapped; the swap replaces whichever of core items 2–3 the hero relies on least; the new item must be one players build on that hero (≥ 5% of builds).
- **Anti-heal is a team check.** 98% of pro teams carry an anti-heal item whatever the enemy picks, so when the enemy has a healer or shielder the app checks that someone on your team has one and, if not, suggests it for the hero most likely to build it.
- These are suggestions from item usage, **not a win estimate**: nothing here changes the model, the recommendations or any win%. `npm run refresh -- --no-fetch` rebuilds it all from the cache; a fetching refresh reuses the same `extra_*` cache files as `npm run data:rones`.

---

## What this is not

- Not an official Moonton tool and not connected to the game. There is no OCR, overlay, automatic draft detection, or pick/ban order enforcement — you tap heroes in.
- Not trained on ranked game outcomes (none are public); pro outcomes come from Liquipedia MPL S16–S18 (not ranked play), and heroes unseen in that data rely on the current Mythic prior.
- Not a pick-order model, ban-aware outcome model, player-Elo predictor, or Blue/Red side model: the CSV has no chronological pick order, bans are not model inputs, and side is shown as context only. Pro MPL training uses pre-series Team Elo (`K = 32`) as a training-only de-confounding offset and sets `elo_diff = 0` at draft inference time so both teams are treated symmetrically.
- Not a full ten-pick game-tree solver; lookahead is one adversarial reply from a bounded shortlist, then neutral completion.
- CC/hard-CC counts and early/late timing curves are derived analysis heuristics (from skill tags/descriptions and historical win-rate-by-game-length buckets), not a combat simulator or causal power-spike forecast.
- Pool tiers do not model personal mastery and never change displayed calibrated probabilities; they only reorder pick recommendations. Pool-only filtering and lane focus affect `Pick for me` only; `Draft strategy` covers all lanes.
- Not a build optimiser. If a suggested hero is outside your comfort pool, add heroes to your pool or use lane focus to see alternatives.
- Every probability is a model estimate, not a guaranteed win.

---

## Project layout

```text
pipeline/                  Python data + model pipeline
  config.py                endpoints, constants, attributions, hard-CC patterns, model grids, CSV provenance
  fetch.py                 cached/throttled RoneClient + raw helpers
  refresh.py               one-command fetch -> build -> train -> export (no Rone esports calls)
  fantasy.py               hero/rank/lane/pair/build parsers
  names.py                 shared hero-name normalization + aliases
  liquipedia.py            external CSV validation, cleaning, series grouping, pro hero stats
  liquipedia_scrape.py     MediaWiki API scraper/parser for current S-Tier match drafts
  historical.py            historical Liquipedia-derived tournament game loader + stats
  external_data.py         source manifest, historical/MPL/static/Rone catalog builder
  rone_expand.py           caches unused public Rone hero/academy/esports endpoints (scoped batches)
  meta_weekly.py           dated weekly meta snapshots + history + week-over-week movers
  hero_insights.py         CC/hard-CC traits, damage type, skill tags + lane timing curves
  item_insights.py         item catalogue + counter tags, hero item affinity, pro counter-item evidence
  build_dataset.py         assembles data/processed/* from Rone cache + Liquipedia CSV
  train_model.py           features, variant selection, grouped CV, calibration, metrics, CLI
  export_app.py            bundle builder + atomic directory export
  tests/                   117 unittest tests (fixtures mirror real API/Liquipedia shapes; includes dual-language parity)
data/
  raw/                     git-ignored raw Rone/Liquipedia caches
  external/                committed Liquipedia CSV + historical/MPL/static sources + SOURCES.md/source_files.json
  processed/               committed processed datasets, model artifacts, historical/scraped/external summaries
web/
  index.html, styles.css   static UI (no framework/build step)
  js/
    model.js               pure 10-hero evaluator + Float64Array compiled fast path
    prediction.js          win/lose draft prediction classification + neutral-completion prediction
    engine.js              lane scores, neutral completion, lens/counter shortlist, multi-threat ban denial, Enemy Flex solver
    explain.js             formatting + breakdown/summary/build lookup + blind-pick safety helpers
    state.js               immutable draft state v4, prefs, modelLens, flex swaps, enemyFlex, shared bans, snapshots, localStorage migration
    pool.js                hero pool storage, pool bonuses + ranking-only pool overlay
    strategy.js            timing curves, TIMING_EDGE_PP, team profiles, ban priority, strategy read
    counterbuild.js        enemy threats, pro-evidenced counter-item swaps, team anti-heal check
    meta.js                Meta table row extraction, filtering and sorting
    sounds.js              original Web Audio synth cues + action mapping
    app.js                 DOM rendering, flex UI, modals, events, how-it-works content
  data/draft-data.json     generated bundle consumed by the app
  tests/                   102 node:test tests + synthetic bundle helper
scripts/
  serve.mjs                dependency-free static server
  benchmark.mjs            real-bundle performance check
docs/superpowers/          approved design specs + implementation plans (v1, v2, v3)
```

Refresh flow: `fetch_all` → `build_all` → `train_and_validate` → `build_bundle` → `export_bundle`. The export writes a staging directory (`web/data.tmp-*`), swaps it with the live `web/data`, and restores the previous directory if the swap fails; a fetch or training failure never leaves the app with a mismatched bundle. Raw and processed files are deterministic apart from generation timestamps.

---

## Troubleshooting

- **`Could not load draft data. Run the refresh command first.`** — `web/data/draft-data.json` is missing or invalid. Run `npm run refresh` (or check that `npm run dev` was started from the repo root).
- **First refresh takes minutes / data looks stale** — a full Rone fetch requests ~731 endpoints sequentially to respect the rate limit; the Liquipedia CSV is already committed. Raw responses are cached under `data/raw/`; reruns reuse them and skip HTTP unless `--force` is passed. If the snapshot date in the header is old, run `npm run refresh -- --force`. If upstream returns 429 or 503, the client backs off and retries; if a run is interrupted, rerun `npm run refresh` and cached responses are reused.
- **Refresh failed mid-way / want to keep the old bundle** — `npm run refresh -- --allow-stale` keeps the previous `web/data` and reports the error. Fix connectivity/upstream and rerun.
- **`py` cannot find numpy/scipy/requests** — use `.venv\Scripts\python` directly (for example `.venv\Scripts\python -m pipeline.refresh`), or run `npm run refresh`, which uses the virtual environment.
- **Port 5173 in use** — set `PORT` in PowerShell before `npm run dev` (for example `$env:PORT=5174; npm run dev`).
- **Portraits or item icons do not load** — images are remote URLs from Rone Arena/Moonton through `wsrv.nl`; offline or blocked image hosts show initials or fallback tiles while names, builds, and recommendations keep working.
- **Slow recommendations on an older laptop** — the app recomputes synchronously on board/tab/focus changes using a compiled `Float64Array` fast path; typical mid-draft updates are under 20 ms and empty-board Pick/Strategy run in ~41 ms median on the test machine. `npm run benchmark` checks the 300 ms median budget.
- **Sound toggle shows On but no sound** — browsers suspend audio until a user gesture; the first pick/ban/toggle interaction creates/resumes the AudioContext. Missing or blocked audio is ignored silently and never affects drafting.
- **Data accuracy or ladders changed** — run `npm run refresh -- --force` (then `npm test`). Liquipedia validation counts and unresolved names appear in `data/processed/dataset_summary.json` under `proData` (`skippedReasons`, `unresolvedBanNames`, `unresolvedPicks`); add normalized aliases in `pipeline/config.py` (`HERO_NAME_ALIASES`) or update the CSV provenance in `data/external/SOURCES.md` with tests if the upstream dataset changes.
- **Previously saved draft opens on a different tab** — saved drafts restore their saved tab and disable auto-tab until Reset; fresh drafts (or after Reset) start on Ban with auto-tab active.

---

## Credits

- **Live hero, Mythic, pair, lane/build and skill data:** Rone Arena API (https://arena.rone.dev). Game data © Moonton. Not affiliated with Moonton.
- **Pro draft training data:** Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0. CSV mirror: RynLarps/mlbb-draft-predictor (GitHub). Vendored as `data/external/liquipedia_mpl_drafts.csv`; see `data/external/SOURCES.md`.
- **MLBB** and all hero names, images, items, and related assets are trademarks/copyright of Moonton and their respective rights holders. This project is a personal, non-commercial fan tool.
- Sound cues are original synthesized Web Audio tones, not Moonton audio.
