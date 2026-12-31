# Data sources & commands

For the full multi-source coverage inventory (29,160 deduplicated pro games, endpoint classification, deliberate gaps, and deduplication counts), see [data-coverage.md](data-coverage.md) and [`data/external/SOURCES.md`](../data/external/SOURCES.md).

## Commands

Run from the repository root in PowerShell. `npm run refresh` and `npm run train` invoke `.venv\Scripts\python` automatically.

| Command | What it does |
| --- | --- |
| `npm run dev` | Serves `web/` on `127.0.0.1:5173` (set `PORT` to override). |
| `npm run refresh` | Runs `pipeline.refresh`: fetch missing Moonton GMS live/hero responses directly (cache-first) → build datasets from Moonton + committed Liquipedia CSVs → train/validate → export bundle atomically. |
| `npm run refresh -- --no-fetch` | Rebuild, train, and export from cached Moonton raw data and committed Liquipedia CSVs. |
| `npm run refresh -- --no-train` | Rebuild and export everything ranked, and keep the Pro lens as last trained. This is what the daily job runs. Heroes the Pro lens has never seen get a neutral weight until the next training run. |
| `npm run refresh -- --allow-stale` | On failure, keep the previous `web/data` bundle and exit 0 with the error printed. |
| `npm run refresh -- --force` | Ignore cached Moonton responses and refetch them (Liquipedia CSVs are committed inputs, not fetched by `refresh`). |
| `npm run train` | Re-run training and validation only on existing `data/processed/` inputs. |
| `npm test` | Runs Node's built-in test runner over `web/tests/*.test.mjs` (**337 JS tests**). |
| `npm run benchmark` | Times optimizer calls (including empty-board Strategy) on the real bundle against the 300 ms median budget. |
| `npm run data:build` | Validates `data/external/source_files.json`, parses historical Liquipedia + MPL ID S18 + MPL MY + static attributes + Rone OpenAPI catalog, and updates `data/processed/external_data_summary.json` and overlap reports. |
| `npm run data:rones` | Fetches expanded public Moonton GMS hero/academy endpoints (and the MPL esports proxy) cache-first into `data/raw/` and writes `data/processed/rone_extras_summary.json`. Supports `--scope all\|global\|heroes\|esports`, `--league id\|ph\|my\|kh`, `--max-fetches N`. |
| `npm run data:meta` | Collects a dated meta snapshot directly from Moonton GMS (25 rank windows across epic/legend/mythic/honor/glory × 1/3/7/15/30 days + patch versions) into `data/external/rone_weekly_meta/`, and writes week-over-week movers to `data/processed/rone_weekly_meta_summary.json`. |
| `npm run data:tournaments` | Indexes all Liquipedia S/A/B/C tournament pages via MediaWiki API into `data/external/liquipedia_tournament_catalog.json`. |
| `npm run check:ranked` | Compares the app's Ranked predictions with the results in `youtube_streamer_games.csv`. Run it after adding games. |
| `npm run data:streams` | Lists streamer past streams, downloads/scans VODs, extracts ranked drafts and writes `data/external/youtube_streamer_games.csv` + summary (subcommands `list`/`collect`/`build`; macOS: `.venv/bin/python -m pipeline.streamer_vods`). |
| `npm run data:liquipedia` | Scrapes Liquipedia tournament stage wikitext via MediaWiki API (serialized, ≥3 s gap) into `data/external/liquipedia_*_games.csv`; rerun `npm run data:build` afterwards. |
| `npm run data:train-history` | Runs the combined historical + current model experiment (not the shipped app model) into `data/processed/model_historical_experiment.json`. |

Python tests:

```powershell
.venv\Scripts\python -m unittest discover -s pipeline\tests -v   # 289 Python tests
```

### CI & scheduled workflows

