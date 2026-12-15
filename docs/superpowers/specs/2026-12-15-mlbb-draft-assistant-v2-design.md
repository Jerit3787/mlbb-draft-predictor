# MLBB Draft Assistant v2 — Design

Date: 2026-12-15
Status: Draft for partner approval
Builds on: `docs/superpowers/specs/2026-12-15-mlbb-draft-assistant-design.md` (v1, merged to `main`)

## 1. Intent and why

The Mythic-ranked player using Draft Room on a laptop beside their phone asked for a stronger drafting companion:

- handle **both teams banning the same hero** (Mythic bans are blind, so duplicate bans happen and waste a slot);
- a **Meta** view and **ban priority** guidance;
- **stun / CC** and **early-game vs late-game** analysis;
- take their **hero pool** into account;
- **draft strategy** and related advice;
- **more match data**;
- **MLBB-style sounds**.

The partner selected approach 2 from the brainstorm ("data + model upgrade, then the full draft assistant") and "the best ones" for the calls below: use the larger public Liquipedia-derived MPL dataset, prefer the player's pool while still showing the best overall options, and treat the remaining recommendations as specified here.

## 2. Goals

1. Ingest the public **Liquipedia-derived MPL dataset** (PH/ID/MY Seasons 16–18, 1,620 rows, CC BY-SA 3.0) as the v2 pro training source, clean it deterministically, and retrain the symmetric draft model on ~1,607 valid games.
2. Enrich Rone hero data with **skills/tags (CC, hard CC)**, **win-rate-by-game-length curves** for every eligible lane, and **pro pick/ban/win stats** from the Liquipedia games.
3. Allow the **same hero to be banned by both teams** in the board/state, flag duplicate bans as wasted, and keep the model/engine treating the hero as unavailable once.
4. Add **ban priority** and blind-ban guidance to the Ban tab, and make `Prioritise ban` the default flow at the start of a draft.
5. Add **My pool** with three comfort tiers, pool-aware pick ordering (ranking only — displayed model probabilities stay honest), and optional pool-only filtering.
6. Add a **Meta & pool** view (sortable/filterable hero table with Mythic + pro stats, CC, timing shape, and pool controls).
7. Add a **Draft strategy** tab: team comparison (frontline, roles, CC/stun, early/late curve), deterministic advice bullets, pool availability, and compact pick/ban plans.
8. Add **original synthesized sound cues** via Web Audio with a mute toggle (no copyrighted game audio).
9. Keep the local browser app, no runtime dependencies/build step, honest validation reporting, 300 ms optimizer budget, and all existing safety/atomic-refresh guarantees.

## 3. Non-goals

- No Moonton audio files, no copied game sounds, no external audio assets.
- No pick-order model, no ban-aware outcome model, no team-Elo/player-strength model: the Liquipedia CSV has per-side picks and bans but no chronological pick sequence, and ranked advice is for two average teams.
- No side-advantage intercept in the calibrated model. Pro Blue sides win 52.5% of these games, but that mixes side selection/team strength; adding it would bias ranked estimates without causal evidence. Blue/Red remains a display/strategy setting.
- No scraping of older seasons, MSC, M-series, or MDL; the pinned 1,620-row dataset is the v2 "more data" step. The loader is kept separate so another CSV can be swapped in later.
- No personal-mastery model; pool tiers affect ordering only, never the displayed calibrated win probability.
- CC and early/late features are an **analysis layer**, not new inputs to the calibrated model.
- No pool sync across devices, accounts, or cloud storage.

## 4. New data findings and constraints

### Liquipedia-derived MPL dataset

