# Changelog

Notable changes to Draft Room, newest first. Versions group changes by theme (there are no git tags); dates are those of the last commit, in Malaysia time. Every merge to `main` is published at once, so **Unreleased** holds only work that is not merged yet. When it is merged, it moves to a dated version. Design specs and plans for each phase are in [docs/superpowers/](docs/superpowers/).

## [Unreleased]

Nothing yet.

## v4.7 — Refresh only when there is news · 2026-12-31

### Added
- **The real date of the rates:** the app shows when Moonton last updated the ranked rates, instead of the day they were downloaded. The header warns about rates that are 4 or more days old (was 3).

### Changed
- The nightly refresh first asks whether Moonton has new rates and skips the download when there is nothing new. Patch notes and pro matches are still checked every night, and everything is fetched again on Sundays.

## v4.6 — Data straight from Moonton · 2026-12-31

### Changed
- **Game data comes straight from Moonton:** hero, rank, matchup, build and guide data is now fetched from Moonton's public game services instead of through Rone Arena, with far fewer requests. Pro match details still come through Rone Arena.
- The daily refresh stops at once when Moonton's firewall refuses it, and tries again the next night.

### Fixed
- The refresh no longer accepts an incomplete download, and the publish check also refuses lost teammate or counter data.

## v4.5 — Stronger win chances · 2026-12-31

### Changed
- **Stronger Ranked win chances:** they were too close to 50%. In 502 real ranked games, results swung about twice as much as the app showed, so chances are now 1.5 times stronger: 60% became 65%, and 40% became 35%. The order of the suggestions stays the same. The Pro lens is unchanged.
- The pool bonus in Ranked (now 3.0, 1.5 and 0.8 points) and the limits for "hard to counter" and "easy to counter" grew with it, so they mean the same as before.

### Added
- `npm run check:ranked` also tells whether the chances shown are strong enough, and `-- --since 2027-01-01` checks only the games from that day on.

## v4.4 — Party suggestions · 2026-12-31

### Added
- **Party suggestions:** choose Duo, Trio or Squad under **Playing as**, and Picks suggests heroes that work together for your party's lanes, with the win chance of the whole group. When one lane is left, it suggests the best partner for the heroes already picked. Your hero pool counts in your own lane.

## v4.3 — Bans by rank · 2026-12-31

### Added
- **Bans by rank:** 3 for each team at Epic and 4 at Legend, by the rank tier you choose. The app goes on to Picks once those are in. It always had 5 before.

### Fixed
- Turning on "Prioritize ban suggestions" opened Bans even when the draft was already further on.
- The daily refresh failed at once when the data source was busy. It now waits and tries again, for up to an hour at the first step, and its log names the reason.

## v4.2 — Your own domain and profiles · 2026-12-31

### Added
- **Check on ranked games:** `npm run check:ranked` compares the Ranked predictions with real results from streamer videos. The 502 games are an encouraging sign, not proof. See `docs/model.md`.
- **Profiles** on a server: each person has their own games, hero pool, lane focus and rank tier on all their devices. Changes made offline are sent later. Profiles are made and signed in to only at the addresses in `UPDATE_HOSTS`. Other browsers, such as on your public domain (`PUBLIC_ADDRESS`), connect with a link you share, which works once. Needs `docker compose pull`.
- **Edit a logged game** in My results: result, date, side, heroes, bans and the hero you played.
- A link to the source code on GitHub, at the bottom of the page.
- **Your own domain** through an optional Cloudflare Tunnel, set up by `scripts/setup_tunnel.sh` with `cloudflared login`, and `UPDATE_HOSTS` to choose the addresses where the Updates menu shows. The server refuses updates everywhere else. Needs `docker compose pull`.

## v4.1 — Daily data and analysis · 2026-12-30

### Added
- **What your games show** in My results: your games by hero, lane and side, and the enemy heroes you lost and won most against. Choose the hero you played after logging a game, or later in the list.
- **What stands out** in Meta & pool: bans you may not need, strong heroes that are usually open, steady risers and fallers, differences at your rank, and what changed for your pool. The hero detail has a line of the win rate by week.

