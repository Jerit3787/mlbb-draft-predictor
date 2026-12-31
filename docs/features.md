# How the recommendations work

Everything here runs synchronously in the browser on the exported bundle (`web/data/draft-data.json`); no network calls happen during a draft.

## Neutral completion and the win estimate

- **Lane score.** For an eligible `(hero, lane)`: `staticScore = heroPrior + clamp(laneWinRate − heroWinRate, ±0.03) × pickRate / (pickRate + 0.002)`.
- **Neutral completion** fills unknown picks with an alternating greedy draft: the side with fewer picks moves next; it takes its best available eligible hero for an open lane (ties: score → lower hero ID → lane order `Roam, Jungle, Mid, Gold, Exp`).
- `valueForUs(A, B)` averages both starting orders: `0.5 × (p(us | us first) + 1 − p(enemy | enemy first))`. So `value(A, B) + value(B, A) = 1` and an empty board is exactly 50%.
- **Prediction bar:** above 50% is called a win and below 50% a loss (used by My results). Strength: `Near coin flip` (< 1.5 pp), `Slight` (1.5–5), `Clear` (5–10), `Strong edge` / `Steep deficit` (10+). A completed 5v5 equals the calibrated model estimate.
- A compiled `Float64Array` evaluator and allocation-free completion keep this fast.

## Picks

For each legal `(hero, open lane)` for our side (or the focused lane):

1. Add the candidate.
2. **Enemy reply shortlist:** top `max(K, 12)` heroes per open enemy lane (by lens-specific priority), plus up to 6 direct counters and 4 synergy partners per lane when the lens has counter/synergy weight. Unplaced Enemy Flex heroes are resolved jointly. Score each by quick win probability and keep the top `K = 12`.
3. Candidate value = **minimum** over those replies (their best answer), each after neutral completion.
4. **Blind-pick safety:** `counterDropPp = max(0, (preReply − value) × 100)`. On counter-aware lenses: `Safe blind` ≤ 1.5 pp, `Counterable` ≥ 3.75 pp.
5. Keep the best lane per hero; sort by value, then pre-reply value, name, lane order.
6. **Pool overlay** (`rankPickRows`): ranking score = `probability × 100 + poolBonus` when `preferPool` is on. Displayed probabilities never change.

All root candidates are evaluated; only the enemy reply list is bounded. A lane can be missing from the all-lanes list when its heroes rank better elsewhere; use **Lane focus** to see it.

## Bans

Available while we have a ban slot and the enemy has an open pick slot.

- **Threat pool:** the enemy's ranked reply list on the current board, one row per hero. With `openSlots` enemy slots, `M = 1` if one slot is left, else `min(10, openSlots × 2)`; threat = decay-weighted mean (`0.65^r`) of the top `M` reply strengths.
- **Estimate:** remove each candidate from the pool and re-score against the fixed baseline weights (`banValuePp = (baseline − filtered) × 100`). If a ban leaves an enemy lane unfillable, it counts as full denial.
- **Exact refinement:** the top `k` rows (12 in the app) are re-scored with the ban really applied (re-running the reply search), re-sorting until the top `k` are all exact. Rows below that are estimates, marked `≈`.
- Duplicate-banned heroes are already unavailable and never appear as rows.

## Game plan

Ignores lane focus and pool-only (adds a scope note if either is on). Runs `recommendPicks` (all lanes) and `recommendBans`, then builds team profiles (roles, frontline, CC/hard CC, damage mix, early/late win rate) and bullets in a fixed order: Timing (±0.75 pp threshold), Hard CC (gap ≥ 2), Frontline, Wasted bans, Build swaps, Pool options, Scope, Pick plan, Ban plan.

## Counter-build swaps

For each of your heroes (and pick suggestions as if placed), the hero panel shows up to two core-item swaps against the enemy picks so far (Enemy Flex included).

- **Data.** Item counter tags come from Moonton's item catalogue (stats and passive text): anti-heal, magic defence, anti-attack-speed, anti-crit. Which items a hero builds comes from player guides plus that hero's final items in **522 pro games** (MPL ID/PH/MY, Aug–Nov 2026). Damage type and heal/shield tags come from skill text and tags.
- **Evidence rule.** A threat gets a swap for a role only when pros of that role build the counter at least **5 pp more often** when the threat is present, over at least **30 games**. Every swap shows its numbers, e.g. `Pro tanks facing a marksman build it 59% of games (33% without).`
- **Rules.** Max 2 swaps per hero; core item 1 is never swapped; the swap replaces whichever of core items 2–3 the hero relies on least; the new item must appear in ≥ 5% of that hero's builds.
- **Anti-heal is a team check:** if the enemy has a healer/shielder and nobody on your team carries anti-heal, it is suggested for the hero most likely to build it.
- Suggestions only — nothing here changes the model or any win %.

## Matchups

