# Using Draft Room during a draft

Open the app on a laptop or second screen while MLBB is open on your phone, then log bans and picks as they lock in. On a phone or tablet, the draft controls and most header buttons are behind **Menu**.

## The board

- **Controls.** `Prioritise ban` is on by default: a fresh board opens on **Ban for me**, with tabs in the order `Ban for me`, `Pick for me`, `Draft strategy`. While auto-tab is active, the first pick (either side) switches to **Pick for me**, and clearing picks returns to Ban. Clicking a tab manually stops auto-tab until **Reset** (or until you toggle `Prioritise ban` back on). **Lane focus** and **Your side** (`Blue` / `Red`) only filter and label; the model treats both teams the same.
- **Model lens & Rank tier.** Choose `Ranked` (default) or `Pro · MPL`, plus your **Rank tier** (`Epic`, `Legend`, `Mythic`, `Honor`, `Glory`; default `Mythic`). In `Ranked` mode, Rank tier switches hero priors, ban threat rates, and momentum badges to match your lobby; in `Pro · MPL`, Rank tier is disabled (Pro ignores rank brackets). The header chip also shows the active patch version (`Patch 2.1.18`) and how old the data is. From 10 days it turns amber: run `git pull` to get the latest Monday refresh. See [model.md](model.md).
- **Picks.** Tap a lane slot and search for the hero. The picker lists heroes usually played in that lane; turn on **Off-lane heroes** to log an off-meta pick (for example a tank in Mid). Off-lane picks are marked `Off-lane`, count fully in the win estimate, and show timing/build data from the hero's usual lane.
- **Lane swaps.** Filled slots show compact `⇄ Lane` buttons to move a hero to one of its usual lanes (empty, or swapping with a hero who usually plays the slot being left).
- **Enemy Flex.** When the enemy locks a hero whose lane isn't known yet, add it with `+ Flex` in the **Flex (lane TBD)** strip. The engine places it in the enemy's best open lane; lock its lane with one click once you know it.
- **Bans.** Log bans with `+ Ban`. Ranked bans are blind, so you can log a hero the *other* team already banned: both chips turn amber and a **Wasted bans** note names the hero, each side uses a ban slot, and the hero is removed once.

## Quick entry

Start typing anywhere (or press `/`, or click `Quick entry (/)`). A bar opens under the header with the board still visible. Names match by nickname (`yss`, `gwen`, `pnk`, `esme`), initials (`yz`), any word of the name, and small typos (`kagrua`). The same matching works in the lane picker and the Meta & pool search. Up to five matches show what Enter will do; heroes that can't take that action are greyed out with the reason. Enter logs the highlighted hero, ↑/↓ move, Esc closes.

| Type | Does |
|---|---|
| `fanny` / `fanny jungle` | your pick, best open lane / that lane |
| `e kagura` / `e kagura mid` | enemy pick, best open lane / that lane |
| `f chou` | enemy flex pick (lane TBD) |
| `b lolita` / `eb lolita` | your ban / enemy ban |
| `u` or `undo` | undo |

Lane words: `roam`, `jungle` (`jg`, `jung`), `mid`, `gold` (`gl`), `exp` (`xp`). `Ctrl+Z` / `Cmd+Z` outside text fields also undoes.

## Tabs

- **Ban for me.** Rows sorted by denied edge (how much the ban lowers the enemy's best remaining picks), labelled `Top priority` (1–3), `High priority` (4–6) or `Situational` (7+). Each row shows the denied edge, active-tier ban/pick rates (plus a ban-trend tag when `|Δ Ban| ≥ 3.0 pp`), our estimate after the ban plus their reply, and the enemy's best remaining pick. A note reminds you bans are blind while the enemy has fewer than three bans logged.
- **Pick for me.** Top three cards, then compact rows: model estimate, swing versus the neutral baseline, worst enemy reply, a blind-pick badge (`Safe blind` / `Counterable`, Ranked lens only), a win-rate trend chip (`▲`/`▼` when `|Δ WR| ≥ 0.75 pp`, Ranked lens only), and the main reason. **Prefer my pool** (on by default) boosts pool heroes in the ranking only (`Main +2.0`, `Comfort +1.0`, `Learning +0.5` pp); the displayed estimate never changes. **Pool only** limits the list to your pool.
- **Draft strategy.** Whole-board read regardless of lane focus or pool-only: prediction card, Your team / Enemy / Diff table (roles, frontline, CC, hard CC, damage mix, early/late win rate), advice bullets (timing, hard CC, frontline, wasted bans, build swaps, pool options, pick/ban plan).

## Hero detail

Selecting a row or a board hero shows: model estimate or ban details, `Counter drop` for picks, a compact active-tier rank & momentum summary line (hover for all 5 tiers), **My pool** tier buttons, CC / hard-CC chips, a win-rate-by-game-length chart (early 10–14 min, late 18+ min), the score breakdown, the published reference build, and a **vs this enemy** block with up to two pro-backed counter-item swaps. See [features.md](features.md#counter-build-swaps).

## Prediction, results and sharing

- **Prediction bar.** Live **WIN / LOSE / EVEN** call with win chance, margin and a strength label (`Near coin flip`, `Slight`, `Clear`, `Strong edge` / `Steep deficit`). Partial boards are filled neutrally. It is an estimate, not a guarantee.
- **My results.** When both teams have 5 picks (no pending flex), the bar shows `Result: Won · Lost`. Tapping logs the game with the app's estimate at that moment. `My results` in the header shows your record, how often the WIN/LOSE call was right, a table by estimate band, the last 20 games, `Export CSV` and `Clear all`. `Save backup` and `Load backup` move your games and hero pool to another browser or address. Under 20 games it says the sample is too small.
- **Copy link.** Copies a link holding the board (side, lens, non-Mythic rank tier, picks, flex, bans; not preferences or pool). Opening it loads that board and keeps your previous board one Undo away. Unknown heroes are skipped with a count; a damaged link changes nothing.

## Meta & pool

Header button. Search, filter by **Rank** (`Epic` through `Glory`, defaulting to your current draft tier without mutating it), lane or role, inspect the **Movers** strip (`Rising WR`, `Falling WR`, `Ban surge`), sort by ranked/pro rates, presence, `Δ WR`, `Δ Ban`, CC/hard CC, or early/late shape (missing values always last), and set pool tiers in the table.

## Undo, Reset and saved state

- `Undo` (50 steps, in memory) restores board picks, flex and bans only — never preferences, rank tier, pool tiers or the current tab (undoing a loaded share link restores the previous side, lens and rank tier too). `Reset` clears the board, keeps preferences and rank tier, and is itself undoable.
- The draft saves to `localStorage` (`mlbb-draft-assistant:v1`, schema `version: 5`; older v1–v4 saves migrate automatically). Pool tiers save under `mlbb-draft-assistant:pool:v1`, results under `mlbb-draft-assistant:results:v1` (newest 500 games, recording `rank_tier` on Ranked games; Reset and Undo never touch them).
- Defaults: `modelLens: "ranked"`, `rankTier: "mythic"`, `preferPool: true`, `poolOnly: false`, `prioritizeBan: true`, `soundsEnabled: true`.

## Sounds and How it works

`Sounds: On/Off` toggles original synthesized Web Audio cues; audio errors are silent and never block drafting. **How it works** shows data sources, counts, validation metrics, model settings, limits and attributions.
