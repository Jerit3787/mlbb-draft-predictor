# Compact Layout — Design

Superseded by `2026-12-28-scout-sheet-redesign-design.md`.

Status: Approach B chosen from mockups on 2026-12-28; details below settled while building

## Why

During a live draft the recommendations must be readable without scrolling. Before this change none was fully visible: the list started at 872 px on a 1440×900 laptop and about 1,740 px down on a phone.

## Approaches

- **A, three columns:** board, recommendations and hero detail side by side, each scrolling alone. Shows the most, but the board is narrow and the layout is new to learn.
- **B, compact stack (chosen):** the same order as before, with a much shorter board. Less gain, familiar layout.
- **Recommendations above the board:** rejected, because it pushes the board, where every pick is logged, off screen.

## Design

- **Wide screens (from 961 px).** Each team's picks are five tiles in one row: lane, portrait, name, a corner × and lane-swap buttons along the bottom. Tile height is fixed, so logging a pick never moves the list. Enemy flex sits in the team's title row. Five bans fit on one line from 1300 px and wrap to two below that, so names are never cut.
- **Narrow screens (up to 960 px).** Teams sit side by side as compact rows, so lane opponents line up. Lane and swap buttons share a line above the name. On phones, enemy flex follows the last ban, the swap button shows only the lane's first letter, and bans show portraits only; names stay in labels and in hero detail.
- **Controls** take one line on wide screens. The "Your side" note becomes a tooltip.
- **Header on narrow screens (up to 960 px).** Undo and a **Menu** button stay visible. Menu shows the other header buttons and the draft controls. The data chip moves into the menu, except when the data is stale: that warning always shows.
- **Prediction** stays on one line from 1200 px up.
- **Wasted bans** keep the amber chip and the note. The badge inside the chip goes, because it squeezed out the name.

- **Ban rows** put each reason on fewer lines, and the two notes above them share one line on laptops.
- **Phone rows** put the rank above the portrait. The lens line and the prediction disclaimer are hidden there; the strip already names the lens and says "estimated".

## Targets (mid-draft board and opening bans)

| Screen | Fully visible picks |
| --- | --- |
| 1440×900 | at least 4 |
| 1366×768 | at least 3 |
| 390×844 and 360×740 | at least 1 |

No horizontal scrolling from 360 px up. No feature is removed, and hero detail and the recommendation list keep their content.

## Out of scope

Hero detail, dialogs, colours and the model.
