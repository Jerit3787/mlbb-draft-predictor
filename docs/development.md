# Development & troubleshooting

## Requirements

- **Node.js 24+** (uses built-in `node:test`; zero npm runtime dependencies, no frontend build step)
- **Python 3.14** via `py` on Windows, installed into a local `.venv`

## Project layout

```text
pipeline/                  Python data + model pipeline
  config.py                endpoints, constants, attributions, hard-CC patterns, model grids, CSV provenance
  moonton.py               direct Moonton GMS client + endpoint mapping + bulk pages
  fetch.py                 cached/throttled generic GET client (MPL proxy/patches) + raw helpers
  refresh.py               one-command fetch -> build -> train -> export
  fantasy.py               hero/rank/lane/pair/build parsers
  names.py                 shared hero-name normalization + aliases
  liquipedia.py            external CSV validation, cleaning, series grouping, pro hero stats
  liquipedia_scrape.py     MediaWiki API scraper/parser for Liquipedia match drafts
  liquipedia_catalog.py    Liquipedia tournament catalog indexer (S/A/B/C tiers)
  historical.py            historical Liquipedia-derived tournament game loader + stats
  external_data.py         source manifest, historical/MPL/static/Rone catalog + overlap builder
  rone_expand.py           caches expanded Moonton hero/academy endpoints + MPL esports proxy
  whats_new.py             nightly check: is there anything to fetch or rebuild?
  meta_weekly.py           dated meta snapshots + week-over-week movers
  hero_insights.py         CC/hard-CC traits, damage type, skill tags + lane timing curves
  item_insights.py         item catalogue + counter tags, hero item affinity, pro counter evidence
  patches.py               who the latest official patches changed, from MLBBDex
  pro_item_archive.py      committed archive of finished pro matches (heroes, items, winners)
  check_bundle.py          publish gate: refuses a refreshed bundle that lost data
  build_dataset.py         assembles data/processed/* from Moonton cache + Liquipedia CSVs
  train_model.py           v3 dual-lens features, variant selection, grouped CV, calibration, metrics
  train_historical.py      combined historical + current model experiment runner
  export_app.py            bundle builder + atomic directory export
  tests/                   289 unittest tests (including 5-tier dual-language JS/Python parity check)
data/
  raw/                     git-ignored raw Moonton & Liquipedia API caches
  external/                committed Liquipedia CSVs, historical/MPL/static datasets, SOURCES.md, source_files.json
  processed/               committed processed datasets, model artifacts, coverage & overlap reports
web/
  index.html, styles.css   static UI (no framework or build step)
  js/
    model.js               pure 10-hero evaluator + Float64Array compiled fast path
    prediction.js          win/lose draft prediction classification + neutral completion
    engine.js              lane scores, neutral completion, lens/counter shortlist, ban denial, Enemy Flex solver
    explain.js             formatting, breakdown/summary, build lookup, blind-pick safety
    state.js               immutable draft state v4, prefs, modelLens, flex swaps, enemyFlex, shared bans, migrations
    pool.js                hero pool storage, pool bonuses + ranking-only overlay
    strategy.js            timing curves, team profiles, ban priority, damage profile, strategy read
    counterbuild.js        enemy threats, pro-evidenced counter-item swaps, team anti-heal check
    howItWorks.js          Text of How it works, filled in from the published figures
    meta.js                Meta & pool table columns, filtering and sorting
    aliases.js             hero nickname & abbreviation table
    heroSearch.js          fuzzy hero matcher (nicknames, initials, substrings, typos)
    patches.js             recent buffs and nerfs, and whether the rates include them
    party.js               suggestions for a duo, trio or squad
    standouts.js           "What stands out": rules over rates, weekly trends and the pool
    myGames.js             what the logged games show, and when a gap is more than luck
    dataAge.js             age of the exported data for the header chip
    command.js             quick-entry command parser
    results.js             personal match-result log + calibration summary + CSV export
    share.js               URL hash board encoder/decoder
    sounds.js              original Web Audio synth cues + action mapping
    matchups.js            who a hero does well or badly against, from the ranked matchup table
    wording.js             plain-language reasons, bar lengths and Game plan rows
    app.js                 DOM rendering, modals, events, keyboard shortcuts
  fonts/                   Archivo (SIL Open Font License, see OFL.txt)
  data/draft-data.json     exported bundle consumed by the browser
  tests/                   node:test unit tests + synthetic bundle helper
scripts/
  serve.mjs                dependency-free static server
  release_info.mjs         version info for the Docker image
  test_image.sh            builds the image and tests a real self-update (needs Docker)
server/                    the Docker image's server: static files + self-update from GHCR
  benchmark.mjs            real-bundle optimizer latency check (300 ms median budget)
docs/                      user guide, model, features, data coverage, design specs & plans
```

## Refresh & export flow

`fetch_all` → `build_all` → `train_and_validate` (or `refresh_ranked` with `--no-train`) → `build_bundle` → `export_bundle`.

The real bundle changes every day, so tests must not assert facts about the current meta, such as which hero counters which. Test those rules on synthetic bundles, and use the real one for structure and speed.

`export_bundle` writes to a staging directory (`web/data.tmp-*`), swaps it with `web/data`, and restores the previous directory if the swap fails — so a fetch or training error never leaves the app with a half-written bundle.

## Verification

```powershell
npm test                                                       # 337 web and server tests
.venv\Scripts\python -m unittest discover -s pipeline\tests -v # 289 Python tests
npm run benchmark                                              # all 5 medians < 300 ms
```

## Troubleshooting

- **`Could not load draft data. Run the refresh command first.`** — `web/data/draft-data.json` is missing or invalid. Run `npm run refresh` and start `npm run dev` from the repository root.
- **First refresh takes minutes / data looks stale** — run `git pull` first; app data is rebuilt every day. A full Moonton fetch makes about 300 throttled sequential requests (around 8–10 minutes with the 1.5 s spacing); raw responses are sliced and cached under `data/raw/`. Reruns skip HTTP unless `--force` is passed. If upstream returns a 405 HTML firewall block, 429 or 5xx, the client backs off and retries; an interrupted run resumes from cache.
- **Refresh failed mid-way / keep old bundle** — run `npm run refresh -- --allow-stale` to retain the previous `web/data` and report the error.
- **`py` cannot find numpy/scipy/requests** — invoke `.venv\Scripts\python` directly or use `npm run refresh` / `npm run train`.
- **Port 5173 in use** — override in PowerShell: `$env:PORT=5174; npm run dev`.
- **Portraits or item icons do not load** — images come from remote Moonton CDN URLs via `wsrv.nl`; offline or blocked hosts show fallback initials while recommendations and builds still work.
- **Slow recommendations on an older laptop** — recomputation runs synchronously on a compiled `Float64Array` fast path (~4–48 ms median on the test machine). Run `npm run benchmark` to check your machine against the 300 ms budget.
- **Sound toggle is On but silent** — browsers suspend audio until the first user gesture; blocked/missing Web Audio APIs fail silently without affecting drafting.
- **Saved draft opens on a different tab** — saved drafts restore their saved tab and pause auto-tab until Reset; fresh boards start on Ban with auto-tab active.
- **New heroes or changed names** — run `npm run refresh -- --force`, check `data/processed/dataset_summary.json` (`proData.unresolvedPicks` / `unresolvedBanNames`), and add normalized aliases in `pipeline/config.py` (`HERO_NAME_ALIASES`).