The hero detail lists edges from the ranked matchup table (`model.counterMatrix`), in win-rate points for you. The table averages both heroes' records against each other and shrinks pairs with few games. A hero is listed only when the other team can still pick it and the edge is at least 1 point; their picks so far are always listed. The Ranked win chance already includes these edges; the Pro one does not use them.

## Reference builds & loading-screen cheat sheet

The hero detail is also a loading-screen cheat sheet (**Build** and **Skills and combos**; reference only — never alters model probabilities):

- **Combat profile & skill max priority (`hero.profile`):** 4-axis Moonton combat ratings (`Durability`, `Offense`, `Control`, `Difficulty`) plus official skill-leveling order (`Ult → S1 → S2`, handling 4-skill, 4th-special-skill, and no-Ult heroes accurately across all 133 heroes).
- **Official skill combos (`hero.combos`):** tabbed `Laning` / `Jungler` and `Teamfight` hotkey sequences (`Ult → S2 → S1 → BA`, skill names in legend and tooltips) with Moonton's concise execution notes across all 133 heroes.
- **Multi-build switcher (`builds` + `buildCatalog`):** up to **3 published Moonton builds** per hero-lane (`Build 1 / Build 2 / Build 3`, sorted by pick rate then win rate; 489 total builds across 163 hero-lanes) with core items, emblem, talents, and battle spell. Counter-build swaps remain anchored to Build 1. Ban targets show builds for the hero's best lane.

## Pro draft intel

Shown in **Pro games** in the hero detail whenever a hero has recent pro pair data (`proMatchups`) or MPL Indonesia S18 lane splits (`proLanes`). Purely descriptive — never alters model probabilities.

- **Pro duos & toughest opponents (`2025–2026` S+A, 7,850 games, `n ≥ 20`):** top 3 ally partners and top 3 toughest opponents ranked by empirical-Bayes shrunk win-rate lift `(n / (n + 25)) × (pairWR − heroWR)`.
- **Perspective-aware live-board alerts (`web/js/proIntel.js`):**
  - Pick recommendations, our picks, and Meta selections say how the hero does in pro games with your picks and against theirs. The line sits under **Matchups**.
  - Ban recommendations and enemy board picks flip perspective: how the hero does with their picks and against yours.
  - Banned heroes show neutral pro stats without misleading team alerts.
- **MPL Indonesia S18 lane splits (215 games, 64 heroes, `n ≥ 5`, CC BY 4.0):** derived from `pick_slot` role order (`1=Exp`, `2=Jungle`, `3=Mid`, `4=Roam`, `5=Gold`), marking heroes with ≥ 15% secondary lane share as `Pro flex`.

## Draft state (v5)

- Fields: `{version, ourSide, ourPicks, enemyPicks, enemyFlex, ourBans, enemyBans, laneFocus, modelLens, rankTier, tab, selected, preferPool, poolOnly, prioritizeBan, soundsEnabled}`.
- Explicit lanes are trusted (`addPick` with a lane, `movePick`, `assignEnemyFlex`) because off-meta lanes happen. `addPick` without a lane picks the best usual lane, skipping lanes unplaced flex heroes still need. Unplaced flex heroes are only guessed into their usual lanes (`canAssignFlex`, exact backtracking).
- `addBan` allows a hero the other team banned; rejects same-side duplicates, picked/flexed heroes and a sixth ban.
- Deserialiser: picks → flex → our bans → enemy bans; drops invalid/duplicate entries; migrates v1–v4 (`rankTier` defaults to `"mythic"`); unknown versions load an empty draft.
- Undo snapshots board fields only (max 50); share-link undo snapshots also carry `ourSide`, `modelLens`, and `rankTier`.

## Party suggestions

`web/js/party.js` scores heroes for two to five lanes together. It adds one lane at a time and keeps the 120 best combinations, so it does not try them all. The enemy's best answer is then worked out for each one that is left, as for a single pick. No hero appears in more than three rows, because the strongest one would fill the list. The pairings are the same ones the Ranked win chance uses, and they do not count in the Pro lens.

## Performance

`npm run benchmark` (133 heroes, median of 7 runs, 300 ms budget):

| Case | Median |
| --- | ---: |
| Pick — empty board (all lanes) | 54.3 ms |
| Pick — mid-draft (2v2 picks, 3v3 bans) | 22.2 ms |
| Pick — mid-draft, Mid focus | 9.6 ms |
| Ban — mid-draft (3 of 5 ban slots used) | 6.4 ms |
| Strategy — empty board | 60.8 ms |

Timings vary by machine. Pool edits re-rank rows without recomputing the engine.

## Limits

- Not a full ten-pick game-tree solver: one adversarial reply from a bounded shortlist, then neutral completion.
- Not a build optimiser; build swaps come from pro item usage, not simulated fights.
- Pool tiers reorder picks only and never change displayed probabilities.
