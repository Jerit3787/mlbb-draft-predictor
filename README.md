# Draft Room · MLBB Draft Assistant

A local, second-screen draft assistant for **Mobile Legends: Bang Bang** ranked (Mythic) drafts. Log bans and picks as they lock in; Draft Room recommends what to pick or ban, estimates draft win chance, explains why, tracks enemy flex picks and off-lane swaps, and suggests pro-evidenced counter-item swaps.

Runs entirely in your browser on an exported local bundle — zero npm runtime dependencies, no build step, and no network calls during a draft (except to your own server if you use a profile there).

## What it does

- **Dual-lens calibrated model** — switch between `Ranked · Mythic` (default, current-patch Mythic synergy/counter model) and `Pro · MPL` (Elo-deconfounded model trained on 4,336 Liquipedia pro games).
- **Fast pick & ban optimizer** — compiled `Float64Array` lookahead (~4–48 ms median), lens/counter-aware enemy replies, blind-pick safety badges (`Safe blind` / `Counterable`), and multi-threat ban denial with exact top-12 refinement.
- **Flex & real-match board** — one-click lane swaps, off-lane pick toggle, `+ Flex` for enemy heroes whose lane is not known yet, blind duplicate-ban tracking, and a live win-chance bar.
- **Strategy & counter-build swaps** — whole-board comparison (roles, frontline, CC/hard CC, damage mix, early/late timing) plus up to two pro-evidenced item swaps per hero and a team anti-heal check.
- **Live-draft speed & personal tracking** — keyboard quick-entry bar (`/`) with fuzzy nickname search (`yss`, `yz`, `esme`), `Ctrl+Z` undo, **My pool** comfort tiers, **My results** log of your games, with editing, CSV export and optional profiles for several people, and shareable board links.
- **Expanded data archive** — **29,160 deduplicated pro games** (2017–2026 across all Liquipedia S-tier and A-tier pages + B/C batches), MPL ID/MY box scores, 25 Moonton rank-window snapshots, and app data rebuilt every day (`git pull` to get it).

## Quick start

Requires **Node.js 24+** and **Python 3.14** (`py` on Windows). From the repository root in PowerShell:

```powershell
py -m venv .venv
.venv\Scripts\python -m pip install -r pipeline\requirements.txt

npm run refresh   # cache-first Moonton GMS fetch -> build -> train -> export web/data/draft-data.json
npm run dev       # serve at http://127.0.0.1:5173
```

Open <http://127.0.0.1:5173> on a laptop or second screen while MLBB is open on your phone. To rebuild from cached raw data without network requests, run `npm run refresh -- --no-fetch`.

Verify everything locally:

```powershell
npm test                                                       # 337 JS unit tests
.venv\Scripts\python -m unittest discover -s pipeline\tests -v  # 289 Python tests
npm run benchmark                                              # real-bundle latency check (< 300 ms budget)
```

## Documentation

- [Using Draft Room](docs/usage.md) — controls, quick entry, tabs, hero detail, results log, share links
- [Model & metrics](docs/model.md) — dual lenses, `H + 7` features, Team Elo de-confounding, validation tables
- [Recommendations & engine](docs/features.md) — neutral completion, pick/ban math, counter-build swaps, state v4, benchmarks
- [Data sources & commands](docs/data-and-commands.md) — every `npm` script, CI/daily workflows, parsing notes, licensing
- [Data coverage inventory](docs/data-coverage.md) — 29,160-game pro archive, Rone OpenAPI coverage, overlap reports
- [Run it on a server](docs/deploy.md) — Docker setup, in-app updates, moving your data
- [Development & troubleshooting](docs/development.md) — repo layout, export flow, common issues
- [Changelog](CHANGELOG.md) — every version since v1.0

## What this is not

Not an official Moonton tool, not connected to the game (no OCR or overlay), not trained on public ranked outcomes, and not a full 10-pick game-tree solver or combat simulator. Every probability is a calibrated draft-strength estimate, not a guarantee.

## Attribution

> Personal, non-commercial project. Not affiliated with Moonton.
> Game data from Moonton's public game services (api.gms.moontontech.com). Game data © Moonton.
> Pro match details from official MPL league sites via Rone Arena.
> The Moonton client is adapted from Rone Arena API (https://github.com/ridwaanhall/rone-arena-api), BSD 3-Clause; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
> Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.
> CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).
> Sound cues are original synthesized Web Audio tones, not Moonton audio.
