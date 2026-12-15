# Data coverage inventory

Last updated: 2026-12-15.

**Combined pro coverage:** 1,607 current MPL games + 13,611 historical Liquipedia-derived games + 3,509 current S-Tier scraped games = **18,727 pro games** across 2017-09-01 ? 2026-11-15 (sources kept separate; overlaps/era effects still to be evaluated). Reproduce with `npm run data:build`, `npm run data:rones`, `npm run data:liquipedia` and `npm run data:tournaments`. Checksums and per-file URLs are in `data/external/source_files.json`; detailed provenance/licensing is in `data/external/SOURCES.md`. The generated machine-readable report is `data/processed/external_data_summary.json`.

## Coverage by family

| Family | Source | Coverage | Artifact |
| --- | --- | --- | --- |
| Live hero metadata, roles, lanes, portraits | Rone Arena | 133 heroes; positions/rank/hero detail + skills | app bundle; `data/raw/` |
| Mythic live rates | Rone Arena | 133 heroes, 7-day Mythic snapshot | app bundle |
| Hero CC / hard-CC traits | Rone Arena hero detail | 101 heroes with CC-tagged skills; 96 with hard CC | app bundle `heroes[].traits` / `rone_extras_summary.json` |
| Lane curves and game-length timing | Rone Arena timeline | 163 hero-lane curves, 10–12 … 20+ buckets | app bundle `heroes[].laneCurves` |
| Pair synergy/counters | Rone Arena | ally/counter matrices for 133 heroes | app bundle `meta.json` |
| Builds, items, spells, emblems, talents | Rone Arena + MLBB-API | 133 hero build entries / 163 hero-lane builds; 89 static items, 7 emblems, 26 talents | app bundle + `data/external/mlbb_api/` |
| Hero stats/trends/relations/skill combos/compatibility/recommended | Rone Arena expanded endpoints | 133 heroes; 35 global endpoints including **25 rank snapshots** (epic/legend/mythic/honor/glory ? 1/3/7/15/30 days) and 4 esports leagues | `data/processed/rone_extras_summary.json` / `data/raw/extra_*` |
| Pro draft outcomes, current MPL S16–S18 | Liquipedia mirror CSV | 1,607 valid games / 614 series; 52.46% blue win rate | app bundle + `pro_games.json` |
| Historical pro tournament drafts | Liquipedia-derived consolidation | 13,611 valid games / 178 tournaments, 2017-09-01 → 2024-04-21 | `data/processed/historical_games.json` / `historical_hero_stats.json` |
| Liquipedia tournament index | Liquipedia MediaWiki API | 1,504 tournament pages (S 53, A 306, B 617, C 528) | `data/external/liquipedia_tournament_catalog.json` |
| Current S-Tier stage drafts | Liquipedia MediaWiki scrape | M6/M7/M8, MSC 2024–2026, ESN, women's events and selected S-Tier events | `liquipedia_s_tier_2025_2026_games.csv` + processed summary |
| MPL Malaysia player/match detail | MPL MY stats repository (AGPL-3.0) | 181 series / 438 games / 4,380 player-game rows / 15 teams; bans, K/D/A, items/emblems/runes, rosters, transfers | `data/external/mpl_my/` |
| MPL Indonesia S18 player/team box scores, matchups, synergy, standings, draft slots | id-mpl.com via MPLAnalisis | 21 tables / 12,858 rows; 215 games / 2,150 player-game rows | `data/external/mpl_id_s18/` |
| Static hero/item/emblem/talent attributes | MLBB-API | 134 heroes / 89 items / 7 emblems / 26 talents | `data/external/mlbb_api/` |
| Rone API endpoint surface | Rone Arena OpenAPI 1.9.12 | 93 paths / 94 operations; 88 GET, 6 POST; 79 public GET; 12 consumed by app; auth endpoints flagged | `data/processed/rone_endpoint_catalog.json` |

## Endpoint coverage details

`data/processed/rone_endpoint_catalog.json` contains every operation with method, path, tags, public/auth status and whether the app consumes it. Current tag counts: heroes 12, academy 22, esports 45, user 13, addon 2. The app consumes 12 operations; the expanded collector targets unused public analytical endpoints and has cached 133 heroes / 35 global extras / 4 esports league surfaces, while authenticated `/api/user/*` endpoints are catalogued but not fetched.

## Deliberate gaps / blockers

- Official Moonton live telemetry, in-game account match history and real-time professional feeds are not public.
- Rone `/api/user/*` needs a bearer token; no account is used here.
- Kaggle/Apify datasets that require login or payment are not used; only public GitHub mirrors and the public Liquipedia MediaWiki API are ingested.
- The MLBB Almanac historical archive has useful patch/balance tables but no explicit data license in its repository; it is referenced as a discovery lead, not vendored without a clear license.
- Liquipedia wikitext varies by event. Unfinished maps, incomplete drafts and ambiguous sides are skipped; the supplemental scrape is intentionally separate from the main MPL training CSV until overlap/era effects are evaluated.
- Historical tournament data contains older patches and formats; it is stored as a separate dataset, not silently mixed into the current app training file. A combined historical+current training experiment (13,611 historical + 1,607 current + an earlier 1,373-game scrape = 16,591 games, 7,027 series) is recorded in `data/processed/model_historical_experiment.json`: calibrated CV log loss 0.6892 for draft-only and 0.6423 for Elo+draft; it is evidence for future model work, not the shipped model.

## Verification

- `npm run data:build` validates every file hash and rebuilds the historical/MPL/static/catalog artifacts.
- `npm run data:rones` records endpoint counts and failures in `rone_extra_fetch_summary.json`.
- `npm run data:liquipedia` records per-tournament game counts and errors in the scrape summary.
- `npm run data:train-history` reproduces the historical+current model experiment.
- `python -m unittest discover -s pipeline\tests` covers the historical and scraped loaders, source manifest, MPL table counts and Rone catalog. Node tests cover the app/engine behavior independently.