### Changed
- **Daily app refresh:** the workflow now rebuilds, checks and commits the app data every night instead of every Monday. Changes in points still compare with a week earlier.
- The data age in the header turns amber from 3 days instead of 10.

## v4.0 — Scout sheet and self-updating server · 2026-12-28

### Added
- **Scout sheet redesign, part 3:** the dialogs. The hero picker shows every hero for a lane at once on a laptop, and all or nearly all on a phone. Meta & pool fits the screen without scrolling sideways, and its headings sort. How it works starts with a plain explanation. My results lists games in a readable form on a phone.
- **Scout sheet redesign, part 2:** the hero detail leads with the reason, matchups and build. It now shows who counters a hero and who it is good against, in win-rate points. Everything else is in sections you open when you need them.
- **Clearer reasons:** each suggestion now names the picks it is good into, weak to or pairs well with. Before, the text described both full teams, so it could contradict the hero's own matchups.
- **Scout sheet redesign, part 1:** a light interface that follows the draft through Bans, Picks and Game plan, with a plain-words reason for every suggestion. Settings are one line in the header (in Menu on a phone).
- **Docker image** on GHCR for Intel/AMD and ARM servers, published after every passing change to `main` and after the weekly refresh. See `docs/deploy.md`.
- **Updates dialog** on a server: see what is new, update, go back, or update automatically.
- **Save backup / Load backup** in My results, to move the hero pool and games to another browser.
- **Buffs and nerfs:** heroes changed by a patch that their numbers do not fully include yet are marked in the suggestions. The hero detail names every change of the last four weeks, and Meta & pool lists them by patch. The weekly refresh reads new patches from MLBBDex.
- **Compact layout:** a shorter board puts the recommendations on the first screen on laptops and phones. On phones and tablets, controls and most header buttons sit behind **Menu**.
- **Weekly app refresh:** the Monday workflow now rebuilds, checks and commits the app data, not just the rate snapshot. A failed check leaves the published data as it was.
- **Data age in the header:** `data 3 days old`, turning amber with `run git pull` from 10 days.
- `pipeline.check_bundle`, a publish gate that refuses a bundle with missing heroes, lost details, less item evidence or a changed Pro lens.
- `data/external/rone_pro_items.json`, a committed archive of pro match items that keeps evidence across seasons.
- Hero **Dori** (#134), and ranked data from 2026-12-28.

### Changed
- `npm run refresh -- --no-train` now rebuilds all ranked data and keeps only the Pro lens; before, it exported the old ranked priors as well.
- Pro match downloads are retried, and any that still fail are listed.

### Fixed
- The app called its data "Patch 2.1.18", a patch from September 2025, because the data source stopped listing new ones. Meta & pool now shows the days the numbers cover.
- Meta & pool said its pro numbers came from all 11,296 pro games. They come from the 1,607 MPL games of seasons 16 to 18.
- Tab stays inside an open dialog, and closing one opened from Menu returns the keyboard to Menu.
- Crowd-control and skill-tag data, which was empty for every hero in the first 2026-12-28 refresh because Rone stopped sending skill tags. Heroes now keep their last known tags, and the publish gate refuses a bundle in which any hero field collapses.

## v3.5 — Pro Model v4, rank tiers and cheat sheet · 2026-12-16

### Added
- **In-Game Matchup & Combo Sheet (Hero detail loading-screen cheat sheet):**
  - Exported 4-axis combat ratings (`Durability`, `Offense`, `Control`, `Difficulty`) + `recommendlevel`-driven skill-max priority (`hero.profile`), official Laning/Jungler and Teamfight skill combos (`hero.combos`, 266 combos across 133/133 heroes), and all **3 published Rone builds** per hero-lane (`489` builds via compact `alts` + deduplicated `buildCatalog`, `+149.6 KiB` total bundle addition).
  - Wired `/heroes/{id}/skill-combos` cache-first into `fetch_item_sources` (`npm run refresh`) while keeping `snapshotDate` invariant.
  - Pure `web/js/cheatSheet.js` helper (`heroProfileSummary`, `heroCombos`, `resolveBuildVariants`) and compact Hero detail UI: 4-bar combat profile + `Skill max` line, tabbed `Laning` / `Teamfight` combo card with hotkey pills & skill legend, and instant `Build 1 / Build 2 / Build 3` switcher inside Reference build.
- **Pro Model v4 & Pro Draft Intelligence:**
  - Expanded `Pro · MPL` training corpus from 4,336 to **11,296 deduplicated 2024–2026 S-tier and A-tier Liquipedia games** (`4,467` series, **133/133 heroes seen**, 0 unseen heroes), with `aTierWeight` tuning, recency half-life (`365d`), Tier-1-scoped CV/calibration/baselines, and leak-free Tier-1 chronological holdout (**0.6436** Elo+Draft / **0.6894** Draft-only / **54.7%** accuracy on the 877-game holdout vs v3's 0.6437 / 0.6904 / 54.0%).
  - Exported descriptive **Pro Draft Intel** (`pipeline/pro_intel.py`, `meta.proIntel`, `hero.proMatchups`, `hero.proLanes`): empirical-Bayes shrunk 2025–2026 S+A top-3 pro duos & toughest opponents (`7,850` games, `n ≥ 20`, 98 heroes — 97 with duos, 97 with counters) plus MPL Indonesia S18 lane splits (`215` games, 64 heroes, `n ≥ 5`, CC BY 4.0).
  - Pure `web/js/proIntel.js` helper with `"ours" | "enemy" | "neutral"` perspective-aware live-board callouts (`Pro duo on team`, `Pro counter on enemy`, `Pro duo on enemy`, `Countered by our team`), Hero detail **`Pro draft intel`** card with `Pro flex` badges, and updated `How it works` metrics + MPLAnalisis CC BY 4.0 attribution.
- **Rank-aware meta & momentum (`Epic`, `Legend`, `Mythic`, `Honor`, `Glory`):**
  - Pipeline exports `meta.rankMeta` (with live patch version, e.g. `Patch 2.1.18`), per-hero `rankStats` and `momentum` (`7d vs prev week` when ≥ 2 weekly snapshots exist, `7d vs 30d` otherwise), and per-tier `model.rankPriors` (Mythic pinned for exact v3.4 parity).
  - Fast `Float64Array` rank-tier evaluation and lazy per-tier lane tables across `model.js`, `engine.js`, `prediction.js` and `strategy.js` (`Pro · MPL` strictly invariant; verified across all 5 tiers in `test_parity.py`).
  - Draft state **v5** (`rankTier`, auto-migrating v1–v4), backward-compatible share links (9th section for non-Mythic tiers, undo-restorable), and `rank_tier` column 18 in results CSV export.
  - UI: `Rank tier` control (disabled in `Pro · MPL`), patch version in header chip, tier-aware Ban threat & momentum tags, Primary Pick WR trend chips, Hero detail rank summary, and `Meta & pool` rank picker + **Movers** strip + sortable `Δ WR` / `Δ Ban` columns.

### Changed
- README shortened to a quick overview; full documentation moved to [docs/](docs/README.md).
- Added this changelog.

## v3.4 — Live-draft UX (Phase 4) · 2026-12-16

### Added
- **Quick entry bar** (`/` or just start typing): log picks, enemy picks, flex picks, bans and undo from the keyboard (`fanny jungle`, `e kagura`, `f chou`, `b lolita`, `u`).
- **Fuzzy hero search** with nicknames, initials and typo tolerance, shared by quick entry, the lane picker and Meta & pool.
- `Ctrl+Z` / `Cmd+Z` undo outside text fields.
- **My results:** log Won/Lost on a completed board with the app's estimate at that moment; record, call accuracy, estimate-band table, last 20 games, CSV export.
- **Copy link:** share a board (side, lens, picks, flex, bans) via URL; opening it keeps your previous board one Undo away.

### Data
- Liquipedia scrape completed for **all S-tier (53/53) and A-tier (306/306)** catalog pages plus most B/C-tier 2022–2026 events; canonical deduplication across sources → **29,160 unique pro games**.
- GitHub Actions CI (Python + Node tests) and a weekly Rone meta snapshot workflow (Mondays 09:00 Asia/Kuala_Lumpur).
- Rone endpoint coverage finished (79 public GETs classified, 0 gaps).

## v3.3 — Strategy & counter-builds (Phase 3) · 2026-12-15

### Added
- **Counter-build swaps:** up to two pro-evidenced core-item swaps per hero against the current enemy picks, with the evidence shown (`Pro tanks facing a marksman build it 59% of games (33% without)`).
- Team **anti-heal check** when the enemy has healers/shielders.
- Strategy tab: enemy damage profile (physical / magic / mixed), **Damage mix** row and **Build swaps** bullet.
- Pipeline: item catalogue with counter tags, hero damage type and skill tags, hero item affinity, pro match item rows (522 games).

### Changed
- **Pro lens retrained on 4,336 games** (MPL S16–S18 CSV + 2,729 tier-1 Liquipedia games: MPL regional seasons, MSC, M-series), 2024-03 → 2026-11.

### Data
- Historical Liquipedia tournament games (13,611, 2017–2024), MPL Indonesia S18 relational tables, MPL Malaysia S16–S18 player/match detail, MLBB static attributes, expanded Rone analytics and 25 rank-window snapshots, Liquipedia tournament catalog (1,504 pages), and a historical model experiment (16,591 games).

## v3.2 — Engine upgrade (Phase 2) · 2026-12-15

### Added
- **Enemy Flex** tray (lane TBD) with exact lane assignment across recommendations, prediction and strategy.
- **Lane swaps** on filled pick slots, and **off-lane picks** via the picker toggle.
- **Blind-pick safety** badges (`Safe blind` / `Counterable`) and `Counter drop` in hero detail.
- Draft state **v4** (`enemyFlex`), migrating v1–v3 saves.

### Changed
- **5–6× faster engine:** compiled `Float64Array` evaluator and allocation-free neutral completion (empty-board Strategy 232 ms → ~45 ms).
- Enemy reply shortlist is lens-aware and adds direct counters and synergy partners.
- **Ban scoring** uses weighted denial across the enemy's top threats, with exact re-scoring of the top 12.

### Fixed
- Blind-pick badge field mismatch; `addPick` auto-lane now respects unplaced flex heroes.

## v3.1 — Model v3 (Phase 1) · 2026-12-15

### Added
- **Dual model lens:** `Ranked · Mythic` (default, current-patch Mythic model) and `Pro · MPL` (Elo de-confounded pro model), with a header toggle and state v3 (`modelLens`).
- Non-linear composition features (frontline, hard CC, early/late win rate), pre-series Team Elo de-confounding, recency weighting, unseen-hero fallback.

### Fixed
- `META_PICK_SHRINK` corrected from `0.02` to `0.002` to match Rone's per-slot pick rates, restoring niche counters (e.g. Diggie vs Atlas).
- Non-numeric lane-curve values no longer coerce to `0`.

## v2.1 — Win/lose prediction · 2026-12-15

### Added
- Live **WIN / LOSE / EVEN** prediction bar with strength labels, also shown in the Strategy tab.

## v2.0 — Pro data, pool and strategy · 2026-12-15

### Added
- Liquipedia MPL S16–S18 dataset (1,607 games / 614 series, CC BY-SA 3.0) replacing Rone esports ingestion.
- **Duplicate (blind) bans** marked WASTED; ban priority tiers and threat context; `Prioritise ban` auto-tab flow.
- **My pool** (Main / Comfort / Learning) with ranking-only bonuses and pool-only filter.
- **Meta & pool** modal; **Draft strategy** tab; hero CC / hard-CC traits and game-length timing curves.
- Original synthesized Web Audio sound cues with a mute toggle.
- Draft state v2 with preferences and undo snapshots.

## v1.0 — First release · 2026-12-15

### Added
- Cached, throttled Rone Arena client and parsers for heroes, Mythic rates, pair synergy/counters and builds.
- Symmetric logistic draft model with grouped validation and calibration.
- Neutral completion averaged over both starting orders; pick and ban optimizer with bounded enemy lookahead.
- Static web app (no build step): draft board, recommendations, explanations and reference builds; one-command `npm run refresh`.
