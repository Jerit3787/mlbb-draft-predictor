# Data coverage inventory

Last updated: 2026-12-15.

**Combined pro coverage:** 1,607 current MPL games + 13,611 historical Liquipedia-derived games + 3,509 current S-Tier scraped games + 1,051 A-Tier 2025-2026 scraped games = **19,778 pro games** across 2017-09-01 ? 2026-12-13 (sources kept separate; overlaps/era effects still to be evaluated). Reproduce with `npm run data:build`, `npm run data:rones`, `npm run data:meta`, `npm run data:liquipedia` and `npm run data:tournaments`. Checksums and per-file URLs are in `data/external/source_files.json`; detailed provenance/licensing is in `data/external/SOURCES.md`. The generated machine-readable report is `data/processed/external_data_summary.json`.

## Coverage by family

| Family | Source | Coverage | Artifact |
| --- | --- | --- | --- |
| Live hero metadata, roles, lanes, portraits | Rone Arena | 133 heroes; positions/rank/hero detail + skills | app bundle; `data/raw/` |
| Mythic live rates | Rone Arena | 133 heroes, 7-day Mythic snapshot | app bundle |
| Hero CC / hard-CC traits | Rone Arena hero detail | 101 heroes with CC-tagged skills; 96 with hard CC | app bundle `heroes[].traits` / `rone_extras_summary.json` |
| Lane curves and game-length timing | Rone Arena timeline | 163 hero-lane curves, 10–12 … 20+ buckets | app bundle `heroes[].laneCurves` |
| Pair synergy/counters | Rone Arena | ally/counter matrices for 133 heroes | app bundle `meta.json` |
| Builds, items, spells, emblems, talents | Rone Arena + MLBB-API | 133 hero build entries / 163 hero-lane builds; 89 static items, 7 emblems, 26 talents | app bundle + `data/external/mlbb_api/` |
| Hero stats/trends/relations/skill combos/compatibility/recommended | Rone Arena expanded endpoints | 133 heroes; 35 global endpoints including **25 rank snapshots** (epic/legend/mythic/honor/glory ? 1/3/7/15/30 days); 4 esports leagues with 200 match details, 35 team details, 96 Cambodia player details | `data/processed/rone_extras_summary.json` / `data/raw/extra_*` |
| Weekly meta snapshots | Rone Arena `/heroes/rank` + `/academy/meta/version` | Dated snapshots (`data/external/rone_weekly_meta/<date>.json`): 25 rank windows / 3,325 hero rows + patch versions; `history.csv` and week-over-week movers; collected weekly via `npm run data:meta` | `data/processed/rone_weekly_meta_summary.json` |
| Pro draft outcomes, current MPL S16–S18 | Liquipedia mirror CSV | 1,607 valid games / 614 series; 52.46% blue win rate | app bundle + `pro_games.json` |
| Historical pro tournament drafts | Liquipedia-derived consolidation | 13,611 valid games / 178 tournaments, 2017-09-01 → 2024-04-21 | `data/processed/historical_games.json` / `historical_hero_stats.json` |
| Liquipedia tournament index | Liquipedia MediaWiki API | 1,504 tournament pages (S 53, A 306, B 617, C 528); per-tournament coverage report: 179 attempted, 107 with parsed drafts, 1,325 remaining (S 0 / A 256 / B 576 / C 493) | `data/external/liquipedia_tournament_catalog.json` + `data/processed/liquipedia_tournament_coverage.json` |
| Current S-Tier stage drafts | Liquipedia MediaWiki scrape | M6/M7/M8, MSC 2024-2026, ESN, women's events and selected S-Tier events; 3,509 valid games / 1,360 series / 27 tournaments | `liquipedia_s_tier_2025_2026_games.csv` + processed summary |
| A-Tier 2025-2026 stage drafts | Liquipedia MediaWiki scrape | MCT 2026, CBDEL 2025, ESL Snapdragon 2025, Games of the Future 2025, China Masters 2025, Super Cup 2025, national selections; 1,051 valid games / 373 series / 26 tournaments, 2025-03-04 to 2026-12-13 | `liquipedia_a_tier_2025_2026_games.csv` + processed summary |
| Remaining S-Tier stage drafts | Liquipedia MediaWiki scrape | M1-M5, MSC/2023, M6 China, M7 Japan, MSC 2024/2025 China/Japan and women's regional pages; 1,137 valid games / 449 series / 20 tournaments, 2019-11-11 to 2026-06-14; completes 53/53 catalog S-Tier pages attempted | `liquipedia_s_tier_remaining_games.csv` + processed summary |
| Selected B/C-Tier 2025-2026 drafts | Liquipedia MediaWiki scrape | 76 selected top-level B/C-tier titles; 1,469 valid games / 592 series / 34 tournaments, 2025-01-11 to 2026-12-15; 0 skipped/unresolved | `liquipedia_bc_tier_2025_2026_games.csv` + processed summary |
| MPL Malaysia player/match detail | MPL MY stats repository (AGPL-3.0) | 181 series / 438 games / 4,380 player-game rows / 15 teams; bans, K/D/A, items/emblems/runes, rosters, transfers | `data/external/mpl_my/` |
| MPL Indonesia S18 player/team box scores, matchups, synergy, standings, draft slots | id-mpl.com via MPLAnalisis | 21 tables / 12,858 rows; 215 games / 2,150 player-game rows | `data/external/mpl_id_s18/` |
| Static hero/item/emblem/talent attributes | MLBB-API | 134 heroes / 89 items / 7 emblems / 26 talents | `data/external/mlbb_api/` |
| Rone API endpoint surface | Rone Arena OpenAPI 1.9.12 | 93 paths / 94 operations; 88 GET, 6 POST; 79 public GET; 12 consumed by app; auth endpoints flagged | `data/processed/rone_endpoint_catalog.json` | + `data/processed/rone_endpoint_coverage.json` (0 unclassified public-GET gaps)