- **CI** (`.github/workflows/ci.yml`): runs on every push/PR — Python `unittest` suite, external source-manifest rebuild, and Node test suite.
- **Daily data refresh** (`.github/workflows/data-refresh.yml`): every day at 00:17 Asia/Kuala_Lumpur (16:17 UTC). GitHub can start it several hours late. It first asks Moonton when the rates were last updated (`python -m pipeline.whats_new`), because that does not happen every day. With nothing new it ends within a minute. It takes a new snapshot only for new rates, and rebuilds the app data for new rates, new patch notes or new pro matches, on Sundays (UTC), after 7 days without a rebuild, and when started with **Run workflow**. A full run takes about 6 minutes:
  1. Collects the dated meta snapshot and commits it on its own (`data: daily meta snapshot`).
  2. Rebuilds the app data with `pipeline.refresh --no-train`.
  3. Runs the publish gate (`python -m pipeline.check_bundle --baseline <previous bundle>`) and both test suites.
  4. Commits the new app data (`data: daily app refresh`). `git pull` brings it to your machine.

  The working files in `data/processed/` are committed on Sundays (UTC) only, to keep the repository small. On other days they are older than the app data, so run `npm run refresh` before you export from them.

  When the data source is busy or cannot be reached, the job waits 1 minute, then 2, 5, 10 and 15, and tries again: for up to an hour in the check and in step 1, and up to half an hour for each of the two downloads in step 2. The log names the reason. A firewall block (HTTP 405) is not waited out: the run stops and the next night tries again. Set `MOONTON_WAIT_MINUTES` (`RONE_WAIT_MINUTES` is still accepted as a fallback) to get the same on your computer; by default nothing waits.

  If the check or step 1 fails, nothing changes and the next night tries again. If step 2 or 3 fails, the run turns red and the app data stays as it was. The gate lists every reason, such as a missing hero, lost builds, combos, teammate or counter data, fewer pro item games, or any hero field that vanishes from more than a fifth of the heroes that had it. Large win-rate moves are allowed. To retry, use **Run workflow** on the Actions page.

## Live app data sources

| Data | Source / endpoint | Used for |
| --- | --- | --- |
| Hero list, roles, lanes, portraits | Moonton GMS `2756564` (hero list/details) and `2766683` (academy lanes fallback) | Hero metadata, lane eligibility |
| Mythic ranked rates | Moonton GMS `2756569` (7-day hero stats) | Win/pick/ban rates, shrunk hero prior, ban threat context |
| Hero skills, tags, speciality, combat ratings & combos | Moonton GMS `2756564` hero detail + `2674711` skill combos | CC/hard-CC counts & types, damage type, heal/shield tags, 4-axis combat profile, skill max priority, official Laning/Teamfight combos |
| Teammate + counter pair deltas | Moonton GMS `2777391` academy matchups (Mythic) | Reliability-weighted ally synergy and enemy counter features |
| Lane win rate + timeline | Moonton GMS `2777027` win-rate timeline (Mythic) | Static lane fit, lane total win rate, game-length curves |
| Recommended builds & guides | Moonton GMS `2776688` builds (Mythic) + `2718124` hero guides | Up to 3 reference builds per hero-lane (489 builds via deduplicated `buildCatalog`) and hero item affinity |
| Equipment, spells, emblems/talents | Moonton GMS `2775075`/`2713995`, `2718122`, `2718121` | Resolving build names/icons and item counter tags |
| Pro match item rows | Official MPL league pages via Rone esports match details, kept in the committed archive `data/external/rone_pro_items.json` (522 games, Aug–Nov 2026) | Empirical counter-build swap evidence |
| Pro draft outcomes (training + pro matchups + pro hero stats) | Committed `data/external/liquipedia_mpl_drafts.csv` (1,607 games) + 2024–2026 S-tier & A-tier Liquipedia supplements (9,689 games), **CC BY-SA 3.0** | **11,296 valid pro games / 4,467 series** (2024-01-20 → 2026-12-13); 7,850 games (2025–2026) for Pro duos/counters |
| MPL Indonesia S18 lane splits | Committed `data/external/mpl_id_s18/mpl-drafts.csv` (id-mpl.com via MPLAnalisis), **CC BY 4.0** | **215 games / 64 heroes** (`pick_slot` 1–5 → `Exp/Jungle/Mid/Roam/Gold`) |

## YouTube streamer ranked games

`python -m pipeline.streamer_vods` (`npm run data:streams`; macOS `.venv/bin/python -m pipeline.streamer_vods`) collects ranked drafts from MLBB streamers' YouTube past streams:

- `list --channel <url|UC…|@handle> [--limit N]` lists the channel's long past streams with `yt-dlp`.
- `collect --channel … [--video ID …] [--limit 2] [--review] [--force] [--redownload] [--keep-video] [--ocr-workers N] [--sample-workers N] [--pick-orders]` downloads a ≤480p video-only stream, samples native-resolution frames at a fixed 1 frame per 4 s with `ffmpeg` (**parallel chunked sampling** for videos ≥10 min: the timeline is split into 4 s-aligned ranges sampled by parallel `ffmpeg` processes, up to 4 by default on long VODs — `--sample-workers N`, 1 = single serial pass — giving ~2x faster sampling with identical timestamps and frames; ~90 s → ~47 s for a 2.5 h VOD), OCRs them (draft / lobby / postgame / VICTORY-DEFEAT screens + the loading-screen hero names and player names) — **Apple Vision OCR** on macOS (about 20x faster than RapidOCR on Apple Silicon; needs `pyobjc-framework-Vision`; default `en-US`, language correction on, **parallel across up to 6 worker processes** by default — `--ocr-workers N`, 1 = serial) with **RapidOCR** as the cross-platform fallback — reads the 10 picks from the loading screen (rows are clustered by y and columns by x; 2x upscale retry when dark/incomplete, skipping battle-setup screens and caching the 2x lines in `ocr_2x_cache.json`; the ally row is the one whose player-name line under the heroes matches the draft's left-column player names), auto-detects the draft ban layout (standard 854×480, HIKARI's compact 26 px-circle scale, Soloz's wider 30 px 5-ban row plus Epic 3-ban layout, MAKDI OFFICIAL's stream-shifted 28 px rows for 5-ban, 4-ban Legend 8-Ban and 3-ban Epic layouts, DJY's shifted 28 px row under a stream header, and FredoSameon Buddies' shifted 30 px row; frames narrower than 700 px such as Dagon's 360p VODs never accept ban icons), matches the top ban icons against Rone hero portraits (base score ≥ 0.75 / margin ≥ 0.08, or a confident fallback ≥ 0.62 / ≥ 0.15 for portraits like Gloo/Saber/Minotaur/Lukas; a grayscale-std ≥ 5 texture check rejects blank red/blue gradient slots; candidate draft frames with a `MY SETUPS`/`PRO SETUPS` overlay are skipped), verifies the match is **ranked** from the pre-draft lobby rank indicator / `RANKED` mode label (or post-result rank/MMR fallback), pairs the draft with the following result (result events merged across the MVP screen up to 120 s) and caches the extracted games under `data/raw/youtube/`. Loading-screen hero rows are found in the upper/lower halves of the frame (not fixed bands) and searched up to 240 s after the draft ends (some streamers have long post-draft transition animations). Extraction reads the saved frame JPEGs (no per-frame ffmpeg seek); pick-order estimation is opt-in via `--pick-orders` because icon tracking is too weak on these VODs (fields stay empty). The downloaded `video.mp4` is deleted after a successful run unless `--keep-video` is passed; frames, `screens.jsonl`, `games.json` and the original `videoBytes` stay, so cached screens can be re-extracted without downloading again (and `--force` / `--redownload` fetch the video again when needed). OCR runs at ~35–65 frames/s (1–3 min per VOD) and re-extraction from cached screens takes ~1–8 s warm per VOD (36.7 s across the original 29 VODs with 4 processes; previously ~5–15 min per VOD).
- `build` validates, deduplicates and writes `data/external/youtube_streamer_games.csv` and `data/external/youtube_streamer_summary.json`. Current snapshot (2026-12-31): **502 games / 58 VODs** — CalmRage 27 (7), CODE001 GAMING 0 (1), DJY 22 (1), Dagon Gaming 48 (4), Drax guyz 6 (1), FredoSameon Buddies 20 (1), Gaming Rexx 1 (2), HIKARI Mlbb 47 (4), ITZ DUBEY GAMER 5 (1), KroX playss 11 (2), MAKDI OFFICIAL 119 (7), Soloz 68 (8 scanned; `_w2NVab-lHA`'s 9 games duplicate MAKDI `cI22UCinS8o` and are dropped), Sorman 42 (4), VIRAL GORD 21 (6), Zapitive Gaming 65 (9); skipped 48 `low_pick_confidence`, 21 `no_result`, 33 `unmatched_result`; 9 cross-streamer duplicates; 580 drafts / 592 result events; dates 2026-12-01 to 2026-12-31; blue win rate 62.7 %; 134 heroes picked; 209,917 sampled frames / 3,845,430 OCR lines / 57.55 GB downloaded (recorded `videoBytes`; video files are deleted after processing). The new-streamer batch is Epic/Legend-heavy: 121 of its 136 new rows are Epic or Legend (80 Epic, 41 Legend).
- Only ranked matches are kept; custom-room/mabar/unverified drafts are dropped (`unranked_or_unverified_mode`). Blue is the left/ally side (the streamer's team).
- The dataset carries picks, bans, winner and provenance (`channel`, `video_id`, `timestamp_s`, `source_url`, `ranked_evidence`, `bans_complete`, `match_confidence`, `picks_source`), plus draft timing (`draft_start_s`, `draft_duration_s`), `result_t`, approximate pick orders (`blue_pick_order` / `red_pick_order`; empty on the current VODs). Text read from the result screen is not published, because it shows other players' nicknames. Blind ranked bans can repeat across the two sides, and a timed-out `?` ban is omitted with `bans_complete=false`. 205 of 502 rows have full 5-per-side bans (`bans_complete=true`). Dagon Gaming's four VODs and all 29 VODs from the new-streamer batch are 360p/306p, so those 184 rows have empty bans (`bans_complete=false`). MAKDI OFFICIAL's Legend-rank VODs are 8-Ban (4 bans per side) and one Epic-rank game has 3 bans per side; Soloz has Epic 6-ban/3-ban games too, so those rows hold 3–4 bans per side with `bans_complete=false` (the flag means the standard 5 per side). DJY's shifted 480p layout yields 17/22 full-ban rows (5 keep a 4/5 or 5/4 row because of a timed-out `?` slot); FredoSameon Buddies' shifted layout yields 8/20 full-ban rows and the rest keep 3–5 per side because ambiguous low-margin icons are rejected rather than guessed. Soloz's facecam popups cover a few loading screens (13 `low_pick_confidence` drafts across 8 VODs). Audio, KDA and items are archived as raw OCR/screens for later parsing rather than parsed into the CSV.
- **Offline archive (kept, never deleted):** `data/raw/youtube/` holds sampled frame JPEGs (1 per 4 s), `meta.json`, `screens.jsonl` (every OCR line with original text, confidence and bounding box, screen label incl. `postgame` for MVP/scoreboard frames, frame filename), `ocr_2x_cache.json` (cached 2× loading-screen OCR lines, tagged by OCR config), `games.json` (all draft events incl. unranked/custom drafts and unmatched results, game rows, archive stats) and `review/` contact sheets. The downloaded `video.mp4` is removed after processing by default (its size stays in `games.json` as `videoBytes`); use `--keep-video` to retain it, or `--redownload` / `--force` to fetch the video again. Anything visible in the sampled frames can be re-parsed offline without re-downloading or re-OCRing.
- Streamer channels: Sorman (`https://www.youtube.com/channel/UCKDyQSOOZkO-pVMssEjqhqQ`), Dagon Gaming (`https://www.youtube.com/channel/UCa4Wknt_b-s_Zr15ezGXykA`), HIKARI Mlbb (`https://www.youtube.com/channel/UCkXKSVgwhwGVsE8_1nznbGg`), MAKDI OFFICIAL (`https://www.youtube.com/channel/UCgu3P8n4f5CPNLWDaKqVcQA`), Soloz (`https://www.youtube.com/channel/UCC-2ycjovzKIFCDWL667_vw`), DJY (`https://www.youtube.com/channel/UCESmqqsRWsicB9yqXZ_w04w`), FredoSameon Buddies (`https://www.youtube.com/channel/UCA8mA5NUWYPI4PWNpnFS38g`), Zapitive Gaming (`https://www.youtube.com/channel/UCX81jryo_QvUXXcGmryVr8Q`), CalmRage (`https://www.youtube.com/channel/UC9xeCUvN7W5Ujl61YDAbxGw`), KroX playss (`https://www.youtube.com/channel/UCmSGPpkgT01QB_gZEwJWDNw`), VIRAL GORD (`https://www.youtube.com/channel/UCzkMZV7P2cag5l77-coKC2g`), ITZ DUBEY GAMER (`https://www.youtube.com/channel/UCJg_IeUgiGWrul7tnhL22VQ`), Drax guyz (`https://www.youtube.com/channel/UC98F-LZAxGThGaDHmWN5r0g`), Gaming Rexx (`https://www.youtube.com/channel/UC57jGWArTpyARR_t1gXfp8A`), CODE001 GAMING (`https://www.youtube.com/channel/UCkP9AibvWrfAuacrPu8wlkg`).
- Derived match records only; video content is not redistributed. Game data © Moonton; not affiliated with Moonton or the streamers.

## Parsing notes

- **Rates date.** `ratesUpdatedAt` is when Moonton last updated the 7-day Mythic rates (UTC). The app shows it, in the viewer's own day, as the date of the ranked rates.
- **Snapshot date vs. generation time.** `snapshotDate` is the calendar date of the **oldest raw Moonton response used** (including hero detail files); `generatedAt` is when the bundle was exported. Rebuilding with `--no-fetch` updates `generatedAt` without advancing `snapshotDate`; pass `--force` to refetch upstream Moonton data.
- **Pro item archive.** Rone lists only the current season, so finished matches are merged into `data/external/rone_pro_items.json` and never removed. Matches are fetched again until 14 days after they were played, then never requested again, even with `--force`.
- **Hero names.** `pipeline/names.py` lowercases, strips punctuation, and applies `HERO_NAME_ALIASES` (e.g. `wu zetian` → `zetian`, plus scrape abbreviations).
- **Spell payloads.** Moonton's spell/build payloads store real names/icons under nested `__data` while outer fields hold `@__data...` placeholders; the parser resolves the nested values automatically.
- **Moonton GMS fetch.** Sequential, ≥1.5 s throttle, names itself honestly, retries 429 and 5xx with backoff, and caches every normalized raw response under `data/raw/` (git-ignored). Hero/academy bulk endpoints are paginated once and split into the per-hero cache files; an answer with fewer records than the source announced is an error. An HTTP 405 is a firewall block: the client stops at once and sends nothing more in that run.
- **Liquipedia validation.** Keeps rows with 5 distinct picks per side, disjoint between sides, no hero both picked and banned, and 5 distinct bans per side. Duplicate bans *across* teams (blind ranked bans) are valid. Handles ISO dates, full/abbreviated months, and dot dates.
- **CC / hard CC.** A skill counts toward `ccSkills` when tagged `CC` (`Remove CC` alone does not count) and toward `hardCcSkills` when its stripped description matches curated patterns in `pipeline/config.py` (`stun`, `airborne`, `knockback`, `pull`/`drag`, `taunt`, `fear`, `charm`, `petrify`, `freeze`, `immobilize`/`root`, `suppress`, `sleep`) with negation guards.
- **Missing skill tags.** The GMS hero payloads can omit skill tags (seen in December 2026). While they are missing, each hero keeps its last known CC and skill tags from the committed `heroes.json`. A hero never seen with tags (Dori) counts skills whose text matches a hard-CC pattern. Text alone overcounts for about a quarter of heroes, so it is only a fallback.
- **Timing curves.** Buckets `10–12`, `12–14`, `14–16`, `16–18`, `18–20`, `20+`. Early = mean of buckets ending `≤ 14` min; late = mean of buckets starting `≥ 18` min. Shape is the delta vs the lane's total win rate in pp.

## Attribution & licensing

Keep these exact strings with any use:

- `Game data from Moonton's public game services (api.gms.moontontech.com). Game data © Moonton.`
- `Pro match details from official MPL league sites via Rone Arena.`
- `Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.`
- `CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).`
- `MPL Indonesia S18 lane splits from id-mpl.com via MPLAnalisis (CC BY 4.0).`
- `Not affiliated with Moonton.`

Moonton game data is fetched from its public game services for personal, non-commercial use. Liquipedia-derived data is **CC BY-SA 3.0** (attribution + share-alike; keep `data/external/SOURCES.md` with the CSVs). Additional vendored sources carry their own licenses (`CC BY 4.0`, `AGPL-3.0`, `MIT`) — see [`data/external/SOURCES.md`](../data/external/SOURCES.md). Sound cues are original synthesized Web Audio tones, not Moonton audio.
