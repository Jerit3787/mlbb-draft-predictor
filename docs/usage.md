# Using Draft Room during a draft

Open the app on a laptop or second screen while MLBB is open on your phone, then log bans and picks as they lock in.

The screen follows the draft in three stages: **Bans**, **Picks** and **Game plan**. The board stays on top and the suggestions sit below it. You are always the top row. In Bans, the ban slots fill the board: 3 for each team at Epic, 4 at Legend and 5 from Mythic, by the **Rank tier** you choose. After that the lanes do, and the bans shrink to small portraits.

## The board

- **Settings.** On a laptop, click the line in the header that reads like `Ranked, Mythic · You are blue · All lanes`. On a phone or tablet, open **Menu**. **Lane focus** and **Your side** (`Blue` / `Red`) only filter and label; the model treats both teams the same.
- **Stages.** With `Prioritise ban` on (the default), a fresh board opens on **Bans**. It moves to **Picks** at the first pick or once all ten bans are in, and to **Game plan** when both teams are full. Clicking a stage yourself stops this until **Reset** (or until you turn `Prioritise ban` back on).
- **Model lens & Rank tier.** Choose `Ranked` (default) or `Pro · MPL`, plus your **Rank tier** (`Epic`, `Legend`, `Mythic`, `Honor`, `Glory`; default `Mythic`). In `Ranked` mode, Rank tier switches hero priors, ban threat rates, and momentum badges to match your lobby; in `Pro · MPL`, Rank tier is disabled (Pro ignores rank brackets). **Meta & pool** shows which days the numbers cover. When the data is 3 or more days old, a line in the header says so: run `git pull` to get the latest daily refresh. See [model.md](model.md).
- **Picks.** Tap a lane slot and search for the hero. The picker shows the heroes usually played in that lane, on one screen where possible; turn on **Off-lane heroes** to log an off-meta pick (for example a tank in Mid). Off-lane picks are marked `off-lane`, count fully in the win estimate, and show timing/build data from the hero's usual lane.
- **Playing with friends.** Choose **Duo**, **Trio** or **Squad** under **Playing as** in the settings, then tap your party's lanes above the suggestions in Picks. Each row is a set of heroes for all of those lanes, with the win chance after the enemy's best answer and why they fit together. Tap a hero to see its detail. As your friends pick, the rows shrink to the lanes that are left. Set **Lane focus** to your own lane, so your hero pool counts there and not for your friends.
- **Lane swaps.** Filled slots show compact `⇄ Lane` buttons to move a hero to one of its usual lanes (empty, or swapping with a hero who usually plays the slot being left).
- **Enemy Flex.** When the enemy locks a hero whose lane isn't known yet, add it with `+ Flex` beside **Them**. It waits in a **Lane not known yet** row. The engine places it in the enemy's best open lane; lock its lane with one click once you know it.
- **Logging bans.** Tap an empty ban slot. Ranked bans are blind, so you can log a hero the *other* team already banned: both chips turn amber and a **Wasted bans** note names the hero, each side uses a ban slot, and the hero is removed once.

## Quick entry

Start typing anywhere (or press `/`, or click `Add a hero`). A bar opens under the header with the board still visible. Names match by nickname (`yss`, `gwen`, `pnk`, `esme`), initials (`yz`), any word of the name, and small typos (`kagrua`). The same matching works in the lane picker and the Meta & pool search. Up to five matches show what Enter will do; heroes that can't take that action are greyed out with the reason. Enter logs the highlighted hero, ↑/↓ move, Esc closes.

| Type | Does |
|---|---|
| `fanny` / `fanny jungle` | your pick, best open lane / that lane |
| `e kagura` / `e kagura mid` | enemy pick, best open lane / that lane |
| `f chou` | enemy flex pick (lane TBD) |
| `b lolita` / `eb lolita` | your ban / enemy ban |
| `u` or `undo` | undo |

Lane words: `roam`, `jungle` (`jg`, `jung`), `mid`, `gold` (`gl`), `exp` (`xp`). `Ctrl+Z` / `Cmd+Z` outside text fields also undoes.

## Stages

- **Bans.** Rows are sorted by **Points denied**: how much the ban lowers the enemy's best remaining picks. Each row also shows their best pick left after the ban, with their win chance, and why the hero is worth a ban (how often it is banned and picked in your rank, and a rising ban rate). Both teams can ban the same hero.
- **Picks.** Rows show your win chance after the enemy's best answer, that answer, and a short reason: how strong the hero is in your rank, which of their picks it is good into or weak to, which of yours it pairs well or badly with, and whether it is easy to counter. In `Pro · MPL` the reason is the hero's pro record. On a phone the reason is in the hero detail. The first 12 heroes are listed; **Show all** lists the rest. **Prefer my pool** (on by default) boosts pool heroes in the ranking only (`Main +2.0`, `Comfort +1.0`, `Learning +0.5` pp); the displayed win chance never changes. **Pool only** limits the list to your pool.
- **Game plan.** Compares both teams regardless of lane focus or pool-only: early and late win rate, crowd control, frontline, damage and roles, with what each difference means. Notes cover wasted bans, build swaps, their team, pool options and the pick/ban plan.