## Endpoint coverage details

`data/processed/rone_endpoint_catalog.json` contains every operation with method, path, tags, public/auth status and whether the app consumes it. Current tag counts: heroes 12, academy 22, esports 45, user 13, addon 2. The app consumes 12 operations. The expanded collector completes its full 1,731-endpoint plan cache-first with **0 failures**: 133 heroes ? 10 hero endpoints, 35 globals (25 rank windows + 10 academy/static extras), and 4 esports leagues including 200 match details, 35 team details and 96 Cambodia player details. Per-operation classification is in `data/processed/rone_endpoint_coverage.json`: of **79 public GETs**, 12 are app-consumed (one also in the expanded plan), 63 are expanded-only, 2 are list-mirror detail endpoints (`/academy/ranks/{rank_id}`, `/academy/recommended/{recommended_id}`), 1 is a deterministic utility (`/addon/win-rate-calculator`), 1 is upstream-unavailable (`/academy/heroes/ratings/{subject}`, code 10407), and **0 are unclassified gaps**. The 15 non-public/non-GET operations (11 requires-auth, 4 non-GET) and 13 `/api/user/*` operations are catalogued but not fetched.

## Deliberate gaps / blockers

- Official Moonton live telemetry, in-game account match history and real-time professional feeds are not public.
- Rone `/api/user/*` needs a bearer token; no account is used here.
- Rone `/academy/heroes/ratings/{subject}` returns code 10407 (`endpoint offline`); the index `/academy/heroes/ratings` itself is cached with that error payload. Cambodia match details are blocked because the public schedule exposes `match_id: null` for all 45 matches (45 unresolved IDs). Malaysia has 8 null match IDs (unplayed fixtures); all finished Malaysia matches (56) are cached. `/esports/id/statistics/mvp` succeeded on retry and is cached.
- Kaggle/Apify datasets that require login or payment are not used; only public GitHub mirrors and the public Liquipedia MediaWiki API are ingested.
- The MLBB Almanac historical archive has useful patch/balance tables but no explicit data license in its repository; it is referenced as a discovery lead, not vendored without a clear license.
- Liquipedia wikitext varies by event. Unfinished maps, incomplete drafts and ambiguous sides are skipped; the supplemental scrapes are intentionally separate from the main MPL training CSV until overlap/era effects are evaluated. All 53 catalog S-tier titles have now been attempted (32 yielded drafts; 21 had no parseable draft maps). 1,325 catalog pages remain unscraped (A 256 / B 576 / C 493), enumerated in `data/processed/liquipedia_tournament_coverage.json`; the 179 attempted titles include 72 without parseable maps (upcoming or non-draft brackets). All scrape batches validate to 0 skipped rows / 0 unresolved heroes; `liquipediaScrapedAllGames` is 7,166 across all scrapes while the core combined pro total stays 19,778 pending overlap evaluation of the auxiliary batches; 465 of the 1,137 remaining S-tier games share a date + team pair with the historical dataset, while the A-Tier and selected B/C batches have zero date+team overlap with historical data.
- Historical tournament data contains older patches and formats; it is stored as a separate dataset, not silently mixed into the current app training file. A combined historical+current training experiment (13,611 historical + 1,607 current + an earlier 1,373-game scrape = 16,591 games, 7,027 series) is recorded in `data/processed/model_historical_experiment.json`: calibrated CV log loss 0.6892 for draft-only and 0.6423 for Elo+draft; it is evidence for future model work, not the shipped model.

## Verification

- `npm run data:build` validates every file hash and rebuilds the historical/MPL/static/catalog artifacts.
- `npm run data:rones` records endpoint counts and failures in `rone_extra_fetch_summary.json`; scoped runs accept `--scope all|global|heroes|esports`, `--league id|ph|my|kh`, `--max-fetches N`.
- `npm run data:meta` writes a dated snapshot, `history.csv`, manifest hashes and week-over-week movers; run weekly (GitHub Actions workflow `.github/workflows/meta-weekly.yml`, Mondays 09:00 Asia/Kuala_Lumpur / 01:00 UTC).
- `npm run data:liquipedia` records per-tournament game counts and errors in the scrape summary; separate A-tier batches run with `--tier A-Tier --output data/external/liquipedia_a_tier_2025_2026_games.csv --summary data/external/liquipedia_a_tier_2025_2026_summary.json`.
- `npm run data:train-history` reproduces the historical+current model experiment.
- `python -m unittest discover -s pipeline\tests` covers the historical and scraped loaders, source manifest, MPL table counts and Rone catalog. Node tests cover the app/engine behavior independently.
