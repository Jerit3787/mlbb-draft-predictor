# External data sources

## `liquipedia_mpl_drafts.csv`

- **Dataset:** MLBB MPL Drafts (PH, ID, MY S16–S18) — one row per professional game with league, season, page, date, game number, teams, length, `blue_win`, five picks and five bans per side.
- **CSV mirror:** https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv
- **Mirror repository:** https://github.com/RynLarps/mlbb-draft-predictor
- **Original source:** Liquipedia Mobile Legends — https://liquipedia.net/mobilelegends
- **License:** CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/)
- **Retrieved:** 2026-12-15
- **Size / SHA-256:** 413,926 bytes, 1,621 lines (header + 1,620 games), `sha256:0bd26396f1737c776c8a307309d85c815cae12e9aa1881ec9b098e2ad117d997`

### Required attribution

- `Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.`
- `CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).`
- Not affiliated with Moonton or Team Liquid.

### Known limitations

- Picks and bans are per-side lists; there is **no chronological pick/ban order**.
- 13 of 1,620 rows fail validation (8 pick-and-ban conflicts, 3 duplicate bans within one side, 2 duplicate picks within one side) and are dropped by `pipeline/liquipedia.py`.
- Duplicate bans across opposing teams are valid (blind ranked bans) and are kept.
- One ban entry (`val`) does not resolve to a known hero and is omitted from hero ban counts; it does not drop its game.
- 16 of the 133 current heroes never appear in these pro picks: 15 never appear in any pick or ban, while Natalia appears only as a ban. They rely on the current Mythic prior for hero strength in the model.

## `liquipedia_historical/` (consolidated game data, 2017–2024)

- **Dataset:** `consolidated_game_data_20240505.csv`, `tournament_data.csv`, `hero_info.csv` — historical Liquipedia-derived tournament games with side, picks, bans, result, duration, patch, tournament and stage.
- **Repository:** https://github.com/LiTianYeoh/MLBB_Tournament_Analysis (data file last updated 2024-05-05)
- **Original source:** Liquipedia Mobile Legends — https://liquipedia.net/mobilelegends
- **License:** CC BY-SA 3.0 (source content; the repository has no separate data license)
- **Retrieved:** 2026-12-15
- **Scale:** 13,971 raw rows; the loader accepts 13,611 games across 178 tournaments, 2017-09-01 → 2024-04-21. Game rows contain `(picks tuple, bans tuple)` as Python-style text, side labels, winner results, duration and tournament code.
- **Limitations:** historical metas/patch balance differ from the current model; ban counts vary from 0 to 5 (older formats); there is no chronological pick order; the source is a third-party consolidation, not official Moonton data.
- **Machine-readable checksums:** `data/external/source_files.json`.

## `mpl_id_s18/` (MPL Indonesia Season 18 relational tables)

- **Dataset:** 21 CSV tables (`mpl-drafts`, `mpl-game-players`, `mpl-hero-matchups`, `mpl-hero-synergy`, `mpl-head-to-head`, `mpl-team-form`, etc.).
- **Repository:** https://github.com/strng-fer/MPLAnalisis
- **Original source:** https://id-mpl.com
- **License:** data CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); code MIT.
- **Retrieved:** 2026-12-15
- **Scale:** 80 matches, 215 games, 2,150 player-game rows, 2,150 draft rows, 91 players, 9 teams, 133 hero stat rows. Includes player box scores, items/emblems/runes, hero matchups/synergy, draft slots, standings and team form.
- **Limitations:** single season/patch; the source publishes pick display order (not official draft order); no per-game bans in this table set (season ban totals only). Do not merge blindly with the main training CSV; it is the same MPL ID S18 population plus richer per-player data.

## `mpl_my/` (MPL Malaysia S16?S18 player/match detail)

- **Source:** https://github.com/Izzat2712/mpl-my-stats, built from MPL Malaysia public data and Liquipedia profiles.
- **License:** AGPL-3.0; data is unofficial MPL Malaysia content.
- **Retrieved:** 2026-12-15.
- **Scale:** 3 seasons, **181 series / 438 games / 4,380 player-game rows / 15 teams**, 113 heroes; includes bans, hero picks, K/D/A, performance icons, items/emblems/runes, rosters and transfers.
- **Contents:** `data/season{16,17,18}/matches.json`, roster/teamNames/teamLogos/transfers, shared heroes.json, repository README/LICENSE.
- **Limitations:** only S16?S18; same population as the MPL MY rows in the main training CSV, so it enriches player detail rather than adding new games.

## `mlbb_api/` (static hero/item/emblem/talent attributes)

