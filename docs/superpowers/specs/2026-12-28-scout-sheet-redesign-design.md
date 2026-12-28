# Scout Sheet Redesign — Design

Status: Direction B chosen from mockups on 2026-12-28; details below settled while building

## Why

The app is read beside the phone, against a draft timer. Top suggestions are often within half a point of each other, so the screen must make them easy to compare, and show more of them at once.

## Approaches

- **A, broadcast:** large hero portraits. Best view of both teams, but only five suggestions fit.
- **B, scout sheet (chosen):** both teams as two rows lined up by lane, above a ranked list.
- **C, one answer:** a single recommendation. Fastest to act on, but it hides near-ties.

## Parts

1. **Board, suggestions and game plan**, plus the light colours for the whole app. The hero detail and dialogs keep their structure but take the new colours, because they share the screen.
2. **Hero detail.**
3. **Dialogs.**

Each part ships by itself.

## Part 1

- **Stages.** Tabs in the header: Bans, Picks, Game plan. While auto-tab is on, the screen moves to Picks after the first pick or the tenth ban, and to Game plan when both teams are full. Clicking a tab stops this until Reset, as before.
- **Board.** One row per team under shared lane headings. In Bans the row holds the bans and picks shrink to portraits at the end; in Picks and Game plan it is the other way round. You are always the top row; colours follow the in-game side.
- **Settings.** One line in the header opens lane focus, side, model lens, rank and pool options. Other actions are in Menu. Up to 1100 px, both are in Menu.
- **Win chance.** One strip under the board, with Won/Lost buttons once the draft is full.
- **Suggestions.** A table: hero, number with a bar, what the enemy does next, and why in plain words. Bars lose a tenth of their width for each point behind the best pick, so a near-tie looks like one.
- **Game plan.** Your team against theirs with what each line means, then notes.
- **Type.** Archivo, served by the app (SIL Open Font License), with system fonts as the fallback.
- **Colours.** Defined once at the top of `web/styles.css`; no other rule contains a colour value.

## Part 2: hero detail

- **Order.** What helps during a draft comes first: the number and reason, matchups, build, pool. Then closed sections, each showing its main figure: Behind the win chance, Skills and combos, Game length, Pro games, By rank. Open sections stay open from hero to hero.
- **Matchups.** New to the screen, from the ranked matchup table the model already uses. Points are always from your side. Only heroes the other team can still pick (not banned or taken, with a lane open) and edges of at least one point are listed, three at most. Banned heroes have no matchups.
- **Reasons.** They come from the hero itself against the real picks, never from the team-against-team breakdown, which includes heroes nobody has picked. That breakdown is only shown in Behind the win chance, and labelled as such.
- **Build swaps** sit right under the items they change.
- **Narrow screens.** Tapping a hero anywhere brings the detail into view; Back to list returns.
- **Target.** Reason, matchups and items visible without scrolling mid-draft at 1366×768 and 390×844.

## Part 3: dialogs

- **All dialogs.** Title and close button only. On a phone they fill the screen. Tab stays inside.
- **Hero picker.** Portraits with names in a grid, without role and lane text; off-lane heroes show their usual lanes and pool heroes their tier. On a touch screen the keyboard waits until you tap the search, because it would cover half the heroes. Target: every hero of a lane visible at once at 1366×768 and 390×844.
- **Meta & pool.** Three column groups, all visible from 961 px and one at a time below. Sorting shows the group it sorts by. Pro presence is no longer a column, because it is picked plus banned; you can still sort by it.
- **How it works.** Four short answers first: what the number means, how far to trust it, how suggestions are chosen, Ranked or Pro. Everything technical is in closed sections, and all figures come from the app data.
- **My results and Updates.** The outcome first, then the details; games are a list, not a table.

## Targets (mid-draft and opening bans)

| Screen | Fully visible suggestions |
| --- | --- |
| 1440×900 | at least 7 |
| 1366×768 | at least 6 |
| 390×844 | at least 5 |
| 360×740 | at least 3 |

No sideways scrolling from 360 px up. No feature is removed.

## Out of scope

The model, the data and a dark theme.