## Hero detail

Choose a row in the list, or a hero or ban on the board. On a phone or tablet the detail opens below the list, and **Back to list** returns you to it.

What you need during the draft comes first:

- **The number from the list and why**, in full sentences.
- **Matchups.** How the hero does against their picks so far, who to **watch out for** and who it is **good against**. Only heroes they can still pick are listed. For an enemy hero or a ban target, you see your best answers and who to avoid instead. The numbers are win-rate points for you, from ranked Mythic games: green helps you, red hurts you.
- **Build.** Up to three published builds with spell, emblem and talents. For your own picks, a blue box says which item to swap against this enemy. See [features.md](features.md#counter-build-swaps).
- **My pool.** Mark the hero as Main, Comfort or Learning.

The rest is closed until you open it, and a section you open stays open while you look at other heroes: **Behind the win chance** (what helps and hurts), **Skills and combos**, **Game length** (win rate early and late), **Pro games** and **By rank**.

## Prediction, results and sharing

- **Prediction bar.** Your win chance, a bar split between the two teams, and a strength label (`Near coin flip`, `Slight`, `Clear`, `Strong edge` / `Steep deficit`). Partial boards are filled neutrally. It is an estimate, not a guarantee.
- **My results.** When both teams have 5 picks (no pending flex), the bar asks `How did it go?` with **We won** and **We lost**. Tapping logs the game with the app's estimate at that moment. `My results` in **Menu** shows your record, how often the app named the winner, what it said against what happened, your games, `Export CSV` and `Clear all`. `Save backup` and `Load backup` move your games and hero pool to another browser or address. Under 20 games it says the sample is too small.
- **What your games show.** After you tap **We won** or **We lost**, choose the hero you played; with a lane focus set, it is filled in for you. My results then shows your games by hero, lane and side, and the enemy heroes you lost and won most against (from 20 games, met at least 5 times). For older games, choose your hero in the list of games. A comment such as "better than your other games" appears only when luck is unlikely to explain the gap.
- **Copy link.** Copies a link holding the board (side, lens, non-Mythic rank tier, picks, flex, bans; not preferences or pool). Opening it loads that board and keeps your previous board one Undo away. Unknown heroes are skipped with a count; a damaged link changes nothing.

## Meta & pool

In **Menu**. Search by name or nickname, filter by rank (`Epic` through `Glory`; this doesn't change your draft's rank), lane or role, and set your pool tier in the last column.

The table has three groups of columns: **Ranked** (win, picked and banned, with the weekly change underneath), **Pro games** and **Style** (crowd control, early and late game). A laptop shows them all; on a phone or tablet, choose one with the buttons above the table. Click a column heading to sort, and again to turn the order around. **Sort by** also has the weekly changes and picked-or-banned totals. Heroes without a value always come last.

**What stands out** turns the numbers into decisions for the chosen rank, lane and role: bans you may not need, strong heroes that are usually open, heroes that kept rising or falling over the last three weeks, and heroes that do better or worse at this rank. With heroes in your pool, it also says what changed for them and which heroes are worth learning in your lanes. Tap a hero to open its detail, with its win rate by week. It is open on a laptop and closed on a phone. It does not change the win chance or the suggestions, and a rarely picked hero with a high win rate is often played by specialists.

**Biggest changes** opens the heroes whose win or ban rate moved most. **Buffs and nerfs** lists who the patches of the last four weeks changed. In the suggestions, a mark such as `Nerfed 24 Dec` means the numbers do not fully include that change yet: with Ranked for about a week, with Pro until new pro games are added. The mark does not change the win chance.

 **About these numbers** says where each column comes from.

## Undo, Reset and saved state

- `Undo` (50 steps, in memory) restores board picks, flex and bans only — never preferences, rank tier, pool tiers or the current tab (undoing a loaded share link restores the previous side, lens and rank tier too). `Reset` clears the board, keeps preferences and rank tier, and is itself undoable.
- The draft saves to `localStorage` (`mlbb-draft-assistant:v1`, schema `version: 5`; older v1–v4 saves migrate automatically). Pool tiers save under `mlbb-draft-assistant:pool:v1`, results under `mlbb-draft-assistant:results:v1` (newest 500 games, recording `rank_tier` on Ranked games; Reset and Undo never touch them).
- Defaults: `modelLens: "ranked"`, `rankTier: "mythic"`, `preferPool: true`, `poolOnly: false`, `prioritizeBan: true`, `soundsEnabled: true`.

## Sounds and How it works

`Sounds: On/Off` toggles original synthesized Web Audio cues; audio errors are silent and never block drafting. **How it works** (in **Menu**) explains the win chance and how far to trust it. Sections below hold the data sources, model settings, test results and known limits.