- **Dataset:** `hero-meta-final.json`, `item-meta-final.json`, `emblem-meta-final.json`, `talent-meta-final.json`.
- **Repository:** https://github.com/p3hndrx/MLBB-API
- **License:** MIT.
- **Retrieved:** 2026-12-15
- **Scale:** 134 heroes, 89 items, 7 emblems, 26 talent entries. Contains base stats, growth, skill metadata, item modifiers, emblem/talent modifiers and icons.
- **Use:** static attribute/reference layer; the app's live Mythic rates, skills and builds come directly from Moonton's public GMS endpoints.

## `rone_openapi.json` (Rone Arena endpoint inventory)

- **Source:** https://arena.rone.dev/api/openapi.json (public OpenAPI 3.1 spec)
- **Version:** 1.9.12
- **Retrieved:** 2026-12-15
- **Scale:** 93 paths / 94 operations: 88 GET + 6 POST; 79 public GET operations; 12 currently consumed by this app.
- **Use:** the generated `data/processed/rone_endpoint_catalog.json` records every operation, auth requirement, tags and whether the app consumes it. Authenticated `/api/user/*` operations require a bearer token and are not fetched. `npm run data:rones` additionally caches unused public hero/academy analytics and esports endpoints, including rank snapshots for epic/legend/mythic/honor/glory across 1/3/7/15/30-day windows; raw responses stay under git-ignored `data/raw/` and a compact summary is written to `data/processed/rone_extras_summary.json`.
- **Attribution:** Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton. Not affiliated with Moonton.

## `rone_weekly_meta/` (dated live meta snapshots)

- **Source:** Moonton public game services directly (`https://api.gms.moontontech.com/api/gms/source/2713644/2718124` and hero-stats sources `2756567`, `2756568`, `2756569`, `2756565`, `2756570`). Historical snapshots before 2026-12-31 were collected through the Rone Arena API; the directory name is kept for continuity.
- **License / attribution:** Moonton public game services; game data (c) Moonton. Not affiliated with Moonton.
- **Cadence:** the `Daily data refresh` GitHub Actions workflow looks every day at 00:17 Asia/Kuala_Lumpur (16:17 UTC) and commits a dated snapshot when Moonton has updated its rates; `npm run data:meta` takes one by hand. `ratesUpdatedAt` in the file is the time of that update (from 2027 on). Each UTC date is cached under git-ignored `data/raw/meta_weekly/<date>/`.
- **Contents:** `<date>.json` with patch versions and 25 rank windows (epic/legend/mythic/honor/glory x 1/3/7/15/30 days; hero win/pick/ban rates). `data/processed/rone_weekly_meta_summary.json` records the latest top-Mythic presence leaders and week-over-week win/pick movers.
- **Limitations:** Rank rates are live ladder aggregates published by Moonton's game services, not official telemetry with game counts; snapshots are additive and never overwrite older dates.

## `rone_pro_items.json` (pro match item archive)

- **Source:** public Rone Arena API `https://arena.rone.dev/api` (`/esports/{id,ph,my}/matches/{match_id}`).
- **License / attribution:** Pro match data from official MPL league sites through Rone Arena; game data (c) Moonton. Not affiliated with Moonton.
- **Cadence:** updated by every `pipeline.refresh` that fetches, including the daily workflow.
- **Contents:** one line per finished match, keyed by raw cache name: date and, per game, each team's result, hero names and final item IDs. No image URLs.
- **Limitations:** matches are only added or completed, never removed, because Rone lists only the current season. Some leagues do not report winners.

## `patch_notes.json` (recent balance changes)

