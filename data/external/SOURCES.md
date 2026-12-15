# External data sources

## `liquipedia_mpl_drafts.csv`

- **Dataset:** MLBB MPL Drafts (PH, ID, MY S16–S18) — one row per professional game with league, season, page, date, game number, teams, length, `blue_win`, five picks and five bans per side.
- **CSV mirror:** https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv
- **Mirror repository:** https://github.com/RynLarps/mlbb-draft-predictor
- **Original source:** Liquipedia Mobile Legends — https://liquipedia.net/mobilelegends
- **License:** CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/)
- **Retrieved:** 2026-12-15
- **Size / SHA-256:** 415,547 bytes, 1,621 lines (header + 1,620 games), `sha256:1b926cfc2e580dbc196ed7a5691f7f3e323099042472d81073027f31718f7bdc`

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
- **Use:** static attribute/reference layer; the app's live Mythic rates, skills and builds still come from Rone Arena.

## `rone_openapi.json` (Rone Arena endpoint inventory)

- **Source:** https://arena.rone.dev/api/openapi.json (public OpenAPI 3.1 spec)
- **Version:** 1.9.12
- **Retrieved:** 2026-12-15
- **Scale:** 93 paths / 94 operations: 88 GET + 6 POST; 79 public GET operations; 12 currently consumed by this app.
- **Use:** the generated `data/processed/rone_endpoint_catalog.json` records every operation, auth requirement, tags and whether the app consumes it. Authenticated `/api/user/*` operations require a bearer token and are not fetched. `npm run data:rones` additionally caches unused public hero/academy analytics and esports endpoints, including rank snapshots for epic/legend/mythic/honor/glory across 1/3/7/15/30-day windows; raw responses stay under git-ignored `data/raw/` and a compact summary is written to `data/processed/rone_extras_summary.json`.
- **Attribution:** Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton. Not affiliated with Moonton.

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
- **Limitations:** wikitext templates vary; unfinished maps, incomplete drafts and ambiguous sides are skipped; per-page provenance and game IDs are retained. This supplemental scrape is kept separate from the main MPL training CSV until validated for overlap and era effects.

All source files listed above are hashed in `data/external/source_files.json`. The generated processed files are reproducible with `python -m pipeline.external_data` after staging the external files.