- Public CSV: `https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv` (415,547 bytes, 1,621 lines = header + 1,620 games), a mirror of Liquipedia MPL data. Original data: Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), **CC BY-SA 3.0**. The CSV is vendored into the repo under `data/external/liquipedia_mpl_drafts.csv` with `data/external/SOURCES.md` recording the URL, retrieved date, SHA-256, license and attribution.
- Columns: `league, season, page, date, game, blue_team, red_team, length, blue_win, blue_h1..5, red_h1..5, blue_b1..5, red_b1..5`. Picks and bans are per-side lists, **not chronological draft order**. Blue win rate is 52.47%.
- Distribution: 1,620 rows; 557 season 18, 538 season 17, 525 season 16; Indonesia 627, Philippines 517, Malaysia 476; 614 series (2–7 games each) after grouping by `(league, season, page, date-only, unordered team pair)`.
- Row validation: exactly 5 non-empty distinct picks per side, picks disjoint between sides, no hero both picked and banned, and exactly 5 non-empty distinct bans per side. **13 rows fail** (8 pick-and-ban conflicts, 3 duplicate bans within one side, 2 duplicate picks within one side) and are dropped, recording counts by reason. Duplicate bans **across** teams are valid (ranked blind bans; 4 games in the raw CSV) and kept. A ban name that does not resolve to a known hero (`val`, 1 occurrence) is ignored for hero ban counts and listed under `unresolvedBanNames`; it does not drop the game. Unknown picked hero names would drop the row (none once normalized).
- Date parsing must handle `"August 22, 2025 - 17:00"`, `"September 6,2026 - 17:00"` (missing space after comma), `"August 23 , 2026 - 17:00"` (space before comma), abbreviated months like `"Sep 11, 2026 - 17:00"`, and ISO prefixes like `"2025-06-29 - 12:30"` / `"2026-09-11"`; normalize to `YYYY-MM-DD`; fall back to the raw prefix if unparseable. The real CSV date range is 2025-06-29 to 2026-11-08.
- Hero names are lower-case/punctuation-stripped; map via the same normalized lookup as v1 plus aliases. One unresolved pick name (`val`), none; hero coverage: 118 of 133 heroes appear (15 unseen: Aamon, Aldous, Alucard, Chang'e, Diggie, Floryn, Johnson, Julian, Karina, Layla, Popol and Kupa, Silvanna, Vale, Yin, Zilong). Unseen heroes remain covered by the Mythic prior.
- **Rone esports ingestion is retired for v2.** Rone remains the source for live hero data, Mythic rates, pair matrices, lane curves/timelines, skills and builds; Liquipedia alone supplies pro outcomes. This avoids double-counting season-18 games between sources and removes ~200 rate-limited esports requests from refresh. `pipeline/pro.py` and its tests are removed; existing raw esports cache files are ignored.

### Rone hero details and lane curves

- `GET /api/heroes/{hero_identifier}` returns `data.records[0].data.hero.data` with `speciality` (e.g., `["Guard", "Crowd Control"]`) and `heroskilllist[].skilllist[]`; each skill has `skillname`, `skilldesc` (HTML-ish tags), and `skilltag[].tagname` (`CC`, `AOE`, `Mobility`, `Buff`, `Remove CC`, etc.). Example Akai: Headbutt tag `CC` with “knocks them airborne”, Heavy Spin `CC` with “knocking them back”; Miya's Arrow of Eclipse `CC` with “immobilizing”/“slows”.
- The 163 cached lane timeline responses already contain `time_win_rate` buckets: `10–12, 12–14, 16–18, 18–20, 20+` (the sample starts at 10–12; parse whatever buckets exist, sorted by `time_min`).

### Attribution

- Keep exact Rone string: `Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton.`
- Add exact pro-data string everywhere pro data is shown (footer, How it works, README): `Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.` plus mirror credit `CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).`
- Keep `Not affiliated with Moonton.` Footer shows both attributions, non-affiliation and snapshot date; the layout wraps.

## 5. Data pipeline v2

### Refresh / fetch changes

- `fetch_all` drops all `/esports/...` calls. For every hero from `/heroes/positions`, fetch teammates, counters, timeline+builds per eligible lane, and the new **hero detail**: `GET /heroes/{id}` cached as `hero_{id:03d}_detail` (133 extra requests; net fewer requests than v1). Existing global calls (`heroes`, `positions`, `rank_mythic`, `equipment`, `spells`, `emblems`) stay.
- Liquipedia CSV is a committed external input, not fetched by refresh. `build_dataset` reads `data/external/liquipedia_mpl_drafts.csv` (path overridable for tests via config/argument); SHA-256 and source metadata are written into the dataset summary.
- Fresh raw cache missing a hero detail simply yields zero traits for that hero (and records no failure), but the real refresh fetches all 133.

### Parsed pro dataset

`pipeline/liquipedia.py`:

```
load_liquipedia_games(csv_path) -> {games, summary}
```

Validation/clean rules above; each valid game row:

```
game_id (e.g., "liquipedia:PH:16:<page slug>:<date>:<game_num>:<blue_team>:<red_team>"),
source: "liquipedia",
league: "Philippines"|"Indonesia"|"Malaysia",
season: 16|17|18,
page, date (YYYY-MM-DD), game_number,
blue_team, red_team,
blue_heroes[5], red_heroes[5] (canonical hero names),
blue_bans[<=5], red_bans[<=5] (resolved canonical names; unresolved entries omitted),
blue_win (0|1),
duration_seconds (from "MM:SS" if valid, else null),
series_id = f"{league}:{season}:{page}:{date}:<sorted team pair>"
```

`summary` records raw row count, valid game count, skipped row counts by reason, unresolved ban names, games by league/season, series count, date range, blue win rate, unresolved pick names and CSV SHA-256.

`build_dataset` writes `pro_games.json` (valid games), `pro_hero_stats.json` (per hero: `picks, wins, winRate|null, pickRate, bans, banRate, presence`; bans count games where either side banned the hero, once; pick/ban rates divide by valid game count), and replaces Rone-derived `leagues`/`winnerSources` summary fields with a `proData` block:

```
dataset_summary.json = {
  builtAt, snapshotDate, dataFetchedOldest, dataFetchedLatest,   // Rone raw fetch times (v1 logic)
  heroCount, proGameCount, proSeriesCount,
  proData: {source, mirrorUrl, license, attribution, seasons, leagues, games, series,
            skippedRows, skippedReasons, unresolvedBanNames, unresolvedPicks,
            dateRange:{oldest, latest}, blueWinRate, csvSha256, csvRetrievedAt},
  skippedGames, unresolvedHeroes
}
```

### Hero enrichment

`pipeline/hero_insights.py`:

- `parse_hero_traits(detail_body) -> {ccSkills, hardCcSkills, softCcSkills, hardCcTypes, ccSkillDetails, speciality}`:
  - Walk skills; tags lowercased; CC-tagged = tag `cc`.
  - Strip `<...>` from descriptions and lowercase. `hardCcTypes` come from a configurable keyword table in `config.py`: `stun`, `airborne` (knock up/airborne/knocked into the air), `knockback` (knock back/knocking them back), `pull` (pull/pulls/pulled), `taunt`, `fear`, `charm`, `petrify`, `freeze`, `immobilize`, `suppress`, `sleep`. A skill counts as **hard CC** only if it has the `CC` tag **and** its description matches at least one hard keyword. `ccSkills` counts `CC`-tagged skills; `softCcSkills = ccSkills - hardCcSkills`. `ccSkillDetails` lists only CC-tagged skills: `{name, tags, hardCcTypes}`. `speciality` strings are copied from the hero detail.
  - The detection is documented in UI as derived from Moonton skill tags/descriptions and is not a frame-perfect combat simulator. False-positive/false-negative cleanup is handled via the keyword table + tests/spot checks on fixtures (Akai, Miya, Estes, Tigreal).
- `parse_lane_curves(timeline_body) -> [{min, max|null, winRate}]`: map `time_win_rate` fields `time_min, time_max, win_rate`, keep valid finite rates in `[0,1]`, sort by `min`, clamp `max` missing to null. Hero gets `laneCurves: {lane: [...]}` for every eligible lane with data.
- Hero bundle object gains `traits`, `laneCurves`, `pro` (from `pro_hero_stats.json`) and keeps all v1 fields. `role`/`lane` ordering is unchanged.

### Bundle schema v2

- `meta`: `{generatedAt, snapshotDate, dataFetchedAt, source, attribution, rank, heroCount, proGameCount, proSeriesCount, proData}` (v1 top-level `leagues`/`winnerSources` move into `proData`; `proData.attribution` is the Liquipedia string; `source` remains Rone).
- `heroes[]`: v1 fields + `traits`, `laneCurves`, `pro`.
- `model`: same core schema as v1 (`heroIds, heroPrior, heroWeights, allyMatrix, counterMatrix, otherNames, otherScales, otherWeights, temperature, training, metrics`); `training.dataSource = "liquipedia-mpl-s16-s18"`, `folds`, `seed`, selected params, selected model kind; `metrics` v2.
- `lanes`, `laneLabels`, `roles`, `builds` unchanged in shape.

## 6. Model v2

- Training rows: valid Liquipedia games (expected 1,607), `A = blue_heroes`, `B = red_heroes`, `y = blue_win`. One antisymmetric row per game; no intercept; symmetric swap property preserved. Blue/Red side intercept is **not** modelled (see Non-goals); blue win rate is shown in How it works/Meta context.
- Feature contract unchanged (H = 133 hero diffs + 9 others: meta, ally_synergy, counter_edge, 6 role counts). Rone Mythic prior, pair matrices and composition features stay as in v1. No CC/timing/pool features enter the calibrated model.
- Candidate variants compared on identical grouped folds:
  1. `full`: all hero + other features, widened grid: `gamma ∈ {0.5, 1, 2, 3}`, `L2 hero ∈ {0.3, 1, 3, 10}`, `L2 other ∈ {1, 3, 10, 30}`.
  2. `tunedHeroOnly`: hero indicators only (no other features; `otherWeights = 0`, `otherScales = 1`), `gamma ∈ {0, 0.5, 1, 2}`, `L2 hero ∈ {0.3, 1, 3, 10}`.
  3. Selection: pick the variant with the lowest grouped-CV log loss; if `cv(tunedHeroOnly) <= cv(full) + 0.0005` (hero-only is better, or full is better by at most 0.0005), prefer `tunedHeroOnly` (parsimony); otherwise pick `full`. The winner is fitted on all data and exported; the artifact schema is identical either way.
- **Metrics schema (fixed, no ambiguity when `hero_only` wins):**
  - `metrics.cv` = calibrated OOF metrics of the selected model; `metrics.calibration` = calibration bins of the selected model; `metrics.selected = {kind: "full"|"hero_only", gamma, l2Hero, l2Other}`; `metrics.modelKind = selected.kind`. `temperature` is the selected model's temperature.
  - `metrics.variants = {full: {...calibrated OOF metrics...}, tunedHeroOnly: {...calibrated OOF metrics...}}` always contains both tuned candidates, so the non-selected variant is always reported.
  - `metrics.baselines = {constant50, metaOnly, heroOnly}` keeps the v1 key set and meanings: `heroOnly` is the **fixed v1 baseline** (hero indicators only, `gamma = 0`, `L2 hero = 3.0`, OOF temperature fitted, no tuning grid), `metaOnly` is the single fitted scalar on the combined Mythic prior, `constant50` is p = 0.5 on every game. None of the baseline keys is redefined by which variant wins.
  - How-it-works validation table rows: `Cross-validation (selected)` (from `cv`), `Constant 50%`, `Mythic prior only`, `Hero strength only` (fixed baseline), `Other tuned variant` (the non-selected entry from `variants`, labelled `Tuned full model` when `hero_only` is selected or `Tuned hero-only model` when `full` is selected), and `Chronological holdout`. The JSON keys above stay fixed regardless of the winning variant.
- 5 grouped folds by `series_id`; temperature-only calibration on selected OOF logits; baselines calibrated the same way as v1; chronological holdout = latest 20% of series by date (test ≈353 games), using CV-selected params and temperature.
- Preliminary recon on the raw public CSV (before implementation; final numbers come from the pipeline): after dropping 13 invalid rows, 1,607 valid games / 614 series. `full` CV log loss ≈ 0.6897 (Brier 0.2483, accuracy ≈53.5%), `hero_only` ≈ 0.6898, meta-only ≈ 0.6932, constant 0.6931; chronological holdout ≈ 0.685 (vs 0.693 constant), accuracy ≈55%. This is a larger, more trustworthy evaluation than v1's 452 games and the holdout now beats the constant baseline, though edges remain small. Report the actual final metrics in the app/README, never the provisional numbers.
- Metrics JSON: `{nGames, nSeries, modelKind, cv, variants{full, tunedHeroOnly}, baselines{constant50, metaOnly, heroOnly}, chronological, calibration, selected{kind, gamma, l2Hero, l2Other}, temperature, heroCoverage, blueWinRate}` with the exact meanings fixed in the "Metrics schema" bullet above.

## 7. Draft state v2 and duplicate bans

State schema version bumps to **2**:

```
{version:2, ourSide, ourPicks, enemyPicks, ourBans, enemyBans, laneFocus,
 tab: "pick"|"ban"|"strategy", selected,
 preferPool:true, poolOnly:false, prioritizeBan:true, soundsEnabled:true}
```

- `createEmptyDraft(bundle)` uses defaults above; initial `tab` is `"ban"` because `prioritizeBan` is on (ban priority first).
- `serializeDraft` writes version 2 including prefs. `deserializeDraft(json, bundle)` accepts v1 and v2:
  - v1: keep all valid fields, map `tab` (`pick`/`ban`; unknown→`pick`), default new prefs (`preferPool:true, poolOnly:false, prioritizeBan:true, soundsEnabled:true`), output version 2.
  - v2: validate enums/booleans; invalid → defaults. Unknown/wrong version → empty draft.
- **Duplicate bans:** `addBan(state, bundle, side, heroId)` allows a hero already banned by the *other* side (both slots consumed), but still rejects: unknown hero, hero already in this side's bans, hero picked by either side, or more than 5 bans on this side. Picks are blocked if the hero is picked or banned by either side (union). `removeBan` removes only from that side. Deserializer: picks first (both sides), then ourBans, then enemyBans; allow cross-side ban overlap, drop duplicates within a side, cap 5 each, never ban a picked hero. Serialization preserves both lists as-is.
- `setTab` accepts `pick|ban|strategy` and clears `selected`. `setPreference(state,key,value)` supports only the four boolean prefs and validates booleans. `resetBoard` clears picks/bans/selected, keeps preferences, and sets `tab` to `prioritizeBan ? "ban" : "pick"`.
- **Auto-tab (app-level, tested pure helper):** `desiredTab(hasAnyPick, prioritizeBan) = prioritizeBan ? (hasAnyPick ? "pick" : "ban") : null`. The app starts/reset with `autoTab = true`; while auto-tab is active, board mutations update `tab` via `desiredTab` (so bans start on Ban for me; the first pick moves to Pick for me; clearing all picks returns to Ban). Clicking any tab button, or loading a saved draft, sets `autoTab = false` until Reset. Toggling `Prioritise ban` on re-enables auto-tab and applies `desiredTab`; toggling it off leaves the current tab and sets `autoTab = false`.
- **Undo semantics:** the undo history stores **board snapshots only**: `{ourPicks, enemyPicks, ourBans, enemyBans}` (max 50). Preferences (`ourSide`, `laneFocus`, `preferPool`, `poolOnly`, `prioritizeBan`, `soundsEnabled`), pool tiers, and the current tab are not in history and are never reverted by Undo. Board mutations (add/remove pick, add/remove ban, Reset) push the pre-change board; preference toggles, pool edits, selections and tab clicks do not. On Undo: restore the four board fields into the current state, clear `selected`, keep every current preference/tab, persist, then recompute the tab only when `autoTab` is active and `prioritizeBan` is true (`tab = desiredTab(hasAnyPick(restoredBoard), true)`); otherwise keep the current tab. So Undo never silently unsets a mute/pool toggle changed after the last pick, and an auto-tab undo restores the phase appropriate to the restored board.
- Engine banned set naturally dedupes duplicates (`new Set`), so a hero banned by both teams is unavailable once, consumes one slot on each side, and is never offered by pick/ban recommendations.

## 8. Hero pool and pool-aware ranking

`web/js/pool.js` (pure ES module):

- Storage key `mlbb-draft-assistant:pool:v1`: `{version:1, tiers:{ "<heroId>": "main"|"comfort"|"learning" }}`. `createEmptyPool()`, `setPoolTier(pool, heroId, tier|null)` (immutable; null removes), `poolTier(pool, heroId)`, `serializePool`, `deserializePool(json, bundle)` (sanitize unknown hero IDs/tiers; never throws; invalid JSON → empty).
- Tier bonuses (percentage points, ranking only): `main: +2.0`, `comfort: +1.0`, `learning: +0.5`. Constants exported and shown in UI.
- `rankPickRows(bundle, rows, pool, {preferPool=true, poolOnly=false}) -> rankedRows`:
  - If `poolOnly`, keep only rows whose hero has a tier.
  - Each returned row is the engine row plus `poolTier` (`"main"|"comfort"|"learning"|null`), `poolBonusPp` (bonus if `preferPool`, else 0), `rankingScore = probability * 100 + poolBonusPp`.
  - Sort by `rankingScore` desc, then raw `probability` desc, then hero name asc, then lane order. Raw `probability`, `preReplyProbability`, `swingPp` are never modified. With an empty pool or `preferPool:false`, ordering equals raw model ordering.
- UI:
  - Toggles in the controls bar: `Prefer my pool` (draft pref `preferPool`, default on) and `Pool only` (draft pref `poolOnly`, default off). When the pool is empty, these still exist; with `poolOnly` on, Pick tab shows `Your pool is empty — add heroes from Meta & pool or hero detail.` rather than silently showing everything.
  - Pick rows show a small pool badge (`MAIN`, `COMFORT`, `LEARNING`) when applicable. The Pick tab subheader notes when pool preference is active: `Pool preference on (ranking only; estimate unchanged): Main +2.0, Comfort +1.0, Learning +0.5 pp`.
  - Hero detail gains a **My pool** 4-way control: `Not in pool` / `Main` / `Comfort` / `Learning` (aria-pressed); clicking persists immediately and reranks Pick rows without retraining.
  - Picker gains a transient `My pool only` checkbox filter (does not change draft prefs) and shows pool badges on available heroes.
  - Pool edits never trigger engine recomputation (only rerank/render); selected row reconciliation ensures a filtered-out selection moves to the first visible row or null.
- Empty-state behavior tested: pool-only with pool lacking open-lane heroes shows the message; disabling `poolOnly` restores full rows.

## 9. Ban priority, blind bans, and Meta & pool

### Ban tab

- Row priority labels derived from rank (display-only, engine row schema unchanged): ranks 1–3 `Top priority`, 4–6 `High priority`, 7+ `Situational`. Rows already sort by denied edge descending.
- Blind-ban note when enemy bans logged < 3 or either side has fewer than 5 bans and no picks yet (or always when enemyBans.length < 3): `Blind ban wave: both teams can ban the same hero. If the enemy matches your ban, it is marked as wasted — the hero is still removed once.` Each ban row also shows threat context: `Mythic ban X% · pick Y%` (hero's current ban/pick rate) next to the denied edge. No heuristic changes the model denial order.
- Duplicate ban UI: if a hero appears in both `ourBans` and `enemyBans`, both ban chips get `.duplicate` styling and a `dup`/`wasted` badge; aria-label includes `banned by both teams — wasted ban`; the Ban tab and Strategy tab include a note `Wasted bans: {Hero} (banned by both teams)`. Picks remain disabled for that hero once.
- `Prioritise ban` toggle (draft pref `prioritizeBan`, default on) + auto-tab behavior from §7: starts new/reset drafts on Ban for me, switches to Pick for me at the first pick, and presents the two tabs in order `Ban for me`, `Pick for me`, `Draft strategy` while on. Users can still click tabs manually.

### Meta & pool modal

- New header button `Meta & pool` opens a modal (role dialog, Esc/backdrop/close button like How it works; focus moves to the close button and returns to the trigger on close).
- Controls: search (hero name), lane filter (`All lanes` + five lanes), role filter (`All roles` + six roles), sort selector (default Mythic pick+ban presence descending; options: Mythic WR, Mythic pick, Mythic ban, presence, Pro WR, Pro pick, Pro ban, pro presence, CC skills, hard CC, **Early shape (pp)**, **Late shape (pp)**; asc/desc toggle). Early and late shape are separate sort keys, not a combined value: each sorts by the hero's best-lane `(earlyWinRate - laneTotal)*100` or `(lateWinRate - laneTotal)*100`; descending means higher shape value first. Missing values (`null`) always sort last in both directions; ties break by hero name ascending. Clicking column headers may sort instead of a select; the plan picks whichever is cleanest and keeps tests on the pure sort helper.
- Table columns: Hero (portrait/initials + name), Lanes, Roles, Mythic WR / Pick / Ban, Pro WR (with picks count; `—` if 0 picks), Pro Pick / Ban / Presence, CC (ccSkills / hardCcSkills), Early/Late shape (`+x.x / -y.y pp`, relative to the hero's best-lane total win rate; `—` when missing), Pool tier buttons (`Not in pool / Main / Comfort / Learning`).
- Row count / search summary (`N of 133 heroes`); sorting/filtering is pure and tested in `web/js/meta.js` (`filterAndSortMetaHeroes(heroes, options)` returning sorted hero objects; helper `heroTimingSummary(hero)` using `strategy.js` timing functions on the hero's highest-static-score eligible lane). Unseen pro heroes show `—` for pro WR and 0 pro pick/ban.
- Modal includes data-source notes: Mythic rates snapshot date; pro stats from Liquipedia S16–S18 (valid games count); CC/timing definitions; pool bonus legend. Data never mutates draft.

## 10. Hero insights and Draft strategy

`web/js/strategy.js`:

- `timingSummary(curve) -> {earlyWinRate, lateWinRate} | null`: early = mean win rate of buckets with `max != null && max <= 14` (10–12, 12–14); late = mean of buckets with `min >= 18` (18–20, 20+); returns per-field null when no bucket. `earlyShapePp = (earlyWinRate - totalWinRate)*100`, `lateShapePp` similarly where `totalWinRate` is the lane total from the hero's `laneWinRates`. Values are historical win rates by game length, not a causal power-spike simulation; UI labels them "Historical win rate by game length".
- `curveForHeroLane(hero, lane)` returns the lane curve; `bestCurve(hero, bundle)` uses the highest static-lane-score eligible lane.
- `teamProfile(bundle, picksMap)`:
  - `pickedCount`, `roleCounts` (six roles, each hero counts once per listed role; same rule as the model), `frontline` = number of picked heroes whose roles include `tank` or `fighter`.
  - `ccSkills`, `hardCcSkills` summed from `hero.traits`; `hardCcTypes` union.
  - `earlyWinRate`, `lateWinRate`: averages over picked heroes whose assigned-lane curve has the corresponding bucket; `timingHeroes` count (heroes contributing).
  - Empty/partial teams handled: counts over filled lanes only; timing averages over available curves with coverage shown (`based on X/5 picks`).
- `buildStrategyRead(bundle, draft, {pool, rankedPickRows, banRecs}) -> {ours, theirs, diff, bullets}`. **Scope rule:** the Strategy tab is an overview of the whole board and always ignores `laneFocus` and `poolOnly`. Its pick plan is computed with `recommendPicks` across all lanes (`laneFocus: "all"`, `K = 12`) and then pool-ranked with `rankPickRows(..., {preferPool: draft.preferPool, poolOnly: false})` — so `preferPool` changes plan ordering, but `poolOnly` never empties the strategy plan. Lane focus and pool-only filtering apply only to `Pick for me`. When `poolOnly` or a lane focus is active, the strategy's pool/plan line may add the info note `Pool-only filter and lane focus apply to Pick for me only; this overview covers all lanes.` The pool-availability line always covers all open lanes.
  - Bullets (deterministic, ordered):
    1. **Timing** (when at least one pick each and both early+late exist): compute percentage-point gaps ours−theirs at early and late. Threshold `TIMING_EDGE_PP = 0.75`. If either gap reaches threshold, state the numbers and which side holds the early window or late scaling; if both are positive/negative, combine into one sentence; if no gap reaches threshold, `Timing profiles are close (...)`.
    2. **Hard CC / stun**: `hardDiff = ours.hardCcSkills - theirs.hardCcSkills`. If `theirs.hardCcSkills >= ours.hardCcSkills + 2` and `theirs.hardCcSkills >= 2`: warning bullet naming enemy hard CC count/types and suggesting Purify, CC-immune or backline-safe picks. If `ours.hardCcSkills >= theirs.hardCcSkills + 2` and `ours.hardCcSkills >= 2`: advantage bullet about initiating/chain CC. If ours has `< 2` hard-CC skills and at least 3 picks: caution about light hard CC.
    3. **Frontline**: if ours.frontline < theirs.frontline and ours.frontline < 2: warning `You trail on frontline (X vs Y tanks/fighters)`; if ours.frontline === 0 and pickedCount >= 2, explicit no-frontline warning.
    4. **Pool availability**: for each open lane in our team, find available heroes in our pool eligible for that lane (not picked/banned), order by tier bonus (Main>Comfort>Learning), then raw model probability if a pick row exists, then name; list top 2 per lane in a compact line (`Pool options — Jungle: A (Main), B (Comfort); Gold: none`). If pool is empty: `No hero pool saved yet — add heroes in Meta & pool.` If `poolOnly` is on, note that pool-only filtering applies to Pick for me.
    5. **Plan**: if `rankedPickRows` non-empty, top 2 rows: `Pick plan: 1) Name (Lane) estimate X% [pool tier if any]; 2) ...`; if `banRecs.available` and rows non-empty, top 2 ban rows: `Ban plan: 1) Name — denies +X.X pp; 2) ...`; otherwise a short info line about ban availability/full team. Wasted duplicate bans listed if any.
  - Bullet object `{tone: "good"|"warn"|"info", topic, text}`.
- Strategy tab (`tab: "strategy"`):
  - Computes pick rows (with pool ranking for the pick plan) and ban recommendations if needed for the plan; reuses engine with `K=12`. Rendering guarded by try/catch with inline friendly error.
  - Layout: header `Draft read · based on X/5 picks each`; comparison table (rows: picks, Tanks, Fighters, Assassins, Mages, Marksmen, Supports, Frontline, CC skills, Hard CC skills, Early win% (10–14 min), Late win% (18+ min)) with Your team / Enemy / Diff columns; then bullets list with tone icons; then compact plan chips. Clicking role count/hero names not required. Empty draft explanation: "Add picks to see the team comparison; timing and CC reads unlock as heroes are logged."
  - Tabs: `Ban for me`, `Pick for me`, `Draft strategy` (order while prioritizeBan on; otherwise Pick, Ban, Strategy). Strategy tab does not auto-select a recommendation row; board selections still populate hero detail.
  - Performance: empty-board Strategy does picks+bans (~220 ms measured budget scenario); still under 300 ms target. Other tabs unchanged.

## 11. Hero detail additions

- Header/detail gains:
  - **Traits row:** chips for `CC skills N`, `Hard CC N` (and types like `airborne, knockback`), `Speciality` list.
  - **Timing curve:** inline SVG sparkline/bar chart of the selected lane's win-rate buckets by game length (10–12 … 20+) with axis labels; badges `Early (10–14): X% (shape ±Y pp)` and `Late (18+): X% (shape ±Y pp)`; fallback text if no curve. Uses lane = selected pick lane, or best lane for ban/hero-only selection.
  - **My pool** control (4-way).
- Existing model estimate note, breakdown, build card, source label all stay. Explanations should show `Balanced draft` only if all breakdown terms below threshold (existing behavior).
- Unknown/absent traits/curves show `—`/`No skill data` gracefully.

## 12. Sounds

`web/js/sounds.js` (Web Audio API, no external files):

- `SOUNDS = {pick, enemyPick, ban, duplicateBan, undo, reset}`; `createSoundPlayer({enabled, AudioContextCtor})` returns `{play(name), setEnabled(bool), isEnabled()}`. Lazily constructs `AudioContext` on first `play`; if no AudioContext (Node/tests or blocked), all methods are safe no-ops. Each cue is synthesized from short oscillator/noise envelopes (master gain ≤ ~0.15, durations <0.6 s) and catches all audio errors silently.
  - `pick`: two-note rising chime (our pick). `enemyPick`: lower, muted thud/tone. `ban`: short low thump + filtered click. `duplicateBan`: two descending warning beeps. `undo`: quick descending blip. `reset`: low sweep.
- App triggers: adding our pick → `pick`; adding enemy pick → `enemyPick`; adding ban → `duplicateBan` if the hero is already in the other side's bans else `ban`; undo → `undo`; reset (when board had data) → `reset`. Selection, tab switches, removals and picker opens are silent.
- Header adds `Sounds: On/Off` toggle button (`aria-pressed`), persisted as `soundsEnabled` in draft state; default on. Browsers require a gesture, so audio starts on the first pick/ban/toggle interaction. Toggling on plays a brief confirmation tick. `localStorage`/autoplay failures are caught.
- UI note in How it works: `Sound cues are original synthesized Web Audio tones, not Moonton audio.` No audio files in repo.
- Tests: pure `soundForAction(beforeState, action, payload) -> sound name|null` mapping; player tests with a stub AudioContext asserting node scheduling when enabled and no calls when disabled/missing; state preference persistence/migration.

## 13. UI sketch (text)

```
Header: Draft Room   [Meta & pool] [Sounds: On] [How it works] [Undo] [Reset]   Mythic · snapshot 2026-12-15
Controls: Lane focus [All lanes v]   Your side [Blue|Red]   [x] Prioritise ban   [x] Prefer my pool   [ ] Pool only
Board:    Your team / Enemy team  (ban chips include a duplicate "WASTED" marker when both teams banned same hero)
Tabs:     [Ban for me] [Pick for me] [Draft strategy]     (order follows Prioritise ban)
Ban tab:  Wasted bans: Aamon (both teams) — one ban slot was wasted.
          Blind ban wave note...
          #1  Aamon   TOP PRIORITY   +2.9 pp denied edge   Mythic ban 8.2% · pick 2.4%   ...
Pick tab: Pool preference note... rows with pool badge and unchanged model estimate...
Strategy: Your team vs Enemy table + bullets + Pick/Ban plan chips
Detail:   hero + [CC 2 · Hard CC 1] + timing curve + pool buttons + breakdown + build card
Modal:    Meta & pool table (sort/filter, pool buttons)   How it works (updated two-source provenance/metrics)
```

## 14. File structure (v2 changes)

```
data/external/liquipedia_mpl_drafts.csv      # vendored CSV (CC BY-SA 3.0)
data/external/SOURCES.md                     # URL, retrievedAt, SHA-256, attribution
pipeline/
  liquipedia.py                              # CSV parse/clean/validate/series/pro stats
  hero_insights.py                           # hero traits (CC/hard CC) + lane curves
  config.py                                  # new URLs, attribution strings, hard-CC keywords, pool/timing constants
  fetch.py                                   # unchanged client; load_raw_envelope
  refresh.py                                 # fetch hero details; no esports calls
  build_dataset.py                           # external CSV + hero enrichment + v2 summary
  pro.py (remove) + tests/test_pro.py (remove)
  train_model.py                             # v2 data, grid, variant selection, metrics
  export_app.py                              # v2 bundle fields
  tests/                                     # updated + new tests (liquipedia, hero_insights, model, export, build)
web/js/
  state.js                                   # v2 schema, prefs, duplicate bans, strategy tab, auto-tab helper, migration
  pool.js                                    # NEW pool storage + pool-aware ranking
  strategy.js                                # NEW timing, team profile, strategy read
  meta.js                                    # NEW Meta table filter/sort helpers
  sounds.js                                  # NEW Web Audio synth + event mapping
  engine.js                                  # banned-set dedupe checks; no contract change to model
  explain.js / model.js                      # unchanged core + small formatting helpers
  app.js                                     # Meta modal, Strategy tab, pool UI, ban priority/wasted UI, sounds, toggles
web/index.html, web/styles.css               # new header buttons/toggles/tabs/modal/strategy/chart styles
web/tests/                                   # updated + new tests (state, pool, strategy, meta, sounds, optimizer, explain)
README.md                                    # v2 usage, data sources/license, metrics, limitations
```

## 15. Acceptance checks

- Data: committed external CSV with SHA-256; valid games = 1,607 (or exact reported count), series = 614; 13 invalid rows skipped with reasons; `unresolvedBanNames` contains `val`; 118 heroes have pro rows, all 133 have `traits`/`laneCurves` when source data exists; no Rone esports calls remain.
- Attribution: Rone string unchanged; Liquipedia string + mirror credit + CC BY-SA 3.0 in footer, How it works, README, and `SOURCES.md`.
- Model: grouped CV + chronological + calibration metrics generated and shown; selected variant matches CV rule; both tuned variants appear in `metrics.variants`, fixed baselines keep `{constant50, metaOnly, heroOnly}`, and How it works shows the non-selected tuned variant; JS/Python feature parity and swap symmetry still hold; metrics are reported honestly (including if edges are small).
- Undo/pool/strategy scope: Undo restores board only and never reverts prefs/pool; auto-tab undo recomputes tab when auto-tab is active; Strategy ignores lane focus and poolOnly and uses all-lane pool-preferenced pick plan; Meta early/late sorts are separate keys with nulls last.
- Duplicate bans: state/deserializer/UI/engine tests; banning the same hero for both sides consumes both slots, flags wasted, and the hero appears once as unavailable; picks blocked; Ban tab warns on blind wave; top rows carry priority tiers.
- Pool: pure ranking tests (bonuses, tie-breaks, poolOnly, empty pool, raw probability unchanged, no mutation); UI lets Main/Comfort/Learning be set from hero detail and Meta & pool; persisted; picker pool filter works; pool-only empty state.
- Insights: tests for CC parsing fixtures (Akai has hard CC airborne/knockback; Miya's CC ult immobilize/slows), lane curve parsing, timing summary, team profiles, strategy bullets (timing/CC/frontline/pool/plan), Meta filter/sort.
- Strategy tab renders for empty/partial/full drafts; plan/perf under budget; no console errors.
- Sounds: pure mapping tests + player stub tests; mute toggle persists; browser smoke shows no console errors; no external audio.
- All suites green (Python + Node), benchmark PASS, browser smoke with real v2 bundle, README updated.

## 16. Risks and mitigations

- **Liquipedia data errors/aliases/dates:** strict validation drops 13 invalid rows, robust date parser, normalized alias map, skip unresolved bans only from ban stats, record all counts; tests use real fixture rows.
- **License/attribution:** CC BY-SA 3.0 requires attribution/share-alike; keep attribution strings in UI/README/SOURCES; dataset for personal non-commercial use; no Moonton audio.
- **Model performance may remain modest:** 1,607 games is still small for 133 heroes; report real CV/holdout numbers, compare variants, select by CV; keep honest wording ("model estimate").
- **CC keyword parsing errors:** official CC tags gate classification; keyword table + description stripping + tests + spot checks; UI labels it as derived; unknown shows counts only.
- **Early/late curve is conditional on game length:** label clearly as "Historical win rate by game length", not predicted pace/win chance; use relative shape + raw rates with coverage counts.
- **Pool ranking vs probability confusion:** displayed probability never changes; UI always labels ranking-only bonus and shows both raw estimate and pool badge; pool-only empty state explicit; tests assert raw fields unchanged.
- **State migration:** v1 saved drafts load into v2 defaults; corrupt data sanitized; tests for migration and shared bans.
- **Performance:** strategy tab computes picks + bans on empty board; benchmark must stay <300 ms median; pool re-ranking is cheap; Meta modal renders 133 rows once per filter/sort change.
- **Autoplay/audio:** lazy AudioContext initiated by user gesture, failures swallowed, mute persisted; no copyrighted assets.

## 17. Calls made (please check)

- Approach 2: use the 1,607-valid-game Liquipedia MPL S16–S18 set for v2 pro training; retire Rone esports ingestion; keep Rone for live hero/meta/pairs/curves/builds.
- Keep the calibrated model symmetric (no Blue/Red intercept); report pro Blue win rate as context only.
- CC/stun and early/late are analysis/strategy layers, not model inputs.
- Pool tiers Main / Comfort / Learning; bonuses +2.0 / +1.0 / +0.5 pp applied to **ranking only**; `Prefer my pool` default on, `Pool only` default off, raw probability unchanged.
- Ban priority: top 3 `Top priority`, next 3 `High priority`, rest `Situational`; blind-wave note; duplicate bans permitted, marked wasted, removed once; `Prioritise ban` default on with auto-tab from Ban to Pick at first pick.
- Meta & pool is a modal launched from the header; Draft strategy is a third workspace tab.
- Sounds are original Web Audio synth cues (pick, enemy pick, ban, duplicate ban, undo, reset), default on with header toggle.
- Vendored CSV + SOURCES.md; Rone snapshot date still from raw fetchedAt; pro-data date range/source/SHA shown in How it works.
- Metrics keep fixed baseline keys (`constant50`, `metaOnly`, `heroOnly` as the v1 fixed baseline), report both tuned candidate variants under `variants`, and let `selected.kind` say which won; How it works shows the non-selected tuned variant.
- Undo only reverts picks/bans (board snapshots), never preferences/pool/tab; Strategy ignores lane focus and `poolOnly`, covering all lanes; Meta sorts early shape and late shape separately, nulls last.