- **Source:** MLBBDex public API `https://mlbbdex.com/api/v1/patches` (https://mlbbdex.com/en/api-doc), built from the Mobile Legends Wiki and Liquipedia.
- **License / attribution:** CC BY-SA, credit required. The app links each patch to its source.
- **Cadence:** updated by every `pipeline.refresh` that fetches. If it cannot be read, the stored file stays and the refresh goes on.
- **Contents:** version, date, link, and which heroes were buffed, nerfed, adjusted or added, for official patches of the last 60 days. No descriptions or numbers.
- **By hand:** small updates can appear late. Add an entry with `"source": "by hand"`; MLBBDex replaces it once it lists that version. 2.2.38a was added this way on 2026-12-28 from MLBB Hub, with five of its seven heroes confirmed on mlcounters.app. Do not automate reading MLBB Hub: its terms forbid it.
- **Limitations:** the wiki dates a patch by its page, which can be days late, so the earlier known date is kept.

## `liquipedia_a_tier_2025_2026_games.csv` / summary (A-Tier 2025-2026 scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** 35 A-Tier 2025-2026 catalog titles attempted (MPL S16-S18 excluded because already in the current training CSV), **1,051 valid games / 373 series / 26 tournaments** with parsed draft maps, 2025-03-04 to 2026-12-13. Events include MCT 2026 Americas/East Asia/Southeast Asia (and Japan/South Korea/Laos), CBDEL 2025, ESL Snapdragon Pro Series 2025 Masters, Games of the Future 2025, MLBB China Masters 2025 Season 1, MLBB Super Cup Invitational 2025 + Qualifier, SIBOL/SEA Games/Asian Games/Vietnam national-team selections.
- **Validation:** `load_scraped_games` resolves every picked/ban hero (aliases `obsi -> Obsidia`, `paqu -> Paquito`; placeholder `unknown` bans dropped), 0 skipped rows, 0 unresolved picks/bans. 9 attempted titles yielded no `{{Map}}` draft wikitext (Asian Games qualifiers, IESF France, China Masters Closed Qualifier, MWI LATAM Brazil, SIBOL IESF Women).
- **Limitations:** separate auxiliary source; not merged into the shipped model or S-Tier training supplement. Processed artifacts: `liquipedia_a_tier_games.json`, `liquipedia_a_tier_hero_stats.json`, `liquipedia_a_tier_summary.json`. Per-tournament coverage across all 1,504 catalog pages is in `data/processed/liquipedia_tournament_coverage.json`.

## `liquipedia_s_tier_remaining_games.csv` / summary (remaining S-Tier scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** the 39 previously unscraped S-tier catalog titles: M1-M5 World Championships, MSC/2023, M6 China, M7 Japan, MSC 2024/2025 China/Japan, MLBB Women's International/Invitational regional pages, Esports Nations Cup regional pages; **1,137 valid games / 449 series / 20 tournaments with drafts**, 2019-11-11 to 2026-06-14. 19 attempted titles yielded no parseable draft maps (mostly ESN regional and women's regional pages).
- **Validation:** `load_scraped_games` resolves all picks/bans after aliases `popol -> Popol and Kupa`, `terizia -> Terizla`; 0 skipped rows, 0 unresolved picks/bans. This completes all **53/53** catalog S-tier titles attempted (32 with drafts, 21 without).
- **Limitations:** separate auxiliary source; not merged into the shipped model or core combined total until overlap with historical M1-M5 is evaluated (465 of 1,137 games share a date + team pair with the historical dataset). Processed artifacts: `liquipedia_s_tier_remaining_games.json`, `liquipedia_s_tier_remaining_hero_stats.json`, `liquipedia_s_tier_remaining_summary.json`.

## `liquipedia_bc_tier_2025_2026_games.csv` / summary (selected B/C-Tier scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** 76 selected top-level B/C-tier 2025-2026 catalog titles (qualifiers, grassroots and deeper regional subpages excluded), **1,469 valid games / 592 series / 34 tournaments**, 2025-01-11 to 2026-12-15. 42 attempted titles yielded no parseable draft maps. Events include Asian Games 2026, CBDEL 2025 Women, China Professional Invitational 2025 Stage 1/2, China-ASEAN 2026, Dunia Games Laga 2025, ESN/Esports National Championship 2025, GG Gaming Festival 2026, GMX Azteca/Lightborn 2025, Galaxy Gaming Academy Campus Series, Gameverse Champion League 2025, IESF 2025/2026, Infinix Campus Cup, MLBB Campus League, MLBB Women's regional, MSC 2025 Mongolia, Mahar Invitational Cup, Piala Esports Malaysia, SURGE European Midseason Cup, Sting Hyper Arena, University/Varsity Esports, and Vietnam MLBB Championship 2025-2026.
- **Validation:** `load_scraped_games` accepts all 1,469 rows with 0 skipped rows and 0 unresolved picks/bans.
- **Limitations:** separate auxiliary source; not merged into the shipped model or core combined total. Processed artifacts: `liquipedia_bc_tier_2025_2026_games.json`, `liquipedia_bc_tier_2025_2026_hero_stats.json`, `liquipedia_bc_tier_2025_2026_summary.json`.

## `liquipedia_bc_tier_2025_2026_remaining_games.csv` / summary (remaining B/C-Tier 2025-2026 scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** the remaining 43 B/C-tier 2025-2026 catalog titles (qualifiers, regional and grassroots subpages), **272 valid games / 115 series / 18 tournaments**, 2025-05-03 to 2026-12-15. Events include ESN National Championship 2026 Men/Women, IESF 2025/2026 regional and Women brackets, Liga Esports Nasional 2025 Liga 1, MESL Mandalay, MLBB Women's Mekong Thailand Qualifier and Vietnam MLBB Championship Queens Open 2025/2026.
- **Validation:** `load_scraped_games` accepts all 272 rows with 0 skipped rows and 0 unresolved picks/bans.
- **Limitations:** separate auxiliary source; not merged into the shipped model. Processed artifacts: `liquipedia_bc_tier_2025_2026_remaining_games.json`, `..._hero_stats.json`, `..._summary.json`.

## `liquipedia_a_tier_older_games.csv` / summary (selected older A-Tier scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** 43 selected older A-tier catalog titles: MSC 2017-2022, MLBB Continental Championships S1-S8, ONE Esports MPL Invitational 2020-2023, MLBB China Masters S2-S3, NACT 2023-2024, Games of the Future 2024, MPL LATAM S1-S4, MPL MENA S5-S10, MPL Indonesia S7-S12. After de-duplicating repeated game IDs from overlapping parent/season pages, **4,228 valid games / 1,730 series / 32 tournaments**, 2017-09-01 to 2026-10-31; 43 titles attempted, 32 yielded drafts.
- **Validation:** 0 skipped rows and 0 unresolved picks/bans after scrape aliases (`bal`, `matilda`, `val`) and compact date parsing (`2026-1009,` -> `2026-10-09`). 1,917 games overlap historical drafts on the canonical draft key.
- **Limitations:** separate auxiliary source; not merged into the shipped model. Processed artifacts: `liquipedia_a_tier_older_games.json`, `liquipedia_a_tier_older_hero_stats.json`, `liquipedia_a_tier_older_summary.json`.

## `liquipedia_a_tier_leagues_games.csv` / summary (MPL league seasons A-Tier scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** 42 selected A-tier MPL league season pages: MPL Indonesia S1-S6 and S16-S18, MPL Philippines S1-S12 and S16-S18, MPL Malaysia S7-S12 and S16-S18, MPL Singapore S1-S9. **5,778 valid games / 2,328 series / 41 tournaments with drafts**, 2018-01-13 to 2026-11-08 (one title, MPL Philippines S2, yielded no parseable draft maps).
- **Validation:** 0 skipped rows and 0 unresolved picks/bans after scrape aliases (`chang`, `js`, `pove`, `zx`). Canonical draft-key overlaps: 3,762 historical, 1,593 current pro, 420 unique additions.
- **Limitations:** separate auxiliary source; current MPL S16-S18 games largely duplicate the committed training CSV and are counted once through the deduplication report. Processed artifacts: `liquipedia_a_tier_leagues_games.json`, `liquipedia_a_tier_leagues_hero_stats.json`, `liquipedia_a_tier_leagues_summary.json`.

## `liquipedia_a_tier_regional_games.csv` / summary (A-Tier regional leagues/seasons scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15 (generated by `pipeline.liquipedia_scrape`).
- **Coverage:** 67 selected A-tier regional league/season titles: MLBB Super League Myanmar S1-S4 and Thailand S1-S2, Liga Latam, ML Masters, MPL Cambodia S6-S8/2023 Autumn, MPL MYSG, MPL Myanmar S3-S5, MPL MENA 2022-2023, MSL Myanmar/Thailand, MTC Turkiye Championship S1-S8, Southeast Asian Games 2019-2023, MPLI 4 Nation Cup and BetBoom Rise of Legends S10. After exact game-id de-duplication, **2,986 valid games / 1,315 series / 27 deduplicated tournaments**, 2020-07-03 to 2026-11-30; 1 source row skipped for pick/ban conflict; 807 canonical overlaps with historical data and 2,179 unique additions.
- **Validation:** 0 unresolved picks/bans after flexible month/day/year and `Sept` parsing (`Apr 21 2026`, `Sept 15,2023`, `19 October 2023`). Processed artifacts: `liquipedia_a_tier_regional_games.json`, `liquipedia_a_tier_regional_hero_stats.json`, `liquipedia_a_tier_regional_summary.json`.

## `liquipedia_a_tier_remaining_games.csv` / summary (remaining A-Tier pages)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only (serialized requests, >=3 second gap).
- **License:** CC BY-SA 3.0. **Retrieved:** 2026-12-15.
- **Coverage:** final 104 A-tier catalog titles (ESL Snapdragon regional finals, IESF 2023/2024 qualifiers and country pages, MPL PH/ID/MY/KH/LATAM qualifiers, V-Code Road to MSL, Phygital Games, SEA Games qualifiers, etc.). **819 valid games / 359 series / 31 tournaments with drafts**, 2018-07-06 to 2026-08-23; 0 skipped rows and 0 unresolved picks/bans; 92 historical + 4 current draft overlaps, 723 unique additions. Completes **306/306** catalog A-tier titles attempted (186 with drafts, 120 without).

## `liquipedia_bc_tier_cached_games.csv` / summary (older B/C-Tier cached batch)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only.
- **License:** CC BY-SA 3.0. **Retrieved:** 2026-12-15.
- **Coverage:** 115 older B/C-tier titles whose main pages were cached by the resumable prior sweep (2023-2024 IESF 2023/2024, Liga Esports Nasional 2023/2024, MESL Pro Series, ESN National Championship, Asian Esports Games, Arena Esports, GG Gaming Festival, Gameverse Mission, AURA/POCO, ASEAN Para Games, etc.). **1,704 valid games / 812 series / 34 tournaments with drafts**, 2023-02-08 to 2025-01-05; 0 skipped/unresolved after scrape alias `hc -> Helcurt`; 416 historical overlaps, 1,288 unique additions.

## `liquipedia_bc_tier_older_games.csv` / summary (older B/C-Tier main events)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only.
- **License:** CC BY-SA 3.0. **Retrieved:** 2026-12-15.
- **Coverage:** 12 explicit older B/C 2023-2024 titles; **18 valid games / 8 series / 1 tournament** (PLN ICONNET MLBB Championship 2023, 2023-08-13 to 2023-08-26), 0 skipped/unresolved. All 18 are already present in the cached B/C batch (no net new unique games).

## `liquipedia_bc_tier_2024_2023_games.csv` / summary (remaining B/C-Tier 2023-2024 scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only.
- **License:** CC BY-SA 3.0. **Retrieved:** 2026-12-15.
- **Coverage:** 79 remaining B/C-tier 2023-2024 catalog titles (MPL Cambodia 2023 Spring + qualifier, MSC 2023 Mekong/Myanmar, MSC 2024 Mongolia/Myanmar, NACT 2023 Spring, Piala Presiden 2023 + qualifiers/women, Piala Bung Karno/Ketum Kadin, Saudi eLeague 2024, Syberia Spring/Summer Clash, T.Y Media Academy Cup, RedONE 2024, Vietnam MLBB Championship 2024, etc.). **1,236 valid games / 546 series / 34 tournaments**, 2022-11-18 to 2024-12-21; 0 skipped/unresolved; 589 historical overlaps, 56 prior-scraped overlaps, 591 unique additions.

## `liquipedia_bc_tier_2022_games.csv` / summary (remaining B/C-Tier 2022 scrape)

- **Source:** Liquipedia Mobile Legends `https://liquipedia.net/mobilelegends`, MediaWiki API wikitext only.
- **License:** CC BY-SA 3.0. **Retrieved:** 2026-12-15.
- **Coverage:** 76 remaining B/C-tier 2022 catalog titles (515 All Stars, Dunia Games WIB, IESF 2022 regions, MPL Cambodia 2022 Spring/Autumn, MSC 2022 Mekong/Myanmar, NACT 2022, Piala Presiden 2022 + qualifiers, SES 2022 weeks, Top Clans 2022, Turkiye Sampiyonasi 2022, MLBB Women's Invitational 2022, etc.). **788 valid games / 361 series / 28 tournaments**, 2022-01-20 to 2022-12-25; 0 skipped/unresolved after supporting dot-separated dates (`July 27. 2022`); 574 historical overlaps, 214 unique additions.

## `liquipedia_tournament_catalog.json` (complete tournament index)

- **Source:** Liquipedia Mobile Legends MediaWiki API categories: S-Tier, A-Tier, B-Tier, C-Tier.
- **License:** CC BY-SA 3.0.
- **Retrieved:** 2026-12-15.
- **Scale:** 1,504 unique tournament pages — S 53, A 306, B 617, C 528. Includes title and tier; this is the index for future stage-level scraping, not a claim that every page contains complete draft data.
- **Generator:** `python -m pipeline.liquipedia_catalog` (`npm run data:tournaments`).

## `liquipedia_s_tier_2025_2026_games.csv` (own Liquipedia scrape)

- **Generated by:** `python -m pipeline.liquipedia_scrape` (MediaWiki API only, serialized requests with a ≥3 second gap; no HTML scraping).
- **Source:** https://liquipedia.net/mobilelegends, CC BY-SA 3.0.
- **Coverage:** 27 tournament pages, 3,509 valid games / 1,360 series, 2024-03-08 to 2026-11-15: M6/M7, MSC 2024-2026, MPL PH/ID/MY S13-S15, MPL SG S10-S12, MPL KH S9-S11, Games of the Future, Women's Invitational/International, NACT, Copa da Freya and SILAB where the wikitext contains `{{Map}}` pick/ban fields.
- **Limitations:** wikitext templates vary; unfinished maps, incomplete drafts and ambiguous sides are skipped; per-page provenance and game IDs are retained. The remaining events stay out of the shipped model.
- **Pro lens training (tier-1 subset):** `pipeline.build_dataset` appends the scrape's MPL regional seasons (ID/PH/MY S13–S15, SG S10–S12, KH S9–S11), MSC 2024–2026 and M6/M7 main stages to the vendored CSV for training only (`pipeline.liquipedia_scrape.select_pro_supplement`): 2,729 games / 1,067 series. Excluded: 779 out-of-scope rows (women's events, NACT, Copa da Freya, SILAB, Games of the Future, and MSC/M6 China and Myanmar side events) and 1 map that repeats an earlier draft of the same series (wiki copy-paste). No scraped game shares a date and both lineups with the vendored CSV. Hero pro pick/ban/presence stats still come from the vendored S16–S18 CSV only. On the vendored CSV's own latest-20% series (352 games), adding these games before that cutoff improved held-out draft-only log loss 0.6887 → 0.6847 (accuracy 53.7% → 58.2%) and Elo+draft 0.6515 → 0.6444. Team names are not alias-normalized across seasons (e.g. `ae` vs `alter ego`), which limits the Elo baseline.

## `youtube_streamer_games.csv`

- **Source:** MLBB streamers' YouTube past streams — Sorman (https://www.youtube.com/channel/UCKDyQSOOZkO-pVMssEjqhqQ), Dagon Gaming (https://www.youtube.com/channel/UCa4Wknt_b-s_Zr15ezGXykA), HIKARI Mlbb (https://www.youtube.com/channel/UCkXKSVgwhwGVsE8_1nznbGg), MAKDI OFFICIAL (https://www.youtube.com/channel/UCgu3P8n4f5CPNLWDaKqVcQA), Soloz (https://www.youtube.com/channel/UCC-2ycjovzKIFCDWL667_vw), DJY (https://www.youtube.com/channel/UCESmqqsRWsicB9yqXZ_w04w), FredoSameon Buddies (https://www.youtube.com/channel/UCA8mA5NUWYPI4PWNpnFS38g), Zapitive Gaming (https://www.youtube.com/channel/UCX81jryo_QvUXXcGmryVr8Q), CalmRage (https://www.youtube.com/channel/UC9xeCUvN7W5Ujl61YDAbxGw), KroX playss (https://www.youtube.com/channel/UCmSGPpkgT01QB_gZEwJWDNw), VIRAL GORD (https://www.youtube.com/channel/UCzkMZV7P2cag5l77-coKC2g), ITZ DUBEY GAMER (https://www.youtube.com/channel/UCJg_IeUgiGWrul7tnhL22VQ), Drax guyz (https://www.youtube.com/channel/UC98F-LZAxGThGaDHmWN5r0g), Gaming Rexx (https://www.youtube.com/channel/UC57jGWArTpyARR_t1gXfp8A), CODE001 GAMING (https://www.youtube.com/channel/UCkP9AibvWrfAuacrPu8wlkg).
- **Collected:** 2026-12-30 to 2026-12-31 via `pipeline.streamer_vods` (yt-dlp ≤480p download, ffmpeg fixed 1-frame-per-4s sampling at native resolution, Apple Vision OCR on macOS with RapidOCR fallback, auto-detected draft layouts for 3/4/5-ban rows, loading-screen hero-name parsing across the upper/lower frame halves with a 240 s search window, hero ban-icon template matching against Rone portraits, ranked-only lobby/mode/post-result verification).
- **Coverage:** **502 ranked games** from 58 VODs (2026-12-01 to 2026-12-31), 1–9 VODs per channel:
  - **Sorman — 42 games (4 VODs):** `jDMa4JSgxGw` 10, `ZCP6ThkOM8I` 9, `DEa0owaAU4c` 15, `b8DEzgkotkQ` 8 (2 `low_pick_confidence` skipped).
  - **HIKARI Mlbb — 47 games (4 VODs):** `JTyo91pCUXA` 9, `iJAo230Gz_I` 7, `215tsIAPzQc` 14, `bN8UYHbYcjA` 17 (5 `low_pick_confidence`, 5 `no_result`, 1 unmatched result without a draft).
  - **Dagon Gaming — 48 games (4 VODs):** `n4mOunz1Ch0` 9, `FgSK6xc7Mtw` 18, `wIIYAKOeMFQ` 7, `HaAsvbeTqPg` 14 (2 `low_pick_confidence`, 1 `no_result`).
  - **MAKDI OFFICIAL — 119 games (7 VODs):** `1NUQ1zENj_0` 26, `6vVK3jSg-So` 23, `ftaEc7rlzhk` 15, `w1t16JcZobY` 10, `cI22UCinS8o` 15, `puaba9hfefc` 17, `cx41mHXIsG0` 13 (5 `no_result`, 4 unmatched results without a draft).
  - **Soloz — 68 unique games (8 VODs scanned):** `YKRMBM2eFpI` 12, `502d-p__b0M` 11, `z-hfIpp3uR8` 7, `VDCdKe7jTYI` 8, `Hj4yCrQ07lU` 9, `Df4N-gLjM7A` 6, `-ocMZCi_EWQ` 15; `_w2NVab-lHA` has 9 games that duplicate MAKDI OFFICIAL `cI22UCinS8o` (same party, 2026-12-29), so its rows are dropped (13 `low_pick_confidence`, 4 `no_result`, 4 unmatched results without a draft across the channel).
  - **DJY — 22 games (1 VOD):** `nnWBVl6Kg_I` (1 unmatched result without a draft).
  - **FredoSameon Buddies — 20 games (1 VOD):** `thPEZ2vn1f8` (1 `no_result`).
  - **Zapitive Gaming — 65 games (9 VODs, 51 Epic / 14 Legend):** `Gl7isNtvZnM` 11, `UeodwIQtQsg` 12, `S8ThxHmXF9k` 8, `iwv_ZbDhF3U` 7, `_2s7hrF4-SQ` 7, `RPmEQ2wSsRY` 6, `vaLAhSD2rbo` 6, `xJYE2O4WLNU` 6, `dM4C-3Vk--g` 2 (7 `low_pick_confidence`, 2 `no_result`, 3 unmatched results without a draft).
  - **CalmRage — 27 games (7 VODs, Epic/Legend climb):** `pSTZ7Uu0ASc` 8, `1agLl_TMRDU` 7, `qoJtpNq2NPA` 4, `NeZ9BA7Tk7w` 3, `TdOzT0BmVrg` 3, `n8KPl0BCZ6k` 2, `FmXPIMPguww` 0 (2 `low_pick_confidence`, 1 `no_result`, 9 unmatched results without a draft).
  - **VIRAL GORD — 21 games (6 VODs):** `gK5GMO00Jf4` 5, `x5IxMDZvHm8` 5, `sHxzamGJ_2Q` 4, `N9bb4CrqSPQ` 4, `TSqbyGArPpo` 2, `QABLYNyL0bY` 1 (2 `low_pick_confidence`, 1 `no_result`, 3 unmatched results without a draft).
  - **KroX playss — 11 games (2 VODs, all Legend):** `u516PeDSE3M` 6, `nZ_jvMPHqNU` 5 (6 `low_pick_confidence`, 1 `no_result`, 2 unmatched results without a draft).
  - **Drax guyz — 6 games (1 VOD, Legend/Epic):** `TsTR3r3hlfI` (3 `low_pick_confidence`).
  - **ITZ DUBEY GAMER — 5 games (1 VOD, Epic):** `tQYGTjG9RQk`.
  - **Gaming Rexx — 1 game (2 VODs):** `mxJQZL_Ixpo` 1, `kwjXIQT5JBI` 0 (5 unmatched results without a draft).
  - **CODE001 GAMING — 0 games (1 VOD):** `pU-BW1y8lyI` (6 `low_pick_confidence`, 1 unmatched result without a draft).
  - Totals: 580 draft sessions, 592 result events, 9 duplicate rows (all Soloz `_w2NVab-lHA` against MAKDI `cI22UCinS8o`); skipped 48 `low_pick_confidence`, 21 `no_result`, 33 `unmatched_result`; blue (the streamer's team) win rate 62.7 %; 134 distinct heroes picked. Raw archive: 209,917 sampled frames, 3,845,430 OCR lines; 57.55 GB of video was downloaded (recorded in `videoBytes`; `video.mp4` files are deleted after processing).
- **Hand-check gate:** the initial 62-game snapshot (2026-12-30) was hand-checked against loading-screen, draft-ban-row and result frames — all 10 Sorman `jDMa4JSgxGw` games, Sorman `ZCP6ThkOM8I` 9, HIKARI `JTyo91pCUXA` 9 + `iJAo230Gz_I` 7, Dagon `n4mOunz1Ch0` 9 and 10 seeded-random `FgSK6xc7Mtw` games — picks, side, winner, kept bans and ranked evidence were 100 % correct. The next six VODs (75 games, 2026-12-31), the seven Malaysian VODs (103 games, MAKDI OFFICIAL 3 + Soloz 4, 2026-12-31) and the ten VODs added on 2026-12-31 evening (135 new rows; MAKDI 4 + Soloz 4 + DJY 1 + FredoSameon 1; the Soloz `_w2NVab-lHA` rows are duplicates of MAKDI `cI22UCinS8o`) were spot-checked visually per VOD against loading/draft/result frames (ally row via the streamer's player name), including MAKDI `w1t16JcZobY` 1, `puaba9hfefc` 17, `cx41mHXIsG0` 13; Soloz `Hj4yCrQ07lU` 1, `Df4N-gLjM7A` 6, `VDCdKe7jTYI` 8, `-ocMZCi_EWQ` 1 and 3; DJY `nnWBVl6Kg_I` 1, 11, 22; FredoSameon `thPEZ2vn1f8` 1, 10, 20: picks, side and winner matched with 0 errors found, and rejected ban slots were reviewed (blank gradients, `?` placeholders and ambiguous low-margin matches are left out). The Epic/Legend-focused new-streamer batch (136 rows from 29 VODs across Zapitive Gaming, CalmRage, KroX playss, VIRAL GORD, ITZ DUBEY GAMER, Drax guyz, Gaming Rexx and CODE001 GAMING) was spot-checked visually against loading/draft/result frames for Zapitive `RPmEQ2wSsRY` 1 and `Gl7isNtvZnM` 1; CalmRage `NeZ9BA7Tk7w` 1; KroX `u516PeDSE3M` 1; VIRAL GORD `x5IxMDZvHm8` 1; ITZ DUBEY `tQYGTjG9RQk` 1; Drax `TsTR3r3hlfI` 1: picks, side and winner matched with 0 errors found. All 502 rows pass `validate_game_row`. Recall: 502 unique games from 580 drafts (78 drafts skipped: 48 unreadable/obscured loading screens, 21 without a paired result; 33 extra results had no draft; 9 rows were cross-streamer duplicates). Rank tiers (read from on-screen lobby/draft text, not a CSV column): the new 136 rows are 80 Epic, 41 Legend, 8 Mythic, 3 Glory and 4 unknown, and the full 502 rows are 90 Epic, 82 Legend, 303 Mythic, 11 Honor, 6 Glory and 10 unknown.
- **License / usage:** derived match records only (picks, bans, winner, channel, video id, timestamp); no video content is redistributed. Game data © Moonton. Not affiliated with Moonton or the streamers.
- **Limitations:** vision-derived (OCR/template matching can misread or miss games; dense loading screens that appear only briefly between battle-setup and game start, or are covered by a streamer's facecam popup, can be missed as `low_pick_confidence`); ranked drafts only (custom/mabar/other modes dropped); **all four Dagon Gaming VODs are 360p**, where the 26–28 px ban icons are unreadable, so all 48 Dagon rows have empty bans with `bans_complete=false` (picks/winner verified from loading-screen OCR); the 136 rows from the new-streamer batch are also 360p/306p downloads, so all of them have empty bans (`bans_complete=false`; picks/winner verified from loading-screen OCR). Ranked bans are blind, so the same hero can legitimately appear in both `blue_bans` and `red_bans`; a timed-out ban shows as a `?` placeholder and is omitted with `bans_complete=false`. Ban slots accept the standard score ≥ 0.75 and margin ≥ 0.08, or a confident fallback (score ≥ 0.62, margin ≥ 0.15) for lower-scoring portraits such as Gloo, Saber, Minotaur and Lukas; a texture check (grayscale std ≥ 5) rejects blank red/blue gradients that happen to correlate with a portrait, and draft candidate frames showing a `MY SETUPS`/`PRO SETUPS` overlay are skipped. **205 of 502 rows have full 5-per-side bans** (`bans_complete=true`); the rest keep partial or empty bans with `bans_complete=false`. MAKDI OFFICIAL's streams have a shifted game UI and rank-dependent ban counts: his Legend-rank games are 8-ban (4 bans per side) and one Epic-rank game is 3-ban (3 per side), stored as up to 3/4 bans per side because the flag requires the standard 5 per side; low-scoring ban icons are also omitted. Soloz has a wider 30 px ban row, including Epic-rank 6-ban and 3-ban layouts (`bans_complete=false`; his facecam popups cover a few loading screens — 13 `low_pick_confidence` skips across 8 VODs). DJY's 854×480 VOD puts the game under a stream header: 17/22 rows have full bans and 5 keep 4/5 or 5/4 because a `?` timed-out slot is omitted. FredoSameon Buddies' 854×480 game view is also shifted under a header: only 8/20 rows have full bans; the other 12 keep 3–5 per side because ambiguous slots (e.g. Hirara vs Selena at ~0.8 score with ~0.05 margin) are rejected rather than guessed. `blue_pick_order`/`red_pick_order` are empty on these VODs (icon tracking too weak; the raw frames/OCR archive is kept for offline derivation). Vertical 9:16 streams were skipped: HIKARI `WkQJ_z11LDY`/`5Y0HrCsq1ZY`, and the vertical re-uploads of Dagon's landscape streams (`1UP3aLKCTXs`, `2SsuX1_NSsE`, etc.). CSV carries picks, bans, winner, draft timing and provenance (not the text of the result screen, which shows other players' nicknames); duration/KDA/items are not parsed, but every sampled frame's OCR lines (text, confidence, box), screen labels, `games.json` (all draft events incl. unranked/custom and unmatched results) and frames are archived locally under `data/raw/youtube/` for offline re-parsing without re-OCRing. Downloaded `video.mp4` files are deleted after processing by default (`--keep-video` retains them; the recorded `videoBytes` stays), and can be fetched again with `--redownload`.

All source files listed above are hashed in `data/external/source_files.json`. The generated processed files are reproducible with `python -m pipeline.external_data` after staging the external files.
